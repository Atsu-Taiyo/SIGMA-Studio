"use client";

import { AlertTriangle } from "lucide-react";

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

/**
 * 共有カタログに届いていない教材名。本文の保存とは別の通信なので、本文が「クラウド保存済み」でも出す。
 * 名前を確定した直後に別のタブへ移っても気づけるよう、どの教材を開いていても出し、名前は補足に書く。
 */
export function UnsharedTitleStatus() {
  const t = useT("chrome");
  const common = useT("common");
  const unshared = useUnsharedTitle();
  if (!unshared) return null;
  const { nodeId, title, retrying } = unshared;
  const denied = unshared.state === "denied";
  return (
    <div className="shared-title-status" role="status" title={denied ? t("title.sharedRenameDeniedDetail", { title }) : t("title.sharedRenameFailedDetail", { title })}>
      <AlertTriangle size={14} aria-hidden="true" />
      <span>{denied ? t("title.sharedRenameDenied") : t("title.sharedRenameFailed")}</span>
      <Button size="sm" disabled={retrying} onClick={() => void getDesktopBridge()?.sharedCatalog?.retryTitle?.(nodeId).catch(() => {})}>
        {common("actions.retry")}
      </Button>
    </div>
  );
}
