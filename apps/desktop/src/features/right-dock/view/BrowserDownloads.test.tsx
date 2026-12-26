import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { DesktopBrowserAPI, InAppBrowserDownload } from "@/lib/browser/in-app-browser-contract";
import { BrowserDownloads } from "./BrowserDownloads";

const row = (more: Partial<InAppBrowserDownload>): InAppBrowserDownload => ({
  id: "a", filename: "過去問_数学.pdf", sourceUrl: "https://example.test/a.pdf", savePath: null, state: "progressing", receivedBytes: 62, totalBytes: 100, startedAt: 0, ...more,
});
const bars = (more: Partial<InAppBrowserDownload>) => {
  const html = renderToStaticMarkup(<BrowserDownloads bridge={{} as DesktopBrowserAPI} downloads={[row(more)]} onClose={() => {}} />);
  return [...html.matchAll(/role="progressbar"[^>]*aria-label="([^"]*)"[^>]*aria-valuenow="([^"]*)"/g)].map(([, label, now]) => [label, now]);
};

it("受け取っている間だけ、どのファイルがどこまで来たかを棒で出す", () => {
  expect(bars({})).toEqual([["過去問_数学.pdf", "62"]]);
  expect(bars({ state: "completed", receivedBytes: 100 })).toEqual([]);
  // 全体の大きさが分からなければ、受け取った大きさの文字だけにする。
  expect(bars({ totalBytes: 0 })).toEqual([]);
});
