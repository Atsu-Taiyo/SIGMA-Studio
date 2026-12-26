"use client";

import type { ImportOutcome } from "@/components/transfer/ImportDialog";
import { convertImportFile } from "@/components/transfer/import-files";
import type { ImportPlace } from "@/components/transfer/import-kinds";
import { normalizeNewFileName } from "@/lib/file-name";

import { useEffect, useState, type RefObject } from "react";
import { ensurePageLayout, pruneUnusedDocumentOverlayAssets, type DocumentBlockClock, type DocumentBlockIdFactory, type SigmaDocument } from "@/features/document";
import type { EditorSaveState } from "@/features/editor-state/types";
import { writeTextToClipboard } from "@/lib/clipboard-text";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import { serializeDocumentText } from "@/lib/document-text-transfer";
import { resolveDocumentTitle } from "@/lib/document-title";
import { withoutLostReferences } from "@/lib/object-references";
import { withoutLostVideos } from "@/lib/notebook-video";
import { withoutLostBookmarks } from "@/lib/page-bookmarks";
import type { Translate } from "@/lib/i18n";
import { takeImportNotes } from "@/lib/import-notes";
import type { SigmaDocumentRecoveryIssue } from "@/lib/sigma-doc-schema";
import { createDocumentFromSigmaDocument, type DocumentFileRecord } from "@/lib/storage";
import { useExtensionImport } from "../extensions/use-extension-import";
import { shareFile, tellApp } from "../notebook/host";
import type { PreparedDocumentImport } from "./document-file-import";
import type { EmbeddedEditorHost } from "./document-lifecycle-types";
import type { RunDocumentReplacement } from "./document-replacement-gate";
import type { DesktopExternalDocument, DesktopMaterialLinkSource } from "@/types/desktop";
import type { ExtensionImportIssue } from "@/lib/extension-contracts";
import { isMaterialLinkFailure, type MaterialLinkFailure } from "@/lib/material-link";
import { canInsertProblemsInto } from "@/lib/problem-library-insert";
import type { ProblemInsertResult } from "../ProblemLibraryDialog";
import { loadCreatedMaterialNotice, type CreatedMaterialNotice } from "./new-material-destination";

/** sigma ファイルに付ける名前。`name` は、器が教材に付けている名前。どちらも無ければ、中身から決めた題名を使う。 */
export function sigmaFileName(document: SigmaDocument, name?: string): string {
  return `${normalizeNewFileName(name || resolveDocumentTitle(document, "lesson"))}.sigma`;
}

/** 出力の結果。取りやめたときは `done` も `error` も無い。 */
export interface OutputResult { done?: true; error?: string }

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
  activeFileId: string;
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
  /** 開いている教材の、選んでいる所の後 (無ければ末尾) に中身を入れる。 */
  insertIntoDocument(source: SigmaDocument): Promise<ProblemInsertResult>;
  /** リンクから開いた教材の置き場所と配り元を示す (新規教材と同じダイアログ)。 */
  showCreatedMaterialLocation?(notice: CreatedMaterialNotice): void;
  showMaterialLinkFailure?(failure: MaterialLinkFailureNotice): void;
  DOCUMENT_BLOCK_OPERATION_PORTS: DocumentBlockClock & DocumentBlockIdFactory;
  tEditor: Translate<"editor">;
  tChrome: Translate<"chrome">;
}

/** 教材の取り込みと、ファイル・テキストへの出力。SigmaDoc の保存・切替は既存境界へ渡す。 */
export function useDocumentFileCommands({
  confirmIncompleteCopy, recordUnsupportedFile, documentRef, exportDocument, embeddedHostRef, workspaceReady, activeFileId, flushOverlayChanges,
  openCreatedDocument, runDocumentReplacement,
  setOpenFileIds, setActiveFileId, setActiveMenu, setSaveState, setStatusMessage,
  announceRecovery, insertIntoDocument, showCreatedMaterialLocation, showMaterialLinkFailure, DOCUMENT_BLOCK_OPERATION_PORTS, tEditor, tChrome,
}: DocumentFileCommandOptions) {

  // 拡張機能の取り込みが添えた所見。ある間だけ結果の通知を出す。
  const [importNotice, setImportNotice] = useState<ExtensionImportIssue[] | null>(null);

  // 教材一覧で取り込んだ教材は、ここで開く。取り込んだときに分かったことも、ここで取り込んだときと同じ所に見せる。
  useEffect(() => {
    if (!workspaceReady) return;
    const timer = window.setTimeout(() => {
      const notes = takeImportNotes(activeFileId);
      if (!notes) return;
      announceRecovery(notes.recoveryIssues);
      if (notes.importIssues) setImportNotice(notes.importIssues);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [workspaceReady, activeFileId, announceRecovery]);

  // テキストはクリップボードへ直接入れ、拒否されたときだけ手で選ぶ面 (テキストを保持) を出す。
  const [documentTextCopyFallback, setDocumentTextCopyFallback] = useState<string | null>(null);

  /**
   * 出力する教材のテキスト。もう無い物の参照・動画・しおりは外す (教材そのものでは、元に戻すと要るので残す)。
   * 欠けたままの複製を利用者が断ったときは null。
   */
  const readDocumentText = async (): Promise<string | null> => {
    if (confirmIncompleteCopy && !(await confirmIncompleteCopy())) return null;
    flushOverlayChanges();
    const copy = withoutLostBookmarks(withoutLostVideos(withoutLostReferences(exportDocument ? await exportDocument() : documentRef.current)));
    const contents = embeddedHostRef.current?.contents;
    return contents ? contents(pruneUnusedDocumentOverlayAssets(ensurePageLayout(copy))) : serializeDocumentText(copy);
  };

  /** 教材を sigma ファイルにする。 */
  const exportJson = async (): Promise<OutputResult> => {
    try {
      const data = await readDocumentText();
      if (data === null) return {};
      const suggestedName = sigmaFileName(documentRef.current, embeddedHostRef.current?.name);
      const bridge = getDesktopBridge();
      if (!bridge) {
        await shareFile(new Blob([data], { type: "application/json" }), suggestedName);
        return { done: true };
      }
      const saved = await bridge.file.saveSigmaDoc({ suggestedName, data });
      if (!saved) return {};
      setStatusMessage(tEditor("status.savedTo", { path: saved.filePath }));
      return { done: true };
    } catch (error) {
      return { error: ipcFailureReason(error) || tEditor("status.saveFailed") };
    }
  };

  /** 教材をファイルではなくクリップボードのテキストとして持ち出す。チャットやメールへそのまま貼れる。 */
  const copyDocumentText = async (): Promise<OutputResult> => {
    try {
      const text = await readDocumentText();
      if (text === null) return {};
      const copyText = embeddedHostRef.current?.copyText;
      const copied = copyText ? await copyText(text).then(() => true, () => false) : await writeTextToClipboard(text);
      if (copied) {
        const message = tEditor("status.documentTextCopied");
        setStatusMessage(message);
        if (embeddedHostRef.current?.notebook) tellApp(message);
      }
      // 権限で書けなかったときは行き止まりにせず、手で選べる面に同じテキストを出す。
      else setDocumentTextCopyFallback(text);
      return { done: true };
    } catch {
      return { error: tEditor("status.saveFailed") };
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

  /** 「取り込む」の1件。入れられなかった理由は、押したダイアログへ返す。 */
  const importFile = async (file: File, place: ImportPlace, report: (progress: string) => void, signal: AbortSignal): Promise<ImportOutcome> => {
    try {
      const prepared = await convertImportFile(file, DOCUMENT_BLOCK_OPERATION_PORTS, tEditor, report);
      if (signal.aborted) return "cancelled";
      if (place === "fresh") return await completeImport(prepared);
      const words = embeddedHostRef.current?.notebook ? "transfer.import.note" : "transfer.import";
      // 読み取り専用で開く教材と、紙面の座標が正本の教材は、本文へ混ぜると元の形が壊れる。
      if (prepared.unsupportedSource || !canInsertProblemsInto(prepared.document)) {
        return { error: tChrome(`${words}.freshOnly`), freshOnly: true };
      }
      const inserted = await insertIntoDocument(prepared.document);
      if (inserted === "figures") return { error: tChrome(`${words}.freshOnly`), freshOnly: true };
      if (inserted === "failed") return { error: tChrome(`${words}.hereFailed`) };
      setStatusMessage(tEditor(prepared.successMessageKey));
      announceRecovery(prepared.recoveryIssues);
      return "imported";
    } catch (error) {
      return { error: ipcFailureReason(error) || tEditor("status.fileReadFailed") };
    }
  };

  const importDocumentFileWithResult = async (file: File): Promise<"imported" | "cancelled" | "error"> => {
    try {
      return await completeImport(await convertImportFile(file, DOCUMENT_BLOCK_OPERATION_PORTS, tEditor, setStatusMessage));
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.fileReadFailed"));
      return "error";
    }
  };

  const { runExtension, ...extensionImport } = useExtensionImport({ open: completeImport, ports: DOCUMENT_BLOCK_OPERATION_PORTS, tEditor });
  /** 拡張機能の項目を実行する。ファイル選択中も状態表示を出し、選ばなかったときは消す。 */
  const runExtensionItem = (extensionId: string, itemId: string) => {
    const running = runExtension(extensionId, itemId);
    if (!running) return;
    setActiveMenu(null);
    setStatusMessage(tEditor("extensions.run.running"));
    void running.then((outcome) => {
      if (outcome.result === "imported") return;
      if (outcome.result === "failed") setSaveState("error");
      setStatusMessage(outcome.result === "cancelled" ? "" : outcome.message);
    });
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

  return {
    importNotice, setImportNotice, runExtensionItem, ...extensionImport,
    documentTextCopyFallback, setDocumentTextCopyFallback, exportJson, copyDocumentText, importFile, openExternalDocument, importDocumentFileWithResult,
  };
}
