import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import { isObject, stableValue } from "@/features/collaboration/model/value";
import { createCurrentLocaleTranslator, type AppLocale } from "@/lib/i18n";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { durableWrite } from "../electron/collaboration/journal";
import { createSharedProposalApprover } from "../electron/collaboration/proposal-approval";
import { captureSharedProposal } from "../electron/collaboration/proposal-context";
import { acquireFileLock } from "../electron/file-lock";
import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import { toolFailure, withToolErrorHandling } from "../mcp/sigma-doc-mcp-response";
import type { McpToolRegistrarOptions } from "../mcp/sigma-doc-mcp-tool-registrar";
import {
  AgentCliError, failedRequest, stringifyAgentOutput, trackServerFailures, type AgentIdentity, type AgentSecretRedactor, type ServerRequest,
} from "./agent-client";
import { exportPdf, type PrintOutputProfile } from "./pdf-export";
import { checkSharedPdfRevision } from "./shared-pdf-revision";
import { describeFailure, withServerFailure } from "./server-failure";
import type { SharedLibrary } from "./shared-library";

const READ_TOOLS = new Set([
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
      const result = await trackServerFailures(async (lastFailure) => withServerFailure(
        await library.run(async () => READ_TOOLS.has(name) || LOCAL_OUTPUT_TOOLS.has(name) ? execute() : writeTool(name, args, execute))
          .catch((error: unknown) => withToolErrorHandling(async () => { throw error; })),
        lastFailure(),
      ));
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

    if (args.writeMode === "dryRun") {
      requireCurrentRevision();
      return execute({ ...args, runId: undefined });
    }
    if (name === "organize_blocks" && isObject(args.edit) && args.edit.action === "delete" && !confirmDestructiveTools()) {
      throw new Error("本文の削除には利用者の許可と --yes が必要です。");
    }

    // A repeat of the same request at the same revision resumes its locally
    // recorded approval, including after an ambiguous HTTP failure or a crash.
    const requestKey = createHash("sha256").update(stableValue({ name, args: { ...args, runId: undefined } })).digest("hex");
    const intentsDir = path.join(library.profile, "shared-edit-intents");
    const intentFile = path.join(intentsDir, `${requestKey}.json`);
    await mkdir(intentsDir, { recursive: true, mode: 0o700 });
    // The server budgets approvals per token and document. Use the same scope
    // for the cooldown and for serializing writes across CLI processes.
    const documentKey = createHash("sha256").update(fileId).digest("hex");
    const cooldownFile = path.join(intentsDir, `retry-${documentKey}`);
    const lock = await acquireFileLock(path.join(intentsDir, `write-${documentKey}.lock`), { op: "shared-agent-edit" });
    try {
      const intent = await loadIntent(intentFile);
      let proposal = intent && await proposals.loadProposal(intent.proposalId);
      if (intent && (intent.epoch !== base.epoch || !proposal || proposal.fileId !== fileId ||
        (proposal.status !== "pending" && proposal.status !== "approved"))) {
        throw new Error("共有教材の状態が変わりました。最新の状態を読み直してから編集してください。");
      }
      let note = intent?.note;
      if (proposal?.status === "approved") return completed(fileId, proposal.appliedOperationId, proposal.changedIds, note);

      const cooldownUntil = await readRetryAt(cooldownFile);
      if (cooldownUntil > Date.now() && cooldownUntil <= MAX_DATE_MS) return approvalLimitFailure(cooldownUntil);

      if (!proposal) {
        requireCurrentRevision();
        const runId = `external:${randomUUID()}`;
        const result = await execute({ ...args, runId });
        if (result.isError) return result;
        proposal = await proposals.findCurrentPendingProposal({ fileId, runId });
        if (!proposal) return result;

        note = readFormattingNote(result);
        await captureSharedProposal(library.profile, proposal, base.document, async () => true);
        await durableWrite(intentFile, JSON.stringify({ proposalId: proposal.proposalId, epoch: base.epoch, note } satisfies Intent));
      }

      let limited: { retryAt: number; refused: Refused } | undefined;
      const sessions = library.sessions(fileId, base.epoch);
      const apply = createSharedProposalApprover({
        ...sessions,
        approve: async (...params) => {
          try {
            return await sessions.approve(...params);
          } catch (error) {
            if (error instanceof CollaborationHttpError && error.message === "AGENT_APPROVAL_LIMIT") {
              const now = Date.now();
              const nextMinute = (Math.floor(now / UTC_MINUTE_MS) + 1) * UTC_MINUTE_MS;
              const request = failedRequest(error);
              limited = {
                retryAt: Math.min(MAX_DATE_MS, Math.max(nextMinute, now + error.retryAfterMs)),
                refused: { status: error.status, ...(request ? { request } : {}) },
              };
              await durableWrite(cooldownFile, String(limited.retryAt));
            }
            throw error;
          }
        },
      }, proposals, {
        localSigmaDocStore: library.store,
        broadcastLocalStoreChange: () => {},
        translate,
      });
      const outcome = await apply([proposal]);
      if (!outcome?.ok) {
        if (limited) return approvalLimitFailure(limited.retryAt, limited.refused);
        throw new Error(outcome?.code === "conflict"
          ? "共有教材が編集中に変わったため競合しました。最新の状態を読み直してください。"
          : `${outcome?.error ?? "共有教材に変更を反映できませんでした。"} 状態を確認するには同じ引数で再実行してください。`);
      }
      return completed(fileId, outcome.proposal.appliedOperationId, outcome.proposal.changedIds, note);
    } finally {
      await lock.release();
    }
  }

  async function completed(fileId: string, operationId: string | undefined, changedIds: string[], note: string | undefined) {
    const { revision, epoch } = await library.snapshot(fileId);
    return withToolErrorHandling(async () => ({
      ok: true,
      message: operationId ? ["共有教材に変更を反映しました。", note].filter(Boolean).join(" ") : "共有教材に未反映の差分はありません。",
      operationId: operationId ?? null,
      changedIds,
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
export function sharedPdfExport(library: SharedLibrary, locale: AppLocale, actorId: string) {
  return async ({ fileId, outputPath, outputProfile = "teacher", confirmRevision }: {
    fileId: string; outputPath: string; outputProfile?: PrintOutputProfile; confirmRevision?: string;
  }): Promise<CallToolResult> => {
    try {
      let review!: Awaited<ReturnType<typeof checkSharedPdfRevision>>;
      const result = await exportPdf({
        output: outputPath,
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
