import type { Page } from "@playwright/test";

/**
 * アプリの CSP にある `webrtc` を、検査で使う Chromium はまだ知らず、開くたびにエラーとして書く。
 * 教材や画面の不具合ではないので、この1文だけを一致で除く。
 */
const UNKNOWN_CSP_DIRECTIVE = "Unrecognized Content-Security-Policy directive 'webrtc'.";

/** これより後に画面が `console.error` へ書いたものを集める。`page.goto` の前に呼ぶ。 */
export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text() !== UNKNOWN_CSP_DIRECTIVE) errors.push(message.text());
  });
  return errors;
}
