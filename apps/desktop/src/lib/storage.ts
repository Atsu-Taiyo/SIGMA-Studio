import { getAppRuntime } from "@/lib/runtime";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type {
  DocumentFileRecord,
  DocumentLoadResult,
  DocumentMetadata,
  StorageResult,
  WorkspaceInitializationResult,
  WorkspaceState,
} from "@/lib/runtime";
import type { SigmaDocument } from "@/features/document";
import type { DocumentVersionOrigin } from "@/lib/document-version-history";

const tWorkspace = createCurrentLocaleTranslator("workspace");

export const STORAGE_KEY = "sigma-studio:document";

export type {
  DocumentFileRecord,
  DocumentLoadResult,
  DocumentMetadata,
  StorageResult,
  WorkspaceInitializationResult,
  WorkspaceState,
};

declare const observedDocumentWriteBrand: unique symbol;

/**
 * A document payload and the file revision that the payload was derived from.
 *
 * Saving accepts only this envelope so a later metadata refresh cannot silently
 * lend a stale document a newer expectedRevision. Callers must capture the
 * revision at the same boundary where they adopt/build the document payload.
 */
export type ObservedDocumentWrite = Readonly<{
  fileId: string;
  document: SigmaDocument;
  observedRevision: number;
  [observedDocumentWriteBrand]: true;
}>;

export function createObservedDocumentWrite(input: {
  fileId: string;
  document: SigmaDocument;
  observedRevision: number;
}): ObservedDocumentWrite {
  if (!Number.isInteger(input.observedRevision) || input.observedRevision < 0) {
    throw new Error(tWorkspace("error.invalidRevision"));
  }
  return input as ObservedDocumentWrite;
}

/**
 * @deprecated 保存経路は runtime (desktop: IPC / web: IndexedDB) の非同期APIです。
 */
export function loadSavedDocument(): SigmaDocument | null {
  return null;
}

/**
 * @deprecated 保存経路は ObservedDocumentWrite の保存です。
 */
export function saveDocument(document: SigmaDocument): StorageResult {
  void document;
  return { ok: false, error: tWorkspace("error.storageRuntimeMissing") };
}

/**
 * @deprecated 教材の正本を localStorage に置くことはありません (web は IndexedDB)。
 */
export function clearSavedDocument(): void {
}

export async function initializeDocumentWorkspace(): Promise<WorkspaceInitializationResult> {
  return getRuntimeLibrary().initializeWorkspace();
}

export async function listSavedDocuments(): Promise<DocumentMetadata[]> {
  return getRuntimeLibrary().listFiles();
}

export async function loadDocumentByFileId(fileId: string): Promise<SigmaDocument | null> {
  return getRuntimeLibrary().loadDocument(fileId);
}

export async function loadDocumentByFileIdWithRecovery(fileId: string): Promise<DocumentLoadResult> {
  return getRuntimeLibrary().loadDocumentWithRecovery(fileId);
}

/**
 * @deprecated Desktop runtime の正本IDは fileId です。新しい呼び出しでは loadDocumentByFileId を使ってください。
 */
export async function loadDocumentById(docId: string): Promise<SigmaDocument | null> {
  return loadDocumentByFileId(docId);
}

export async function saveDocumentRecord(
  write: ObservedDocumentWrite,
  options: { origin?: DocumentVersionOrigin } = {},
): Promise<StorageResult> {
  return getRuntimeLibrary().saveDocument(write.fileId, write.document, {
    expectedRevision: write.observedRevision,
    origin: options.origin,
  });
}

export async function listDocumentVersions(fileId: string) {
  return getRuntimeLibrary().listDocumentVersions(fileId);
}

export async function getDocumentVersion(fileId: string, versionId: string) {
  return getRuntimeLibrary().getDocumentVersion(fileId, versionId);
}

export async function captureDocumentVersion(
  write: ObservedDocumentWrite,
  origin: DocumentVersionOrigin = "restore-backup",
) {
  return getRuntimeLibrary().captureDocumentVersion(write.fileId, write.document, {
    expectedRevision: write.observedRevision,
    origin,
  });
}

/** D3: 作成時点の UI 言語で題名を焼く (既定値は呼び出しごとに評価される)。 */
export async function createNewDocument(title = tWorkspace("untitledMaterial"), location: Pick<DocumentMetadata, "workspaceId" | "folderId"> | undefined = undefined): Promise<DocumentFileRecord> {
  return getRuntimeLibrary().createDocument({ title, ...location });
}

export async function createDocumentFromSigmaDocument(document: SigmaDocument, location: Pick<DocumentMetadata, "workspaceId" | "folderId"> | undefined = undefined): Promise<DocumentFileRecord> {
  return getRuntimeLibrary().createFileFromDocument({ document, ...location });
}

export async function duplicateDocument(fileId: string): Promise<DocumentFileRecord> {
  return getRuntimeLibrary().duplicateFile(fileId);
}

export async function deleteDocument(fileId: string, options?: { expectedRevision: number }): Promise<StorageResult> {
  return getRuntimeLibrary().deleteFile(fileId, options);
}

// この画面の「開いている教材」の記録は、作った順に 1 つずつ書く。保存先は順番を守らない
// (ログイン中の一覧はアカウントと教材一覧を待ってから書く) ので、続けて送ると後の記録が
// 先に書かれ、古い記録 (起動時のものなど) が利用者の切り替えを上書きする。
let workspaceSaveQueue: Promise<unknown> = Promise.resolve();

export async function saveWorkspaceState(state: WorkspaceState): Promise<StorageResult> {
  const saved = workspaceSaveQueue.then(() => getRuntimeLibrary().saveWorkspace(state));
  workspaceSaveQueue = saved.catch(() => undefined);
  return saved;
}

/** 保存先は desktop / web のどちらでも 1 つに解決される (`getAppRuntime`)。 */
function getRuntimeLibrary() {
  return getAppRuntime().library;
}
