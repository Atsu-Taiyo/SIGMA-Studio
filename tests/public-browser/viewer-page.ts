import { build } from "esbuild";
import { dirname, join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";

type ViewerWindow = Window & { mountViewer: (containerId: string, material: SigmaDocument) => void };

/**
 * 公開している viewer を React ごと 1 本の script に束ねる。読み込むと `window.mountViewer` ができ、同じ置き場所に
 * 呼び直すと教材だけが入れ替わる。
 */
export async function bundleViewer(): Promise<string> {
  const result = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { SigmaDocViewer } from "@sigma-studio/viewer";
        const roots = new Map();
        window.mountViewer = (containerId, material) => {
          if (!roots.has(containerId)) roots.set(containerId, createRoot(document.getElementById(containerId)));
          roots.get(containerId).render(createElement(SigmaDocViewer, { key: material.docId, document: material }));
        };
      `,
      resolveDir: resolve(__dirname, "../../examples/editor-react19"),
    },
    bundle: true,
    define: { "process.env.NODE_ENV": '"production"' },
    format: "iife",
    logLevel: "error",
    minify: true,
    platform: "browser",
    write: false,
  });
  return result.outputFiles[0]!.text;
}

/**
 * 配布の `styles.css` を読み込むページを、`body` を中身にして開く。書体も配布のファイルから届くので、数式の字の
 * 大きさは実際のページと同じになる (`page.setContent` のページでは書体の URL を解決できない)。
 */
export async function openViewerHost(page: Page, body: string) {
  const origin = "http://viewer.test";
  const distPath = dirname(require.resolve("@sigma-studio/viewer/styles.css"));
  await page.route(`${origin}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    await (pathname === "/"
      ? route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>body{margin:0;background:#fff}</style></head><body>${body}</body></html>`,
        })
      : route.fulfill({ path: join(distPath, decodeURIComponent(pathname)) }));
  });
  await page.goto(`${origin}/`);
  await page.evaluate(() => document.fonts.ready);
}

/** 教材を置き、書体と紙面のページ割りが落ち着くまで待つ。 */
export async function mountViewer(page: Page, containerId: string, material: SigmaDocument) {
  await page.evaluate(([id, document]) => {
    (window as unknown as ViewerWindow).mountViewer(id, document);
  }, [containerId, material] as const);
  await expect(page.locator(`#${containerId} [data-sigma-viewer-state="ready"] .print-a4-page`).first()).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (let frame = 0; frame < 5; frame += 1) {
      await new Promise(requestAnimationFrame);
    }
  });
}
