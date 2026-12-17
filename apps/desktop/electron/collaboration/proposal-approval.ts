import { createHash } from "node:crypto";
import path from "node:path";
import { promises as fs } from "node:fs";
import { durableWrite } from "./journal";
import { logLedgerEvent } from "../ledger-log";
import { normalizeOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { rewriteAiOverlayShapeReplacementDrafts } from "@/lib/ai/overlay-shape-replacement";
import type { AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import {
  collectNonMergeableTargets,
  createEmptyProposalMergeReport,
  usableProposalMergeBasis,
  type ProposalMergeReport,
} from "@/lib/ai/proposal-merge-basis";
import { computeDocumentBlockHashes } from "@/lib/sigma-doc-block-hash";
import type { CollaborationSessions } from "./sessions";
import { readSharedProposal } from "./proposal-context";
import { CollaborationHttpError, isServerRejection } from "./transport";
import { readRefusalCode, readRefusalReason } from "@/features/collaboration/model/refusal-reason";
import type { LocalMcpEditProposalStore } from "../local-sigma-doc-proposal-store";
import type {
  ProposalApprovalPorts,
  ApproveProposalResult,
} from "../proposal-approval";
import type { LocalMcpEditProposal } from "../proposals/contracts";
import { collectConflictSensitiveBlockIds, collectRequiredInsertAnchorBlockIds } from "../proposals/freshness";
import { mergeProposalDraftsIntoDocument, type MergeProposalDraftsResult } from "../proposals/replay";
import {
  assertReadPreconditions,
  PAGE_LAYOUT_TARGET,
  type ReadPrecondition,
  type SharedApproval,
} from "../../src/features/collaboration/model/approval";
import { REPEATED_ID, separateWrittenReferences } from "../../src/features/collaboration/model/repeated-references";
import { stableValue, type ObjectValue } from "../../src/features/collaboration/model/value";

/** What the approval uses of the shared session. */
export type SharedProposalSessions = Pick<
  CollaborationSessions,
  "directory" | "has" | "flush" | "project" | "approve"
>;

/** A direct writer may ask for a decision rather than silently accept an adjusted proposal.
 * Called after validation, before journaling a *new* approval, never on a recorded request. */
type InspectFreshMerge = (
  current: SigmaDocument, merged: Pick<MergeProposalDraftsResult, "report" | "document">,
) => "approve" | "review" | "unchanged";

/**
 * Approves proposals of a shared document. A proposal that carries a merge basis is merged with the
 * edits made since it was written (by anyone: the shared document has no locks) exactly as the local
 * approval and the preview merge it (`mergeProposalDraftsIntoDocument`), and the server is sent the
 * rewritten drafts with preconditions rebuilt for them (`prepareMergedApproval`). The approval record
 * (`collaboration-v1/proposals/*.json`) is not changed; a legacy record without a basis sends it as
 * recorded.
 *
 * The server checks what the merge overwrote against the document the merge was computed on. When
 * someone edits it between this window's sync and the server's check, the server refuses the
 * approval (`PROPOSAL_CONFLICT`); that is a race, not a conflict of the proposal, so the approval
 * syncs again and merges again (up to `MAX_MERGED_APPROVAL_ATTEMPTS` times) before reporting it.
 */
export function createSharedProposalApprover(
  sessions: SharedProposalSessions,
  proposalStore: LocalMcpEditProposalStore,
  ports: Pick<
    ProposalApprovalPorts,
    "localSigmaDocStore" | "broadcastLocalStoreChange" | "translate"
  > & { inspectFreshMerge?: InspectFreshMerge },
): NonNullable<ProposalApprovalPorts["sharedProposalApprover"]> {
  return async (proposals) => {
    const fileId = proposals[0]?.fileId;
    if (!fileId || !sessions.has(fileId)) return undefined;
    return proposalStore.runExclusive(
      fileId,
      async (): Promise<ApproveProposalResult> => {
        try {
          const records: LocalMcpEditProposal[] = [];
          for (const proposal of proposals) {
            const fresh = await proposalStore.loadProposal(proposal.proposalId);
            if (
              fresh?.status !== "pending" ||
              fresh.updatedAt !== proposal.updatedAt
            )
              throw new Error("PROPOSAL_CHANGED");
            records.push(fresh);
          }
          const envelopes = await Promise.all(
            records.map((proposal) => readSharedProposalOrRebuild(path.dirname(sessions.directory), proposal)),
          );
          // Persist the exact attempted request before sending it, so a lost response is retried
          // unchanged (the server answers the same operation id with its receipt). Merging again
          // after a lost response is also safe: insertions already applied are not inserted twice
          // (`collectAlreadyAppliedInsertions`), but the retry would get a new operation id.
          const attemptFile = path.join(sessions.directory, "approval-attempts", `${sha256(stableValue({
            fileId,
            records: records.map(({ proposalId, updatedAt }) => ({ proposalId, updatedAt })),
            operationIds: envelopes.map(({ operationId }) => operationId),
          }))}.json`);
          let before!: SigmaDocument;
          let prepared!: PreparedApproval;
          let accepted: { seq: number } | undefined;
          let document!: SigmaDocument;
          for (let attempt = 1; ; attempt += 1) {
            // This window's projection only catches up with the other participants on an online
            // flush; the merge and the rebuilt preconditions must read what the server holds now.
            await throughServer("sync", () => sessions.flush(fileId, true));
            before = sessions.project(fileId)!;
            try {
              const recordedAttempt = JSON.parse(await fs.readFile(attemptFile, "utf8")) as { before: SigmaDocument; prepared: PreparedApproval };
              before = recordedAttempt.before;
              prepared = recordedAttempt.prepared;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
              const fresh = records.some(hasMergeBasis)
                ? await prepareMergedApproval(before, records, envelopes, ports.inspectFreshMerge)
                : prepareRecordedApproval(records, envelopes);
              if (fresh === "review") {
                return { ok: false, code: "merge-review", error: ports.translate("electron.proposal.autoApplyNeedsReview") };
              }
              prepared = fresh;
              if (prepared.approval) {
                await fs.mkdir(path.dirname(attemptFile), { recursive: true, mode: 0o700 });
                await durableWrite(attemptFile, JSON.stringify({ before, prepared }));
              }
            }
            document = before;
            if (!prepared.approval) break;
            const approval = prepared.approval;
            try {
              accepted = await throughServer("approve", async () => {
                try {
                  return await sessions.approve(fileId, approval, records.map((proposal) => proposal.proposalId));
                } catch (error) {
                  // A definitive rejection did not apply the request. The next approval may
                  // merge against newer edits; ambiguous transport failures keep the intent.
                  if (isServerRejection(error)) await fs.rm(attemptFile, { force: true });
                  throw error;
                }
              });
            } catch (error) {
              // Someone edited what the merge overwrote between the sync and the server's check: sync
              // and merge again. A legacy record is sent as recorded, so it cannot follow (MISS R2).
              if (
                attempt < MAX_MERGED_APPROVAL_ATTEMPTS
                && records.some(hasMergeBasis)
                && error instanceof ServerStepError
                && isNewerEditRefusal(error.reason)
              ) continue;
              throw error;
            }
            document = sessions.project(fileId)!;
            break;
          }
          // The merged proposals first, so a group is resolved with its replayed member's report.
          let resolved = proposals[0];
          for (const proposalId of new Set([
            ...prepared.resolutionOrder,
            ...records.map((proposal) => proposal.proposalId),
          ])) {
            const fresh = await proposalStore.loadProposal(proposalId);
            if (fresh?.status === "pending")
              resolved = await proposalStore.resolveProposal(
                proposalId,
                "approved",
                ports.translate("electron.proposal.desktopApproved"),
                {
                  ...(accepted && prepared.approval
                    ? {
                        appliedRevision: accepted.seq,
                        appliedOperationId: prepared.approval.operationId,
                      }
                    : {}),
                  revertDocument: before,
                  appliedDocument: document,
                  ...(prepared.reports[proposalId]
                    ? { mergeReport: prepared.reports[proposalId] }
                    : {}),
                },
              );
          }
          await fs.rm(attemptFile, { force: true });
          for (const proposal of records)
            if (!hasMergeBasis(proposal))
              proposalStore.recordMergeFallback("shared-approval", {
                proposalId: proposal.proposalId,
                legacyNoBase: 1,
              });
          const file = (await ports.localSigmaDocStore.listFiles()).find(
            (item) => item.fileId === fileId,
          )!;
          ports.broadcastLocalStoreChange({
            type: "mcpProposal",
            change: "changed",
            timestamp: Date.now(),
          });
          return {
            ok: true,
            proposal: resolved,
            file: { ...file, revision: 1 },
            document,
            mergeReport: prepared.report,
          };
        } catch (error) {
          logApprovalFailure(path.dirname(sessions.directory), fileId, proposals.length, error);
          return sharedApprovalFailure(error, ports.translate);
        }
      },
    );
  };
}

/** How many times an approval syncs and merges again when the server saw a newer edit (a race). */
const MAX_MERGED_APPROVAL_ATTEMPTS = 3;

/**
 * A proposal's recorded approval, or one rebuilt from the proposal when it has none (a proposal written
 * before its document was shared): the touched targets keep their base hashes, as a recorded one has.
 * Not having the record is no conflict of the proposal (it used to be reported as one forever).
 */
async function readSharedProposalOrRebuild(userData: string, proposal: LocalMcpEditProposal): Promise<SharedApproval> {
  try {
    return await readSharedProposal(userData, proposal.proposalId);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      operationId: uuidFromHash(sha256(`${proposal.proposalId}\0${proposal.updatedAt}`)),
      draft: proposal.draft,
      preconditions: (proposal.touchedBlocks ?? []).flatMap((item) => (item.baseHash ? [{ id: item.id, hash: item.baseHash }] : [])),
    };
  }
}

/** Whether the server refused the approval for an edit it got after the merge read the document. */
const isNewerEditRefusal = (error: unknown): boolean =>
  isServerRejection(error)
  && (String(error).includes("PROPOSAL_CONFLICT")
    // The edit brought an id the proposal writes as well, such as a reference to the same material.
    || (error instanceof CollaborationHttpError && readRefusalReason(error.details.reason) === REPEATED_ID));

/** What the approval was doing when the server answered: the sync before it, or the approval request. */
type ServerStep = "sync" | "approve";

/** A failure while this window talked to the sync server (the pre-approval sync or the approval itself). */
class ServerStepError extends Error {
  constructor(readonly reason: unknown, readonly step: ServerStep) {
    super(String(reason));
  }
}

function throughServer<T>(step: ServerStep, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    // The approval request syncs first too (`CollaborationSessions.approve`): a refused sync there is
    // the document's unsent edits being refused, not the approval.
    const syncRequest = error instanceof CollaborationHttpError && ["sync", "updates"].includes(error.details.action ?? "");
    throw new ServerStepError(error, syncRequest ? "sync" : step);
  });
}

/**
 * The server's own words for a refusal: its code and, from a server that sends one, which check refused
 * the request. Most refusals are `INVALID_REQUEST`, and the server keeps few of its logs, so this is what
 * the people looking into a report have. A code that already names the check (`MISSING_PRECONDITION`)
 * comes without a reason.
 */
function serverReply(error: CollaborationHttpError, translate: ProposalApprovalPorts["translate"]): string {
  // Read again here: the refusal can come from somewhere other than the response (one kept on disk).
  const code = readRefusalCode(error.message, error.status);
  const reason = readRefusalReason(error.details.reason);
  return reason
    ? translate("electron.proposal.serverReplyWithReason", { code, reason })
    : code;
}

/**
 * A refusal's code as this app knows it (else `HTTP_<status>`); another error's code-shaped message only,
 * since an error's text can quote the material.
 */
const errorCode = (error: unknown): string => {
  if (error instanceof CollaborationHttpError) return readRefusalCode(error.message, error.status);
  const message = error instanceof Error ? error.message : String(error);
  return /^[A-Z][A-Z0-9_]{0,99}$/.test(message) ? message : error instanceof Error ? error.name : typeof error;
};

/**
 * One line in `data/logs/ledger.log` per failed approval of a shared document: what was refused and why,
 * as codes and identifiers only (never the material).
 */
function logApprovalFailure(userData: string, fileId: string, proposals: number, error: unknown): void {
  const cause = error instanceof ServerStepError ? error.reason : error;
  logLedgerEvent(path.join(userData, "data"), "shared-proposal-approval-failed", {
    fileId,
    proposals,
    step: error instanceof ServerStepError ? error.step : "local",
    code: errorCode(cause),
    ...(cause instanceof CollaborationHttpError
      ? {
          status: cause.status,
          ...(cause.details.action ? { action: cause.details.action } : {}),
          // Every refusal keeps a reason: the code is the reason when the server sends none.
          reason: readRefusalReason(cause.details.reason) ?? readRefusalCode(cause.message, cause.status),
          // The unsent edit the server refused (newer servers name it).
          ...(cause.details.operationId ? { refusedOperationId: cause.details.operationId } : {}),
        }
      : {}),
  });
}

/**
 * Only an edit the merge cannot keep is a conflict. Before approving, the shared document is synced:
 * when that fails, nothing about the proposal's targets is known, and calling it a conflict ("the target
 * was changed or deleted") sent people looking for an edit that never happened while the real cause —
 * a server refusing the document's unsent edits, or no connection — went unnoticed (MISS.md R21). An
 * unexpected local failure is not a conflict either (issue #249): it is reported as a failure to apply.
 */
function sharedApprovalFailure(
  error: unknown,
  translate: ProposalApprovalPorts["translate"],
): ApproveProposalResult {
  if (String(error).includes("PROPOSAL_CONFLICT"))
    return { ok: false, code: "conflict", error: translate("electron.proposal.changedBeforeApproval") };
  if (error instanceof ServerStepError)
    return {
      ok: false,
      // Refused in the sync, the document's earlier edits are stuck: the sharing details say why and
      // offer the way out (keeping them as a copy), so the message points there.
      error: !isServerRejection(error.reason)
        ? translate("electron.proposal.sharedSyncUnavailable")
        : error.step === "sync"
          ? translate("electron.proposal.sharedServerRejectedDuringSync", { reply: serverReply(error.reason, translate) })
          : translate("electron.proposal.sharedServerRejectedDuringApproval", {
            message: translate("electron.proposal.sharedServerRejected"),
            reply: serverReply(error.reason, translate),
          }),
    };
  return { ok: false, error: translate("electron.proposal.applyFailed") };
}

interface PreparedApproval {
  /** What to send, or null when the edits since the proposals made every operation unnecessary. */
  approval: SharedApproval | null;
  report: ProposalMergeReport;
  reports: Record<string, ProposalMergeReport>;
  /** The proposals the drafts were taken from, in replay order (resolved first). */
  resolutionOrder: string[];
}

function hasMergeBasis(proposal: LocalMcpEditProposal): boolean {
  return !proposal.invalidReason && usableProposalMergeBasis(proposal.mergeBasis) !== undefined;
}

/** Records without a merge basis: their recorded approvals, sent as they always were. */
function prepareRecordedApproval(
  records: LocalMcpEditProposal[],
  envelopes: SharedApproval[],
): PreparedApproval {
  const recorded = recordedApproval(envelopes);
  if (!recorded.consistent) throw new Error("PROPOSAL_CONFLICT");
  const legacy = { ...createEmptyProposalMergeReport(), legacyNoBase: 1 };
  return {
    approval: recorded.approval,
    report: { ...createEmptyProposalMergeReport(), legacyNoBase: records.length },
    reports: Object.fromEntries(records.map((proposal) => [proposal.proposalId, legacy])),
    resolutionOrder: [],
  };
}

/**
 * Merges the proposals into `current` (the shared document as the server holds it) in the batch
 * approval's order, without ever replaying a unit on the AI's side ("throw": the other participants
 * get no notice of an edit dropped for them), and rebuilds what the server checks:
 * - the merged units and anchors (`mergeBasis` entities and anchors) and what the rewritten drafts
 *   overwrite or anchor to (the targets the server requires a precondition on) are checked against
 *   their hashes in `current`, the document the merge was computed on (a newer edit of one makes the
 *   server refuse the approval, and the caller merges again);
 * - the targets the merge cannot keep an edit of (`collectNonMergeableTargets`, the rule the local
 *   approval and the editor's locks read) and the page settings of a page-layout change keep their
 *   recorded hashes from the proposal's base, and one in `current` without a recorded hash (a member
 *   or an anchored shape added since) is a conflict;
 * - nothing else: what the AI only read (reference material, the request's selection, a record taken
 *   before issue #249) and moved blocks are no reason to refuse the proposal (MISS R24).
 * The same checks run on `current` before anything is sent, so an edit the merge cannot keep stops the
 * approval (PROPOSAL_CONFLICT) here as it would on the server.
 */
async function prepareMergedApproval(
  current: SigmaDocument,
  records: LocalMcpEditProposal[],
  envelopes: SharedApproval[],
  inspectFreshMerge?: InspectFreshMerge,
): Promise<PreparedApproval | "review"> {
  const ordered = [...records]
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((proposal) => (proposal.invalidReason ? { ...proposal, mergeBasis: undefined } : proposal));
  const merged = mergeProposalDraftsIntoDocument(current, ordered, { onMergeFailure: "throw" });
  if (merged.failed.length > 0) throw new Error("PROPOSAL_CONFLICT");
  const drafts = withSeparateReferences(current, envelopes, merged.drafts
    .map(({ draft }) => draft)
    .filter((draft) => draft.operations.length > 0 || (draft.mutationOperations?.length ?? 0) > 0));
  const preconditions = rebuildPreconditions(current, ordered, envelopes, drafts);
  await assertReadPreconditions(current as unknown as ObjectValue, preconditions);
  const decision = inspectFreshMerge?.(current, merged);
  if (decision === "review") return decision;
  const recorded = recordedApproval(envelopes);
  const unchanged = recorded.consistent
    && stableValue(drafts) === stableValue(recorded.approval.drafts)
    && stableValue(sortById(preconditions)) === stableValue(sortById(recorded.approval.preconditions));
  return {
    // A new merge gets a deterministic identity. The caller durably retains this
    // request for an ambiguous failure, so retries do not merge onto their own result.
    approval: drafts.length === 0 || decision === "unchanged"
      ? null
      : unchanged
        ? recorded.approval
        : {
            operationId: mergedOperationId(envelopes, drafts, preconditions),
            preconditions,
            drafts,
          },
    report: merged.report,
    reports: merged.reports,
    resolutionOrder: merged.drafts.map(({ proposalId }) => proposalId),
  };
}

/**
 * A proposal can link the same material twice, or format a part of a reference. The server refuses a document that
 * repeats a reference's id, so the repeated ones are sent with a mark. The marks come out the same for the same merge.
 */
function withSeparateReferences(current: SigmaDocument, envelopes: SharedApproval[], merged: AiEditSessionDraft[]): AiEditSessionDraft[] {
  const drafts = structuredClone(merged);
  const seed = envelopes.map(({ operationId }) => operationId).join("\0");
  let count = 0;
  separateWrittenReferences(
    current as unknown as ObjectValue,
    drafts.flatMap(({ operations }) => operations) as unknown as ObjectValue[],
    () => sha256(`${seed}\0${count += 1}`).slice(0, 8),
  );
  return drafts;
}

function rebuildPreconditions(
  current: SigmaDocument,
  proposals: LocalMcpEditProposal[],
  envelopes: SharedApproval[],
  drafts: AiEditSessionDraft[],
): ReadPrecondition[] {
  const hashes = computeDocumentBlockHashes(current);
  const shapes = normalizeOverlaySnapshot(current.pageLayout?.overlay?.overlaySnapshot).shapes;
  const replacements = rewriteAiOverlayShapeReplacementDrafts(current, proposals).pairs;
  const nonMergeable = collectNonMergeableTargets(proposals, replacements, shapes);
  const keptIds = new Set([...nonMergeable.blockIds, ...nonMergeable.shapeIds]);
  // Checked as merged: the units and anchors the merge read in `current`, and what the rewritten
  // drafts overwrite or anchor to (the server requires a precondition on each, by the same rule):
  // the targets nested in a merged unit, an insertion's re-anchored target.
  const mergedIds = new Set([
    ...proposals.flatMap((proposal) => {
      const basis = usableProposalMergeBasis(proposal.mergeBasis);
      return basis ? [...Object.keys(basis.entities), ...Object.keys(basis.anchors ?? {})] : [];
    }),
    ...drafts.flatMap((draft) => [
      ...collectConflictSensitiveBlockIds(draft),
      ...collectRequiredInsertAnchorBlockIds(draft),
    ]),
  ].filter((id) => !keptIds.has(id)));
  const recorded = envelopes.flatMap((envelope) => envelope.preconditions);
  const conditions = new Map<string, ReadPrecondition>();
  for (const condition of recorded) {
    // Only what the approval overwrites without merging keeps its recorded hash (see above).
    if (mergedIds.has(condition.id) || !(keptIds.has(condition.id) || condition.id === PAGE_LAYOUT_TARGET)) continue;
    if ((conditions.get(condition.id)?.hash ?? condition.hash) !== condition.hash)
      throw new Error("PROPOSAL_CONFLICT");
    conditions.set(condition.id, condition);
  }
  for (const id of keptIds)
    if (hashes[id] !== undefined && !conditions.has(id))
      throw new Error("PROPOSAL_CONFLICT");
  // A merged unit or anchor gone from `current` was deleted on both sides or re-anchored by the merge:
  // the rewritten drafts no longer read it.
  for (const id of mergedIds)
    if (hashes[id] !== undefined) conditions.set(id, { id, hash: hashes[id] });
  return [...conditions.values()];
}

/** The group's recorded approvals as one, as they were always sent. */
function recordedApproval(envelopes: SharedApproval[]): {
  approval: SharedApproval;
  /** False when the envelopes record different hashes for one target (a conflict when sent as is). */
  consistent: boolean;
} {
  let consistent = true;
  const conditions = new Map<string, ReadPrecondition>();
  for (const condition of envelopes.flatMap((envelope) => envelope.preconditions)) {
    if ((conditions.get(condition.id)?.hash ?? condition.hash) !== condition.hash) consistent = false;
    conditions.set(condition.id, condition);
  }
  return {
    approval: {
      // The same group of approval envelopes always has the same durable operation id.
      operationId: envelopes.length === 1
        ? envelopes[0].operationId
        : uuidFromHash(sha256(envelopes.map((envelope) => envelope.operationId).join("\0"))),
      preconditions: [...conditions.values()],
      drafts: envelopes.flatMap((envelope) => envelope.drafts ?? [envelope.draft]),
    },
    consistent,
  };
}

/**
 * The operation id of a rewritten approval: a hash of the recorded operation ids and of what is sent.
 * Retrying from the same shared document rebuilds the same drafts and preconditions, so the server
 * sees the same operation again; once the document has changed, the merge is a different operation.
 *
 * The server must answer the same operation id and body with the original receipt, checking
 * idempotency before preconditions. The caller persists the request before sending, including
 * rewritten drafts, so a lost response is retried unchanged even after restart and sync.
 */
function mergedOperationId(
  envelopes: SharedApproval[],
  drafts: unknown[],
  preconditions: ReadPrecondition[],
): string {
  return uuidFromHash(sha256(stableValue({
    operationIds: envelopes.map((envelope) => envelope.operationId),
    drafts,
    preconditions: sortById(preconditions),
  })));
}

const sortById = (conditions: ReadPrecondition[]) =>
  [...conditions].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** UUID-shaped (version 4 layout): the session matches its own AI operations by this shape. */
const uuidFromHash = (hash: string) =>
  `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
