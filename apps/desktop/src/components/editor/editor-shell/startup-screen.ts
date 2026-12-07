import type { DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import type { SigmaDocument } from "@/features/document";
import type { StorageResult } from "@/lib/storage";
import type { WorkspaceLayoutV2 } from "@/lib/workspace-tab-groups";
import type { SaveState } from "./types";

/** 起動の処理が画面に結果を出す部品。起動の処理には渡さず、関門 (`StartupScreenGate.present`) の中でだけ使わせる。 */
export interface StartupScreenPorts {
  activateDocument: (document: SigmaDocument, fileId: string, openFileIds: string[], revision: number) => void;
  installLayout: (layout: WorkspaceLayoutV2) => void;
  enterDocumentOpenFailureState: (failure: DocumentOpenFailure, fileIds: string[]) => Promise<void>;
  saveWorkspaceState: (state: { openFileIds: string[]; activeFileId: string }) => Promise<StorageResult>;
  setSaveState: (state: SaveState) => void;
  setStatusMessage: (message: string) => void;
}

export type StartupShow = (screen: StartupScreenPorts) => void | Promise<void>;

export interface StartupScreenGate {
  /** 起動の処理を始めてから、利用者が別の教材を開いたか (表示する教材を差し替えた回数が変わったか)。 */
  userOpenedAnother(): boolean;
  /**
   * 利用者がまだ別の教材を開いていなければ、`show` で結果を出して true を返す。開いていたら何も出さずに
   * false を返す。`show` の中で起動の処理が自分で教材を出した分は、利用者が開いたものとは数えない。
   */
  present(show: StartupShow): Promise<boolean>;
}

/** 起動のたびに関門を開く。画面に出す部品は、関門の `present` からしか渡らない。 */
export type OpenStartupScreen = () => StartupScreenGate;

/**
 * 起動の処理が画面に結果を出す唯一の関門。
 *
 * 起動の処理が教材を読み込むあいだにスプラッシュが消え (最大 3.5 秒)、利用者がタブから別の教材を開くことが
 * ある。その後で起動の処理の結果 (選んだ教材・開けなかった案内・新しい教材・タブ一覧・状態の文) を出すと、
 * 利用者の切り替えが取り消される。起動の処理はこの関門しか受け取らないので、経路を足しても、関門を通らずに
 * 画面へ出すことはできない。
 */
export function openStartupScreen(ports: StartupScreenPorts, getShownDocumentGeneration: () => number): StartupScreenGate {
  let generation = getShownDocumentGeneration();
  const userOpenedAnother = () => getShownDocumentGeneration() !== generation;
  // 起動の処理が自分で教材を出すと回数が増える。それは利用者の操作ではないので、出した直後に数え直す。
  const own: StartupScreenPorts = {
    ...ports,
    activateDocument: (...args) => {
      ports.activateDocument(...args);
      generation = getShownDocumentGeneration();
    },
    enterDocumentOpenFailureState: (...args) => {
      const entered = ports.enterDocumentOpenFailureState(...args);
      generation = getShownDocumentGeneration();
      return entered;
    },
  };
  return {
    userOpenedAnother,
    async present(show) {
      if (userOpenedAnother()) return false;
      await show(own);
      return true;
    },
  };
}
