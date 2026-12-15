"use client";

import { normalizeNewFileName } from "@/lib/file-name";

import { useEffect, useRef, useState, type RefObject } from "react";
import { ensurePageLayout, type DocumentBlockClock, type DocumentBlockIdFactory, type SigmaDocument } from "@/features/document";
import type { EditorSaveState } from "@/features/editor-state/types";
import { writeTextToClipboard } from "@/lib/clipboard-text";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { serializeDocumentText } from "@/lib/document-text-transfer";
import { downloadBlobInBrowser } from "@/lib/download-file";
import { resolveDocumentTitle } from "@/lib/document-title";
import type { Translate } from "@/lib/i18n";
import { createId } from "@/lib/id";
import type { SigmaDocumentRecoveryIssue } from "@/lib/sigma-doc-schema";
import { createDocumentFromSigmaDocument, type DocumentFileRecord } from "@/lib/storage";
import { fileFromDesktopImport, planDocumentFileImport, prepareDocumentFileImport, prepareExtensionDocumentImport, type PreparedDocumentImport } from "./document-file-import";
import type { EmbeddedEditorHost } from "./document-lifecycle-types";
import type { RunDocumentReplacement } from "./document-replacement-gate";
import type { DesktopExternalDocument, DesktopMaterialLinkSource } from "@/types/desktop";
import { getExtensionBridge, type ExtensionImportIssue, type FolderImportProgress, type FolderImportResult } from "@/lib/extension-contracts";
import { isMaterialLinkFailure, type MaterialLinkFailure } from "@/lib/material-link";
import { loadCreatedMaterialNotice, type CreatedMaterialNotice } from "./new-material-destination";

/** 公開サイトのリンクで教材を開けなかったときに見せるもの。 */
export interface MaterialLinkFailureNotice {
  reason: MaterialLinkFailure;
  /** 配り元のホスト名。読めないリンクでは空。 */
  host: string;
}

export interface DocumentFileCommandOptions {
  confirmIncompleteCopy?(): Promise<boolean>;
  recordUnsupportedFile?(fileId: string, unsupported: boolean): void;
  documentRef: RefObject<SigmaDocument>;
  exportDocument?: () => Promise<SigmaDocument>;
  embeddedHostRef: RefObject<EmbeddedEditorHost | undefined>;
  workspaceReady: boolean;
  isDesktopApp: boolean;
  flushOverlayChanges(): void;
  /** 今の教材を保存し、作った教材を開く。保存から開き終わるまで入力を断る (MISS.md R36)。保存できなければ null。 */
  openCreatedDocument(params: {
    saveFirst: boolean;
    create: () => Promise<DocumentFileRecord>;
    status: string;
  }): Promise<DocumentFileRecord | null>;
  /** 文書の差し替えの入口。埋め込みのときは取り込んだ文書をそのまま入れる。 */
  runDocumentReplacement: RunDocumentReplacement<SigmaDocument>;
  setOpenFileIds(fileIds: string[]): void;
  setActiveFileId(fileId: string): void;
  setActiveMenu(menu: null): void;
  setSaveState(state: EditorSaveState): void;
  setStatusMessage(message: string): void;
  announceRecovery(issues: SigmaDocumentRecoveryIssue[]): void;
  /** リンクから開いた教材の置き場所と配り元を示す (新規教材と同じダイアログ)。 */
  showCreatedMaterialLocation?(notice: CreatedMaterialNotice): void;
  showMaterialLinkFailure?(failure: MaterialLinkFailureNotice): void;
  DOCUMENT_BLOCK_OPERATION_PORTS: DocumentBlockClock & DocumentBlockIdFactory;
  tEditor: Translate<"editor">;
}

/** ファイル選択と取り込み用 UI 状態を持ち、SigmaDoc の保存・切替は既存境界へ渡す。 */
export function useDocumentFileCommands({
  confirmIncompleteCopy, recordUnsupportedFile, documentRef, exportDocument, embeddedHostRef, workspaceReady, isDesktopApp, flushOverlayChanges,
  openCreatedDocument, runDocumentReplacement,
  setOpenFileIds, setActiveFileId, setActiveMenu, setSaveState, setStatusMessage,
  announceRecovery, showCreatedMaterialLocation, showMaterialLinkFailure, DOCUMENT_BLOCK_OPERATION_PORTS, tEditor,
}: DocumentFileCommandOptions) {

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const otherImportInputRef = useRef<HTMLInputElement | null>(null);
  // 拡張機能の取り込みが添えた所見。ある間だけ結果の通知を出す。
  const extensionImportBusyRef = useRef(false);
  const progressSubscription = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => { progressSubscription.current?.(); progressSubscription.current = undefined; }, []);
  const [extensionImportBusy, setExtensionImportBusy] = useState(false);
  const [folderProgress, setFolderProgress] = useState<FolderImportProgress | null>(null);
  const [folderResult, setFolderResult] = useState<FolderImportResult | null>(null);
  const [importNotice, setImportNotice] = useState<ExtensionImportIssue[] | null>(null);

  // 教材のテキスト受け渡し。取り込みは貼り付け面を開くだけ、書き出しは
  // クリップボードへ直接入れ、拒否されたときだけ手で選ぶ面 (テキストを保持) を出す。
  const [textImportOpen, setTextImportOpen] = useState(false);

  const [documentTextCopyFallback, setDocumentTextCopyFallback] = useState<string | null>(null);

  const exportJson = async () => {
    if (confirmIncompleteCopy && !(await confirmIncompleteCopy())) return;
    flushOverlayChanges();
    let document: SigmaDocument;
    try { document = exportDocument ? await exportDocument() : documentRef.current; }
    catch { setStatusMessage(tEditor("status.saveFailed")); return; }
    const data = serializeDocumentText(document);
    const suggestedName = `${normalizeNewFileName(resolveDocumentTitle(documentRef.current, "lesson"))}.sigma`;
    const bridge = getDesktopBridge();
    if (bridge) {
      try {
        const result = await bridge.file.saveSigmaDoc({ suggestedName, data });
        if (result) {
          setStatusMessage(tEditor("status.savedTo", { path: result.filePath }));
        }
      } catch (error) {
        setSaveState("error");
        setStatusMessage(error instanceof Error ? error.message : tEditor("status.saveFailed"));
      }
      return;
    }
    try {
      downloadBlobInBrowser(new Blob([data], { type: "application/json" }), suggestedName);
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.saveFailed"));
    }
  };

  /**
   * 教材をファイルではなくクリップボードのテキストとして持ち出す。
   * チャットやメールへそのまま貼れるので、書き出し先を選ぶ手数が要らない。
   */
  const copyDocumentText = async () => {
    setActiveMenu(null);
    if (confirmIncompleteCopy && !(await confirmIncompleteCopy())) return;
    flushOverlayChanges();
    let document: SigmaDocument;
    try { document = exportDocument ? await exportDocument() : documentRef.current; }
    catch { setStatusMessage(tEditor("status.saveFailed")); return; }
    const text = serializeDocumentText(document);
    if (await writeTextToClipboard(text)) {
      setStatusMessage(tEditor("status.documentTextCopied"));
      return;
    }
    // 権限で書けなかったときは行き止まりにせず、手で選べる面に同じテキストを出す。
    setDocumentTextCopyFallback(text);
  };

  const openTextImportDialog = () => {
    setActiveMenu(null);
    setTextImportOpen(true);
  };

  const openDocumentViaDesktop = async () => {
    const bridge = getDesktopBridge();
    // Web 版にはネイティブのファイルピッカーが無い。取り込みと同じ隠しinputへ回す
    // (何も起きないままだと「開く」が壊れているようにしか見えない)。
    if (!bridge) {
      importInputRef.current?.click();
      return;
    }
    try {
      const result = await bridge.file.openSigmaDoc();
      if (!result) {
        return;
      }
      const baseName = result.filePath.split(/[\\/]/).pop() ?? "document.sigmadoc.json";
      const file = new File([result.data], baseName, { type: "application/json" });
      await importDocumentFile(file);
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.fileOpenFailed"));
    }
  };

  const openImportDocumentViaDesktop = async () => {
    const bridge = getDesktopBridge();
    if (!bridge?.file.openImportDocument) {
      importInputRef.current?.click();
      return;
    }
    try {
      const result = await bridge.file.openImportDocument();
      if (!result) {
        return;
      }
      await importDocumentFile(fileFromDesktopImport(result));
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.fileReadFailed"));
    }
  };

  /** 変換済みの教材を、別の教材として開く。保存の確認で止まったとき・入口が差し替えをやめたときは取り込まず "cancelled"。 */
  const completeImport = async (prepared: PreparedDocumentImport): Promise<"imported" | "cancelled"> => {
    const { document: importedDocument, recoveryIssues, successMessageKey, importIssues } = prepared;
    if (embeddedHostRef.current) {
      // 変換が終わらずに入口がやめたら取り込まない (案内は入口が出した)。
      const opened = await runDocumentReplacement("open", async ({ replace }) => { replace(importedDocument, undefined, null); return true; });
      if (!opened) return "cancelled";
      recordUnsupportedFile?.(importedDocument.docId, Boolean(prepared.unsupportedSource));
      setOpenFileIds([importedDocument.docId]);
      setActiveFileId(importedDocument.docId);
      setSaveState("saved");
      setStatusMessage(tEditor(successMessageKey));
      announceRecovery(recoveryIssues);
      if (importIssues) setImportNotice(importIssues);
      return "imported";
    }
    const importedRecord = await openCreatedDocument({
      saveFirst: workspaceReady,
      create: () => prepared.unsupportedSource
        ? createDocumentFromSigmaDocument(importedDocument, { unsupportedSource: prepared.unsupportedSource })
        : createDocumentFromSigmaDocument(importedDocument),
      status: tEditor(successMessageKey),
    });
    if (!importedRecord) {
      return "cancelled";
    }
    announceRecovery(recoveryIssues);
    if (importIssues) setImportNotice(importIssues);
    return "imported";
  };

  const importDocumentFileWithResult = async (file: File): Promise<"imported" | "cancelled" | "error"> => {
    try {
      const request = planDocumentFileImport(file);
      const bridge = getDesktopBridge();
      const importPdf = bridge?.file.importPdf;
      return await completeImport(await prepareDocumentFileImport(request, {
        ...DOCUMENT_BLOCK_OPERATION_PORTS,
        createDocumentId: () => createId("doc"),
        defaultTitle: () => tEditor("status.importedDocumentTitle"),
        ...(importPdf ? {
          pdfImporter: { importPdf: (bytes, onProgress) => importPdf(bytes, onProgress) },
          onPdfProgress: (progress) => setStatusMessage(tEditor("status.pdfConverting", { page: progress.page, pageCount: progress.pageCount })),
        } : {}),
      }));
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.fileReadFailed"));
      return "error";
    }
  };

  /**
   * 拡張機能のメニュー項目を実行する。ファイルの選択・変換はホストが行い、ここは結果を教材として開くだけ。
   * ファイル選択中も状態表示を出し、選ばなかったときは消す。
   */
  const runExtensionItem = (extensionId: string, itemId: string) => {
    const bridge = getExtensionBridge();
    if (!bridge || extensionImportBusyRef.current) return;
    extensionImportBusyRef.current = true;
    setExtensionImportBusy(true);
    setFolderProgress(null);
    setFolderResult(null);
    setActiveMenu(null);
    setStatusMessage(tEditor("extensions.run.running"));
    const unsubscribe = bridge.onFolderProgress?.(setFolderProgress);
    progressSubscription.current = unsubscribe;
    void (async () => {
      try {
        const result = await bridge.run(extensionId, itemId);
        if (!result.ok) {
          setStatusMessage(result.error === "canceled" ? "" : tEditor(`extensions.run.error.${result.error}`));
          return;
        }
        if ("kind" in result && result.kind === "folder") {
          setFolderResult(result);
          setStatusMessage(tEditor("extensions.folder.summary", result.counts));
          return;
        }
        if (!("document" in result)) return;
        const prepared = prepareExtensionDocumentImport(result, {
          ...DOCUMENT_BLOCK_OPERATION_PORTS,
          createDocumentId: () => createId("doc"),
          defaultTitle: () => tEditor("status.importedDocumentTitle"),
        });
        if ((await completeImport(prepared)) === "cancelled") setStatusMessage("");
      } catch (error) {
        setSaveState("error");
        setStatusMessage(error instanceof Error ? error.message : tEditor("extensions.run.error.import-failed"));
      } finally {
        unsubscribe?.();
        if (progressSubscription.current === unsubscribe) progressSubscription.current = undefined;
        setFolderProgress(null);
        extensionImportBusyRef.current = false;
        setExtensionImportBusy(false);
      }
    })();
  };

  const importDocumentFile = async (file: File) => {
    await importDocumentFileWithResult(file);
  };

  /**
   * 公開サイトのリンク (`sigma-studio://open?url=…`) から main が取った教材。今の教材を保存してから、main が
   * このPCだけの個人用ワークスペースに新しい教材として作る (既存の教材は上書きせず、共有しているワークスペースにも
   * 作らない。教材の中身と置き場所は main が決め、renderer は id で頼むだけ)。開いたら教材自身の題名と配り元を
   * 見せ、開けなかったときは理由を見せる。保存できずに止まったときは false で、リンクは次の機会まで残る。
   */
  const openLinkedDocument = async (pending: DesktopExternalDocument, source: DesktopMaterialLinkSource): Promise<boolean> => {
    if (pending.error !== undefined) {
      const reason = isMaterialLinkFailure(pending.error) ? pending.error : "network";
      if (showMaterialLinkFailure) showMaterialLinkFailure({ reason, host: source.host });
      else setStatusMessage(tEditor(`materialLink.failure.${reason}`));
      return true;
    }
    const createLinkedMaterial = getDesktopBridge()?.file.createLinkedMaterial;
    if (embeddedHostRef.current || !createLinkedMaterial) {
      setStatusMessage(tEditor("status.embeddedHostOwnsCreate"));
      return true;
    }
    try {
      const record = await openCreatedDocument({
        saveFirst: workspaceReady,
        status: tEditor("status.jsonImported"),
        create: async () => {
          const created = await createLinkedMaterial(pending.id);
          return {
            fileId: created.file.fileId,
            ...(created.readOnlyReason ? { readOnlyReason: created.readOnlyReason } : {}),
            metadata: created.file,
            document: ensurePageLayout(created.document),
            ...(created.recoveryIssues ? { recoveryIssues: created.recoveryIssues } : {}),
          };
        },
      });
      if (!record) return false;
      announceRecovery(record.recoveryIssues ?? []);
      showCreatedMaterialLocation?.(await loadCreatedMaterialNotice(record.metadata, { kind: "link", origin: "default", sourceHost: source.host }));
      return true;
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.createFailed"));
      return true;
    }
  };

  const openExternalDocument = async (pending: DesktopExternalDocument): Promise<boolean> => {
    if (pending.source) return openLinkedDocument(pending, pending.source);
    if (pending.error !== undefined) {
      setStatusMessage(`${tEditor("status.fileReadFailed")}: ${pending.filePath}\n${pending.error}`);
      return true;
    }
    const baseName = pending.filePath.split(/[\\/]/).pop() ?? "document.sigma";
    // Invalid OS-open requests are consumed once; a cancelled save stays pending.
    return (await importDocumentFileWithResult(new File([pending.data], baseName, { type: "application/json" }))) !== "cancelled";
  };

  const openImportDialog = () => {
    setActiveMenu(null);
    if (isDesktopApp) {
      void openImportDocumentViaDesktop();
      return;
    }
    importInputRef.current?.click();
  };

  const openOtherImportDialog = () => {
    setActiveMenu(null);
    const bridge = getDesktopBridge();
    if (isDesktopApp && bridge?.file.openImportOtherDocument) {
      void (async () => {
        try {
          const result = await bridge.file.openImportOtherDocument!();
          if (!result) {
            return;
          }
          await importDocumentFile(fileFromDesktopImport(result, "document.pptx"));
        } catch (error) {
          setSaveState("error");
          setStatusMessage(error instanceof Error ? error.message : tEditor("status.fileReadFailed"));
        }
      })();
      return;
    }
    otherImportInputRef.current?.click();
  };

  return {
    importNotice, setImportNotice, runExtensionItem, extensionImportBusy, folderProgress, folderResult, setFolderResult,
    importInputRef, otherImportInputRef, textImportOpen, setTextImportOpen, documentTextCopyFallback, setDocumentTextCopyFallback, exportJson, copyDocumentText, openTextImportDialog, openDocumentViaDesktop, openExternalDocument, importDocumentFile, importDocumentFileWithResult, openImportDialog, openOtherImportDialog,
  };
}
