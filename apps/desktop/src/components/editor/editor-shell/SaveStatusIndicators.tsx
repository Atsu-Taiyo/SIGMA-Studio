"use client";

import { AlertTriangle } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/Button";
import { useEditorStore } from "@/features/editor-state";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { useT } from "@/lib/i18n/react";
import { countPerformanceEvent } from "@/lib/performance";

import { useUnsharedTitle } from "./use-unshared-title";

/**
 * 保存状態はエディタ画面の中でも一番よく変わる値 (打鍵のたびに idle→dirty→saving→saved と動く)
 * なので、EditorShell 本体では購読せず**この葉だけが購読する**。ここを親に戻すと、保存状態が
 * 変わるたびに画面全体が再描画される。
 */
export function DocumentTabSaveDot() {
  countPerformanceEvent("DocumentTabSaveDot.render");
  const saveState = useEditorStore((state) => state.saveState);
  return <i className={`document-tab-save-dot ${saveState}`} aria-hidden="true" />;
}

/**
 * 右上の状態表示。画面に出すのは **エラーと警告だけ** にする。
 *
 * 「保存しました」「教材を開きました」のような成功・経過の報告は、緑色の文字が常に
 * 視界の端で入れ替わり続けるだけで、次の操作には何も足さない (保存中・未保存はタブの点が
 * 示している)。文言そのものは読み上げのために見えない領域へ残す — 親の
 * `.save-state-wrap` が `aria-live="polite"` なので、支援技術には従来どおり伝わる。
 */
export function SaveStatusBadge({ errorsOnly = false }: { errorsOnly?: boolean }) {
  // 保存状態の変化でどれだけ描画されるかを EditorShell と切り分けて見るためのカウンタ。
  countPerformanceEvent("SaveStatusBadge.render");
  const saveState = useEditorStore((state) => state.saveState);
  const statusMessage = useEditorStore((state) => state.statusMessage);
  const problem = saveState === "error" || saveState === "warning";
  if (errorsOnly && !problem) return null;
  if (!problem) {
    return (
      <div className={`save-state ${saveState}`} data-quiet="true">
        <span>{statusMessage}</span>
      </div>
    );
  }
  // The place is narrow: what does not fit is there to read under the pointer.
  return (
    <div className={`save-state ${saveState}`} title={statusMessage}>
      <AlertTriangle size={14} />
      <span>{statusMessage}</span>
    </div>
  );
}

/** 右上の知らせのうち、次にすることのボタンが付くもの。 */
function ChromeNotice({ detail, action, children }: { detail: string; action: ReactNode; children: ReactNode }) {
  return (
    <div className="chrome-notice" role="status" title={detail}>
      <AlertTriangle size={14} aria-hidden="true" />
      <span>{children}</span>
      {action}
    </div>
  );
}

/** 退避した教材を開いたか、そのタブを閉じたら、`SetAsideStatus` に出さない。 */
export function useForgetOpenedBackups(activeFileId: string, openFileIds: readonly string[]) {
  const forget = useEditorStore((state) => state.forgetUnopenedBackups);
  const tabs = useRef(openFileIds);
  useEffect(() => {
    // 焦点の無いペインの退避は、タブに入らない。「タブに無い」では消さず、閉じたタブだけを見る。
    const closed = tabs.current.filter((id) => !openFileIds.includes(id));
    tabs.current = openFileIds;
    forget([activeFileId, ...closed]);
  }, [activeFileId, forget, openFileIds]);
}

/** 保存していなかった編集を、別の教材に退避したこと。画面からは書いたものが消えるので、その教材を開くまで出す。 */
export function SetAsideStatus({ open }: { open: (fileId: string) => Promise<void> }) {
  const tEditor = useT("editor");
  const fileId = useEditorStore((state) => state.unopenedBackups.at(-1));
  if (!fileId) return null;
  return (
    <ChromeNotice
      detail={tEditor("status.externalLoadedSetAside")}
      action={<Button size="sm" onClick={() => void open(fileId)}>{tEditor("status.openSetAside")}</Button>}
    >
      {tEditor("status.editsSetAside")}
    </ChromeNotice>
  );
}

/**
 * 共有カタログに届いていない教材名。本文の保存とは別の通信なので、本文が「クラウド保存済み」でも出す。
 * 名前を確定した直後に別のタブへ移っても気づけるよう、どの教材を開いていても出し、名前は補足に書く。
 */
export function UnsharedTitleStatus() {
  const t = useT("chrome");
  const unshared = useUnsharedTitle();
  if (!unshared) return null;
  const { nodeId, title, retrying } = unshared;
  const denied = unshared.state === "denied";
  return (
    <ChromeNotice
      detail={denied ? t("title.sharedRenameDeniedDetail", { title }) : t("title.sharedRenameFailedDetail", { title })}
      action={(
        <Button size="sm" disabled={retrying} onClick={() => void getDesktopBridge()?.sharedCatalog?.retryTitle?.(nodeId).catch(() => {})}>
          {t("title.sharedRenameRetry")}
        </Button>
      )}
    >
      {denied ? t("title.sharedRenameDenied") : t("title.sharedRenameFailed")}
    </ChromeNotice>
  );
}
