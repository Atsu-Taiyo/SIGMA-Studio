import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import type { SigmaDocument } from "@/features/document";
import { sampleDocument } from "@/lib/sample-document";
import { openForParity, savePdfFromPreview } from "./pdf-parity-session";

/** 6ページの教材。行の高さは字体と数式で決まる。 */
function lesson(): SigmaDocument {
  const material = structuredClone(sampleDocument);
  material.docId = "doc_pdf_late_frames";
  material.metadata = { ...material.metadata, title: "late-frames" };
  material.content = Array.from({ length: 150 }, (_, index) => ({
    type: "paragraph", id: `p${index}`,
    children: [
      { type: "text", text: `本文の${index + 1}行目です。関数 ` },
      { type: "mathInline", id: `m${index}`, tex: "f(x)=\\frac{1}{x}", display: "inline" },
      { type: "text", text: " を考える。" },
    ],
  })) as SigmaDocument["content"];
  material.pageLayout = { ...material.pageLayout!, overlay: undefined };
  return material;
}

/**
 * 紙面は描画を待って組み直される。ウィンドウを隠す・しまう、端末が込み合うと、描画だけが来ない。その間も時計は進むので、
 * 「しばらく変わらない」だけで決めると、ページに分かれる前の紙面 (1ページ) を「できた」とみなす。
 */
test("描画が来ない間は、組み終わっていない紙面を PDF にさせない", async () => {
  test.setTimeout(120_000);
  const session = await openForParity(lesson(), "p0"), { app, page } = session;
  const appWindow = await app.browserWindow(page);
  /** 隠れたときに描画を止めてよいか。 */
  const mayRest = () => appWindow.evaluate((window) => window.webContents.getBackgroundThrottling());
  const folder = mkdtempSync(path.join(tmpdir(), "sigma-late-frames-"));
  try {
    const pages = Number(await page.locator(".editor-canvas .page-canvas").first().getAttribute("data-page-count"));
    expect(pages).toBeGreaterThan(3);
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "書き出す" }).hover();
    await expect(page.getByRole("menuitem", { name: "PDFを書き出す" })).toBeVisible();
    // ここから描画を止める。「できた」になった紙面のページ数を、全部控える。
    const frames = await page.evaluateHandle(() => {
      const request = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
      const held = new Map<number, FrameRequestCallback>();
      let next = 1_000_000, holding = true;
      window.requestAnimationFrame = (run) => {
        if (!holding) return request(run);
        held.set(next += 1, run);
        return next;
      };
      window.cancelAnimationFrame = (id) => { if (!held.delete(id)) cancel(id); };
      const ready: number[] = [];
      new MutationObserver(() => {
        const surface = document.querySelector(".preview-drawer .paged-surface");
        const count = Number(surface?.getAttribute("data-paged-surface-page-count") ?? 0);
        if (surface?.getAttribute("data-paged-surface-state") === "ready" && ready.at(-1) !== count) ready.push(count);
      }).observe(document.body, { attributes: true, childList: true, subtree: true });
      const release = () => {
        holding = false;
        for (const run of held.values()) request(run);
        held.clear();
      };
      return { ready, release };
    });
    await page.getByRole("menuitem", { name: "PDFを書き出す" }).evaluate((item) => (item as HTMLElement).click());
    const surface = page.locator(".preview-drawer .paged-surface");
    await expect(surface.locator(".paged-surface-stage .page-canvas")).toBeAttached({ timeout: 30_000 });
    // 落ち着いたと決めるのにかかるのは 0.6 秒。
    await page.waitForTimeout(3_000);
    expect(await frames.evaluate(({ ready }) => ready)).toEqual([]);
    // Playwright で起動したアプリは、隠しても描画が止まらない。止めないように頼んであることを確かめる。
    expect(await mayRest()).toBe(false);

    await frames.evaluate(({ release }) => release());
    await expect(surface).toHaveAttribute("data-paged-surface-state", "ready", { timeout: 60_000 });
    expect(await frames.evaluate(({ ready }) => ready)).toEqual([pages]);
    await expect.poll(mayRest).toBe(true);
    const output = path.join(folder, "late-frames.pdf");
    await savePdfFromPreview(app, page, output);
    expect((await PDFDocument.load(readFileSync(output))).getPageCount()).toBe(pages);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    await session.close();
  }
});
