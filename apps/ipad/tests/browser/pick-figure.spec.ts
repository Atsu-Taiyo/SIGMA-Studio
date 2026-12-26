import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { buildInsertShape } from "../../../desktop/src/components/editor/overlay-canvas/shapes/create-shape";
import { TABLE_CLICK_CELL } from "../../../desktop/src/components/editor/overlay-canvas/shapes/table";
import { createGraph3DSpecPreset } from "../../../desktop/src/features/drawing";
import { bodyOf, button, glyph, line, LONG, open, pick, reopen, sample, saved, shape, stored, strokes, stylus, text } from "./notebook";
import { palm, stopPaper } from "./fingers";
import { openInApp } from "./fixtures";

/**
 * A finger takes figures: one tap chooses what lies there, whatever tool is in hand, and it is moved, sized and changed
 * at once. The pencil goes on writing. Handwriting is never taken by a finger, and the text of the body is edited.
 */
type At = [x: number, y: number];
type Kept = { id: string; type: string; x: number; y: number; props: Record<string, unknown> };
const PEN = { color: "#1f2937", labelColor: "#1f2937", dash: "solid", size: "m" };
const HEADS = { arrowheadStart: "none", arrowheadEnd: "none" };
const geo = (id: string, geo: string, [x, y]: At, [w, h]: At, props: object = {}, more: object = {}) =>
  ({ id, type: "geo", x, y, rotation: 0, ...more, props: { geo, w, h, fill: "none", fillColor: "#ffffff", ...PEN, ...props } });
const lined = (id: string, [x, y]: At, points: At[], props: object = {}) =>
  ({ id, type: "line", x, y, rotation: 0, props: { kind: "polyline", points: points.map(([x, y]) => ({ x, y })), closed: false, fill: "none", ...HEADS, ...PEN, ...props } });
const arrow = (id: string, [x, y]: At, [dx, dy]: At) =>
  ({ id, type: "arrow", x, y, rotation: 0, props: { start: { x: 0, y: 0 }, end: { x: dx, y: dy }, fill: "none", ...HEADS, arrowheadEnd: "triangle", ...PEN } });
const words = (id: string, [x, y]: At, [w, h]: At, value: string) =>
  ({ id, type: "text", x, y, rotation: 0, props: { w, h, blocks: [{ type: "paragraph", id: "p_" + id, children: [{ type: "text", text: value }] }], color: PEN.color, size: "m" } });
const equation = (id: string, at: At, size: At, tex: string) => {
  const box = words(id, at, size, "");
  Object.assign(box.props.blocks[0], { children: [{ type: "mathInline", id: "m_" + id, display: "inline", semanticRole: "expression", tex }] });
  return box;
};
const graph = (id: string, [x, y]: At, [w, h]: At) => ({ id, type: "graph2dShape", x, y, rotation: 0, props: { boundsMode: "plot", w, h, spec: { kind: "cartesian", title: "", width: w, height: h,
  viewBox: { xMin: "-5", xMax: "5", yMin: "-5", yMax: "5" }, curves: [], showFormulaLabels: false,
  axes: { grid: false, showX: true, showY: true, showTicks: false, xLabel: "", yLabel: "", xTickStep: "1", yTickStep: "1", originLabel: "" } } } });
const table = (id: string, [x, y]: At) => buildInsertShape({ kind: "insert", command: "table", tableCellSize: TABLE_CLICK_CELL }, { x, y }, { x, y }, id)!;
const solid = (id: string, [x, y]: At, [w, h]: At) => ({ id, type: "graph3dShape", x, y, rotation: 0, props: { w, h,
  spec: createGraph3DSpecPreset("revolution", new Proxy({}, { get: (_, name) => String(name) }) as Parameters<typeof createGraph3DSpecPreset>[1]) } });
const photo = (id: string, [x, y]: At, [w, h]: At) => ({ id, type: "image", x, y, rotation: 0, stackLayer: "background", props: { assetId: "asset_a", w, h } });
const picture = { asset_a: { id: "asset_a", type: "image", props: { w: 160, h: 120, name: "photo", isAnimated: false, fileSize: 200, mimeType: "image/svg+xml",
  src: "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" width="160" height="120"><rect width="160" height="120" fill="#ccd"/></svg>') } } };
const note = (...shapes: object[]) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");

const el = (page: Page, id: string) => page.locator(`.editor-canvas [data-overlay-shape-id="${id}"]`).first();
const frame = (page: Page) => page.locator(".notebook-selection");
const actions = (page: Page) => page.locator(".notebook-actions");
const inHand = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").getAttribute("aria-label");
const figures = async (page: Page) => (await strokes(page) as Kept[]).filter(s => !s.props.ink);
const ink = async (page: Page) => (await strokes(page) as Kept[]).filter(s => s.props.ink);
const place = async (page: Page, id: string) => { const { x, y } = (await figures(page)).find(s => s.id === id)!; return [x, y]; };

/** Where a place of the paper is on the screen. */
async function onScreen(page: Page, points: readonly At[]): Promise<At[]> {
  const { left, top, scale } = await page.locator(".editor-canvas .page-canvas").first().evaluate(canvas => {
    const box = canvas.getBoundingClientRect();
    return { left: box.left, top: box.top, scale: box.width / (canvas as HTMLElement).offsetWidth };
  });
  return points.map(([x, y]) => [left + x * scale, top + y * scale]);
}
/** One tap of a finger on a place of the paper. The hand has left the pencil a moment before. */
async function tap(page: Page, at: At) {
  const [[x, y]] = await onScreen(page, [at]);
  await page.waitForTimeout(550);
  await page.touchscreen.tap(x, y);
  await page.waitForTimeout(60);
}
/** A finger along the glass, as WebKit sends it. */
async function drag(page: Page, points: readonly At[], end: "pointerup" | "pointercancel" = "pointerup") {
  await page.waitForTimeout(550);
  await page.evaluate(async ([list, last]) => {
    const target = document.elementFromPoint(...list[0])!;
    // The time of the hand. Where the page draws slowly a push would be a slow one, which throws nothing.
    let now = performance.now();
    performance.now = () => now;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(Object.defineProperty(new PointerEvent(name,
      { pointerId: 11, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }), "timeStamp", { value: now }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { now += 8; send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send(last, list[list.length - 1]);
    delete (performance as { now?: unknown }).now;
  }, [points as At[], end] as const);
  await page.waitForTimeout(150);
}
/** A finger which stays where it landed until a menu would open. */
async function rest(page: Page, at: At) {
  const [[x, y]] = await onScreen(page, [at]);
  await page.waitForTimeout(600);
  await page.evaluate(async ([x, y]) => {
    const target = document.elementFromPoint(x, y)!, send = (name: string) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 12, pointerType: "touch", clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown");
    await new Promise(r => setTimeout(r, 640));
    send("pointerup");
  }, [x, y] as const);
}
const move = async (page: Page, from: At, to: At) => { const [a, b] = await onScreen(page, [from, to]); await drag(page, line(...a, ...b)); };
/** Moves a figure with a finger. When the letters of the body come in late, it is drawn a little beside its saved place, and goes on from there. */
async function expectMoved(page: Page, id: string, from: At, to: At) {
  const [x, y] = await el(page, id).evaluate(({ style }: HTMLElement) => [parseFloat(style.left), parseFloat(style.top)]);
  await move(page, from, to);
  const moved = [expect.closeTo(x + to[0] - from[0], 0), expect.closeTo(y + to[1] - from[1], 0)];
  expect(await place(page, id), id).toEqual(moved);
  return moved;
}
/** Where a finger takes hold of a grip: the middle of its handle, and all of its room. */
const room = async (page: Page, grip: string) => {
  const [handle, { x: left, y: top, width, height }] = await Promise.all(["grip", "room"].map(async part => (await page.locator(`[data-${part}="${grip}"]`).boundingBox())!));
  return { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2, left, right: left + width, top, bottom: top + height };
};
/** The figure in the frame, by where the frame lies. */
async function expectChosen(page: Page, id: string) {
  await expect(frame(page), id).toHaveCount(1);
  await expect.poll(async () => {
    const own = (await el(page, id).boundingBox())!, around = (await frame(page).boundingBox())!;
    return Math.hypot(own.x + own.width / 2 - around.x - around.width / 2, own.y + own.height / 2 - around.y - around.height / 2);
  }, id).toBeLessThan(9);
  await expect(actions(page), id).toBeVisible();
}
const caretInBody = (page: Page) => page.evaluate(() => {
  const active = document.activeElement, selection = getSelection();
  return !!active?.closest(".page-canvas .ProseMirror") && !!selection?.rangeCount && active.contains(selection.getRangeAt(0).startContainer);
});

for (const tool of ["ボールペン", "蛍光ペン", "消しゴム", "なげなわ", "図形"]) {
  test(`${tool}のまま指で長方形の内側を1回押すと選ばれ、すぐ動かせて、大きさも変えられる`, async ({ page }) => {
    await open(page, note(geo("box", "rectangle", [240, 360], [200, 140])));
    await pick(page, tool);
    const before = await inHand(page), first = await shape(page, "box");
    await tap(page, [300, 410]);
    await expectChosen(page, "box");
    // To a place where no edge or middle of the paper is near enough to hold it.
    await expectMoved(page, "box", [300, 410], [370, 490]);
    const moved = await shape(page, "box");
    const { x, y } = await room(page, "se");
    await drag(page, line(x, y, x + 50, y + 30));
    const wide = await shape(page, "box");
    expect(wide.width - moved.width).toBeCloseTo(50, 0); expect(wide.height - moved.height).toBeCloseTo(30, 0);
    // The tool stays in hand, and nothing was written. Each change is one step back.
    expect(await inHand(page)).toBe(before);
    expect(await ink(page)).toEqual([]);
    for (let i = 0; i < 2; i++) await button(page, "取り消す").click();
    await expect.poll(async () => (await shape(page, "box")).x).toBeCloseTo(first.x, 0);
    expect((await shape(page, "box")).width).toBeCloseTo(first.width, 0);
  });
}

test("図形・立体・グラフ・表・3D教材・数式・文字の箱・写真は、どれも指で1回押すと選ばれる", async ({ page }) => {
  const doc = note(geo("circle", "ellipse", [60, 250], [90, 90]), geo("triangle", "triangle", [190, 250], [110, 90], { apexX: 55 }),
    lined("line", [330, 250], [[0, 0], [110, 80]]), arrow("arrow", [480, 330], [110, -80]), geo("sphere", "sphere", [630, 250], [90, 90]),
    graph("graph", [60, 400], [220, 180]), table("table", [420, 420]), solid("solid", [60, 640], [200, 160]), equation("formula", [330, 680], [120, 24], "x^2+y^2=1"), words("words", [330, 760], [120, 30], "箱の文字"),
    photo("photo", [540, 640], [160, 120]));
  Object.assign(doc.pageLayout!.overlay.overlaySnapshot.assets, picture);
  await open(page, doc);
  // Inside what has an inside, and beside a line as far as a finger misses it. None of it lies under the bar of the one before.
  for (const [id, at] of [["circle", [105, 275]], ["triangle", [245, 320]], ["line", [385, 300]], ["arrow", [535, 280]], ["sphere", [675, 275]], ["graph", [110, 440]],
    ["solid", [160, 720]], ["words", [360, 775]], ["photo", [680, 742]]] as [string, At][]) {
    await tap(page, at);
    await expectChosen(page, id);
  }
  for (const id of ["table", "formula"]) {
    const { x, y, width, height } = (await el(page, id).boundingBox())!;
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    await expectChosen(page, id);
  }
  // Beside everything it lets go.
  await tap(page, [700, 1000]);
  await expect(frame(page)).toHaveCount(0);
  expect(await ink(page)).toEqual([]);
});

test("選んだ文字の箱と数式は、もう一度押すと開き、打った字がそこに入る", async ({ page }) => {
  await open(page, note(words("words", [120, 420], [160, 30], "箱の文字"), equation("formula", [120, 640], [120, 24], "x^2")));
  for (const id of ["words", "formula"]) {
    const { x, y, width, height } = await shape(page, id), press = () => page.touchscreen.tap(x + width / 2, y + height / 2);
    await press();
    await expectChosen(page, id);
    await press();
    await expect(page.locator(".notebook-shape-editor :focus")).toBeVisible();
    await page.keyboard.type("+1");
    await expect.poll(async () => JSON.stringify((await figures(page)).find(s => s.id === id)!.props.blocks)).toContain("+1");
    await tap(page, [600, 1000]);
    await expect(page.locator(".notebook-shape-editor")).toHaveCount(0);
  }
});

test("重なっているときは、押したものが選ばれる。大きい枠を選んでいても、中の図形を1回で選び直せる", async ({ page }) => {
  await open(page, note(geo("frame", "rectangle", [100, 280], [500, 400]), geo("inner", "ellipse", [140, 320], [120, 100]),
    geo("back", "rectangle", [340, 460], [160, 120], { fill: "solid", fillColor: "#ffd54f" }), geo("front", "ellipse", [420, 520], [140, 110], { fill: "solid", fillColor: "#b7d3ff" })));
  await tap(page, [200, 370]); await expectChosen(page, "inner");
  await tap(page, [300, 640]); await expectChosen(page, "frame");
  // All of these lie in the frame which is chosen now.
  await tap(page, [360, 480]); await expectChosen(page, "back");
  await tap(page, [300, 640]); await expectChosen(page, "frame");
  await tap(page, [470, 560]); await expectChosen(page, "front");
  // The figure itself once more leaves it chosen.
  await tap(page, [490, 570]); await expectChosen(page, "front");
  const before = await place(page, "frame");
  await move(page, [490, 570], [520, 590]);
  expect(await place(page, "frame")).toEqual(before);
  // With the lasso the pencil takes the inner one from the frame around it as well.
  await pick(page, "なげなわ");
  for (const [at, id] of [[[300, 640], "frame"], [[200, 370], "inner"]] as [At, string][]) {
    const [there] = await onScreen(page, [at]);
    await stylus(page, [there, there]);
    await expectChosen(page, id);
  }
});

test("小さい図形が並んでいても、隣を押せば隣が選ばれる", async ({ page }) => {
  await open(page, note(...[0, 1, 2].map(i => geo("dot" + i, "ellipse", [300 + i * 34, 400], [14, 14]))));
  for (const i of [0, 1, 2, 1, 0]) {
    await tap(page, [307 + i * 34, 407]);
    await expectChosen(page, "dot" + i);
  }
  expect((await figures(page)).map(({ x, props }) => [x, props.w])).toEqual([[300, 14], [334, 14], [368, 14]]);
});

test("手書きの線は指では選ばれず、下にある図形が選ばれる", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [200, 140])));
  const [a, b, c, d] = await onScreen(page, [[260, 430], [420, 430], [260, 700], [420, 700]]);
  await stylus(page, line(...a, ...b)); await stylus(page, line(...c, ...d));
  await tap(page, [340, 700]);
  await expect(frame(page)).toHaveCount(0);
  await tap(page, [340, 430]);
  await expectChosen(page, "box");
  // What was written stays where it is written, as after a move with the lasso.
  expect(await ink(page)).toHaveLength(2);
});

test("本文の文字の上は本文が直せ、同じ枠の余白を押すと枠が選ばれる。枠を選んだ後も、文字を1回押すと直せる", async ({ page }) => {
  await open(page, sample([text("p_a", "短い行"), text("p_b", "次の行")], [geo("frame", "rectangle", [50, 56], [600, 240])], "2.1"));
  const at = await glyph(page, "短い行", 1), letters = async () => { await page.waitForTimeout(550); await page.touchscreen.tap(at.x + 2, at.y + at.height / 2); };
  await letters();
  await expect.poll(() => caretInBody(page)).toBe(true);
  await expect(frame(page)).toHaveCount(0);
  // One tap on a figure ends the editing and takes the figure.
  await tap(page, [400, 250]);
  expect(await caretInBody(page)).toBe(false);
  await expectChosen(page, "frame");
  expect(await inHand(page)).toBe("書く");
  await letters();
  await expect.poll(() => caretInBody(page)).toBe(true);
  await expect(frame(page)).toHaveCount(0);
  await page.keyboard.type("X");
  expect(bodyOf(await saved(page))[0].children[0].text).toMatch(/^短(X?い|いX)行$/);
});

test("図形に隠れて見えない文字は直さず、図形を選ぶ", async ({ page }) => {
  await open(page, sample([text("p_a", "見える行"), text("p_b", "隠れた行")], [], "2.1"));
  const { x, y, height } = await glyph(page, "隠れた行", 1);
  const [[left, top], [, below]] = await page.locator(".editor-canvas .page-canvas").first().evaluate((canvas, [x, y, height]) => {
    const box = canvas.getBoundingClientRect(), scale = box.width / (canvas as HTMLElement).offsetWidth;
    return [[(x - box.left) / scale, (y - box.top) / scale], [0, (y + height - box.top) / scale]];
  }, [x, y, height]);
  await page.evaluate(() => localStorage.clear());
  const cover = geo("cover", "rectangle", [left - 60, top - 4], [260, below - top + 8], { fill: "solid", fillColor: "#ffe08a" });
  await page.addInitScript(json => localStorage.setItem("sigma-ipad", json), JSON.stringify(stored(sample([text("p_a", "見える行"), text("p_b", "隠れた行")], [cover], "2.1"))));
  await reopen(page);
  await page.waitForTimeout(550);
  await page.touchscreen.tap(x + 2, y + height / 2);
  await expectChosen(page, "cover");
  await page.waitForTimeout(550);
  await page.touchscreen.tap(x + 2, y + height / 2);
  expect(await caretInBody(page)).toBe(false);
  await expectChosen(page, "cover");
});

test("画面いっぱいの枠の中では、枠は選ばれず、紙が動く。縁が見えていれば選べる", async ({ page }) => {
  await open(page, sample(Array.from({ length: 30 }, (_, i) => text("p_" + i, "")), [geo("frame", "rectangle", [40, 40], [710, 1030]), geo("inner", "ellipse", [340, 520], [60, 60])], "2.1"));
  await tap(page, [200, 700]);
  await expectChosen(page, "frame");
  await tap(page, [20, 700]);
  await expect(frame(page)).toHaveCount(0);
  const [[x, y]] = await onScreen(page, [[400, 560]]);
  for (const detail of [{ phase: "began", scale: 1, x, y }, { phase: "changed", scale: 3, x, y }, { phase: "ended" }]) {
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-pinch", { detail })), detail);
  }
  await page.waitForTimeout(400);
  await tap(page, [460, 620]);
  await expect(frame(page)).toHaveCount(0);
  await tap(page, [370, 550]);
  await expectChosen(page, "inner");
});

test("つまみに触れた指ともう1本で、紙を拡げようとしても、図形の大きさは変わらない", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [60, 60])));
  await tap(page, [270, 390]);
  await expectChosen(page, "box");
  const before = await figures(page), { x, y } = await room(page, "se");
  await page.waitForTimeout(550);
  await page.evaluate(async ([x, y]) => {
    const targets = new Map<number, Element>();
    const send = async (name: string, pointerId: number, clientX: number, clientY: number) => {
      if (name === "pointerdown") targets.set(pointerId, document.elementFromPoint(clientX, clientY)!);
      targets.get(pointerId)!.dispatchEvent(new PointerEvent(name, { pointerId, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1 }));
      if (name === "pointerdown") targets.get(pointerId)!.dispatchEvent(Object.defineProperty(new Event("touchstart", { bubbles: true }), "touches", { value: Array.from(targets) }));
      await new Promise(r => setTimeout(r, 16));
    };
    await send("pointerdown", 21, x, y); await send("pointermove", 21, x + 14, y + 14);
    await send("pointerdown", 22, x - 40, y - 40); await send("pointermove", 22, x - 80, y - 80); await send("pointermove", 21, x + 60, y + 60);
    await send("pointerup", 22, x - 80, y - 80); await send("pointerup", 21, x + 60, y + 60);
  }, [x, y]);
  await page.waitForTimeout(150);
  expect(await figures(page)).toEqual(before);
  await expectChosen(page, "box");
});

test("つまみを引いている間のもう1本の指は、Shift キーの代わりになる。図形は縦横の比を保って大きくなり、15度ごとに回り、紙は動かない", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [200, 140])));
  await tap(page, [340, 430]);
  await expectChosen(page, "box");
  const paper = () => page.locator(".editor-canvas .page-canvas").first().evaluate(el => { const { left, top, width } = el.getBoundingClientRect(); return [left, top, width]; }), still = await paper();
  /** One finger pulls a handle, another one comes and goes beside it, and the first one is lifted. `now`: the frame and the angle after each part of it. */
  const pull = async (grip: string, [near, far, last]: [At, At, At]) => {
    const { x, y } = await room(page, grip), beside = await onScreen(page, [[120, 900]]);
    await page.waitForTimeout(550);
    return page.evaluate(async ([[x, y], steps, [px, py]]) => {
      const wait = (ms: number) => new Promise(r => setTimeout(r, ms)), held = new Map<number, Element>();
      const pointer = (name: string, pointerId: number, clientX: number, clientY: number) => {
        if (name === "pointerdown") held.set(pointerId, document.elementFromPoint(clientX, clientY)!);
        const on = held.get(pointerId)!;
        on.dispatchEvent(new PointerEvent(name, { pointerId, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1 }));
        if (name === "pointermove") return;
        if (name === "pointerup") held.delete(pointerId);
        on.dispatchEvent(Object.defineProperty(new Event(name === "pointerdown" ? "touchstart" : "touchend", { bubbles: true, cancelable: true }), "touches", { value: Array.from(held) }));
      };
      const pinch = (phase: string, scale: number) => window.dispatchEvent(new CustomEvent("sigma-pinch", { detail: { phase, scale, x: px, y: py } }));
      const to = async ([dx, dy]: readonly [number, number]) => { for (let i = 1; i <= 6; i++) { pointer("pointermove", 21, x + dx * i / 6, y + dy * i / 6); await wait(16); } };
      const seenNow = () => { const { width, height } = document.querySelector(".notebook-chrome .overlay-selection-box")!.getBoundingClientRect(); return { width, height, angle: document.querySelector(".overlay-drag-readout")?.textContent ?? null }; };
      /** Once it has stood still for a few frames. */
      const now = async () => {
        await wait(60);
        let at = seenNow();
        for (let still = 0; still < 4;) { await new Promise(requestAnimationFrame); const next = seenNow(); still = JSON.stringify(next) === JSON.stringify(at) ? still + 1 : 0; at = next; }
        return at;
      };
      const seen = [];
      pointer("pointerdown", 21, x, y); await to(steps[0]); await wait(350); seen.push(await now());
      // The other one lands on the paper. The glass tells of two fingers, which would zoom the page.
      pointer("pointerdown", 22, px, py); pinch("began", 1); pinch("changed", 1.6); seen.push(await now());
      for (const p of steps.slice(1, 2)) { pointer("pointermove", 21, x + p[0], y + p[1]); seen.push(await now()); }
      pinch("ended", 1.6); pointer("pointerup", 22, px, py); seen.push(await now());
      for (const p of steps.slice(2)) { pointer("pointermove", 21, x + p[0], y + p[1]); seen.push(await now()); }
      pointer("pointerup", 21, x + steps.at(-1)![0], y + steps.at(-1)![1]);
      return seen;
    }, [[x, y], [near, far, last], beside[0]] as const);
  };
  const first = await shape(page, "box"), even = first.width / first.height, ratio = ({ width, height }: { width: number; height: number }) => width / height;
  const [alone, both, on, left, after] = await pull("se", [[60, 4], [90, 10], [120, 4]]);
  expect(ratio(alone)).toBeGreaterThan(even * 1.15);
  // From when it comes until the first one pulls on without it, they stay in proportion.
  for (const kept of [both, on, left]) expect(ratio(kept)).toBeCloseTo(even, 1);
  expect(on.width).toBeGreaterThan(both.width + 15);
  expect(ratio(after)).toBeGreaterThan(even * 1.3);
  await expectChosen(page, "box");
  expect(ratio(await shape(page, "box"))).toBeGreaterThan(even * 1.3);
  expect(await paper()).toEqual(still);
  // The one which turns.
  await button(page, "取り消す").click();
  const degrees = (await pull("turn", [[40, 6], [70, 20], [74, 24]])).map(({ angle }) => parseFloat(angle!));
  expect(degrees[0] % 15).not.toBe(0);
  expect(degrees.slice(1, 4).map(by => by % 15)).toEqual([0, 0, 0]);
  expect(degrees[2]).toBeGreaterThan(degrees[1]);
  await expectChosen(page, "box");
  expect(await paper()).toEqual(still);
  expect((await figures(page)).map(({ id }) => id)).toEqual(["box"]);
  expect(await ink(page)).toEqual([]);
});

test("指で選んだ図形の上でも、ペンは書く。図形は動かず、大きさも変わらない", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [200, 140])));
  const first = await figures(page);
  for (const [from, to] of [[[280, 400], [400, 460]], [[446, 508], [520, 560]]] as [At, At][]) {
    await tap(page, [300, 410]);
    await expectChosen(page, "box");
    const [a, b] = await onScreen(page, [from, to]);
    const before = (await ink(page)).length;
    await stylus(page, line(...a, ...b));
    await expect(frame(page)).toHaveCount(0);
    await expect.poll(async () => (await ink(page)).length).toBe(before + 1);
    expect((await figures(page)).map(({ x, y, props }) => ({ x, y, props }))).toEqual(first.map(({ x, y, props }) => ({ x, y, props })));
  }
  // With the lasso in hand the pencil moves it as before.
  await pick(page, "なげなわ");
  await tap(page, [300, 410]);
  const [a, b] = await onScreen(page, [[300, 410], [340, 450]]), box = await shape(page, "box");
  await stylus(page, line(...a, ...b));
  await expect.poll(async () => { const now = await shape(page, "box"); return [now.x - box.x, now.y - box.y]; })
    .toEqual([expect.closeTo(b[0] - a[0], 0), expect.closeTo(b[1] - a[1], 0)]);
  await expect.poll(async () => { const [x, y] = await place(page, "box"); return Math.hypot(x - 280, y - 400); }).toBeLessThan(3);
});

test("どんな大きさの図形でも、つまみは指で押せる広さがあり、真ん中は動かすために空いている", async ({ page }) => {
  const sizes = [12, 30, 44, 60, 90, 200];
  const doc = note(...sizes.map((size, i) => geo("s" + size, "rectangle", [80 + (i % 3) * 230, 260 + Math.floor(i / 3) * 230], [size, size])),
    geo("flat", "rectangle", [80, 760], [260, 14]), lined("short", [440, 760], [[0, 0], [26, 12]]), arrow("long", [560, 800], [150, 4]),
    geo("roof", "triangle", [80, 860], [70, 60], { apexX: 35 }), words("words", [240, 870], [24, 24], "あ"));
  await open(page, doc);
  for (const { id } of await figures(page)) {
    const box = (await el(page, id).boundingBox())!, middle = [box.x + box.width / 2, box.y + box.height / 2] as const;
    await page.waitForTimeout(550);
    await page.touchscreen.tap(...middle);
    await expectChosen(page, id);
    const grips = await page.locator("[data-room]").evaluateAll(all => all.map(node => node.getAttribute("data-room")!));
    expect(grips.length, id).toBeGreaterThan(0);
    const rooms = await Promise.all(grips.map(grip => room(page, grip)));
    for (const [i, r] of rooms.entries()) {
      expect(r.right - r.left, id + " " + grips[i]).toBeGreaterThanOrEqual(42); expect(r.bottom - r.top, id + " " + grips[i]).toBeGreaterThanOrEqual(42);
      // The handle which is seen lies in it, and a finger there meets the grips.
      expect(Math.min(r.x - r.left, r.right - r.x, r.y - r.top, r.bottom - r.y), id + " " + grips[i]).toBeGreaterThanOrEqual(2);
      expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".notebook-grips"), [r.x, r.y] as const), id + " " + grips[i]).toBe(true);
    }
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.matches(".notebook-selection"), middle), id).toBe(true);
    await expect(actions(page)).toBeVisible();
    // The bar keeps clear of the grips, and does not touch the frame which is seen.
    const bar = (await actions(page).boundingBox())!, { x, y, width, height } = (await frame(page).boundingBox())!;
    for (const r of [...rooms, { left: x - 6, right: x + width + 6, top: y - 6, bottom: y + height + 6 }]) {
      expect(r.left < bar.x + bar.width && r.right > bar.x && r.top < bar.y + bar.height && r.bottom > bar.y, id).toBe(false);
    }
  }
});

test("つまみの広さが重なる所では、近いほうのつまみが動く。ペンは見えているつまみだけを動かす", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [44, 44])));
  await pick(page, "なげなわ");
  const first = await shape(page, "box");
  // Under the right side, both the grip of the side and that of the corner have their room.
  for (const [down, by] of [[8, { width: 40, height: 0 }], [20, { width: 40, height: 30 }]] as const) {
    await tap(page, [262, 382]);
    await expectChosen(page, "box");
    const e = await room(page, "e"), at = [e.x + 8, e.y + down] as const;
    if (down > 8) for (const { left, right, top, bottom } of [e, await room(page, "se")]) expect(at[0] >= left && at[0] <= right && at[1] >= top && at[1] <= bottom).toBe(true);
    await drag(page, line(...at, at[0] + 40, at[1] + 30));
    const now = await shape(page, "box");
    expect([now.width - first.width, now.height - first.height]).toEqual([expect.closeTo(by.width, 0), expect.closeTo(by.height, 0)]);
    await button(page, "取り消す").click();
    await tap(page, [500, 900]);
    await expect(frame(page)).toHaveCount(0);
  }
  // In the room of the corner, but beside its handle, the lasso begins on the paper.
  await tap(page, [262, 382]);
  await expectChosen(page, "box");
  const { x, y } = await room(page, "se");
  await stylus(page, line(x + 16, y + 16, x + 60, y + 60));
  expect((await figures(page))[0].props).toMatchObject({ w: 44, h: 44 });
  await tap(page, [262, 382]);
  await expectChosen(page, "box");
  await stylus(page, line(x + 3, y + 3, x + 33, y + 33));
  const pulled = await shape(page, "box");
  expect([pulled.width - first.width, pulled.height - first.height]).toEqual([expect.closeTo(30, 0), expect.closeTo(30, 0)]);
});

test("小さい図形も指で動かせ、つまみで大きくも小さくもなる。小さくしている途中でつまみは離れない", async ({ page }) => {
  await open(page, note(geo("dot", "ellipse", [300, 400], [16, 16]), geo("box", "rectangle", [240, 560], [200, 140])));
  await tap(page, [308, 408]);
  await expectChosen(page, "dot");
  await expectMoved(page, "dot", [308, 408], [368, 448]);
  const { x, y } = await room(page, "se");
  await drag(page, line(x, y, x + 40, y + 40));
  expect((await shape(page, "dot")).width).toBeGreaterThan(50);
  // From its side it gets so narrow that its sides have no grips any more. The finger still has it.
  await tap(page, [300, 620]);
  await expectChosen(page, "box");
  const side = await room(page, "e");
  await drag(page, line(side.x, side.y, side.x - 170, side.y, 30));
  expect((await shape(page, "box")).width).toBeLessThan(36);
  await expectMoved(page, "box", [255, 630], [315, 660]);
});

test("指で書くとき、紙を動かしたとき、動いている紙を止めたとき、手のひらでは、図形は選ばれない", async ({ page }) => {
  const doc = sample(Array.from({ length: 60 }, (_, i) => text("p_" + i, i < 8 ? LONG : "")), [geo("box", "rectangle", [240, 620], [300, 260], { fill: "solid", fillColor: "#ffffff" })], "2.1");
  await open(page, doc);
  const [at, up] = await onScreen(page, [[380, 760], [380, 560]]);
  await drag(page, line(...at, ...up), "pointercancel");
  await expect(frame(page)).toHaveCount(0);
  // To and fro, so that the figure stays under the finger.
  await stopPaper(page, at, 1, true);
  await page.waitForTimeout(800);
  await expect(frame(page)).toHaveCount(0);
  // The palm beside the pencil, and just after it.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-writing", { detail: true })));
  const [there] = await onScreen(page, [[380, 760]]);
  await page.touchscreen.tap(...there);
  await palm(page, there);
  await page.waitForTimeout(100);
  await expect(frame(page)).toHaveCount(0);
  await tap(page, [380, 760]);
  await expectChosen(page, "box");
  await tap(page, [120, 760]);
  await expect(frame(page)).toHaveCount(0);
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  await tap(page, [380, 760]);
  await expect(frame(page)).toHaveCount(0);
});

test("図形の上のテープは、指で押すと開く", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [240, 160])));
  await pick(page, "マスキングテープ");
  const [a, b] = await onScreen(page, [[270, 440], [430, 440]]);
  await stylus(page, line(...a, ...b));
  const opened = page.locator(".editor-canvas [data-ink-brush=tape][data-revealed]");
  await expect(opened).toHaveCount(0);
  await tap(page, [350, 440]);
  await expect(opened).toHaveCount(1);
  await expect(frame(page)).toHaveCount(0);
  await tap(page, [270, 390]);
  await expectChosen(page, "box");
});

test("ロックした図形は、ほかに無いときだけ選ばれ、指では動かない。その中の図形と本文も、1回で押せる", async ({ page }) => {
  await open(page, sample([text("p_a", "短い行"), text("p_b", "")], [geo("locked", "rectangle", [50, 56], [600, 400], {}, { locked: true }),
    geo("inner", "ellipse", [340, 300], [80, 80]), geo("around", "rectangle", [60, 600], [500, 300]), geo("fixed", "ellipse", [200, 700], [100, 100], {}, { locked: true })], "2.1"));
  await tap(page, [200, 400]);
  await expectChosen(page, "locked");
  await expect(actions(page).getByRole("button", { name: "ロック解除" })).toBeVisible();
  await expect(page.locator("[data-grip]")).toHaveCount(0);
  await move(page, [200, 400], [260, 440]);
  expect(await place(page, "locked")).toEqual([50, 56]);
  await expectChosen(page, "locked");

  await tap(page, [380, 340]);
  await expectChosen(page, "inner");
  await tap(page, [200, 400]);
  await expectChosen(page, "locked");
  const at = await glyph(page, "短い行", 1);
  await page.waitForTimeout(550);
  await page.touchscreen.tap(at.x + 2, at.y + at.height / 2);
  await expect.poll(() => caretInBody(page)).toBe(true);
  await expect(frame(page)).toHaveCount(0);

  // The free frame around it comes first.
  await tap(page, [250, 750]);
  await expectChosen(page, "around");
  // The pencil writes over the locked one as well.
  await tap(page, [200, 400]);
  await expectChosen(page, "locked");
  const [a, b] = await onScreen(page, [[120, 400], [220, 420]]);
  await stylus(page, line(...a, ...b));
  await expect(frame(page)).toHaveCount(0);
  expect(await ink(page)).toHaveLength(1);
  expect((await figures(page)).map(s => s.id).toSorted()).toEqual(["around", "fixed", "inner", "locked"]);
});

test("指で選んだ図形は、長押しでメニューが開く。選んでいない図形は、ペンのままでは長押しで何も起きない", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [200, 140]), geo("other", "rectangle", [240, 640], [200, 140])));
  // A hand rests there as long.
  await rest(page, [340, 710]);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(frame(page)).toHaveCount(0);
  await tap(page, [340, 430]);
  await expectChosen(page, "box");
  await rest(page, [340, 430]);
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByRole("menuitem", { name: "ロック", exact: true }).tap();
  await actions(page).getByRole("button", { name: "ロック解除" }).tap();
  await rest(page, [340, 430]);
  await page.getByRole("menuitem", { name: "複製", exact: true }).tap();
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect((await figures(page)).filter(s => s.type === "geo")).toHaveLength(3);
  // After all of this it is still the finger's: the pencil writes over it.
  await expect(frame(page)).toHaveCount(1);
  const [a, b] = await onScreen(page, [[300, 430], [400, 450]]);
  await stylus(page, line(...a, ...b));
  await expect(frame(page)).toHaveCount(0);
  expect(await ink(page)).toHaveLength(1);
});

test("写真の長押しは、その所で手前に見えている写真だけを選ぶ", async ({ page }) => {
  const doc = note(photo("photo", [240, 360], [240, 180]), geo("cover", "rectangle", [240, 360], [100, 180], { fill: "solid", fillColor: "#ffe08a" }));
  Object.assign(doc.pageLayout!.overlay.overlaySnapshot.assets, picture);
  await open(page, doc);
  await rest(page, [290, 450]);
  await expect(frame(page)).toHaveCount(0);
  await rest(page, [420, 450]);
  await expectChosen(page, "photo");
});

test("切り抜いている写真に指を置いていても、終えた後にメニューが開かない", async ({ page }) => {
  const doc = note(photo("photo", [240, 360], [240, 180]));
  Object.assign(doc.pageLayout!.overlay.overlaySnapshot.assets, picture);
  await open(page, doc);
  await tap(page, [360, 450]);
  await actions(page).getByRole("button", { name: "トリミング" }).tap();
  await rest(page, [360, 450]);
  await actions(page).getByRole("button", { name: "閉じる" }).tap();
  await expect(actions(page).getByRole("button", { name: "トリミング" })).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("紙に重なったページ一覧を、選んだ文字の箱を押して閉じても、箱は開かない", async ({ page }) => {
  await open(page, note(words("words", [440, 360], [140, 30], "箱の文字")));
  await tap(page, [500, 375]);
  await expectChosen(page, "words");
  const list = page.getByRole("complementary", { name: "ページ一覧" }), editor = page.locator(".notebook-shape-editor");
  await button(page, "ページ一覧").click();
  await expect.poll(() => list.evaluate(node => node.getAnimations().length)).toBe(0);
  await tap(page, [500, 375]);
  await expect(list).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(editor).toHaveCount(0);
  await expectChosen(page, "words");
  await tap(page, [500, 375]);
  await expect(editor).toHaveCount(1);
});

test("ホワイトボードでも、ペンのまま指で図形を選んで動かせる。空いた所では紙が動く", async ({ page }) => {
  const doc = { ...sample([], [], "2.1"), pageLayout: { preset: "whiteboard", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
    canvas: { type: "whiteboard" }, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [geo("box", "rectangle", [240, 360], [200, 140])] } } } };
  await openInApp(page, doc);
  await expect(page.locator(".editor-canvas .whiteboard-canvas")).toBeVisible();
  const box = (await el(page, "box").boundingBox())!, at: At = [box.x + box.width / 2, box.y + box.height / 2];
  await page.touchscreen.tap(...at);
  await expectChosen(page, "box");
  await drag(page, line(...at, at[0] + 60, at[1] + 70));
  const after = (await el(page, "box").boundingBox())!;
  expect(after.x - box.x).toBeCloseTo(60, 0); expect(after.y - box.y).toBeCloseTo(70, 0);
  await expect(actions(page)).toBeVisible();
  // At once afterwards a tap beside it lets go. There a finger moves the board. One which stops the board while it glides chooses nothing.
  await page.touchscreen.tap(at[0] + 260, at[1] + 300);
  await expect(frame(page)).toHaveCount(0);
  // It glides down, away from the tools at the top, and the box stays on the screen. Its lower part is still under the finger a moment later.
  await drag(page, line(at[0] + 260, at[1] + 200, at[0] + 260, at[1] + 250));
  const glided = (await el(page, "box").boundingBox())!;
  expect(glided.y - after.y).toBeGreaterThan(60);
  await page.touchscreen.tap(glided.x + glided.width / 2, glided.y + glided.height - 20);
  await expect(frame(page)).toHaveCount(0);
  await page.waitForTimeout(550);
  const rests = (await el(page, "box").boundingBox())!;
  await page.touchscreen.tap(rests.x + rests.width / 2, rests.y + rests.height / 2);
  await expectChosen(page, "box");
});

test("選んで消し、取り消すと戻り、開き直しても残る", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 360], [200, 140]), geo("other", "ellipse", [500, 360], [120, 120])));
  await tap(page, [300, 410]);
  await actions(page).getByRole("button", { name: "削除", exact: true }).click();
  await expect.poll(async () => (await figures(page)).map(s => s.id)).toEqual(["other"]);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await figures(page)).map(s => s.id)).toEqual(["box", "other"]);
  await tap(page, [300, 410]);
  const moved = await expectMoved(page, "box", [300, 410], [320, 430]);
  await reopen(page);
  expect(await place(page, "box")).toEqual(moved);
});
