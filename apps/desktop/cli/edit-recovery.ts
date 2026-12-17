import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { SigmaDocument } from "@/features/document";
import { sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { replayProposalForApproval } from "@/lib/ai/proposal-replay";
import { durableWrite } from "../electron/collaboration/journal";
import { isServerRejection } from "../electron/collaboration/transport";
import { acquireFileLock, type FileLockHandle } from "../electron/file-lock";
import type { LocalMcpEditProposal } from "../electron/proposals/contracts";
import { ConflictSchema, type FieldConflict } from "./field-conflicts";
import {
  guardStorageWrite, STORAGE_WRITE_UNAVAILABLE_CODE, StorageWriteError, type StorageWriteContext,
} from "./storage";

const SHARED_EDIT_DIR = "shared-edit-intents";
const OPERATIONS_DIR = "operations";
export const MATCHED_WITHOUT_RECEIPT = "照合時点の教材は変更後の内容と一致しました。この操作をサーバーが受理したかは未確認です。再送しません。";
export const EDIT_FIELD_CONFLICT = "EDIT_FIELD_CONFLICT";
export const FIELD_CONFLICT_NEXT_ACTION = "node sigma.cjs read <fileId> --full で最新の教材を読み直し、どちらの値を使うか利用者に確認してください。最新の内容と revision をもとに必要な変更だけを作り直してください。";
export const OPERATION_NOT_FOUND = "OPERATION_NOT_FOUND";
export const OPERATION_ALREADY_APPLIED = "OPERATION_ALREADY_APPLIED";
const UNKNOWN_STORAGE: StorageWriteContext = { phase: "unknown", remoteOutcome: "unknown" };
const BEFORE_SEND_STORAGE: StorageWriteContext = { phase: "local-prepare", remoteOutcome: "not-attempted" };
const AFTER_SEND_UNKNOWN_STORAGE: StorageWriteContext = { phase: "local-record-after-remote", remoteOutcome: "unknown" };
const AFTER_SEND_APPLIED_STORAGE: StorageWriteContext = { phase: "local-record-after-remote", remoteOutcome: "applied" };
const AFTER_SEND_NOT_APPLIED_STORAGE: StorageWriteContext = { phase: "local-record-after-remote", remoteOutcome: "not-applied" };

export type SharedEditPhase = "prepared" | "sending" | "ambiguous" | "applied" | "unapplied";
export type SharedEditReconciliation = "applied" | "unapplied" | "concurrent" | "unknown";

export interface SharedEditRequest {
  name: string;
  args: Record<string, unknown>;
}

export interface SharedEditOperationRecord {
  version: 1;
  operationId: string;
  sentOperationId?: string;
  requestKey: string;
  request: SharedEditRequest;
  fileId: string;
  documentKey: string;
  proposalId: string;
  revision: number;
  epoch: number;
  beforeFingerprint: string;
  expectedFingerprint: string | null;
  phase: SharedEditPhase;
  reconciliation?: SharedEditReconciliation;
  createdAt: string;
  updatedAt: string;
  errorCode?: string;
  observedRevision?: number;
  appliedRevision?: number;
  changedIds?: string[];
  conflicts?: FieldConflict[];
  noChange?: boolean;
  /** False when the content matched but another writer could have produced it. */
  receiptVerified?: false;
}

/** The query view deliberately omits the stored request: status never echoes document content. */
export interface SharedEditOperationStatus {
  version: 1;
  operationId: string;
  sentOperationId?: string;
  requestKey: string;
  toolName: string;
  fileId: string;
  proposalId: string;
  revision: number;
  epoch: number;
  beforeFingerprint: string;
  expectedFingerprint: string | null;
  phase: SharedEditPhase;
  reconciliation?: SharedEditReconciliation;
  createdAt: string;
  updatedAt: string;
  errorCode?: string;
  observedRevision?: number;
  appliedRevision?: number;
  changedIds?: string[];
  conflicts?: FieldConflict[];
  noChange?: boolean;
  /** False when the content matched but another writer could have produced it. */
  receiptVerified?: false;
}

export interface SharedEditSnapshot {
  document: SigmaDocument;
  revision: number;
  epoch: number;
}

export interface SharedEditReconciliationResult {
  operation: SharedEditOperationRecord;
  reconciliation: SharedEditReconciliation;
  currentFingerprint: string;
}

export type SharedEditResumeCallback = (
  request: SharedEditRequest,
  operation: SharedEditOperationRecord,
) => Promise<unknown>;

export interface ResumeSharedEditOperationOptions {
  /** Explicit confirmation that the edit was not applied. Required before any resend. */
  confirmNotApplied?: boolean;
  /** Alias for callers that spell out the confirmation. */
  confirmedNotApplied?: boolean;
  snapshot: SharedEditSnapshot | (() => Promise<SharedEditSnapshot>);
  resume?: SharedEditResumeCallback;
  /** Alias for callers that name the resend function "callback". */
  callback?: SharedEditResumeCallback;
  lockTimeoutMs?: number;
}

const RequestSchema = z.object({
  name: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
});

const OperationSchema = z.object({
  version: z.literal(1),
  operationId: z.string().min(1),
  sentOperationId: z.string().min(1).optional(),
  requestKey: z.string().min(1),
  request: RequestSchema,
  fileId: z.string().min(1),
  documentKey: z.string().min(1),
  proposalId: z.string().min(1),
  revision: z.number(),
  epoch: z.number().int().positive(),
  beforeFingerprint: z.string(),
  expectedFingerprint: z.string().nullable(),
  phase: z.enum(["prepared", "sending", "ambiguous", "applied", "unapplied"]),
  reconciliation: z.enum(["applied", "unapplied", "concurrent", "unknown"]).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  errorCode: z.string().optional(),
  observedRevision: z.number().optional(),
  appliedRevision: z.number().optional(),
  changedIds: z.array(z.string()).optional(),
  conflicts: z.array(ConflictSchema).optional(),
  noChange: z.boolean().optional(),
  receiptVerified: z.literal(false).optional(),
});

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as NodeJS.ErrnoException).code === code;
}

function intentsDirectory(profile: string): string {
  return path.join(profile, SHARED_EDIT_DIR);
}

function operationsDirectory(profile: string): string {
  return path.join(intentsDirectory(profile), OPERATIONS_DIR);
}

function safeOperationId(operationId: string): string | null {
  return /^[A-Za-z0-9_-]{1,200}$/.test(operationId) ? operationId : null;
}

function operationFile(profile: string, operationId: string): string {
  const safe = safeOperationId(operationId);
  if (!safe) throw new Error("INVALID_OPERATION_ID");
  return path.join(operationsDirectory(profile), `${safe}.json`);
}

function documentLockPath(profile: string, documentKey: string): string {
  return path.join(intentsDirectory(profile), `write-${documentKey}.lock`);
}

function toStatus(record: SharedEditOperationRecord): SharedEditOperationStatus {
  return {
    version: record.version,
    operationId: record.operationId,
    ...(record.sentOperationId ? { sentOperationId: record.sentOperationId } : {}),
    requestKey: record.requestKey,
    toolName: record.request.name,
    fileId: record.fileId,
    proposalId: record.proposalId,
    revision: record.revision,
    epoch: record.epoch,
    beforeFingerprint: record.beforeFingerprint,
    expectedFingerprint: record.expectedFingerprint,
    phase: record.phase,
    ...(record.reconciliation ? { reconciliation: record.reconciliation } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.errorCode ? { errorCode: record.errorCode } : {}),
    ...(record.observedRevision !== undefined ? { observedRevision: record.observedRevision } : {}),
    ...(record.appliedRevision !== undefined ? { appliedRevision: record.appliedRevision } : {}),
    ...(record.changedIds ? { changedIds: record.changedIds } : {}),
    ...(record.conflicts ? { conflicts: record.conflicts } : {}),
    ...(record.noChange ? { noChange: true } : {}),
    ...(record.receiptVerified === false ? { receiptVerified: false } : {}),
  };
}

/**
 * Fingerprints for reconciliation. The expected document is the existing approval projection
 * (including a merge basis when the proposal has one), and document-equivalence ignores timestamps.
 */
export function sharedEditFingerprints(
  document: SigmaDocument,
  proposal: LocalMcpEditProposal,
): { beforeFingerprint: string; expectedFingerprint: string | null } {
  const beforeFingerprint = sigmaDocumentContentFingerprint(document);
  try {
    const projection = replayProposalForApproval(
      document,
      {
        draft: proposal.draft,
        mergeBasis: proposal.invalidReason ? undefined : proposal.mergeBasis,
        mergeCarry: proposal.mergeCarry,
      },
      "throw",
    );
    return {
      beforeFingerprint,
      expectedFingerprint: sigmaDocumentContentFingerprint(projection.nextDocument),
    };
  } catch {
    return { beforeFingerprint, expectedFingerprint: null };
  }
}

function unavailableStorageFailure(context: StorageWriteContext): StorageWriteError {
  const safeToRetry = context.remoteOutcome === "not-attempted" || context.remoteOutcome === "not-applied";
  const message = safeToRetry
    ? "保存先に書き込めなかったため、書き込みを完了できませんでした。"
    : context.remoteOutcome === "applied"
      ? "共有側への保存は完了しましたが、端末への記録を保存できませんでした。"
      : "保存先に書き込めず、共有側への反映有無を確認できませんでした。";
  const nextAction = safeToRetry
    ? "保存先の書き込み権限と空き容量を確認してから再実行してください。"
    : context.remoteOutcome === "applied"
      ? "保存先の書き込み権限と空き容量を確認してから、共有側の内容を確認してください。"
      : "保存先の書き込み権限と空き容量を確認し、共有側の状態を確認してから再実行してください。";
  return new StorageWriteError({
    code: STORAGE_WRITE_UNAVAILABLE_CODE,
    message,
    retryable: false,
    nextAction,
    details: { phase: context.phase, remoteOutcome: context.remoteOutcome },
  });
}

export async function guardSharedEditStorageWrite<T>(context: StorageWriteContext, write: () => Promise<T>): Promise<T> {
  try {
    return await guardStorageWrite(context, write);
  } catch (error) {
    if (error instanceof StorageWriteError) throw error;
    throw unavailableStorageFailure(context);
  }
}

export async function writeSharedEditOperation(
  profile: string,
  record: SharedEditOperationRecord,
  context: StorageWriteContext = UNKNOWN_STORAGE,
): Promise<SharedEditOperationRecord> {
  const parsed = OperationSchema.parse(record) as SharedEditOperationRecord;
  const file = operationFile(profile, parsed.operationId);
  const content = JSON.stringify(parsed);
  return guardSharedEditStorageWrite(context, async () => {
    await fs.mkdir(operationsDirectory(profile), { recursive: true, mode: 0o700 });
    await durableWrite(file, content);
    return parsed;
  });
}

export async function readSharedEditOperation(
  profile: string,
  operationId: string,
): Promise<SharedEditOperationRecord | null> {
  if (!safeOperationId(operationId)) return null;
  try {
    const raw = await fs.readFile(operationFile(profile, operationId), "utf8");
    return OperationSchema.parse(JSON.parse(raw)) as SharedEditOperationRecord;
  } catch (error) {
    if (isErrno(error, "ENOENT")) return null;
    throw error;
  }
}

type MutableSharedEditOperation = Omit<SharedEditOperationRecord, "version" | "operationId" | "createdAt">;
type SharedEditOperationPatch = {
  [K in keyof MutableSharedEditOperation]?: MutableSharedEditOperation[K] | undefined;
};

export async function updateSharedEditOperation(
  profile: string,
  operationId: string,
  patch: SharedEditOperationPatch,
  context: StorageWriteContext = UNKNOWN_STORAGE,
): Promise<SharedEditOperationRecord> {
  const current = await readSharedEditOperation(profile, operationId);
  if (!current) throw new Error(OPERATION_NOT_FOUND);
  return writeSharedEditOperation(profile, {
    ...current,
    ...patch,
    version: 1,
    operationId: current.operationId,
    createdAt: current.createdAt,
    updatedAt: new Date().toISOString(),
  }, context);
}

async function normalizeInterrupted(
  profile: string,
  record: SharedEditOperationRecord,
): Promise<SharedEditOperationRecord> {
  if (record.phase !== "sending") return record;
  let lock: FileLockHandle;
  try {
    // A quick probe of the existing per-document lock: if it can be acquired, the process that
    // wrote `sending` is gone, so the persisted phase must not stay stuck in progress.
    lock = await acquireFileLock(documentLockPath(profile, record.documentKey), {
      op: "shared-agent-edit-status",
      timeoutMs: 25,
    });
  } catch {
    return record;
  }
  try {
    const current = await readSharedEditOperation(profile, record.operationId);
    if (!current || current.phase !== "sending") return current ?? record;
    return await updateSharedEditOperation(profile, record.operationId, {
      phase: "ambiguous",
      reconciliation: "unknown",
      errorCode: "PROCESS_INTERRUPTED",
    }, AFTER_SEND_UNKNOWN_STORAGE);
  } finally {
    await lock.release();
  }
}

export async function listSharedEditOperations(profile: string): Promise<SharedEditOperationStatus[]> {
  let names: string[];
  try {
    names = await fs.readdir(operationsDirectory(profile));
  } catch (error) {
    if (isErrno(error, "ENOENT")) return [];
    throw error;
  }
  const statuses: SharedEditOperationStatus[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const operationId = name.slice(0, -".json".length);
    const record = await readSharedEditOperation(profile, operationId).catch(() => null);
    if (!record) continue;
    statuses.push(toStatus(await normalizeInterrupted(profile, record).catch(() => record)));
  }
  statuses.sort((left, right) => right.createdAt.localeCompare(left.createdAt)
    || right.operationId.localeCompare(left.operationId));
  return statuses;
}

export async function getSharedEditOperation(
  profile: string,
  operationId: string,
): Promise<SharedEditOperationStatus | null> {
  const record = await readSharedEditOperation(profile, operationId);
  if (!record) return null;
  return toStatus(await normalizeInterrupted(profile, record));
}

export const getSharedEditOperationStatus = getSharedEditOperation;
export const sharedEditOperationStatus = getSharedEditOperation;

/**
 * Reconciles an ambiguous operation against a shared snapshot. Timestamps are ignored by the
 * document-equivalence fingerprint; a match proves the intended content was observed,
 * not that the server accepted this operation. It is terminal for resend purposes. When the
 * content still matches the base, that is NOT proof of non-application after an ambiguous
 * response: the revision must still match the recorded one and a definitive failure must already
 * have been recorded (`unapplied`). An applied operation is final and is never downgraded.
 */
export async function reconcileSharedEditOperation(
  profile: string,
  operationId: string,
  snapshot: SharedEditSnapshot,
  context: StorageWriteContext = UNKNOWN_STORAGE,
): Promise<SharedEditReconciliationResult> {
  const operation = await readSharedEditOperation(profile, operationId);
  if (!operation) throw new Error(OPERATION_NOT_FOUND);
  const currentFingerprint = sigmaDocumentContentFingerprint(snapshot.document);
  if (operation.phase === "unapplied" && operation.errorCode === EDIT_FIELD_CONFLICT) {
    // A later peer write matching the request is not a receipt for a write we never made.
    return { operation, reconciliation: "concurrent", currentFingerprint };
  }
  let reconciliation: SharedEditReconciliation;
  let phase: SharedEditPhase;
  if (operation.phase === "applied") {
    reconciliation = "applied";
    phase = "applied";
  } else {
    if (!operation.expectedFingerprint || snapshot.epoch !== operation.epoch) {
      reconciliation = operation.expectedFingerprint ? "concurrent" : "unknown";
    } else if (operation.expectedFingerprint === operation.beforeFingerprint) {
      reconciliation = "unknown";
    } else if (currentFingerprint === operation.expectedFingerprint) {
      reconciliation = "applied";
    } else if (currentFingerprint === operation.beforeFingerprint) {
      if (snapshot.revision !== operation.revision) {
        reconciliation = "concurrent";
      } else if (operation.phase === "unapplied") {
        reconciliation = "unapplied";
      } else {
        reconciliation = "unknown";
      }
    } else {
      reconciliation = "concurrent";
    }
    phase = reconciliation === "applied"
      ? "applied"
      : reconciliation === "unapplied" && operation.phase === "unapplied" ? "unapplied" : "ambiguous";
  }
  const next: SharedEditOperationRecord = {
    version: operation.version,
    operationId: operation.operationId,
    ...(operation.sentOperationId ? { sentOperationId: operation.sentOperationId } : {}),
    requestKey: operation.requestKey,
    request: operation.request,
    fileId: operation.fileId,
    documentKey: operation.documentKey,
    proposalId: operation.proposalId,
    revision: operation.revision,
    epoch: operation.epoch,
    beforeFingerprint: operation.beforeFingerprint,
    expectedFingerprint: operation.expectedFingerprint,
    phase,
    reconciliation,
    createdAt: operation.createdAt,
    updatedAt: new Date().toISOString(),
    ...(operation.changedIds ? { changedIds: operation.changedIds } : {}),
    ...(operation.noChange ? { noChange: true } : {}),
    ...(operation.receiptVerified === false || (reconciliation === "applied" && operation.phase !== "applied")
      ? { receiptVerified: false } : {}),
    observedRevision: snapshot.revision,
    ...(reconciliation === "applied"
      ? { appliedRevision: operation.phase === "applied" && operation.appliedRevision !== undefined
        ? operation.appliedRevision
        : snapshot.revision }
      : {}),
  };
  return {
    operation: await writeSharedEditOperation(profile, next, context),
    reconciliation,
    currentFingerprint,
  };
}

function withoutTransientFields(operation: SharedEditOperationRecord): SharedEditOperationRecord {
  return {
    version: operation.version,
    operationId: operation.operationId,
    ...(operation.sentOperationId ? { sentOperationId: operation.sentOperationId } : {}),
    requestKey: operation.requestKey,
    request: operation.request,
    fileId: operation.fileId,
    documentKey: operation.documentKey,
    proposalId: operation.proposalId,
    revision: operation.revision,
    epoch: operation.epoch,
    beforeFingerprint: operation.beforeFingerprint,
    expectedFingerprint: operation.expectedFingerprint,
    phase: operation.phase,
    createdAt: operation.createdAt,
    updatedAt: operation.updatedAt,
  };
}

/**
 * Explicitly resumes an operation only after its phase is definitively `unapplied` and the
 * snapshot still has the exact same epoch, revision, and base content. The document lock is
 * released before invoking the caller so a callback may re-enter the same document lock.
 * A generic tool error is never treated as proof that the edit was not applied.
 */
export async function resumeSharedEditOperation(
  profile: string,
  operationId: string,
  options: ResumeSharedEditOperationOptions,
): Promise<unknown> {
  if (options.confirmNotApplied !== true && options.confirmedNotApplied !== true) {
    throw new Error("未反映であることの明示的な確認が必要です。");
  }
  const resume = options.resume ?? options.callback;
  if (!resume) throw new Error("復旧コールバックが必要です。");
  const initial = await readSharedEditOperation(profile, operationId);
  if (!initial) throw new Error(OPERATION_NOT_FOUND);
  let prepared: SharedEditOperationRecord | undefined;
  const lock = await acquireFileLock(documentLockPath(profile, initial.documentKey), {
    op: "shared-agent-edit-resume",
    ...(options.lockTimeoutMs !== undefined ? { timeoutMs: options.lockTimeoutMs } : {}),
  });
  try {
    const operation = await readSharedEditOperation(profile, operationId);
    if (!operation) throw new Error(OPERATION_NOT_FOUND);
    if (operation.phase === "applied") throw new Error(OPERATION_ALREADY_APPLIED);
    if (operation.reconciliation === "concurrent") throw new Error("OPERATION_NOT_RESUMABLE:concurrent");
    if (operation.phase !== "unapplied") {
      throw new Error(`OPERATION_NOT_RESUMABLE:${operation.phase}`);
    }
    const snapshot = typeof options.snapshot === "function"
      ? await options.snapshot()
      : options.snapshot;
    if (snapshot.epoch !== operation.epoch || snapshot.revision !== operation.revision) {
      throw new Error("OPERATION_NOT_RESUMABLE:concurrent");
    }
    if (sigmaDocumentContentFingerprint(snapshot.document) !== operation.beforeFingerprint) {
      throw new Error("OPERATION_NOT_RESUMABLE:concurrent");
    }
    prepared = await writeSharedEditOperation(profile, {
      ...withoutTransientFields(operation),
      phase: "prepared",
      updatedAt: new Date().toISOString(),
    }, BEFORE_SEND_STORAGE);
  } finally {
    await lock.release();
  }
  if (!prepared) throw new Error("OPERATION_NOT_RESUMABLE");
  try {
    const result = await resume(prepared.request, prepared);
    const current = await readSharedEditOperation(profile, operationId);
    if (current?.phase === "applied") return result;
    const isErrorResult = typeof result === "object" && result !== null
      && "isError" in result && (result as { isError?: unknown }).isError === true;
    if (isErrorResult) {
      if (current?.phase !== "unapplied") {
        await updateSharedEditOperation(profile, operationId, {
          phase: "ambiguous",
          reconciliation: "unknown",
          errorCode: "RESUME_FAILED",
        }, AFTER_SEND_UNKNOWN_STORAGE);
      }
    } else {
      await updateSharedEditOperation(profile, operationId, {
        phase: "applied",
        reconciliation: "applied",
        errorCode: undefined,
      }, AFTER_SEND_APPLIED_STORAGE);
    }
    return result;
  } catch (error) {
    if (error instanceof StorageWriteError) throw error;
    const current = await readSharedEditOperation(profile, operationId);
    if (current?.phase !== "applied" && current?.phase !== "unapplied") {
      const definitive = isServerRejection(error);
      await updateSharedEditOperation(profile, operationId, {
        phase: definitive ? "unapplied" : "ambiguous",
        reconciliation: definitive ? "unapplied" : "unknown",
        errorCode: definitive ? "SERVER_REJECTED" : "AMBIGUOUS_RESULT",
      }, definitive ? AFTER_SEND_NOT_APPLIED_STORAGE : AFTER_SEND_UNKNOWN_STORAGE);
    }
    throw error;
  }
}
