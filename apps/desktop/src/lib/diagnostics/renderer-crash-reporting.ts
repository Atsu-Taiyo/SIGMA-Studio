import { scrubReportBreadcrumb, scrubReportEvent, type ReportScrubContext } from "./report-scrub";

/**
 * 画面 (renderer) のエラーの記録。main で Sentry が動いているときだけ読み込む (送り先と DSN は main が持つ)。
 * 画面の記録は sentry-ipc:// で main へ渡り、main の beforeSend がもう一度消してから送る。
 * ここでは画面だけが知る breadcrumb (console・クリックの属性) を先に落とす。
 */

// 画面はホームフォルダもユーザー名も知らない。パスの中の名前はパターンで消し、残りは main が消す。
const RENDERER_SCRUB_CONTEXT: ReportScrubContext = { homeDirs: [], userNames: [] };

let started = false;

export async function startRendererCrashReporting(): Promise<void> {
  if (started) return;
  started = true;
  const { init } = await import("@sentry/electron/renderer");
  init({
    beforeBreadcrumb: breadcrumb => scrubReportBreadcrumb(breadcrumb, RENDERER_SCRUB_CONTEXT),
    beforeSend: event => scrubReportEvent(event, RENDERER_SCRUB_CONTEXT),
  });
}
