import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { setGraphAxisLabelVisible } from "../../../desktop/src/components/editor/overlay-canvas/graph-shape-edits";
import { createGraphShapeFromPlotBounds } from "../../../desktop/src/components/editor/overlay-canvas/shapes/graph";
import type { OverlayShape } from "../../../desktop/src/features/document";
import { action, actions, item, kept, library, make, material, one, start, tap, touch } from "./material";
import { button, givePen, line, shape, stylus } from "./notebook";

/** The frame which crops a graph: the one of the editor of the material, pulled with a finger. */
const GRAPH = { x: 160, y: 420, w: 320, h: 240 };
function sheet(): OverlayShape[] {
  const graph = createGraphShapeFromPlotBounds("graph", GRAPH, "quadratic");
  graph.props.spec = { ...graph.props.spec, viewBox: { xMin: "-4", xMax: "4", yMin: "-3", yMax: "3" } };
  return (["x", "y", "origin"] as const).reduce((shapes, key) => setGraphAxisLabelVisible(shapes, "graph", key, true), [graph] as OverlayShape[]);
}
const HANDLES = ["tl", "tr", "bl", "br", "t", "b", "l", "r"] as const;
const frame = (page: Page) => page.locator(".notebook-graph-crop");
const paper = (page: Page) => page.locator(".editor-canvas .page-canvas [data-overlay-shape-id=graph]");
/** Where a finger takes hold of each handle: the middle of its room. */
const handles = async (page: Page) => {
  const rooms = frame(page).locator("circle[fill=transparent]");
  await expect(rooms).toHaveCount(HANDLES.length);
  return rooms.evaluateAll(all => all.map(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2, width, height };
  }));
};
/** A finger pulls a handle that far over the glass. */
async function pull(page: Page, handle: typeof HANDLES[number], dx: number, dy: number, { lift = true } = {}) {
  const { x, y } = (await handles(page))[HANDLES.indexOf(handle)];
  await page.waitForTimeout(550);
  await givePen(page);
  await page.evaluate(async ([list, lift]) => {
    // A made-up pointer was never captured, so there is nothing to let go of.
    Element.prototype.releasePointerCapture = () => {};
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 21, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    if (lift) send("pointerup", list[list.length - 1]);
  }, [line(x, y, x + dx, y + dy), lift] as const);
  await page.waitForTimeout(150);
}
/** The axes, the names, and all else on the paper, on the screen. */
const places = (page: Page, ids: string[]) => page.evaluate(ids => {
  const middle = (el: Element | null) => { const b = el?.getBoundingClientRect(); return b && [b.x + b.width / 2, b.y + b.height / 2]; };
  const canvas = document.querySelector(".editor-canvas .page-canvas")!;
  const axes = Array.from(canvas.querySelectorAll("[data-overlay-shape-id=graph] .graph2d-axes line"), el => el.getBoundingClientRect());
  return { cross: [axes.find(b => b.height > b.width)?.x, axes.find(b => b.width > b.height)?.y],
    ...Object.fromEntries(ids.map(id => [id, middle(canvas.querySelector(`[data-overlay-shape-id="${id}"]`))])) };
}, ids);
const near = (place: Record<string, (number | undefined)[] | undefined>) => Object.fromEntries(Object.entries(place).map(([id, at]) => [id, at?.map(v => v === undefined ? undefined : expect.closeTo(v, 0))]));
/** The graph in the note, in points of the paper. */
async function graph(page: Page) {
  const { x, y, props } = await one(page, "graph"), { w, h } = props as { w: number; h: number };
  return { x, y, w, h };
}
const about = (box: typeof GRAPH) => Object.fromEntries(Object.entries(box).map(([key, value]) => [key, expect.closeTo(value, 0)]));
const scaleOf = (page: Page) => page.locator(".editor-canvas .page-canvas").first().evaluate(el => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth);

test("グラフを選んで「表示領域をトリミング」を押すと、パソコン版と同じ枠が出る。指で引いた所までが残り、軸も名前も書き込みも紙の同じ所にある", async ({ page }, info) => {
  const shapes = sheet(), [name, height, origin] = shapes.slice(1).map(s => s.id);
  const hung = { ...make("rectangle", "box", 230, 440, 40, 30), anchor: { type: "shape", shapeId: "graph", dx: 70, dy: 20 } };
  const lib = await library(page, info, [...shapes, hung]), { x, y, w, h } = GRAPH;
  // Written on the graph with the pencil.
  await button(page, "書く").tap();
  const on = await shape(page, "graph");
  await stylus(page, line(on.x + 200, on.y + 40, on.x + 240, on.y + 60));
  await expect.poll(async () => (await kept(page)).length).toBe(6);
  const ink = (await kept(page)).find(s => !["graph", "box", name, height, origin].includes(s.id))!;
  expect((ink.props as { ink: { pin: object } }).ink.pin).toMatchObject({ type: "figure", shapeId: "graph" });
  await button(page, "なげなわ").tap();

  await tap(page, "graph");
  await action(page, "表示領域をトリミング").tap();
  await expect(frame(page)).toBeVisible();
  await expect(paper(page)).toBeHidden();
  // Each handle has room for a finger, and nothing but the way out is offered beside the frame.
  const all = await handles(page);
  expect(all).toHaveLength(8);
  for (const at of all) expect(Math.min(at.width, at.height)).toBeGreaterThanOrEqual(43.5);
  expect(await actions(page).getByRole("button").evaluateAll(all => all.map(el => el.getAttribute("aria-label")))).toEqual(["閉じる"]);

  // Pulled up past the axis: only its names go with it.
  const ids = [name, height, origin, "box", ink.id], before = await places(page, ids), scale = await scaleOf(page);
  const hidden = async () => (await kept(page)).filter(s => (s as { hidden?: boolean }).hidden).map(s => s.id);
  expect(before.cross).toEqual([expect.any(Number), expect.any(Number)]);
  await pull(page, "b", 0, -150 * scale);
  await expect.poll(() => graph(page)).toEqual(about({ x, y, w, h: h - 150 }));
  expect(await hidden()).toEqual([name, origin]);
  const { cross, [name]: _x, [origin]: _o, ...rest } = before;
  expect(await places(page, [height, "box", ink.id])).toEqual(near({ ...rest, cross: [cross[0], undefined] }));
  // From the left, and down again to where the edge was: it holds there, and the names are back in their places.
  await pull(page, "l", 80 * scale, 0);
  await expect.poll(() => graph(page)).toEqual(about({ x: x + 80, y, w: w - 80, h: h - 150 }));
  await pull(page, "b", 0, 153 * scale);
  await expect.poll(() => graph(page)).toEqual(about({ x: x + 80, y, w: w - 80, h }));
  expect(await hidden()).toEqual([]);
  expect(await places(page, ids)).toEqual(near(before));

  await action(page, "閉じる").tap();
  await expect(frame(page)).toHaveCount(0);
  await expect(paper(page)).toBeVisible();
  // All of it is one step.
  const cropped = await kept(page);
  await button(page, "取り消す").tap();
  await expect.poll(() => graph(page)).toEqual(about(GRAPH));
  expect(await places(page, ids)).toEqual(near(before));
  await button(page, "やり直す").tap();
  await expect.poll(() => graph(page)).toEqual(about({ x: x + 80, y, w: w - 80, h }));
  expect((await lib.roundTrip()).map(s => [s.id, s.props])).toEqual(cropped.map(s => [s.id, s.props]));
});

test("メニューからも開く。外へ引くと範囲が広がり、枠の外を押すと終わる。引かなければ何も変わらない", async ({ page }) => {
  await start(page, material(sheet()));
  const open = async () => {
    await actions(page).getByRole("button", { name: "その他" }).tap();
    await item(page, "表示領域をトリミング").tap();
    await expect(frame(page)).toBeVisible();
  };
  await tap(page, "graph");
  const first = await kept(page), back = await button(page, "取り消す").getAttribute("aria-label");
  await open();
  const { x, y, width, height } = (await frame(page).boundingBox())!;
  await touch(page, x + width / 2, y + height + 60);
  await expect(frame(page)).toHaveCount(0);
  expect(await kept(page)).toEqual(first);
  await expect(button(page, "取り消す")).toHaveAttribute("aria-label", back!);

  await tap(page, "graph");
  await open();
  const scale = await scaleOf(page);
  await pull(page, "br", 60 * scale, 45 * scale);
  const { spec } = (await one(page, "graph")).props as { spec: { viewBox: Record<string, string> } };
  expect(await graph(page)).toEqual(about({ ...GRAPH, w: GRAPH.w + 60, h: GRAPH.h + 45 }));
  expect([Number(spec.viewBox.xMax), Number(spec.viewBox.yMin)]).toEqual([expect.closeTo(5.5, 1), expect.closeTo(-4.125, 1)]);
  expect([Number(spec.viewBox.xMin), Number(spec.viewBox.yMax)]).toEqual([expect.closeTo(-4, 1), expect.closeTo(3, 1)]);
  await expect(button(page, "取り消す")).toHaveAttribute("aria-label", "グラフの大きさを戻す");
  // While a finger pulls, the button does not lie in its way.
  await pull(page, "t", 0, 40, { lift: false });
  await expect(actions(page)).toBeHidden();
});

test("ホワイトボードを縮めて見ていても、枠はグラフに重なり、つまみは指の大きさのまま", async ({ page }) => {
  const note = material(sheet());
  await start(page, { ...note, content: [], pageLayout: { ...note.pageLayout!, preset: "whiteboard", canvas: { type: "whiteboard" } } as never });
  await expect(page.locator(".editor-canvas .whiteboard-canvas")).toBeVisible();
  await page.evaluate(() => {
    const send = (detail: object) => window.dispatchEvent(new CustomEvent("sigma-pinch", { detail }));
    send({ phase: "began", scale: 1, x: 400, y: 600 }); send({ phase: "changed", scale: .6, x: 400, y: 600 }); send({ phase: "ended" });
  });
  await page.waitForTimeout(400);
  const seen = await shape(page, "graph");
  await tap(page, "graph");
  await action(page, "表示領域をトリミング").tap();
  const all = await handles(page), [tl, , , br] = all;
  for (const at of all) expect(Math.min(at.width, at.height)).toBeGreaterThanOrEqual(43.5);
  const now = await shape(page, "graph");
  expect(now.width).toBeCloseTo(seen.width, 0);
  expect([tl.x, tl.y, br.x, br.y]).toEqual([now.x, now.y, now.x + now.width, now.y + now.height].map(v => expect.closeTo(v, -.3)));
  await pull(page, "r", -now.width / 2, 0);
  await expect.poll(() => graph(page)).toEqual(about({ ...GRAPH, w: GRAPH.w / 2 }));
});
