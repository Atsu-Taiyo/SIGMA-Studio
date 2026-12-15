import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import { sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import {
  AgentCliError, SERVER_CONTRACT_UNAVAILABLE, SERVER_CONTRACT_UNREADABLE, SERVER_UNAVAILABLE,
  type AgentClient, type AgentIdentity,
} from "./agent-client";
import { applyCliDraftToDocument, CliDraftFileSchema } from "./draft";
import type { SharedLibrary } from "./shared-library";

const ACTIONS = ["apply", "status", "resume", "undo"] as const;
type Action = (typeof ACTIONS)[number];
const BATCH_INVALID_RESPONSE = "BATCH_INVALID_RESPONSE";
const BATCH_OUTCOME_UNKNOWN = "BATCH_OUTCOME_UNKNOWN";
const BATCH_NETWORK_FAILURES = new Set<string>([
  SERVER_UNAVAILABLE, SERVER_CONTRACT_UNAVAILABLE, SERVER_CONTRACT_UNREADABLE, BATCH_INVALID_RESPONSE, BATCH_OUTCOME_UNKNOWN,
]);
type State = "pending" | "applied" | "not_applied" | "conflict" | "unknown";
type ResultState = State | "already_applied" | "undone" | "already_undone" | "error";
const StateSchema = z.enum(["pending", "applied", "not_applied", "conflict", "unknown"]);
const Uuid = z.uuid();
const Hash = z.string().min(1);
const UndoSchema = z.object({
  operationId: Uuid.optional(), state: StateSchema, revision: z.number().int().positive().optional(),
  epoch: z.number().int().positive().optional(), hash: Hash.optional(),
});
const ManifestSchema = z.object({
  format: z.literal("sigma-cli-batch-plan/v1"), planId: Uuid, createdAt: z.string().min(1), outputDir: z.string().min(1), excluded: z.array(z.unknown()),
  documents: z.array(z.object({
    operationId: Uuid, fileId: Uuid, baseRevision: z.number().int().positive(), epoch: z.number().int().positive(),
    beforeHash: Hash, afterHash: Hash, changedIds: z.array(z.string()), draftFile: z.string().min(1), draft: CliDraftFileSchema,
  }).strict()),
}).strict();
type Manifest = z.infer<typeof ManifestSchema>;
type Entry = Manifest["documents"][number];
const StatusSchema = z.object({
  operationId: Uuid, fileId: Uuid, state: StateSchema, revision: z.number().int().positive().optional(),
  epoch: z.number().int().positive().optional(), hash: Hash.optional(), undo: UndoSchema.optional(),
});
type Status = z.infer<typeof StatusSchema>;
const ApplySchema = z.object({
  operationId: Uuid, fileId: Uuid, state: z.literal("applied"), revision: z.number().int().positive(),
  epoch: z.number().int().positive(), hash: Hash,
});
const UndoResponseSchema = z.object({
  operationId: Uuid, undoOperationId: Uuid, fileId: Uuid, state: z.literal("applied"),
  revision: z.number().int().positive(), epoch: z.number().int().positive(), hash: Hash,
});
const CONFLICT_CODES = new Set(["BATCH_CONFLICT", "BATCH_EPOCH_CHANGED", "BATCH_STALE_REVISION", "BATCH_HASH_MISMATCH", "BATCH_DRAFT_INVALID", "BATCH_SUBSEQUENT_CHANGE", "BATCH_RECEIPT_MISMATCH"]);

export interface BatchDocumentResult {
  operationId: string; fileId: string; ok: boolean; state: ResultState; revision?: number;
  undo?: { state: State; operationId?: string; revision?: number };
  error?: { code: string; message: string; retryable: boolean; nextAction?: string };
}

async function loadManifest(manifestFile: string): Promise<Manifest> {
  const resolved = path.resolve(manifestFile);
  let raw: string;
  try { raw = await readFile(resolved, "utf8"); } catch { throw new AgentCliError("INVALID_MANIFEST", `バッチ計画ファイルを読めません: ${resolved}`); }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new AgentCliError("INVALID_MANIFEST", `バッチ計画ファイルが JSON ではありません: ${resolved}`); }
  const parsed = ManifestSchema.safeParse(value);
  if (!parsed.success) throw new AgentCliError("INVALID_MANIFEST", `バッチ計画ファイルの形式が不正です: ${resolved}`);
  const files = new Set<string>(), operations = new Set<string>();
  for (const entry of parsed.data.documents) {
    if (files.has(entry.fileId)) throw new AgentCliError("INVALID_MANIFEST", `同じ fileId が複数あります: ${entry.fileId}`);
    if (operations.has(entry.operationId)) throw new AgentCliError("INVALID_MANIFEST", `同じ operationId が複数あります: ${entry.operationId}`);
    if (entry.draft.fileId !== entry.fileId || entry.draft.baseRevision !== entry.baseRevision) {
      throw new AgentCliError("INVALID_MANIFEST", `下書きの対象が計画と一致しません: ${entry.fileId}`);
    }
    files.add(entry.fileId);
    operations.add(entry.operationId);
  }
  return parsed.data;
}

function assertScope(identity: AgentIdentity, node: CatalogNode, fileId: string, write: boolean): void {
  if (!node.capabilities.read) throw new AgentCliError("BATCH_FORBIDDEN", "この教材を読む権限がありません。");
  if (write && identity.access !== "write") throw new AgentCliError("BATCH_FORBIDDEN", "このトークンは書き込みできません。");
  if (write && !node.capabilities.editDocument) throw new AgentCliError("BATCH_FORBIDDEN", "この教材を編集する権限がありません。");
  if (identity.nodeIds !== null && !identity.nodeIds.includes(node.id) && !identity.nodeIds.includes(fileId)) {
    throw new AgentCliError("BATCH_SCOPE_DENIED", "このトークンの共有範囲に、この教材が含まれていません。");
  }
}

async function bindDocument(library: SharedLibrary, entry: Entry): Promise<CatalogNode> {
  const node = await library.node(entry.fileId);
  if (node.kind !== "document" || node.sharedDocumentId !== entry.fileId || node.state !== "active") {
    throw new AgentCliError("BATCH_TARGET_INVALID", "計画の教材が有効な共有教材ではありません。");
  }
  return node;
}

async function validatePlanSnapshot(library: SharedLibrary, entry: Entry): Promise<void> {
  const snapshot = await library.snapshot(entry.fileId);
  if (snapshot.role === "viewer") throw new AgentCliError("BATCH_FORBIDDEN", "閲覧者は編集できません。");
  if (snapshot.epoch !== entry.epoch) throw new AgentCliError("BATCH_EPOCH_CHANGED", "計画の epoch が現在と一致しません。");
  if (snapshot.revision !== entry.baseRevision) throw new AgentCliError("BATCH_STALE_REVISION", `計画の revision が現在と一致しません（現在: ${snapshot.revision}）。`);
  if (sigmaDocumentContentFingerprint(snapshot.document) !== entry.beforeHash) throw new AgentCliError("BATCH_HASH_MISMATCH", "計画の変更前ハッシュが現在の教材と一致しません。");
  const projected = applyCliDraftToDocument(snapshot.document, entry.draft.draft);
  if (sigmaDocumentContentFingerprint(projected) !== entry.afterHash) throw new AgentCliError("BATCH_HASH_MISMATCH", "計画の下書きを適用した結果が変更後ハッシュと一致しません。");
}

async function confirmWriter(client: AgentClient, identity: AgentIdentity, node: CatalogNode, fileId: string): Promise<void> {
  const fresh = await client.whoami();
  if (fresh.userId !== identity.userId || fresh.tokenId !== identity.tokenId) {
    throw new AgentCliError("BATCH_IDENTITY_CHANGED", "認証中の利用者が変わりました。書き込みを中止しました。");
  }
  assertScope(fresh, node, fileId, true);
}

async function fetchStatus(client: AgentClient, planId: string, entry: Entry, node: CatalogNode): Promise<Status> {
  const raw = await client.json<unknown>("/agent/batch/status", 1024 * 1024, {
    planId, operationId: entry.operationId, fileId: entry.fileId, nodeId: node.id,
  });
  const parsed = StatusSchema.safeParse(raw);
  if (!parsed.success || parsed.data.operationId !== entry.operationId || parsed.data.fileId !== entry.fileId) {
    throw new AgentCliError(BATCH_INVALID_RESPONSE, "サーバーのバッチ状態応答が計画と一致しません。");
  }
  return parsed.data;
}

const appliedReceiptValid = (r: Status, e: Entry) => r.state === "applied" && r.revision !== undefined && r.epoch === e.epoch && r.hash === e.afterHash;
const undoReceiptValid = (r: NonNullable<Status["undo"]>, e: Entry) => r.state === "applied" && r.revision !== undefined && r.epoch === e.epoch && r.hash === e.beforeHash;
const fail = (entry: Entry, state: ResultState, code: string, message: string): BatchDocumentResult => ({ operationId: entry.operationId, fileId: entry.fileId, ok: false, state, error: { code, message, retryable: false } });
const networkFallback = (error: unknown, sent: boolean): ResultState =>
  sent || (error instanceof AgentCliError && BATCH_NETWORK_FAILURES.has(error.code))
  || (error instanceof CollaborationHttpError && (error.status >= 500 || error.status === 408 || error.status === 429)) ? "unknown" : "error";

function errorResult(entry: Entry, error: unknown, fallback: ResultState, fallbackCode: string): BatchDocumentResult {
  let code = fallbackCode, message = "バッチ操作を完了できませんでした。", nextAction: string | undefined;
  if (error instanceof AgentCliError) { code = error.code; message = error.message; nextAction = error.nextAction; }
  else if (error instanceof CollaborationHttpError) {
    if (error.status === 404 || error.status === 405) { code = "BATCH_UNSUPPORTED"; message = "接続先サーバーはバッチ操作に未対応です。書き込みは行いません。"; }
    else if (error.status === 401 || error.status === 403) { code = "BATCH_FORBIDDEN"; message = "このバッチ操作は認証または権限により拒否されました。"; }
    else if (error.status === 409) { code = "BATCH_CONFLICT"; message = "サーバーで教材の状態が計画と競合しました。"; }
  }
  const state: ResultState = CONFLICT_CODES.has(code) ? "conflict" : fallback;
  return { operationId: entry.operationId, fileId: entry.fileId, ok: false, state, error: { code, message, retryable: false, ...(nextAction ? { nextAction } : {}) } };
}

async function processStatus(client: AgentClient, planId: string, identity: AgentIdentity, library: SharedLibrary, entry: Entry): Promise<BatchDocumentResult> {
  try {
    const node = await bindDocument(library, entry);
    assertScope(identity, node, entry.fileId, false);
    const receipt = await fetchStatus(client, planId, entry, node);
    if (receipt.state === "applied" && !appliedReceiptValid(receipt, entry)) return fail(entry, "conflict", "BATCH_RECEIPT_MISMATCH", "適用済みの記録が計画の版・ハッシュと一致しません。");
    if (receipt.undo && receipt.undo.state === "applied" && !undoReceiptValid(receipt.undo, entry)) return fail(entry, "conflict", "BATCH_RECEIPT_MISMATCH", "undo の記録が計画の版・ハッシュと一致しません。");
    return {
      operationId: entry.operationId, fileId: entry.fileId, ok: true, state: receipt.state,
      ...(receipt.revision !== undefined ? { revision: receipt.revision } : {}),
      ...(receipt.undo ? { undo: { state: receipt.undo.state, ...(receipt.undo.operationId ? { operationId: receipt.undo.operationId } : {}), ...(receipt.undo.revision !== undefined ? { revision: receipt.undo.revision } : {}) } } : {}),
    };
  } catch (error) { return errorResult(entry, error, networkFallback(error, false), "BATCH_STATUS_FAILED"); }
}

async function processApply(client: AgentClient, planId: string, identity: AgentIdentity, library: SharedLibrary, entry: Entry): Promise<BatchDocumentResult> {
  let sent = false;
  try {
    const node = await bindDocument(library, entry);
    assertScope(identity, node, entry.fileId, true);
    const receipt = await fetchStatus(client, planId, entry, node);
    if (receipt.state === "applied") {
      if (!appliedReceiptValid(receipt, entry)) return fail(entry, "conflict", "BATCH_RECEIPT_MISMATCH", "適用済みの記録が計画の版・ハッシュと一致しません。");
      return { operationId: entry.operationId, fileId: entry.fileId, ok: true, state: "already_applied", ...(receipt.revision !== undefined ? { revision: receipt.revision } : {}) };
    }
    if (receipt.state !== "not_applied") return fail(entry, receipt.state, "BATCH_NOT_SENT", `状態が ${receipt.state} のため、この操作は送信しません。`);
    await validatePlanSnapshot(library, entry);
    await confirmWriter(client, identity, node, entry.fileId);
    sent = true;
    const raw = await client.json<unknown>("/agent/batch/apply", 1024 * 1024, {
      planId, operationId: entry.operationId, fileId: entry.fileId, nodeId: node.id,
      epoch: entry.epoch, expectedRevision: entry.baseRevision, expectedBeforeHash: entry.beforeHash,
      expectedAfterHash: entry.afterHash, draft: entry.draft.draft,
    });
    const parsed = ApplySchema.safeParse(raw);
    if (!parsed.success || parsed.data.operationId !== entry.operationId || parsed.data.fileId !== entry.fileId
      || parsed.data.epoch !== entry.epoch || parsed.data.hash !== entry.afterHash) {
      throw new AgentCliError(BATCH_OUTCOME_UNKNOWN, "適用応答を確認できません。同じ操作を再送せず、status で確認してください。", "status を実行して結果を確認してください。");
    }
    return { operationId: entry.operationId, fileId: entry.fileId, ok: true, state: "applied", revision: parsed.data.revision };
  } catch (error) { return errorResult(entry, error, networkFallback(error, sent), sent ? BATCH_OUTCOME_UNKNOWN : "BATCH_APPLY_FAILED"); }
}

async function processUndo(client: AgentClient, planId: string, identity: AgentIdentity, library: SharedLibrary, entry: Entry): Promise<BatchDocumentResult> {
  let sent = false;
  try {
    const node = await bindDocument(library, entry);
    assertScope(identity, node, entry.fileId, true);
    const receipt = await fetchStatus(client, planId, entry, node);
    if (receipt.state !== "applied") return fail(entry, receipt.state, "BATCH_NOT_APPLIED", "適用済みの操作だけを undo できます。");
    if (!appliedReceiptValid(receipt, entry) || receipt.revision === undefined) return fail(entry, "conflict", "BATCH_RECEIPT_MISMATCH", "適用済みの記録が計画の版・ハッシュと一致しません。");
    if (receipt.undo) {
      if (receipt.undo.state === "applied") {
        if (!undoReceiptValid(receipt.undo, entry)) return fail(entry, "conflict", "BATCH_RECEIPT_MISMATCH", "undo の記録が計画の版・ハッシュと一致しません。");
        return { operationId: entry.operationId, fileId: entry.fileId, ok: true, state: "already_undone", ...(receipt.undo.revision !== undefined ? { revision: receipt.undo.revision } : {}) };
      }
      if (receipt.undo.state !== "not_applied") return fail(entry, receipt.undo.state, "BATCH_UNDO_NOT_SENT", `undo の状態が ${receipt.undo.state} のため、送信しません。`);
    }
    const snapshot = await library.snapshot(entry.fileId);
    if (snapshot.role === "viewer") throw new AgentCliError("BATCH_FORBIDDEN", "閲覧者は undo できません。");
    if (snapshot.epoch !== entry.epoch || snapshot.revision !== receipt.revision || sigmaDocumentContentFingerprint(snapshot.document) !== entry.afterHash) {
      return fail(entry, "conflict", "BATCH_SUBSEQUENT_CHANGE", "適用後の状態から変わっているため、undo しません。");
    }
    await confirmWriter(client, identity, node, entry.fileId);
    sent = true;
    const raw = await client.json<unknown>("/agent/batch/undo", 1024 * 1024, {
      planId, operationId: entry.operationId, fileId: entry.fileId, nodeId: node.id,
      epoch: entry.epoch, expectedRevision: receipt.revision, expectedHash: entry.afterHash, expectedBeforeHash: entry.beforeHash,
    });
    const parsed = UndoResponseSchema.safeParse(raw);
    if (!parsed.success || parsed.data.operationId !== entry.operationId || parsed.data.fileId !== entry.fileId
      || parsed.data.epoch !== entry.epoch || parsed.data.hash !== entry.beforeHash) {
      throw new AgentCliError(BATCH_OUTCOME_UNKNOWN, "undo 応答を確認できません。再送せず status で確認してください。", "status を実行して undo の記録を確認してください。");
    }
    return { operationId: entry.operationId, fileId: entry.fileId, ok: true, state: "undone", revision: parsed.data.revision };
  } catch (error) { return errorResult(entry, error, networkFallback(error, sent), sent ? BATCH_OUTCOME_UNKNOWN : "BATCH_UNDO_FAILED"); }
}

export async function runBatchAction(
  client: AgentClient, identity: AgentIdentity, library: SharedLibrary, action: string, manifestFile: string, options: { yes?: boolean; document?: string },
): Promise<{ action: Action; planId: string; manifestFile: string; ok: boolean; results: BatchDocumentResult[] }> {
  if (!ACTIONS.includes(action as Action)) throw new AgentCliError("INVALID_ACTION", "バッチ操作は apply, status, resume, undo のいずれかです。");
  const selectedAction = action as Action;
  if (selectedAction !== "status" && options.yes !== true) throw new AgentCliError("CONFIRMATION_REQUIRED", `バッチ操作 ${selectedAction} を実行するには --yes を指定してください。`);
  const manifest = await loadManifest(manifestFile);
  const selected = options.document === undefined
    ? manifest.documents
    : manifest.documents.filter((entry) => entry.fileId === options.document || entry.operationId === options.document);
  if (options.document !== undefined && selected.length === 0) throw new AgentCliError("BATCH_DOCUMENT_NOT_FOUND", "指定した教材が計画にありません。");
  const results: BatchDocumentResult[] = [];
  try {
    await library.run(async () => {
      for (const entry of selected) {
        results.push(selectedAction === "status"
          ? await processStatus(client, manifest.planId, identity, library, entry)
          : selectedAction === "undo"
            ? await processUndo(client, manifest.planId, identity, library, entry)
            : await processApply(client, manifest.planId, identity, library, entry));
      }
    });
  } catch (error) {
    for (const entry of selected) {
      if (!results.some((result) => result.operationId === entry.operationId)) results.push(errorResult(entry, error, "error", "BATCH_FAILED"));
    }
  }
  return { action: selectedAction, planId: manifest.planId, manifestFile: path.resolve(manifestFile), ok: results.every((result) => result.ok), results };
}
