import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CollaborationHttpError, isServerRejection } from "@/features/collaboration/client/transport";
import { isObject, stableValue } from "@/features/collaboration/model/value";
import { isProposalMergeQuiet } from "@/lib/ai/proposal-merge-basis";
import { areSigmaDocumentsEquivalent, sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { createCurrentLocaleTranslator, type AppLocale } from "@/lib/i18n";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { durableWrite } from "../electron/collaboration/journal";
import { createSharedProposalApprover } from "../electron/collaboration/proposal-approval";
import { captureSharedProposal, readSharedProposal } from "../electron/collaboration/proposal-context";
import { acquireFileLock } from "../electron/file-lock";
import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import type { LocalMcpEditProposal } from "../electron/proposals/contracts";
import { toolFailure, withToolErrorHandling } from "../mcp/sigma-doc-mcp-response";
import type { McpToolRegistrarOptions } from "../mcp/sigma-doc-mcp-tool-registrar";
import {
  AgentCliError, failedRequest, stringifyAgentOutput, trackServerFailures, type AgentIdentity, type AgentSecretRedactor, type ServerRequest,
} from "./agent-client";
import {
  EDIT_FIELD_CONFLICT,
  FIELD_CONFLICT_NEXT_ACTION,
  MATCHED_WITHOUT_RECEIPT,
  guardSharedEditStorageWrite,
  readSharedEditOperation,
  reconcileSharedEditOperation,
  sharedEditFingerprints,
  updateSharedEditOperation,
  writeSharedEditOperation,
  type SharedEditOperationRecord,
} from "./edit-recovery";
import { fieldConflicts } from "./field-conflicts";
import { exportPdf, type PrintOutputProfile } from "./pdf-export";
import { checkSharedPdfRevision } from "./shared-pdf-revision";
import { describeFailure, withServerFailure } from "./server-failure";
import type { SharedLibrary } from "./shared-library";
import { STORAGE_FULL_CODE, STORAGE_WRITE_UNAVAILABLE_CODE, StorageWriteError, type StorageWriteContext } from "./storage";

const PREPARE_FAILED = "PREPARE_FAILED";

const READ_TOOLS = new Set([
  "search_apparatus",
  "search_chemical_structures", "get_chemical_structure",
  "list_local_documents",
  "read_local_document",
  "get_edit_context",
  "get_document_outline",
  "get_block",
  "get_blocks",
  "search_document",
  "search_library",
  "validate_local_document",
]);
/** Tools that write a file on this machine and never change the shared material. */
const LOCAL_OUTPUT_TOOLS = new Set(["export_pdf"]);
const DESKTOP_EDIT_TOOLS = new Set([
  "insert_material", "insert_generated_image", "update_generated_image", "propose_visual_edit_session",
]);

/** `note`: what the answer to the write says of it besides. */
const IntentSchema = z.object({ proposalId: z.string().min(1), epoch: z.number().int().positive(), note: z.string().optional() });
type Intent = z.infer<typeof IntentSchema>;
const UTC_MINUTE_MS = 60_000;
const MAX_DATE_MS = 8.64e15;
const PRE_SUBMIT_STORAGE: StorageWriteContext = { phase: "local-prepare", remoteOutcome: "not-attempted" };
const AFTER_SEND_UNKNOWN_STORAGE: StorageWriteContext = { phase: "local-record-after-remote", remoteOutcome: "unknown" };
const AFTER_SEND_APPLIED_STORAGE: StorageWriteContext = { phase: "local-record-after-remote", remoteOutcome: "applied" };
const AFTER_SEND_NOT_APPLIED_STORAGE: StorageWriteContext = { phase: "local-record-after-remote", remoteOutcome: "not-applied" };

async function readRetryAt(file: string): Promise<number> {
  try {
    return Number(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return 0;
  }
}

async function loadIntent(file: string): Promise<Intent | null> {
  try {
    return IntentSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("共同編集の再試行記録を読み込めません。");
    return null;
  }
}

export function isPublicDocumentTool(name: string, writable: boolean) {
  return READ_TOOLS.has(name) || LOCAL_OUTPUT_TOOLS.has(name) || (
    writable && isWriteCapableMcpToolName(name) && !DESKTOP_EDIT_TOOLS.has(name)
  );
}

function hasStorageFailureCode(result: CallToolResult): boolean {
  const error = (result.structuredContent as { error?: { code?: unknown } } | undefined)?.error;
  return error?.code === STORAGE_FULL_CODE || error?.code === STORAGE_WRITE_UNAVAILABLE_CODE;
}

function storageFailureResult(error: StorageWriteError, operation?: {
  operationId?: string;
  operationPhase?: SharedEditOperationRecord["phase"];
  reconciliation?: SharedEditOperationRecord["reconciliation"];
}): CallToolResult {
  const failure = describeFailure(error);
  return toolFailure({
    ...failure,
    details: {
      ...(failure.details ?? {}),
      ...(operation?.operationId ? { operationId: operation.operationId } : {}),
      ...(operation?.operationPhase ? { operationPhase: operation.operationPhase } : {}),
      ...(operation?.reconciliation ? { reconciliation: operation.reconciliation } : {}),
    },
  });
}

export function sharedTools(
  library: SharedLibrary,
  identity: AgentIdentity,
  confirmDestructiveTools: () => boolean,
  redact?: AgentSecretRedactor,
): Pick<McpToolRegistrarOptions, "runTool" | "isToolAvailable"> {
  const proposals = new LocalMcpEditProposalStore(library.profile);
  const translate = createCurrentLocaleTranslator("error");
  return {
    isToolAvailable: (name) => isPublicDocumentTool(name, identity.access === "write"),
    runTool: async (name, args, execute) => {
      const result = await trackServerFailures(async (lastFailure) => {
        // Inspect the one whole block this operation replaces, including its
        // descendants. Ordinary reads, searches and unrelated targets stay cheap.
        const replacement = name === "edit_text" && typeof args.fileId === "string" && isObject(args.edit)
          && args.edit.action === "replace_structure" && typeof args.edit.blockId === "string"
          ? { fileId: args.fileId, blockId: args.edit.blockId } : undefined;
        const callResult = await library.run(
          async () => READ_TOOLS.has(name) || LOCAL_OUTPUT_TOOLS.has(name) ? execute() : writeTool(name, args, execute),
          replacement,
        )
          .catch((error: unknown) => error instanceof StorageWriteError
            ? storageFailureResult(error)
            : withToolErrorHandling(async () => { throw error; }));
        return hasStorageFailureCode(callResult) ? callResult : withServerFailure(callResult, lastFailure());
      });
      if (!redact) return result; // In-memory calls are redacted when the CLI prints their output.
      const original = result.structuredContent && JSON.stringify(result.structuredContent);
      const redacted = result.structuredContent && stringifyAgentOutput(result.structuredContent, redact);
      return {
        ...result,
        ...(original !== redacted && redacted ? { structuredContent: JSON.parse(redacted) } : {}),
        content: result.content.map((item) => item.type === "text" ? {
          ...item, text: redacted && item.text === original ? redacted : redact(item.text),
        } : item),
      };
    },
  };

  async function writeTool(
    name: string,
    args: Record<string, unknown>,
    execute: (args?: Record<string, unknown>) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    const fileId = args.fileId;
    if (typeof fileId !== "string") throw new Error("共有教材の fileId を指定してください。");
    const catalog = await library.node(fileId);
    const base = await library.snapshot(fileId);
    if (identity.access !== "write" || !catalog.capabilities.editDocument || base.role === "viewer") {
      throw new Error("この共有教材には編集する権限がありません。");
    }

    function requireCurrentRevision() {
      if (args.expectedRevision !== base.revision) {
        throw new Error(`revisionが一致しません。現在: ${base.revision}, expectedRevision: ${args.expectedRevision}`);
      }
    }

    // Only for a new draft. A replay must first reconcile a prior write,
    // even when another client changed this block after it was approved.
    function normalizedTargetFailure() {
      return toolFailure({
        code: "SHARED_TARGET_NORMALIZED",
        message: "この版の対象ブロックは、CLI で読み込むと共有先の保存内容と異なるため、そのまま置き換えられません。",
        nextAction: "新しい sigma.cjs で読み直してください。続く場合は、未対応の項目や旧形式の単位を維持できるか確認し、同じ編集を繰り返さないでください。",
        retryable: false,
        details: { blockId: base.normalizedReplacementId, revision: base.revision },
      });
    }

    if (name === "organize_blocks" && isObject(args.edit) && args.edit.action === "unwrap_box") {
      return toolFailure({
        code: "SHARED_BOX_UNWRAP_UNSUPPORTED",
        message: "共有教材では枠だけを外す操作はまだできません。変更していません。",
        nextAction: "枠と中身をまとめて削除しないでください。ローカル教材では organize_blocks の unwrap_box を使えます。",
        retryable: false,
      });
    }
    if (args.writeMode === "dryRun") {
      requireCurrentRevision();
      if (base.normalizedReplacementId) return normalizedTargetFailure();
      return execute({ ...args, runId: undefined });
    }
    if (name === "organize_blocks" && isObject(args.edit) && args.edit.action === "delete" && !confirmDestructiveTools()) {
      throw new Error("本文の削除には利用者の許可と --yes が必要です。");
    }

    // Reuse the recorded proposal, intent and approval attempt for the same request.
    // An ambiguous outcome is reconciled and never resent automatically.
    const requestKey = createHash("sha256").update(stableValue({ name, args: { ...args, runId: undefined } })).digest("hex");
    const intentsDir = path.join(library.profile, "shared-edit-intents");
    const intentFile = path.join(intentsDir, `${requestKey}.json`);
    await guardSharedEditStorageWrite(PRE_SUBMIT_STORAGE, () => mkdir(intentsDir, { recursive: true, mode: 0o700 }));
    // The server budgets approvals per token and document. Use the same scope
    // for the cooldown and for serializing writes across CLI processes.
    const documentKey = createHash("sha256").update(fileId).digest("hex");
    const cooldownFile = path.join(intentsDir, `retry-${documentKey}`);
    const lock = await acquireFileLock(path.join(intentsDir, `write-${documentKey}.lock`), { op: "shared-agent-edit" });
    let operation: SharedEditOperationRecord | null = null;
    let operationId: string | undefined;
    try {
      const intent = await loadIntent(intentFile);
      let proposal = intent && await proposals.loadProposal(intent.proposalId);
      if (intent && (intent.epoch !== base.epoch || !proposal || proposal.fileId !== fileId ||
        (proposal.status !== "pending" && proposal.status !== "approved"))) {
        throw new Error("共有教材の状態が変わりました。最新の状態を読み直してから編集してください。");
      }
      let note = intent?.note;

      function assertOperationMatches(current: LocalMcpEditProposal, record: SharedEditOperationRecord) {
        if (record.fileId !== current.fileId || record.proposalId !== current.proposalId || record.requestKey !== requestKey) {
          throw new Error("共有教材の操作記録が現在の要求と一致しません。");
        }
      }

      async function loadOperation(current: LocalMcpEditProposal | null) {
        if (!current) return { operation: null as SharedEditOperationRecord | null, operationId: undefined as string | undefined };
        const approval = await readSharedProposal(library.profile, current.proposalId).catch(() => undefined);
        const operationId = approval?.operationId ?? current.appliedOperationId;
        if (!operationId) return { operation: null, operationId };
        let operation = await readSharedEditOperation(library.profile, operationId);
        if (operation) assertOperationMatches(current, operation);
        if (operation?.phase === "sending") {
          // We hold the per-document lock, so the process that wrote `sending` is gone.
          operation = await updateSharedEditOperation(library.profile, operation.operationId, {
            phase: "ambiguous",
            reconciliation: "unknown",
            errorCode: "PROCESS_INTERRUPTED",
          }, AFTER_SEND_UNKNOWN_STORAGE);
        }
        return { operation, operationId };
      }

      const recordedResult = (record: SharedEditOperationRecord, fallbackIds: string[]) => completed(
        record.fileId, record.noChange ? undefined : record.sentOperationId ?? record.operationId,
        record.changedIds ?? fallbackIds, note, record,
      );

      async function reconcileAmbiguous(operation: SharedEditOperationRecord): Promise<CallToolResult> {
        let snapshot: Awaited<ReturnType<typeof library.snapshot>>;
        try {
          const sessions = library.sessions(operation.fileId, base.epoch);
          snapshot = await trackServerFailures(async () => {
            await sessions.flush(operation.fileId, true);
            return library.snapshot(operation.fileId);
          });
        } catch {
          const unresolved = await updateSharedEditOperation(library.profile, operation.operationId, {
            phase: "ambiguous",
            reconciliation: "unknown",
            errorCode: "SNAPSHOT_UNAVAILABLE",
          }, AFTER_SEND_UNKNOWN_STORAGE);
          return editRecoveryFailure(unresolved);
        }
        const reconciled = await reconcileSharedEditOperation(library.profile, operation.operationId, {
          document: snapshot.document,
          revision: snapshot.revision,
          epoch: snapshot.epoch,
        }, AFTER_SEND_UNKNOWN_STORAGE);
        if (reconciled.reconciliation === "applied") {
          if (proposal?.status === "pending") {
            try {
              await proposals.resolveProposal(proposal.proposalId, "approved", translate("electron.proposal.desktopApproved"), {
                // Observing the requested document is not a receipt from the server.
                appliedDocument: snapshot.document,
              });
            } catch {
              // The shared document is already reconciled; leave any local proposal for the app to refresh.
            }
          }
          return recordedResult(reconciled.operation, proposal?.changedIds ?? []);
        }
        return editRecoveryFailure(reconciled.operation);
      }

      ({ operation, operationId } = await loadOperation(proposal));
      if (operation?.phase === "applied") return recordedResult(operation, proposal?.changedIds ?? []);
      if (proposal?.status === "approved") {
        // A resolved proposal with no applied id made no approval request (or only a
        // definitively refused one). Do not present that refused id as a receipt.
        const noChange = !proposal.appliedOperationId;
        if (operation) {
          await updateSharedEditOperation(library.profile, operation.operationId, {
            phase: "applied",
            reconciliation: "applied",
            errorCode: undefined,
            changedIds: noChange ? [] : proposal.changedIds,
            ...(noChange ? { noChange: true, sentOperationId: undefined } : {}),
          }, AFTER_SEND_APPLIED_STORAGE);
        }
        return completed(fileId, proposal.appliedOperationId, noChange ? [] : proposal.changedIds, note);
      }
      if (operation?.phase === "ambiguous") return reconcileAmbiguous(operation);

      const cooldownUntil = await readRetryAt(cooldownFile);
      if (cooldownUntil > Date.now() && cooldownUntil <= MAX_DATE_MS) return approvalLimitFailure(cooldownUntil);
      const approvalLimitAllowsRetry = (record: SharedEditOperationRecord | null) =>
        record?.phase === "unapplied"
        && record.errorCode === "AGENT_APPROVAL_LIMIT"
        && record.reconciliation !== "concurrent"
        && record.reconciliation !== "unknown"
        && Number.isFinite(cooldownUntil)
        && cooldownUntil <= Date.now();
      const prepareFailedAllowsRetry = (record: SharedEditOperationRecord | null) =>
        record?.phase === "unapplied"
        && record.errorCode === PREPARE_FAILED
        && record.reconciliation === "unapplied"
        && record.revision === base.revision
        && record.epoch === base.epoch
        && args.expectedRevision === base.revision;
      const operationAllowsRetry = (record: SharedEditOperationRecord | null) =>
        approvalLimitAllowsRetry(record) || prepareFailedAllowsRetry(record);
      if (operation?.phase === "unapplied" && !operationAllowsRetry(operation)) return editRecoveryFailure(operation);

      if (!proposal) {
        requireCurrentRevision();
        if (base.normalizedReplacementId) return normalizedTargetFailure();
        const runId = `external:${randomUUID()}`;
        const result = await execute({ ...args, runId });
        if (result.isError) return result;
        proposal = await proposals.findCurrentPendingProposal({ fileId, runId });
        if (!proposal) return result;

        note = readFormattingNote(result);
        await captureSharedProposal(library.profile, proposal, base.document, async () => true);
        const { proposalId } = proposal;
        await guardSharedEditStorageWrite(PRE_SUBMIT_STORAGE, () => durableWrite(
          intentFile, JSON.stringify({ proposalId, epoch: base.epoch, note } satisfies Intent),
        ));
        ({ operation, operationId } = await loadOperation(proposal));
        if (operation?.phase === "applied") return recordedResult(operation, proposal.changedIds ?? []);
        if (operation?.phase === "ambiguous") return reconcileAmbiguous(operation);
        if (operation?.phase === "unapplied" && !operationAllowsRetry(operation)) return editRecoveryFailure(operation);
      }

      let approval = await readSharedProposal(library.profile, proposal.proposalId).catch(() => undefined);
      if (!approval) {
        await captureSharedProposal(library.profile, proposal, base.document, async () => true);
        approval = await readSharedProposal(library.profile, proposal.proposalId).catch(() => undefined);
      }
      const approvalOperationId = approval?.operationId;
      operationId = operation?.operationId ?? approvalOperationId ?? operationId ?? proposal.appliedOperationId;
      if (!operationId) throw new Error("共有教材の承認操作を特定できませんでした。");
      const currentOperationId = operationId;

      async function handleStorageSendFailure(error: StorageWriteError): Promise<CallToolResult> {
        const remoteOutcome = error.details.remoteOutcome;
        if (remoteOutcome === "not-attempted" || remoteOutcome === "not-applied") {
          try {
            operation = await updateSharedEditOperation(library.profile, currentOperationId, {
              phase: "unapplied",
              reconciliation: "unapplied",
              errorCode: error.code,
            }, PRE_SUBMIT_STORAGE);
          } catch {
            // Preserve the definitive pre-submit failure even if the operation journal cannot be updated.
          }
          return storageFailureResult(error, {
            operationId: currentOperationId,
            operationPhase: "unapplied",
            reconciliation: "unapplied",
          });
        }
        if (remoteOutcome === "unknown") {
          try {
            operation = await updateSharedEditOperation(library.profile, currentOperationId, {
              phase: "ambiguous",
              reconciliation: "unknown",
              errorCode: error.code,
            }, AFTER_SEND_UNKNOWN_STORAGE);
          } catch {
            // Preserve the original typed failure even if recording the ambiguous state also fails.
          }
          return storageFailureResult(error, {
            operationId: currentOperationId,
            operationPhase: "ambiguous",
            reconciliation: "unknown",
          });
        }
        // The remote side already has the change. Never downgrade it to unapplied.
        return storageFailureResult(error, {
          operationId: currentOperationId,
          operationPhase: "applied",
          reconciliation: "applied",
        });
      }

      if (!operation) {
        operation = await readSharedEditOperation(library.profile, currentOperationId);
        if (operation) assertOperationMatches(proposal, operation);
      }
      if (operation?.phase === "sending") {
        operation = await updateSharedEditOperation(library.profile, operation.operationId, {
          phase: "ambiguous",
          reconciliation: "unknown",
          errorCode: "PROCESS_INTERRUPTED",
        }, AFTER_SEND_UNKNOWN_STORAGE);
      }
      if (operation?.phase === "applied") return recordedResult(operation, proposal.changedIds ?? []);
      if (operation?.phase === "ambiguous") return reconcileAmbiguous(operation);
      if (operation?.phase === "unapplied" && !operationAllowsRetry(operation)) return editRecoveryFailure(operation);

      const requestArgs = { ...args };
      delete requestArgs.runId;
      const fingerprints = sharedEditFingerprints(base.document, proposal);
      const now = new Date().toISOString();
      operation = await writeSharedEditOperation(library.profile, {
        version: 1,
        operationId: currentOperationId,
        requestKey,
        request: { name, args: requestArgs },
        fileId,
        documentKey,
        proposalId: proposal.proposalId,
        revision: base.revision,
        epoch: base.epoch,
        beforeFingerprint: fingerprints.beforeFingerprint,
        expectedFingerprint: fingerprints.expectedFingerprint,
        phase: "sending",
        createdAt: operation?.createdAt ?? now,
        updatedAt: now,
      }, PRE_SUBMIT_STORAGE);

      let limited: { retryAt: number; refused: Refused } | undefined;
      let sendStarted = false;
      let sendAccepted = false;
      let sendError: unknown;
      let sentOperationId: string | undefined;
      let conflicts: SharedEditOperationRecord["conflicts"];
      let mergedFingerprint: string | undefined;
      const sessions = library.sessions(fileId, base.epoch, () => {
        sendStarted = true;
      });
      const apply = createSharedProposalApprover({
        ...sessions,
        approve: async (...params) => {
          sendStarted = false;
          try {
            const nextOperationId = (params[1] as unknown as { operationId?: unknown } | undefined)?.operationId;
            if (typeof nextOperationId === "string" && nextOperationId.length > 0) {
              sentOperationId = nextOperationId;
              if (operation?.sentOperationId !== nextOperationId || mergedFingerprint !== undefined) {
                operation = await updateSharedEditOperation(library.profile, currentOperationId, {
                  sentOperationId: nextOperationId,
                  // Reconcile a lost response against what we actually sent, including
                  // peer edits, not the unmerged projection of the initial proposal.
                  ...(mergedFingerprint !== undefined ? { expectedFingerprint: mergedFingerprint } : {}),
                }, PRE_SUBMIT_STORAGE);
              }
            }
            const accepted = await sessions.approve(...params);
            sendStarted = true;
            sendAccepted = true;
            return accepted;
          } catch (error) {
            sendError = error;
            if (error instanceof CollaborationHttpError && error.message === "AGENT_APPROVAL_LIMIT") {
              const now = Date.now();
              const nextMinute = (Math.floor(now / UTC_MINUTE_MS) + 1) * UTC_MINUTE_MS;
              const request = failedRequest(error);
              const retryAt = Math.min(MAX_DATE_MS, Math.max(nextMinute, now + error.retryAfterMs));
              limited = {
                retryAt,
                refused: { status: error.status, ...(request ? { request } : {}) },
              };
              try {
                await guardSharedEditStorageWrite(AFTER_SEND_NOT_APPLIED_STORAGE, () => durableWrite(cooldownFile, String(retryAt)));
              } catch {
                // The server's refusal and operation journal are authoritative; keep the approval limit even if the local cooldown cannot be written.
              }
            }
            throw error;
          }
        },
      }, proposals, {
        localSigmaDocStore: library.store,
        broadcastLocalStoreChange: () => {},
        translate,
        inspectFreshMerge: (current, merged) => {
          conflicts = fieldConflicts(merged.document, merged.report);
          if (conflicts.length) return "review";
          if (sendError || !isProposalMergeQuiet(merged.report)) {
            if (areSigmaDocumentsEquivalent(current, merged.document)) return "unchanged";
            mergedFingerprint = sigmaDocumentContentFingerprint(merged.document);
          }
          return "approve";
        },
      });
      let outcome: Awaited<ReturnType<typeof apply>> | undefined;
      try {
        outcome = await apply([proposal]);
      } catch (error) {
        sendError = error;
        if (error instanceof StorageWriteError) return handleStorageSendFailure(error);
        if (sendStarted && (sendAccepted || !isServerRejection(error))) {
          try {
            const ambiguous = await updateSharedEditOperation(library.profile, currentOperationId, {
              phase: "ambiguous",
              reconciliation: undefined,
              errorCode: "AMBIGUOUS_RESULT",
            }, AFTER_SEND_UNKNOWN_STORAGE);
            return reconcileAmbiguous(ambiguous);
          } catch (journalError) {
            if (journalError instanceof StorageWriteError) {
              return storageFailureResult(journalError, {
                operationId: currentOperationId,
                operationPhase: "ambiguous",
                reconciliation: "unknown",
              });
            }
            throw journalError;
          }
        }
        try {
          await updateSharedEditOperation(library.profile, currentOperationId, {
            phase: "unapplied",
            reconciliation: "unapplied",
            errorCode: sendStarted ? "SERVER_REJECTED" : PREPARE_FAILED,
          }, sendStarted ? AFTER_SEND_NOT_APPLIED_STORAGE : PRE_SUBMIT_STORAGE);
        } catch (journalError) {
          if (journalError instanceof StorageWriteError) {
            return storageFailureResult(journalError, {
              operationId: currentOperationId,
              operationPhase: "unapplied",
              reconciliation: "unapplied",
            });
          }
          throw journalError;
        }
        throw error;
      }
      if (outcome && !outcome.ok && outcome.code === "merge-review" && conflicts) {
        const stopped = await updateSharedEditOperation(library.profile, currentOperationId, {
          phase: "unapplied", reconciliation: "concurrent", errorCode: EDIT_FIELD_CONFLICT, conflicts,
          observedRevision: (await library.snapshot(fileId)).revision,
        }, sendStarted ? AFTER_SEND_NOT_APPLIED_STORAGE : PRE_SUBMIT_STORAGE);
        return editRecoveryFailure(stopped);
      }
      if (outcome?.ok) {
        const acceptedOperationId = sendAccepted ? sentOperationId ?? outcome.proposal.appliedOperationId ?? currentOperationId : undefined;
        const changedIds = sendAccepted ? outcome.proposal.changedIds : [];
        const after = await library.snapshot(fileId).catch(() => undefined);
        try {
          await updateSharedEditOperation(library.profile, currentOperationId, {
            phase: "applied",
            reconciliation: "applied",
            errorCode: undefined,
            sentOperationId: acceptedOperationId,
            ...(after ? { appliedRevision: after.revision } : {}),
            changedIds,
            ...(!sendAccepted ? { noChange: true } : {}),
          }, AFTER_SEND_APPLIED_STORAGE);
        } catch (error) {
          if (error instanceof StorageWriteError) {
            return storageFailureResult(error, {
              operationId: currentOperationId,
              operationPhase: "applied",
              reconciliation: "applied",
            });
          }
          throw error;
        }
        return completed(fileId, acceptedOperationId, changedIds, note);
      }
      if (sendError instanceof StorageWriteError) return handleStorageSendFailure(sendError);
      if (limited) {
        try {
          await updateSharedEditOperation(library.profile, currentOperationId, {
            phase: "unapplied",
            reconciliation: "unapplied",
            errorCode: "AGENT_APPROVAL_LIMIT",
          }, AFTER_SEND_NOT_APPLIED_STORAGE);
        } catch (error) {
          if (error instanceof StorageWriteError) {
            return storageFailureResult(error, {
              operationId: currentOperationId,
              operationPhase: "unapplied",
              reconciliation: "unapplied",
            });
          }
          throw error;
        }
        return approvalLimitFailure(limited.retryAt, limited.refused);
      }
      if (!sendStarted && sendError) {
        try {
          await updateSharedEditOperation(library.profile, currentOperationId, {
            phase: "unapplied",
            reconciliation: "unapplied",
            errorCode: PREPARE_FAILED,
          }, PRE_SUBMIT_STORAGE);
        } catch (error) {
          if (error instanceof StorageWriteError) {
            return storageFailureResult(error, {
              operationId: currentOperationId,
              operationPhase: "unapplied",
              reconciliation: "unapplied",
            });
          }
          throw error;
        }
        throw sendError;
      }
      if (sendStarted && (sendAccepted || !sendError || !isServerRejection(sendError))) {
        try {
          const ambiguous = await updateSharedEditOperation(library.profile, currentOperationId, {
            phase: "ambiguous",
            reconciliation: undefined,
            errorCode: sendAccepted ? "POST_ACCEPT_UNCERTAIN" : "AMBIGUOUS_RESULT",
          }, AFTER_SEND_UNKNOWN_STORAGE);
          return reconcileAmbiguous(ambiguous);
        } catch (error) {
          if (error instanceof StorageWriteError) {
            return storageFailureResult(error, {
              operationId: currentOperationId,
              operationPhase: "ambiguous",
              reconciliation: "unknown",
            });
          }
          throw error;
        }
      }
      try {
        await updateSharedEditOperation(library.profile, currentOperationId, {
          phase: "unapplied",
          reconciliation: "unapplied",
          errorCode: outcome?.code ?? "REFUSED",
        }, sendStarted ? AFTER_SEND_NOT_APPLIED_STORAGE : PRE_SUBMIT_STORAGE);
      } catch (error) {
        if (error instanceof StorageWriteError) {
          return storageFailureResult(error, {
            operationId: currentOperationId,
            operationPhase: "unapplied",
            reconciliation: "unapplied",
          });
        }
        throw error;
      }
      throw new Error(outcome?.code === "conflict"
        ? "共有教材が編集中に変わったため競合しました。最新の状態を読み直してください。"
        : `${outcome?.error ?? "共有教材に変更を反映できませんでした。"} 状態を確認するには同じ引数で再実行してください。`);
    } catch (error) {
      if (error instanceof StorageWriteError) {
        return storageFailureResult(error, operationId ? {
          operationId,
          ...(operation ? { operationPhase: operation.phase, reconciliation: operation.reconciliation } : {}),
        } : undefined);
      }
      throw error;
    } finally {
      await lock.release();
    }
  }

  async function completed(
    fileId: string, operationId: string | undefined, changedIds: string[], note: string | undefined,
    record?: SharedEditOperationRecord,
  ) {
    const { revision, epoch } = await library.snapshot(fileId);
    const matched = record?.receiptVerified === false;
    const message = matched ? MATCHED_WITHOUT_RECEIPT : "共有教材に変更を反映しました。";
    return withToolErrorHandling(async () => ({
      ok: true,
      message: operationId ? [message, note].filter(Boolean).join(" ") : "共有教材に未反映の差分はありません。",
      operationId: operationId ?? null,
      ...(matched ? {
        receiptVerified: false, attemptedOperationId: operationId, statusOperationId: record.operationId,
        observedRevision: record.appliedRevision,
      } : {}),
      changedIds: matched ? [] : changedIds,
      fileId,
      epoch,
      revision,
    }));
  }
}

/**
 * `export_pdf` for shared materials: the latest snapshot, its images from the sharing server, and
 * the app's own print route in this machine's Chromium (`pdf-export.ts`).
 */
export function sharedPdfExport(library: SharedLibrary, locale: AppLocale, actorId: string, noClobber = false) {
  return async ({ fileId, outputPath, outputProfile = "teacher", confirmRevision }: {
    fileId: string; outputPath: string; outputProfile?: PrintOutputProfile; confirmRevision?: string;
  }): Promise<CallToolResult> => {
    try {
      let review!: Awaited<ReturnType<typeof checkSharedPdfRevision>>;
      const result = await exportPdf({
        output: outputPath,
        noClobber,
        locale,
        profile: outputProfile,
        load: async () => {
          const snapshot = await library.snapshot(fileId);
          review = await checkSharedPdfRevision(library, actorId, fileId, snapshot, confirmRevision);
          return {
            document: snapshot.document, readImage: (source) => library.readImageSource(fileId, source),
            beforeCommit: review.beforeCommit,
          };
        },
      });
      return withToolErrorHandling(async () => ({
        ok: true,
        message: `PDF を書き出しました（${result.pageCount}ページ）。`,
        fileId, revision: review.revision, outputProfile, ...result, ...await review.remember(),
      }));
    } catch (error) {
      // The sharing server's refusals keep their own code (`withServerFailure` in runTool).
      if (error instanceof AgentCliError) return toolFailure(describeFailure(error));
      throw error;
    }
  };
}

/** What a write says of formatting that went with the text it took away. */
export function readFormattingNote({ structuredContent }: CallToolResult): string | undefined {
  const data = isObject(structuredContent) && isObject(structuredContent.data) ? structuredContent.data : undefined;
  return typeof data?.formattingNote === "string" ? data.formattingNote : undefined;
}

/** The server's refusal of this call (not given when an earlier refusal still holds). */
type Refused = { status: number; request?: ServerRequest };

function editRecoveryFailure(operation: SharedEditOperationRecord): CallToolResult {
  const reconciliation = operation.reconciliation ?? "unknown";
  const details = {
    operationId: operation.operationId,
    ...(operation.sentOperationId ? { sentOperationId: operation.sentOperationId } : {}),
    phase: operation.phase,
    reconciliation,
    revision: operation.revision,
    epoch: operation.epoch,
    ...(operation.errorCode ? { errorCode: operation.errorCode } : {}),
  };
  if (operation.errorCode === EDIT_FIELD_CONFLICT) {
    const fields = [...new Set(operation.conflicts?.map(({ field }) => field))].join(", ");
    return toolFailure({
      code: EDIT_FIELD_CONFLICT,
      message: `同じ項目（${fields}）に別の値が設定されました。今回の編集はどの項目にも反映していません。`,
      retryable: false,
      nextAction: FIELD_CONFLICT_NEXT_ACTION,
      details: { ...details, fileId: operation.fileId, observedRevision: operation.observedRevision, conflicts: operation.conflicts },
    });
  }
  if (reconciliation === "unapplied") {
    return toolFailure({
      code: "EDIT_NOT_APPLIED",
      message: "この編集はまだ共有教材に反映されていません。",
      retryable: false,
      nextAction: "未反映であることを確認したうえで、操作IDを指定して明示的に再開してください。",
      details,
    });
  }
  if (reconciliation === "concurrent") {
    return toolFailure({
      code: "EDIT_CONFLICT",
      message: "共有教材が別の変更で変わったため、この編集の反映有無を確定できません。",
      retryable: false,
      nextAction: "最新の教材を読み直し、操作IDの状態を確認してください。",
      details,
    });
  }
  return toolFailure({
    code: "EDIT_OUTCOME_UNKNOWN",
    message: "この編集の反映有無を確定できません。自動では再送しません。",
    retryable: false,
    nextAction: "最新の教材と操作IDの状態を確認してください。",
    details,
  });
}

function approvalLimitFailure(retryAt: number, refused?: Refused): CallToolResult {
  const timestamp = new Date(retryAt).toISOString();
  return toolFailure({
    code: "AGENT_APPROVAL_LIMIT",
    message: `この教材へのエージェント編集が上限に達しました。再試行できる時刻は ${timestamp} です。`,
    retryable: true,
    nextAction: "error.details.retryAt まで待ってから、必要な場合に同じ引数で再試行してください。",
    details: { retryAt: timestamp, ...refused },
  });
}
