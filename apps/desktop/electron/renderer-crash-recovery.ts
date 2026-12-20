/** 開き直してからこの時間のうちにまた落ちたら、続けて落ちたとみなし、教材を開かずに戻る道を出す。 */
export const REPEATED_CRASH_WINDOW_MS = 60_000;

export interface RendererCrashNotice {
  /** 開き直してすぐまた落ちた。 */
  repeated: boolean;
  /** 落ちたときに開いていた画面の URL。 */
  crashedUrl: string;
}

export interface RendererCrashRecovery {
  processGone(crashedUrl: string): void;
  /** 窓の中身が別のページへ移った。案内から画面へ戻ったことをここで知る。 */
  navigated(url: string): void;
  isShowingNotice(): boolean;
}

/**
 * 画面のプロセスが落ちた窓に案内を出し、利用者が選んだときだけ開き直す。自動では読み込み直さないので、
 * 開くたびに落ちる教材でも繰り返さない。案内も同じ窓の新しいプロセスで描くため、案内まで落ちた・
 * 読み込めないときは、プロセスの要らない `showFallback` に任せる。
 */
export function createRendererCrashRecovery(input: {
  /** 閉じる・終わる途中の窓か。途中なら案内を出さない (閉じる処理は呼び出し側が先へ進める)。 */
  isClosing: () => boolean;
  isNoticeUrl: (url: string) => boolean;
  loadNotice: (notice: RendererCrashNotice) => Promise<unknown>;
  /** OS の確認。開き直すなら true。 */
  showFallback: () => Promise<boolean>;
  reopen: () => Promise<unknown>;
  closeWindow: () => void;
  now?: () => number;
  defer?: (run: () => void) => void;
}): RendererCrashRecovery {
  const now = input.now ?? Date.now;
  // 落ちた知らせの中で読み込みを始めず、Electron の後始末が済んでから始める。
  const defer = input.defer ?? ((run: () => void) => void setImmediate(run));
  let state: "app" | "notice" | "fallback" = "app";
  let reopenedAt: number | null = null;

  const fallBack = async () => {
    if (state === "fallback" || input.isClosing()) return;
    state = "fallback";
    const reopen = await input.showFallback();
    if (input.isClosing()) return;
    if (!reopen) {
      input.closeWindow();
      return;
    }
    state = "app";
    reopenedAt = now();
    await input.reopen().catch(fallBack);
  };

  return {
    processGone(crashedUrl) {
      if (input.isClosing() || state === "fallback") return;
      if (state === "notice") {
        void fallBack();
        return;
      }
      state = "notice";
      const repeated = reopenedAt !== null && now() - reopenedAt < REPEATED_CRASH_WINDOW_MS;
      defer(() => {
        if (input.isClosing()) return;
        input.loadNotice({ repeated, crashedUrl }).catch(() => {
          // 案内が出る前に利用者が先へ進んだときの中断は、失敗ではない。
          if (state === "notice") void fallBack();
        });
      });
    },
    navigated(url) {
      if (state !== "notice" || input.isNoticeUrl(url)) return;
      state = "app";
      reopenedAt = now();
    },
    isShowingNotice: () => state !== "app",
  };
}
