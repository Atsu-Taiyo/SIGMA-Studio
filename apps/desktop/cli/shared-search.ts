import { createHash } from "node:crypto";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import {
  searchSigmaDocLibrary,
  type LibrarySearchDocumentResult,
  type LibrarySearchScope,
} from "@/lib/ai/sigma-doc-library-search";
import { AgentCliError, failedRequest } from "./agent-client";
import { DOCUMENT_UNSUPPORTED, type SharedLibrary } from "./shared-library";

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const CURSOR_VERSION = 1;
const MAX_CURSOR_LENGTH = 4096;
const SERVER_FAILURE_CODE = /^(?:SERVER_|AGENT_TOKEN_|AGENT_TOKENS_|AUTH_|INVALID_AGENT_RESPONSE$)/u;
const TRANSPORT_FAILURE_MESSAGE = new Set(["INVALID_RESPONSE_TYPE", "RESPONSE_LIMIT", "INVALID_SNAPSHOT_RESPONSE"]);
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
const BINDING_HASH = /^[0-9a-f]{64}$/u;
const UNREADABLE_MESSAGE = "この教材を読み込めませんでした。";

export interface SharedSearchOptions {
  workspace?: string;
  folder?: string;
  recursive?: boolean;
  scope?: string;
  limit?: string;
  cursor?: string;
  "exclude-file-id"?: string;
}

export interface SharedSearchFileError {
  fileId: string;
  title: string;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * A matched shared document. `matches[].areaPath` is "title" for a document-title hit and the
 * matched SigmaDoc area path otherwise.
 */
export type SharedSearchDocument = LibrarySearchDocumentResult & {
  workspaceId: string;
  folderId: string | null;
  nodeId?: string;
  revision: number;
};

export interface SharedSearchResult {
  [key: string]: unknown;
  query: string;
  scope: LibrarySearchScope;
  limit: number;
  documents: SharedSearchDocument[];
  totalMatchingDocuments: number;
  truncated: boolean;
  hasMore: boolean;
  nextCursor?: string;
  scanned: number;
  total: number;
  unread: number;
  errors: SharedSearchFileError[];
}

type FileMetadata = Awaited<ReturnType<SharedLibrary["overview"]>>["files"][number];
type FolderMetadata = Awaited<ReturnType<SharedLibrary["overview"]>>["folders"][number];

const invalid = (message: string) => new AgentCliError(
  "INVALID_INPUT", message, "search の引数とオプションを確認してください。",
);

const invalidCursor = () => invalid(
  "検索カーソルが不正か、別の検索条件のカーソルです。最初から検索し直してください。",
);

function parseScope(value: unknown): LibrarySearchScope {
  if (value === undefined) return "all";
  if (value === "all" || value === "problems") return value;
  throw invalid("--scope は all または problems を指定してください。");
}

function parseLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT;
  const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (!/^\d+$/u.test(text)) throw invalid(`--limit は 1〜${MAX_LIMIT} の整数で指定してください。`);
  const limit = Number(text);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw invalid(`--limit は 1〜${MAX_LIMIT} の整数で指定してください。`);
  }
  return limit;
}

function optionalId(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw invalid(`${name} を指定してください。`);
  return value;
}

function parseCursor(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value || value.length > MAX_CURSOR_LENGTH) throw invalidCursor();
  return value;
}

function folderScopeIds(folders: readonly FolderMetadata[], rootId: string, recursive: boolean): Set<string> {
  const ids = new Set([rootId]);
  if (!recursive) return ids;
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of folders) {
      if (folder.parentFolderId && ids.has(folder.parentFolderId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        changed = true;
      }
    }
  }
  return ids;
}

/** Use the same readable catalog as search, without requesting document snapshots. */
export async function listSharedFolder(library: SharedLibrary, folder: string, workspace: string | undefined, recursive: boolean) {
  optionalId(folder, "--folder");
  optionalId(workspace, "--workspace");
  return library.run(async () => {
    const overview = await library.overview(workspace);
    const selected = overview.folders.find((item) => item.id === folder);
    if (!selected) throw new AgentCliError("NOT_FOUND", "共有フォルダが見つかりません。");
    const inWorkspace = overview.folders.filter((item) => item.workspaceId === selected.workspaceId);
    const ids = folderScopeIds(inWorkspace, folder, recursive);
    return {
      activeWorkspaceId: selected.workspaceId,
      workspaces: overview.workspaces.filter((item) => item.id === selected.workspaceId),
      folders: inWorkspace.filter((item) => ids.has(item.id) || item.parentFolderId === folder),
      files: overview.files.filter((item) =>
        item.workspaceId === selected.workspaceId && item.folderId !== null && ids.has(item.folderId)),
    };
  });
}

type CursorBindings = {
  catalog: string;
  hits: string;
};

function catalogBindingHash(
  query: string,
  scope: LibrarySearchScope,
  workspace: string | undefined,
  folder: string | undefined,
  recursive: boolean,
  excludeFileId: string | undefined,
  files: readonly FileMetadata[],
): string {
  return createHash("sha256").update(JSON.stringify([
    CURSOR_VERSION,
    query,
    scope,
    workspace ?? null,
    folder ?? null,
    recursive,
    excludeFileId ?? null,
    files.map((file) => file.fileId),
  ])).digest("hex");
}

function hitBindingHash(hits: readonly SharedSearchDocument[]): string {
  return createHash("sha256").update(JSON.stringify([
    CURSOR_VERSION,
    hits.map((hit) => [hit.fileId, hit.revision, hit.score]),
  ])).digest("hex");
}

function encodeCursor(bindings: CursorBindings, offset: number): string {
  return Buffer.from(JSON.stringify({
    v: CURSOR_VERSION,
    c: bindings.catalog,
    h: bindings.hits,
    o: offset,
  }), "utf8").toString("base64url");
}

function decodeCursor(value: string): { bindings: CursorBindings; offset: number } {
  if (!BASE64URL.test(value)) throw invalidCursor();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw invalidCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalidCursor();
  const record = parsed as Record<string, unknown>;
  if (
    record.v !== CURSOR_VERSION
    || typeof record.c !== "string"
    || !BINDING_HASH.test(record.c)
    || typeof record.h !== "string"
    || !BINDING_HASH.test(record.h)
    || !Number.isSafeInteger(record.o)
    || (record.o as number) < 0
  ) {
    throw invalidCursor();
  }
  return { bindings: { catalog: record.c, hits: record.h }, offset: record.o as number };
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareHits(a: SharedSearchDocument, b: SharedSearchDocument): number {
  if (b.score !== a.score) return b.score - a.score;
  const at = Date.parse(a.updatedAt);
  const bt = Date.parse(b.updatedAt);
  if (Number.isFinite(at) && Number.isFinite(bt) && bt !== at) return bt - at;
  return compareIds(a.fileId, b.fileId);
}

function isServerFailure(error: unknown): boolean {
  if (error instanceof CollaborationHttpError) return true;
  if (error instanceof AgentCliError) {
    if (error.code === DOCUMENT_UNSUPPORTED) return false;
    return failedRequest(error) !== undefined || SERVER_FAILURE_CODE.test(error.code);
  }
  if (error instanceof SyntaxError) return true;
  return error instanceof Error && TRANSPORT_FAILURE_MESSAGE.has(error.message);
}

function fileError(file: FileMetadata, error: unknown): SharedSearchFileError {
  if (error instanceof AgentCliError) {
    return {
      fileId: file.fileId,
      title: file.title,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: { ...error.details } } : {}),
    };
  }
  return {
    fileId: file.fileId,
    title: file.title,
    code: "DOCUMENT_UNREADABLE",
    message: UNREADABLE_MESSAGE,
  };
}

/**
 * Searches the visible shared catalog. The catalog is filtered before any snapshot is read, and only
 * files in the resolved scope are fetched. A page is selected from a deterministic order (relevance,
 * recency, then file ID); the opaque cursor is tied to the query, filters, and the ranked hit file
 * IDs, revisions and scores.
 */
export async function searchShared(
  library: SharedLibrary,
  query: string,
  options: SharedSearchOptions = {},
  onProgress?: (scanned: number, total: number) => void,
): Promise<SharedSearchResult> {
  if (typeof query !== "string" || !query.trim()) throw invalid("検索語を指定してください。");
  const scope = parseScope(options.scope);
  const limit = parseLimit(options.limit);
  const workspace = optionalId(options.workspace, "--workspace");
  const folder = optionalId(options.folder, "--folder");
  const recursive = options.recursive === true;
  if (recursive && folder === undefined) throw invalid("--recursive は --folder と一緒に指定してください。");
  const excludeFileId = optionalId(options["exclude-file-id"], "--exclude-file-id");
  const cursor = parseCursor(options.cursor);
  const decodedCursor = cursor === undefined ? undefined : decodeCursor(cursor);

  return library.run(async () => {
    const overview = await library.overview();

    if (workspace !== undefined && !overview.workspaces.some((item) => item.id === workspace)) {
      throw new AgentCliError("NOT_FOUND", "共有ワークスペースが見つかりません。");
    }
    let selectedFolder: FolderMetadata | undefined;
    if (folder !== undefined) {
      selectedFolder = overview.folders.find((item) => item.id === folder);
      if (!selectedFolder) throw new AgentCliError("NOT_FOUND", "共有フォルダが見つかりません。");
      if (workspace !== undefined && selectedFolder.workspaceId !== workspace) {
        throw new AgentCliError("NOT_FOUND", "指定した共有フォルダは、指定したワークスペースにありません。");
      }
    }

    const effectiveWorkspace = workspace ?? selectedFolder?.workspaceId;
    const folderIds = selectedFolder ? folderScopeIds(overview.folders, selectedFolder.id, recursive) : undefined;
    const files = overview.files.filter((file) => {
      if (effectiveWorkspace !== undefined && file.workspaceId !== effectiveWorkspace) return false;
      if (folderIds && (file.folderId === null || !folderIds.has(file.folderId))) return false;
      return file.fileId !== excludeFileId;
    }).sort((a, b) => compareIds(a.fileId, b.fileId));

    const catalogBinding = catalogBindingHash(
      query,
      scope,
      workspace,
      folder,
      recursive,
      excludeFileId,
      files,
    );
    if (decodedCursor && decodedCursor.bindings.catalog !== catalogBinding) throw invalidCursor();

    const total = files.length;
    let scanned = 0;
    const hits: SharedSearchDocument[] = [];
    const errors: SharedSearchFileError[] = [];

    for (const file of files) {
      try {
        const snapshot = await library.snapshot(file.fileId);
        const title = snapshot.document.metadata.title || file.title;
        const result = searchSigmaDocLibrary([{
          fileId: file.fileId,
          title,
          updatedAt: file.updatedAt,
          document: snapshot.document,
        }], query, { scope });
        const [document] = result.documents;
        if (document) {
          hits.push({
            ...document,
            workspaceId: file.workspaceId,
            folderId: file.folderId,
            nodeId: file.nodeId,
            revision: snapshot.revision,
            title,
            updatedAt: file.updatedAt,
          });
        }
      } catch (error) {
        if (isServerFailure(error)) throw error;
        errors.push(fileError(file, error));
      }
      scanned++;
      onProgress?.(scanned, total);
    }

    hits.sort(compareHits);
    const hitBinding = hitBindingHash(hits);
    if (decodedCursor && decodedCursor.bindings.hits !== hitBinding) throw invalidCursor();
    const bindings = { catalog: catalogBinding, hits: hitBinding };
    const offset = decodedCursor?.offset ?? 0;
    if (offset > hits.length) throw invalidCursor();

    const page = hits.slice(offset, offset + limit);
    const hasMore = offset + page.length < hits.length;
    const nextCursor = hasMore ? encodeCursor(bindings, offset + page.length) : undefined;

    return {
      query,
      scope,
      limit,
      documents: page,
      totalMatchingDocuments: hits.length,
      truncated: hasMore,
      hasMore,
      ...(nextCursor ? { nextCursor } : {}),
      scanned,
      total,
      unread: errors.length,
      errors,
    };
  });
}
