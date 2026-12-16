import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type OverlayShape, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { openMaterial } from "./open-material";

/**
 * A figure saved without an anchor, beside a solution, with tall formulas above it that grow once they are drawn.
 * The repair that runs on every measure attached it from the first measure, before the page settled: in 0.554.0 it
 * went to a block of the next page and moved 180px down with it (item 378). The figure now stays with the solution.
 */
const root = path.resolve(__dirname, "../..");
const tall = String.raw`\dfrac{\displaystyle\sum_{k=1}^{n}\dfrac{1}{k^{2}}}{\displaystyle\int_{0}^{1}\dfrac{x^{2}}{1+x^{2}}\,dx}`;
const para = (id: string, text: string, math = false): SigmaBlock => ({
  type: "paragraph", id,
  children: math
    ? [{ type: "text", text }, { type: "mathInline", id: `${id}_m`, tex: tall, display: "inline" }, { type: "text", text: " である。" }]
    : [{ type: "text", text }],
} as SigmaBlock);

function content(fillers: number): SigmaBlock[] {
  const prompt = Array.from({ length: fillers }, (_, i) => para(`prompt_${i}`, `問題文の${i + 1}行目。次の値を求めよ。`, true));
  return [
    { type: "problem", id: "problem_1", tags: [], lead: [], hints: [], prompt, solution: [para("sol_1", "解答：求める値は次のとおり。"), para("sol_2", "よって答えは 1 である。")] } as unknown as SigmaBlock,
    ...Array.from({ length: 12 }, (_, i) => para(`page2_${i}`, `2ページ目の本文 ${i + 1}。`, true)),
  ];
}

test("a figure without an anchor stays with the solution beside it when the page settles", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-item-378-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  const app = await electron.launch({ args: [root, `--user-data-dir=${profile}`], cwd: root, env });
  try {
    const page = await app.firstWindow();
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    });
    const create = (document: SigmaDocument) => page.evaluate(async (input) => (await window.desktopAPI!.storage.createFileFromDocument({ document: input })).file.fileId, document);
    const blockTop = (id: string) => page.evaluate((blockId) => {
      const canvas = document.querySelector(".page-canvas")!.getBoundingClientRect();
      const block = document.querySelector(`.page-flow [data-sigma-doc-id="${blockId}"]`);
      return block ? block.getBoundingClientRect().y - canvas.y : null;
    }, id);

    // Where the solution settles, without the figure.
    const fillers = 14;
    const measured = await create({ ...createBlankDocument("付き先の無い図 (測る)"), content: content(fillers), pageLayout: getDefaultPageLayout() });
    await openMaterial(page, measured);
    await expect(page.locator('.page-flow [data-sigma-doc-id="sol_1"]').first()).toBeVisible();
    await expect.poll(() => blockTop("sol_1"), { timeout: 30_000, intervals: [1_000] }).toBeGreaterThan(0);
    await page.waitForTimeout(3_000);
    const solY = (await blockTop("sol_1"))!;

    const figure: OverlayShape = {
      id: "figure_beside_solution", type: "geo", x: 520, y: solY,
      props: { w: 120, h: 60, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
    } as OverlayShape;
    const fileId = await create({
      ...createBlankDocument("付き先の無い図"), content: content(fillers),
      pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure] } } },
    });
    await openMaterial(page, fileId);
    const load = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);
    const anchorOf = async () => (await load())?.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.id === figure.id)?.anchor;
    await expect.poll(async () => (await anchorOf())?.type ?? null, { timeout: 30_000 }).toBe("block");
    // Settled: a later pass must not move it either.
    await page.waitForTimeout(3_000);
    expect(await anchorOf()).toMatchObject({ type: "block", blockId: "sol_1" });
    const box = (await page.locator(`.page-stack .overlay-shape[data-overlay-shape-id="${figure.id}"]`).first().boundingBox())!;
    const canvas = (await page.locator(".page-canvas").boundingBox())!;
    expect(Math.abs(box.y - canvas.y - solY)).toBeLessThan(1);
    await page.locator('.page-flow [data-sigma-doc-id="sol_1"]').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("unanchored-figure-beside-solution.png") });
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
