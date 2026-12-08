import type { DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import type { SigmaDocument } from "@/features/document";
import type { StorageResult } from "@/lib/storage";
import type { WorkspaceLayoutV2 } from "@/lib/workspace-tab-groups";
import type { SaveState } from "./types";

/** 起動の処理が画面に結果を出す部品。起動の処理には渡さず、関門 (`StartupScreenGate.present`) の中でだけ使わせる。 */
export interface StartupScreenPorts {
  activateDocument: (document: SigmaDocument, fileId: string, openFileIds: string[], revision: number) => void;
  installLayout: (layout: WorkspaceLayoutV2) => void;
  /** 開けなかった案内を出す。画面の失敗状態にするのもこの中 (関門の外では画面を変えない)。 */
  enterDocumentOpenFailureState: (failure: DocumentOpenFailure, fileIds: string[]) => Promise<void>;
  saveWorkspaceState: (state: { openFileIds: string[]; activeFileId: string }) => Promise<StorageResult>;
  setSaveState: (state: SaveState) => void;
  setStatusMessage: (message: string) => void;
}

export type StartupShow = (screen: StartupScreenPorts) => void | Promise<void>;

export interface StartupScreenGate {
  /**
   * 起動の処理を始めてから、利用者が画面の教材やタブを変えたか (別の教材を開いた、AI のタブを選んだ、
   * タブを動かした・閉じた、など。画面を変えた回数が変わったか)。
   */
  userChangedScreen(): boolean;
  /**
   * 利用者がまだ画面を変えていなければ、`show` で結果を出して true を返す。変えていたら何も出さずに
   * false を返す。`show` の中で起動の処理が自分で画面を変えた分は、利用者の操作とは数えない。
   */
  present(show: StartupShow): Promise<boolean>;
}

/** 起動のたびに関門を開く。画面に出す部品は、関門の `present` からしか渡らない。 */
export type OpenStartupScreen = () => StartupScreenGate;

/**
 * 起動の処理が画面に結果を出す唯一の関門。
 *
 * 起動の処理が教材を読み込むあいだにスプラッシュが消え (最大 3.5 秒)、利用者がタブを操作することがある。
 * その後で起動の処理の結果 (選んだ教材・開けなかった案内・新しい教材・タブ一覧・状態の文) を出すと、
 * 利用者の操作が取り消される。起動の処理はこの関門しか受け取らないので、経路を足しても、関門を通らずに
 * 画面へ出すことはできない。
 *
 * `getScreenChanges` は画面の教材とタブを変えた回数 (表示する教材の差し替えと、タブの並び・選択の
 * 書き換えのたびに進む)。
 */
export function openStartupScreen(ports: StartupScreenPorts, getScreenChanges: () => number): StartupScreenGate {
  let seen = getScreenChanges();
  const userChangedScreen = () => getScreenChanges() !== seen;
  // 起動の処理が自分で画面を変えると回数が進む。それは利用者の操作ではないので、どの部品も呼んだ直後に
  // 数え直す (非同期の部品も、画面を変えるのは最初の await より前)。
  const own = Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, (...args: unknown[]) => {
    const result = (port as (...values: unknown[]) => unknown)(...args);
    seen = getScreenChanges();
    return result;
  }])) as unknown as StartupScreenPorts;
  return {
    userChangedScreen,
    async present(show) {
      if (userChangedScreen()) return false;
      await show(own);
      return true;
    },
  };
}
