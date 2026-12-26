import { expect, test, type Page } from "@playwright/test";
import type { InkBrush } from "../../../desktop/src/features/document";
import { createInkLine } from "../../../desktop/src/lib/notebook-ink";
import { hover, touch } from "./fingers";
import { openInApp } from "./fixtures";
import { button, geo, line, pick, sample, settled, stylus, text, type At } from "./notebook";

/**
 * Zoomed in, handwriting, figures and pictures are as sharp as at 100 % (#1154). WebKit paints what has a surface of its own once,
 * for 100 %, and only enlarges that picture; and whatever has one in the paper gives one to all of the paper (`paper-glass.ts`).
 * `page.screenshot` paints it anew and so does not show how it is seen.
 */
const LEFT = 330, TOP = 400, STEP = 14, BRUSHES: [InkBrush, number, string][] = [["pen", 2.4, "#1e263b"], ["fountain", 3.2, "#1e263b"], ["pencil", 2.6, "#1e263b"], ["highlighter", 7, "#ffcb16"], ["tape", 7, "#68b4ff"]];
const BAR = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 6" width="48" height="6"><path d="M0 1h48v4H0z" fill="#111"/></svg>').toString("base64");
/** A straight bar of each kind, one under the other. */
const KINDS = ["ボールペン", "万年筆", "鉛筆", "蛍光ペン", "マスキングテープ", "図形", "SVG の画像"], MIDDLE: At = [LEFT + 24, TOP + 3 * STEP + 3];
function note(board: boolean) {
  const shapes = [
    ...BRUSHES.map(([brush, width, color], i) => {
      const y = TOP + i * STEP + 3, points = Array.from({ length: 13 }, (_, n) => ({ x: LEFT + n * 4, y, pressure: .6, altitude: 1.3, azimuth: 1.57, time: n * 8 }));
      return createInkLine(points, brush, color, width, board ? { type: "free" } : { type: "sheet", sectionId: "section_0", leaf: 0, dx: LEFT, dy: y });
    }),
    geo("shape", "rectangle", [LEFT, TOP + 5 * STEP], [48, 6], { size: "s" }),
    { id: "picture", type: "image", x: LEFT, y: TOP + 6 * STEP, rotation: 0, props: { assetId: "asset_bar", w: 48, h: 6 } },
  ];
  const doc = sample(board ? [] : [text("p_a", "拡大して見る紙。")], shapes, "2.1") as ReturnType<typeof sample> & { pageLayout: { overlay: { overlaySnapshot: { assets: object } } } };
  doc.pageLayout.overlay.overlaySnapshot.assets = { asset_bar: { id: "asset_bar", type: "image", props: { src: BAR, name: "bar.svg", w: 48, h: 6, mimeType: "image/svg+xml", isAnimated: false, fileSize: BAR.length } } };
  return board ? { ...doc, pageLayout: { ...doc.pageLayout, preset: "whiteboard", canvas: { type: "whiteboard" } } } : doc;
}

const place = (page: Page, board: boolean) => page.locator(board ? ".whiteboard-canvas" : ".page-canvas").evaluate(canvas => {
  const { left, top, width } = canvas.getBoundingClientRect();
  return { left, top, scale: width / (canvas as HTMLElement).offsetWidth };
});
/** Two fingers take the bars to the middle of the window and zoom them there. They rest before they leave, so that a board is not thrown. */
async function zoom(page: Page, board: boolean, percent: number, held = async () => {}) {
  const { left, top, scale } = await place(page, board), from: At = [left + MIDDLE[0] * scale, top + MIDDLE[1] * scale], to: At = [417, 640], by = percent / 100 / scale;
  const tell = (detail: object) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pinch", { detail })); }, detail);
  const fingers = (part: number): At[] => [-1, 1].map(side => [from[0] + (to[0] - from[0]) * part + side * 45 * by ** part, from[1] + (to[1] - from[1]) * part]);
  if (board) await touch(page, "touchStart", ...fingers(0)); else await tell({ phase: "began", scale: 1, x: from[0], y: from[1] });
  for (const part of [.25, .5, .75, 1]) await (board ? touch(page, "touchMove", ...fingers(part)) : tell({ phase: "changed", scale: by ** part, x: from[0] + (to[0] - from[0]) * part, y: from[1] + (to[1] - from[1]) * part }));
  await held();
  await page.waitForTimeout(150);
  if (board) await touch(page, "touchEnd", ...fingers(1)); else await tell({ phase: "ended" });
  await expect.poll(async () => (await place(page, board)).scale).toBeCloseTo(percent / 100, 1);
  await settled(page);
}

interface Inspector { send(method: string, params?: object): Promise<any> } // eslint-disable-line @typescript-eslint/no-explicit-any
/** What has a surface of its own in the paper or the board, itself among them, and why. */
async function surfaces(page: Page, board: boolean): Promise<string[]> {
  const inspector = (page as unknown as { _connection: { toImpl(page: Page): { delegate: { _session: Inspector } } } })._connection.toImpl(page).delegate._session;
  await inspector.send("LayerTree.enable");
  const { root } = await inspector.send("DOM.getDocument"), { nodeId } = await inspector.send("DOM.querySelector", { nodeId: root.nodeId, selector: board ? ".whiteboard-canvas" : ".page-stack" });
  const { layers } = await inspector.send("LayerTree.layersForNode", { nodeId }), found: string[] = [];
  for (const { layerId, nodeId } of layers) {
    const { compositingReasons } = await inspector.send("LayerTree.reasonsForCompositingLayer", { layerId }), { attributes = [] } = await inspector.send("DOM.getAttributes", { nodeId }).catch(() => ({}));
    found.push(`${attributes[attributes.indexOf("class") + 1] ?? "?"}: ${Object.keys(compositingReasons).join()}`);
  }
  await inspector.send("LayerTree.disable");
  return found;
}

/** What the window really shows: a frame of it. One comes only when something in it changes. */
async function seen(page: Page) {
  let frame: Buffer | undefined;
  await page.screencast.start({ size: { width: 2000, height: 2000 }, quality: 100, onFrame: ({ data }) => { frame = data; } });
  await page.evaluate(async () => {
    const dot = Object.assign(document.createElement("i"), { style: "position:fixed; left:0; top:0; width:1px; height:1px; z-index:9999" });
    document.body.append(dot);
    for (let i = 0; i < 30; i++) { dot.style.background = i % 2 ? "#fefefe" : "#fdfdfd"; await new Promise(requestAnimationFrame); }
    dot.remove();
  });
  await expect.poll(() => frame?.length ?? 0).toBeGreaterThan(0);
  await page.screencast.stop();
  return frame!.toString("base64");
}
/** How many pixels of the window it takes at the upper edge of each bar from a tenth of its colour to nine tenths. */
async function edges(page: Page, board: boolean) {
  return page.evaluate(async ([picture, { left, top, scale }, x, y, step, count]) => {
    const image = Object.assign(new Image(), { src: "data:image/jpeg;base64," + picture });
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), context = canvas.getContext("2d", { willReadFrequently: true })!, per = image.width / innerWidth;
    context.drawImage(image, 0, 0);
    return Array.from({ length: count }, (_, i) => {
      // From the middle between two bars down into this one.
      const [column, from, to] = [left + x * scale, top + (y + i * step - 4) * scale, top + (y + i * step + 3) * scale].map(at => Math.round(at * per)), { data } = context.getImageData(column, from, 1, to - from);
      const colour = Array.from({ length: to - from }, (_, row) => [0, 1, 2].reduce((sum, part) => sum + Math.abs(data[row * 4 + part] - data[part]), 0)), full = Math.max(...colour);
      const reaches = (part: number) => { const row = colour.findIndex(value => value >= part * full); return row - (colour[row] - part * full) / (colour[row] - colour[row - 1]); };
      return (reaches(.9) - reaches(.1)) / per;
    });
  }, [await seen(page), await place(page, board), LEFT + 24, TOP, STEP, KINDS.length] as const);
}

for (const board of [false, true]) test.describe(board ? "ホワイトボード" : "紙", () => {
  test("指で拡大している間だけ1枚の絵として動き、離すと面を持たない。どの道具を使っていても、ページ一覧を開いていても持たない", async ({ page }) => {
    await openInApp(page, note(board));
    expect(await surfaces(page, board), "開いたとき").toEqual([]);
    // Nothing is painted in any step of the fingers.
    await zoom(page, board, 300, async () => expect((await surfaces(page, board)).join(), "拡大の途中").toContain(board ? "whiteboard-canvas" : "page-stack"));
    await expect.poll(() => surfaces(page, board), "拡大したあと").toEqual([]);
    for (const tool of ["ボールペン", "蛍光ペン", "消しゴム", "なげなわ", "図形", "赤のポインタ"]) {
      await pick(page, tool);
      await hover(page, [500, 860]);
      expect(await surfaces(page, board), `${tool}を近づける`).toEqual([]);
      await stylus(page, line(500, 860, 620, 960), { lift: false });
      expect(await surfaces(page, board), `${tool}で引く`).toEqual([]);
      await stylus(page, [[620, 960]], { down: false });
      expect(await surfaces(page, board), `${tool}を離す`).toEqual([]);
    }
    if (board) return;
    await button(page, "ページ一覧").first().tap();
    await expect(page.locator(".notebook-thumbs")).toBeVisible();
    // It has one for a moment while the list is moved.
    await expect.poll(() => surfaces(page, board), "ページ一覧を開く").toEqual([]);
  });

  test("600 %に拡大しても、手書き・図形・SVG の画像の縁は画面の2ピクセルまでで変わる", { tag: "@picture" }, async ({ page }) => {
    await openInApp(page, note(board));
    await zoom(page, board, 600);
    const widths = await edges(page, board);
    for (const [i, kind] of KINDS.entries()) expect.soft(widths[i], kind).toBeLessThan(2);
  });
});
