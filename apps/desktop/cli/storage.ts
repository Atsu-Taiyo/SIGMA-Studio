import { createHash } from "node:crypto";
import type { Dirent, Stats } from "node:fs";
import { lstat, mkdir, readdir, statfs } from "node:fs/promises";
import path from "node:path";
import { durableWrite } from "../electron/collaboration/journal";

export const STORAGE_MIN_FREE_BYTES = 64 * 1024 * 1024;
export const STORAGE_WARNING_FREE_BYTES = 512 * 1024 * 1024;
export const STORAGE_FULL_CODE = "STORAGE_FULL";

export type StorageCategoryKey =
  | "creation"
  | "shared-edit-intents"
  | "collaboration-approval-attempts"
  | "collaboration-records"
  | "collaboration-other"
  | "proposals"
  | "histories"
  | "originals"
  | "recovery"
  | "logs"
  | "locks"
  | "cache"
  | "data"
  | "unknown";

interface StorageCategoryDefinition {
  key: StorageCategoryKey;
  protected: boolean;
  cleanupCandidate: boolean;
}

// Only exact, code-known regeneration-safe cache files are cleanup candidates.
// Everything else, including directories that merely look like caches, stays
// protected so a future cleanup cannot remove user or recovery state.
const CATEGORY_DEFINITIONS: readonly StorageCategoryDefinition[] = [
  { key: "creation", protected: true, cleanupCandidate: false },
  { key: "shared-edit-intents", protected: true, cleanupCandidate: false },
  { key: "collaboration-approval-attempts", protected: true, cleanupCandidate: false },
  { key: "collaboration-records", protected: true, cleanupCandidate: false },
  { key: "collaboration-other", protected: true, cleanupCandidate: false },
  { key: "proposals", protected: true, cleanupCandidate: false },
  { key: "histories", protected: true, cleanupCandidate: false },
  { key: "originals", protected: true, cleanupCandidate: false },
  { key: "recovery", protected: true, cleanupCandidate: false },
  { key: "logs", protected: true, cleanupCandidate: false },
  { key: "locks", protected: true, cleanupCandidate: false },
  { key: "cache", protected: false, cleanupCandidate: true },
  { key: "data", protected: true, cleanupCandidate: false },
  { key: "unknown", protected: true, cleanupCandidate: false },
];

const PROFILE_NAMESPACE = /^[0-9a-f]{64}$/u;
const VERSION_CACHE_FILE = /^[0-9a-f]{64}\.json$/u;
const HISTORY_DIRECTORY_NAMES = new Set([
  "histories",
  "history",
  "versions",
  "doc-versions",
  "revisions",
  "doc-block-hashes",
]);

export interface StorageCategoryInspection {
  bytes: number;
  files: number;
  present: boolean;
  protected: boolean;
  cleanupCandidate: boolean;
}

export type StorageCategories = Record<StorageCategoryKey, StorageCategoryInspection>;

export type StorageLevel = "ok" | "warning" | "critical" | "unknown";

export type StorageInspectionError =
  | "STATE_DIR_SYMLINK"
  | "STATE_DIR_NOT_DIRECTORY"
  | "STATE_DIR_UNREADABLE"
  | "STATFS_UNAVAILABLE";

export interface StorageCleanupCandidate {
  category: StorageCategoryKey;
  bytes: number;
  files: number;
}

export interface StorageInspection {
  ok: boolean;
  level: StorageLevel;
  pathExists: boolean;
  incomplete: boolean;
  freeBytes: number | null;
  totalBytes: number | null;
  usedBytes: number | null;
  minFreeBytes: number;
  warningFreeBytes: number;
  scannedBytes: number;
  scannedFiles: number;
  skippedLinks: number;
  skippedUnreadable: number;
  skippedSpecial: number;
  categories: StorageCategories;
  cleanupCandidates: StorageCleanupCandidate[];
  cleanupCandidateBytes: number;
  protectedBytes: number;
  unknownBytes: number;
  error?: StorageInspectionError;
}

export type StorageCapacityErrno = "ENOSPC" | "EDQUOT";

export type StorageWritePhase =
  | "local-prepare"
  | "local-write"
  | "local-commit"
  | "remote-send"
  | "remote-confirm"
  | "local-record-after-remote"
  | "unknown";

export type StorageRemoteOutcome = "not-attempted" | "not-applied" | "unknown" | "applied";

export interface StorageWriteContext {
  phase: StorageWritePhase;
  remoteOutcome: StorageRemoteOutcome;
}

export interface StorageWriteFailure {
  code: typeof STORAGE_FULL_CODE;
  message: string;
  retryable: boolean;
  nextAction: string;
  errno: StorageCapacityErrno;
  phase: StorageWritePhase;
  remoteOutcome: StorageRemoteOutcome;
  details: {
    errno: StorageCapacityErrno;
    phase: StorageWritePhase;
    remoteOutcome: StorageRemoteOutcome;
  };
}

function createCategoryMap(): StorageCategories {
  const categories = {} as StorageCategories;
  for (const definition of CATEGORY_DEFINITIONS) {
    categories[definition.key] = {
      bytes: 0,
      files: 0,
      present: false,
      protected: definition.protected,
      cleanupCandidate: definition.cleanupCandidate,
    };
  }
  return categories;
}

function profileSegments(segments: readonly string[]): readonly string[] {
  return PROFILE_NAMESPACE.test(segments[0] ?? "") ? segments.slice(1) : segments;
}

function isRegenerableVersionCacheFile(segments: readonly string[]): boolean {
  return segments.length === 4
    && PROFILE_NAMESPACE.test(segments[0] ?? "")
    && segments[1] === "collaboration-v1"
    && segments[2] === "version-cache"
    && VERSION_CACHE_FILE.test(segments[3] ?? "");
}

function classifyDirectory(segments: readonly string[]): StorageCategoryKey {
  const relative = profileSegments(segments);
  const first = relative[0];
  if (!first) return "unknown";
  const second = relative[1];

  switch (first) {
    case "creation":
      return "creation";
    case "shared-edit-intents":
      return "shared-edit-intents";
    case "collaboration-v1":
      if (second === "approval-attempts") return "collaboration-approval-attempts";
      if (second === "records") return "collaboration-records";
      return "collaboration-other";
    case "data":
      if (second === "creation") return "creation";
      if (second === "shared-edit-intents") return "shared-edit-intents";
      if (second === "proposals") return "proposals";
      if (second === "recovery") return "recovery";
      if (second === "documents") return "originals";
      if (second === "logs") return "logs";
      if (second === "locks") return "locks";
      if (second && HISTORY_DIRECTORY_NAMES.has(second)) return "histories";
      return "data";
    case "proposals":
      return "proposals";
    case "recovery":
      return "recovery";
    case "documents":
      return "originals";
    case "logs":
      return "logs";
    case "locks":
      return "locks";
    default:
      return HISTORY_DIRECTORY_NAMES.has(first) ? "histories" : "unknown";
  }
}

function classifyFile(segments: readonly string[]): StorageCategoryKey {
  if (isRegenerableVersionCacheFile(segments)) return "cache";
  return classifyDirectory(segments.slice(0, -1));
}

function nodeErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

async function nearestExistingNonLink(target: string): Promise<string | undefined> {
  let current = path.resolve(target);
  for (;;) {
    const info = await lstat(current).catch(() => undefined);
    if (info) return info.isSymbolicLink() ? undefined : current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** Read-only inspection of local state sizes and the filesystem holding it. */
export async function inspectStorage(stateDir: string): Promise<StorageInspection> {
  const root = path.resolve(stateDir);
  const categories = createCategoryMap();
  const walk = {
    scannedBytes: 0,
    scannedFiles: 0,
    skippedLinks: 0,
    skippedUnreadable: 0,
    skippedSpecial: 0,
    incomplete: false,
  };

  let rootInfo: Stats | undefined;
  let rootUnreadable = false;
  try {
    rootInfo = await lstat(root);
  } catch (error) {
    if (nodeErrorCode(error) !== "ENOENT") rootUnreadable = true;
  }

  let error: StorageInspectionError | undefined;
  if (rootUnreadable) {
    error = "STATE_DIR_UNREADABLE";
    walk.incomplete = true;
  } else if (rootInfo?.isSymbolicLink()) {
    error = "STATE_DIR_SYMLINK";
    walk.incomplete = true;
  } else if (rootInfo && !rootInfo.isDirectory()) {
    error = "STATE_DIR_NOT_DIRECTORY";
    walk.incomplete = true;
  }

  if (rootInfo && !rootInfo.isSymbolicLink() && rootInfo.isDirectory()) {
    const stack: Array<{ absolute: string; relative: string }> = [{ absolute: root, relative: "" }];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;

      let entries: Dirent[];
      try {
        entries = await readdir(current.absolute, { withFileTypes: true });
      } catch {
        walk.skippedUnreadable += 1;
        walk.incomplete = true;
        continue;
      }

      for (const entry of entries) {
        const absolute = path.join(current.absolute, entry.name);
        const relative = current.relative ? `${current.relative}/${entry.name}` : entry.name;
        const info = await lstat(absolute).catch(() => undefined);
        if (!info) {
          walk.skippedUnreadable += 1;
          walk.incomplete = true;
          continue;
        }
        if (info.isSymbolicLink()) {
          walk.skippedLinks += 1;
          continue;
        }

        const segments = relative.split("/");
        if (info.isDirectory()) {
          const key = classifyDirectory(segments);
          categories[key].present = true;
          stack.push({ absolute, relative });
        } else if (info.isFile()) {
          const key = classifyFile(segments);
          categories[key].present = true;
          categories[key].bytes += info.size;
          categories[key].files += 1;
          walk.scannedBytes += info.size;
          walk.scannedFiles += 1;
        } else {
          walk.skippedSpecial += 1;
          categories.unknown.present = true;
        }
      }
    }
  }

  let freeBytes: number | null = null;
  let totalBytes: number | null = null;
  let usedBytes: number | null = null;
  const statfsTarget = await nearestExistingNonLink(root);
  if (statfsTarget) {
    try {
      const stats = await statfs(statfsTarget);
      const blockSize = Number(stats.bsize);
      const blocks = Number(stats.blocks);
      const freeBlocks = Number(stats.bfree);
      const availableBlocks = Number(stats.bavail);
      if (Number.isFinite(blockSize) && blockSize > 0
        && Number.isFinite(blocks) && blocks >= 0
        && Number.isFinite(freeBlocks) && freeBlocks >= 0
        && Number.isFinite(availableBlocks) && availableBlocks >= 0) {
        totalBytes = blocks * blockSize;
        freeBytes = availableBlocks * blockSize;
        usedBytes = Math.max(0, (blocks - freeBlocks) * blockSize);
      } else if (!error) {
        error = "STATFS_UNAVAILABLE";
      }
    } catch {
      if (!error) error = "STATFS_UNAVAILABLE";
    }
  } else if (!error) {
    error = "STATFS_UNAVAILABLE";
  }

  const level: StorageLevel = freeBytes === null
    ? "unknown"
    : freeBytes < STORAGE_MIN_FREE_BYTES
      ? "critical"
      : freeBytes < STORAGE_WARNING_FREE_BYTES
        ? "warning"
        : "ok";
  const cleanupCandidates: StorageCleanupCandidate[] = CATEGORY_DEFINITIONS
    .filter((definition) => definition.cleanupCandidate && categories[definition.key].present)
    .map((definition) => ({
      category: definition.key,
      bytes: categories[definition.key].bytes,
      files: categories[definition.key].files,
    }));
  const cleanupCandidateBytes = cleanupCandidates.reduce((sum, item) => sum + item.bytes, 0);
  const protectedBytes = CATEGORY_DEFINITIONS
    .filter((definition) => definition.protected)
    .reduce((sum, definition) => sum + categories[definition.key].bytes, 0);

  return {
    ok: level !== "critical",
    level,
    pathExists: Boolean(rootInfo),
    incomplete: walk.incomplete || Boolean(error),
    freeBytes,
    totalBytes,
    usedBytes,
    minFreeBytes: STORAGE_MIN_FREE_BYTES,
    warningFreeBytes: STORAGE_WARNING_FREE_BYTES,
    scannedBytes: walk.scannedBytes,
    scannedFiles: walk.scannedFiles,
    skippedLinks: walk.skippedLinks,
    skippedUnreadable: walk.skippedUnreadable,
    skippedSpecial: walk.skippedSpecial,
    categories,
    cleanupCandidates,
    cleanupCandidateBytes,
    protectedBytes,
    unknownBytes: categories.unknown.bytes,
    ...(error ? { error } : {}),
  };
}

/** Returns the actionable capacity errno without exposing the original error text. */
export function storageCapacityErrno(error: unknown): StorageCapacityErrno | undefined {
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): StorageCapacityErrno | undefined => {
    if (!value || typeof value !== "object" || depth > 6 || seen.has(value)) return undefined;
    seen.add(value);
    const record = value as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof record.code === "string") {
      const code = record.code.toUpperCase();
      if (code === "ENOSPC" || code === "EDQUOT") return code;
    }
    if (typeof record.message === "string") {
      if (/\bENOSPC\b/u.test(record.message)) return "ENOSPC";
      if (/\bEDQUOT\b/u.test(record.message)) return "EDQUOT";
    }
    if (record.cause) {
      const fromCause = visit(record.cause, depth + 1);
      if (fromCause) return fromCause;
    }
    if (Array.isArray(record.errors)) {
      for (const nested of record.errors) {
        const fromNested = visit(nested, depth + 1);
        if (fromNested) return fromNested;
      }
    }
    return undefined;
  };
  return visit(error, 0);
}

/**
 * Turns an ENOSPC/EDQUOT failure into fixed guidance while preserving the write
 * phase and whether the remote side may already have accepted the write.
 */
export function describeStorageWriteFailure(
  error: unknown,
  context: StorageWriteContext = { phase: "unknown", remoteOutcome: "unknown" },
): StorageWriteFailure | undefined {
  const errno = storageCapacityErrno(error);
  if (!errno) return undefined;

  const { phase, remoteOutcome } = context;
  const safeToRetry = remoteOutcome === "not-attempted" || remoteOutcome === "not-applied";
  const message = safeToRetry
    ? "保存先の空き容量が不足しているため、書き込みを完了できませんでした。"
    : remoteOutcome === "applied"
      ? "共有側への保存は完了しましたが、端末への記録を保存できませんでした。"
      : "保存先の空き容量が不足し、書き込みの結果を確認できませんでした。";
  const nextAction = safeToRetry
    ? "不要なキャッシュを整理するか、ディスクの空き容量を確保してから再実行してください。"
    : remoteOutcome === "applied"
      ? "ディスクの空き容量を確保してから、共有側の内容を確認してください。"
      : "ディスクの空き容量を確保し、共有側の状態を確認してから再実行してください。";

  return {
    code: STORAGE_FULL_CODE,
    message,
    retryable: safeToRetry,
    nextAction,
    errno,
    phase,
    remoteOutcome,
    details: { errno, phase, remoteOutcome },
  };
}

export const STORAGE_WRITE_UNAVAILABLE_CODE = "STORAGE_WRITE_UNAVAILABLE";

const STORAGE_PROBE_CONTENT = "sigma-storage-probe\n";

export interface StorageWriteUnavailableFailure {
  code: typeof STORAGE_WRITE_UNAVAILABLE_CODE;
  message: string;
  retryable: boolean;
  nextAction: string;
  details: {
    phase: StorageWritePhase;
    remoteOutcome: StorageRemoteOutcome;
  };
}

export type StorageErrorFailure = StorageWriteFailure | StorageWriteUnavailableFailure;

/** A fixed, content-free storage failure. The original errno message is never kept. */
export class StorageWriteError extends Error {
  readonly code: StorageErrorFailure["code"];
  readonly retryable: boolean;
  readonly nextAction: string;
  readonly details: StorageErrorFailure["details"];

  constructor(readonly failure: StorageErrorFailure) {
    super(failure.message);
    this.name = "StorageWriteError";
    this.code = failure.code;
    this.retryable = failure.retryable;
    this.nextAction = failure.nextAction;
    this.details = failure.details;
  }
}

function operationProbeName(operationId: string): string {
  const value = String(operationId);
  return /^[A-Za-z0-9_-]{1,128}$/u.test(value)
    ? value
    : createHash("sha256").update(value).digest("hex");
}

/** One stable path per operation, so resumes overwrite the same probe and no recorded file is touched. */
export function storageProbePath(directory: string, operationId: string): string {
  return path.join(directory, `${operationProbeName(operationId)}.probe`);
}

/** Recognizes typed storage failures and raw ENOSPC/EDQUOT errors without exposing either message. */
export function storageWriteFailure(
  error: unknown,
  context: StorageWriteContext = { phase: "unknown", remoteOutcome: "unknown" },
): StorageErrorFailure | undefined {
  if (error instanceof StorageWriteError) return error.failure;
  return describeStorageWriteFailure(error, context);
}

/**
 * Writes a tiny per-operation file with the same durableWrite used for recorded state: temp open,
 * write, sync, rename, then directory sync. Any open/write/rename failure fails closed. No other
 * file is removed or cleaned up.
 */
export async function probeStorageWrite(
  directory: string,
  operationId: string,
  context: StorageWriteContext = { phase: "local-prepare", remoteOutcome: "not-attempted" },
): Promise<void> {
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await durableWrite(storageProbePath(directory, operationId), STORAGE_PROBE_CONTENT);
  } catch (error) {
    const failure: StorageErrorFailure = storageWriteFailure(error, context) ?? {
      code: STORAGE_WRITE_UNAVAILABLE_CODE,
      message: "保存先に書き込めなかったため、共有側へ送る前に書き込みを中止しました。",
      retryable: false,
      nextAction: "保存先の書き込み権限と空き容量を確認してから再実行してください。",
      details: { phase: context.phase, remoteOutcome: context.remoteOutcome },
    };
    throw new StorageWriteError(failure);
  }
}

/** Maps capacity failures from an existing local durable write; other failures keep their meaning. */
export async function guardStorageWrite<T>(context: StorageWriteContext, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof StorageWriteError) throw error;
    const failure = describeStorageWriteFailure(error, context);
    if (failure) throw new StorageWriteError(failure);
    throw error;
  }
}
