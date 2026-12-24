"use client";

import { useEffect, useRef, useState } from "react";

import { prepareExtensionDocumentImport, type PreparedDocumentImport } from "@/components/editor/editor-shell/document-file-import";
import type { DocumentBlockClock, DocumentBlockIdFactory } from "@/features/document";
import { getExtensionBridge, type ExtensionBridge, type FolderImportProgress, type FolderImportResult } from "@/lib/extension-contracts";
import type { Translate } from "@/lib/i18n";
import { createId } from "@/lib/id";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";

/** 実行の結末。`message` は利用者に見せる文。 */
export type ExtensionRunOutcome =
  | { result: "imported" }
  | { result: "cancelled" }
  /** `folder` はフォルダをまとめて変換した (内訳は `folderResult`)、`refused` は拡張機能が断った、`failed` は教材にできなかった。 */
  | { result: "folder" | "refused" | "failed"; message: string };

interface ExtensionImportOptions {
  /** 変換済みの教材を作って開く。やめたときは "cancelled"。 */
  open(prepared: PreparedDocumentImport): Promise<"imported" | "cancelled">;
  ports: DocumentBlockClock & DocumentBlockIdFactory;
  tEditor: Translate<"editor">;
}

/**
 * 拡張機能の項目を1件ずつ実行する。ファイルの選択・変換はホストが行い、ここは結果を教材として開くだけ。
 * 編集画面と教材一覧で同じものを使い、違うのは開き方 (`open`) と、結末の見せ方だけ。
 */
export function useExtensionImport({ open, ports, tEditor }: ExtensionImportOptions) {
  const busyRef = useRef(false);
  const progressSubscription = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => { progressSubscription.current?.(); progressSubscription.current = undefined; }, []);
  const [extensionImportBusy, setExtensionImportBusy] = useState(false);
  const [folderProgress, setFolderProgress] = useState<FolderImportProgress | null>(null);
  const [folderResult, setFolderResult] = useState<FolderImportResult | null>(null);

  const run = async (bridge: ExtensionBridge, extensionId: string, itemId: string): Promise<ExtensionRunOutcome> => {
    busyRef.current = true;
    setExtensionImportBusy(true);
    setFolderProgress(null);
    setFolderResult(null);
    const unsubscribe = bridge.onFolderProgress?.(setFolderProgress);
    progressSubscription.current = unsubscribe;
    try {
      const result = await bridge.run(extensionId, itemId);
      if (!result.ok) {
        return result.error === "canceled" ? { result: "cancelled" }
          : { result: "refused", message: tEditor(`extensions.run.error.${result.error}`) };
      }
      if (!("document" in result)) {
        setFolderResult(result);
        return { result: "folder", message: tEditor("extensions.folder.summary", result.counts) };
      }
      return {
        result: await open(prepareExtensionDocumentImport(result, {
          ...ports,
          createDocumentId: () => createId("doc"),
          defaultTitle: () => tEditor("status.importedDocumentTitle"),
        })),
      };
    } catch (error) {
      return { result: "failed", message: ipcFailureReason(error) || tEditor("extensions.run.error.import-failed") };
    } finally {
      unsubscribe?.();
      if (progressSubscription.current === unsubscribe) progressSubscription.current = undefined;
      setFolderProgress(null);
      busyRef.current = false;
      setExtensionImportBusy(false);
    }
  };

  /** 始めたら、その結末。前の取り込みが終わっていないときと、拡張機能の無い版では、始めずに null。 */
  const runExtension = (extensionId: string, itemId: string): Promise<ExtensionRunOutcome> | null => {
    const bridge = getExtensionBridge();
    return bridge && !busyRef.current ? run(bridge, extensionId, itemId) : null;
  };

  return { runExtension, extensionImportBusy, folderProgress, folderResult, setFolderResult };
}
