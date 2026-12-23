import { expect, test, type Page } from "@playwright/test";
import { button, givePen, glyph, line, LONG, open, reopen, sample, strokes, stylus, text } from "./notebook";

/**
 * The eraser which takes only what it goes over, on figures. What is left of a figure is kept as lines, arrows and
 * arcs, and looks while the pencil is down the way it does afterwards.
 */
type Kept = { id: string; type: string; x: number; y: number; parentId?: string; props: Record<string, unknown> };
type At = [x: number, y: number];
const PEN = { color: "#1f2937", labelColor: "#1f2937", dash: "solid", size: "m" };
const HEADS = { arrowheadStart: "none", arrowheadEnd: "none" };
const geo = (id: string, geo: string, [x, y]: At, [w, h]: At, props: object = {}, more: object = {}) =>
  ({ id, type: "geo", x, y, rotation: 0, ...more, props: { geo, w, h, fill: "none", fillColor: "#ffffff", ...PEN, ...props } });
const lined = (id: string, kind: string, [x, y]: At, points: At[], props: object = {}) =>
  ({ id, type: "line", x, y, rotation: 0, props: { kind, points: points.map(([x, y]) => ({ x, y })), closed: false, fill: "none", ...HEADS, ...PEN, ...props } });
const arrow = (id: string, [x, y]: At, [dx, dy]: At, props: object = {}) =>
  ({ id, type: "arrow", x, y, rotation: 0, props: { start: { x: 0, y: 0 }, end: { x: dx, y: dy }, fill: "none", ...HEADS, arrowheadEnd: "triangle", ...PEN, ...props } });

const note = (...shapes: object[]) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");
const kept = async (page: Page): Promise<Kept[]> => (await strokes(page)).filter(s => !s.props.ink);
const types = async (page: Page) => (await kept(page)).map(s => s.type);
/** The text a figure hangs on is added with the first change of a note. */
const loose = (shapes: readonly Kept[]) => shapes.map(({ id, type, x, y, props }) => ({ id, type, x, y, props }));
const el = (page: Page, id: string) => page.locator(`.editor-canvas [data-overlay-shape-id="${id}"]`);

/** Where a place of the paper is on the screen. */
async function onScreen(page: Page, points: readonly At[]): Promise<At[]> {
  const { left, top, scale } = await page.locator(".editor-canvas .page-canvas").first().evaluate(canvas => {
    const box = canvas.getBoundingClientRect();
    return { left: box.left, top: box.top, scale: box.width / (canvas as HTMLElement).offsetWidth };
  });
  return points.map(([x, y]) => [left + x * scale, top + y * scale]);
}
const eraser = async (page: Page, how: "なぞった所だけ消す" | "線ごと消す" = "なぞった所だけ消す") => {
  if (await button(page, "消しゴム").getAttribute("aria-pressed") !== "true") await button(page, "消しゴム").click();
  await button(page, how).click();
};
/** The eraser from one place of the paper to another. */
const rub = async (page: Page, from: At, to: At, options: Parameters<typeof stylus>[2] = {}) => {
  const [a, b] = await onScreen(page, [from, to]);
  await stylus(page, line(...a, ...b), options);
};
/** A finger, as WebKit sends it. */
async function finger(page: Page, from: At, to: At) {
  const [a, b] = await onScreen(page, [from, to]);
  await givePen(page);
  await page.evaluate(async list => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 11, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send("pointerup", list[list.length - 1]);
  }, line(...a, ...b));
  await page.waitForTimeout(200);
}

/** The paper itself. The circle of the eraser is not part of it. */
const picture = async (page: Page, from: At = [40, 230], to: At = [754, 700]) => {
  await page.addStyleTag({ content: ".notebook-ring { visibility: hidden }" });
  const [[x, y], [right, bottom]] = await onScreen(page, [from, to]);
  return (await page.screenshot({ clip: { x, y, width: right - x, height: bottom - y } })).toString("base64");
};
/** How many points of the screen differ by more than the edge of a line which is drawn a second time. */
const different = (page: Page, before: string, after: string) => page.evaluate(async pictures => {
  const [a, b] = await Promise.all(pictures.map(async data => {
    const image = new Image(), canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
    image.src = "data:image/png;base64," + data;
    await image.decode();
    canvas.width = image.width; canvas.height = image.height;
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  let count = 0;
  for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some(k => Math.abs(a[i + k] - b[i + k]) > 40)) count++;
  return count;
}, [before, after]);
/** Fewer points than this are edges of lines drawn a second time, as measured on a Mac. The Linux of the CI draws the edges in another way (4 to 15 points were seen), so pictures are compared on a Mac only; what was cut and saved is looked at everywhere. */
const EDGES = process.env.CI ? Infinity : 4;
/** How dark the darkest point around a place of the paper is, from 0 to 1. */
const ink = async (page: Page, [x, y]: At, reach = 5) => {
  const data = await picture(page, [x - reach, y - reach], [x + reach, y + reach]);
  return page.evaluate(async data => {
    const image = new Image(), canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
    image.src = "data:image/png;base64," + data;
    await image.decode();
    canvas.width = image.width; canvas.height = image.height;
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    let least = 255;
    for (let i = 0; i < pixels.length; i += 4) least = Math.min(least, (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3);
    return 1 - least / 255;
  }, data);
};

/** A figure, where the eraser goes over it, and what is left of it. */
const FIGURES: [figure: { id: string }, over: [At, At], left: string[]][] = [
  [geo("rectangle", "rectangle", [60, 250], [140, 90]), [[120, 235], [120, 265]], ["line"]],
  [geo("circle", "ellipse", [240, 250], [90, 90]), [[285, 235], [285, 265]], ["arc"]],
  [geo("triangle", "triangle", [370, 250], [120, 90], { apexX: 60 }), [[430, 325], [430, 355]], ["line"]],
  [geo("hexagon", "regularPolygon", [530, 250], [100, 90], { polygonSides: 6 }), [[580, 325], [580, 355]], ["line"]],
  [geo("turned", "rectangle", [660, 260], [70, 70], { dash: "dashed" }, { rotation: .4 }), [[640, 295], [680, 295]], ["line"]],
  [lined("line", "polyline", [60, 380], [[0, 0], [140, 60]]), [[130, 395], [130, 425]], ["line", "line"]],
  [arrow("arrow", [240, 380], [120, 60]), [[300, 395], [300, 425]], ["arrow", "arrow"]],
  [lined("polyline", "polyline", [400, 380], [[0, 60], [50, 0], [100, 60], [150, 0]]), [[475, 395], [475, 425]], ["line", "line"]],
  [lined("curve", "curve", [590, 380], [[0, 60], [40, -20], [90, 80], [140, 0]]), [[655, 390], [655, 430]], ["line", "line"]],
  [geo("round", "rectangle", [60, 480], [140, 90], { radius: 24, size: "l" }), [[50, 525], [75, 525]], ["line"]],
  [geo("diamond", "diamond", [240, 480], [110, 90], { color: "#ce4751" }), [[260, 495], [275, 510]], ["line"]],
  [geo("hand", "rectangle", [390, 480], [120, 90], { roughness: 1 }), [[450, 465], [450, 495]], ["line"]],
  [{ id: "arc", type: "arc", x: 560, y: 480, rotation: 0, props: { kind: "arc", r: 60, startAngle: 3.4, endAngle: 6, ...HEADS, arrowheadEnd: "triangle", color: PEN.color, dash: "solid", size: "m" } } as { id: string },
    [[620, 465], [620, 495]], ["arc", "arc"]],
  [geo("oval", "ellipse", [60, 600], [140, 80], { roughness: 1 }), [[130, 585], [130, 615]], ["line"]],
  [arrow("hand-arrow", [240, 600], [130, 70], { roughness: 1 }), [[305, 620], [305, 650]], ["line", "line"]],
];

test("なぞった所だけ消す消しゴムは、図形の線をこすった所だけ消し、離しても見た目は変わらない", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, note(...FIGURES.map(([figure]) => figure)));
  await eraser(page);
  const whole = await kept(page), looks = [await picture(page)];
  for (const [{ id }, [from, to], left] of FIGURES) {
    const middle: At = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], before = await kept(page);
    await rub(page, from, to, { lift: false });
    // Nothing is in the material yet, and nothing of the line is left under the eraser.
    expect(loose(await kept(page)), id).toEqual(loose(before));
    expect(await ink(page, middle), id).toBeLessThan(.05);
    const during = await picture(page);
    expect(await different(page, looks[looks.length - 1], during), id).toBeGreaterThan(10);
    await stylus(page, await onScreen(page, [to]), { down: false });
    const after = await kept(page), others = new Set(before.map(s => s.id));
    expect(after.filter(s => !others.has(s.id)).map(s => s.type), id).toEqual(left);
    expect(after.some(s => s.id === id), id).toBe(false);
    looks.push(await picture(page));
    expect(await different(page, during, looks[looks.length - 1]), id).toBeLessThan(EDGES);
  }
  // Every stroke of the eraser is one step.
  const cut = await kept(page);
  for (let i = FIGURES.length; i > 0; i--) {
    await button(page, "取り消す").click();
    await expect.poll(async () => different(page, await picture(page), looks[i - 1])).toBeLessThan(EDGES);
  }
  await expect.poll(async () => loose(await kept(page))).toEqual(loose(whole));
  for (let i = 0; i < FIGURES.length; i++) await button(page, "やり直す").click();
  await expect.poll(async () => (await kept(page)).map(s => s.id)).toEqual(cut.map(s => s.id));
  await reopen(page);
  expect(await different(page, await picture(page), looks[looks.length - 1])).toBeLessThan(EDGES);
});

test("「指で書く」を入れると、指でも図形の一部を消せる", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 300], [200, 140])));
  await eraser(page);
  // A finger moves the page until writing with it is on.
  await finger(page, [340, 280], [340, 320]);
  expect(await types(page)).toEqual(["geo"]);
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  await finger(page, [340, 280], [340, 320]);
  await expect.poll(() => types(page)).toEqual(["line"]);
  expect(await ink(page, [340, 301])).toBeLessThan(.05);
  expect(await ink(page, [300, 301])).toBeGreaterThan(.5);
  // What is left can go as well, until there is nothing.
  await finger(page, [240, 300], [440, 300]); await finger(page, [440, 300], [440, 440]);
  await finger(page, [440, 440], [240, 440]); await finger(page, [240, 440], [240, 300]);
  await expect.poll(() => types(page)).toEqual([]);
});

test("塗りと中の文字は残り、こすった所の線だけが消える。残りは1つのまとまりのまま", async ({ page }) => {
  await open(page, note(geo("filled", "rectangle", [100, 300], [200, 140], { fill: "solid", fillColor: "#ffd54f", label: "AB" }),
    geo("dots", "ellipse", [400, 300], [160, 120], { fill: "solid", fillColor: "#a5d6a7", fillOpacity: .5 })));
  await eraser(page);
  await rub(page, [200, 280], [200, 330], { lift: false });
  const during = await picture(page);
  // Under the eraser the surface goes on to its edge.
  expect(await ink(page, [200, 304], 2)).toBeLessThan(.4);
  expect(await ink(page, [200, 304], 2)).toBeGreaterThan(.1);
  await expect(el(page, "filled").locator("text")).toBeVisible();
  await stylus(page, await onScreen(page, [[200, 330]]), { down: false });
  expect(await different(page, during, await picture(page))).toBeLessThan(EDGES);
  await rub(page, [480, 400], [480, 440]);
  const all = await kept(page), group = (id: string) => all.find(s => s.id === id)?.parentId;
  expect(all.find(s => s.id === "filled")?.props).toMatchObject({ geo: "rectangle", fill: "solid", fillColor: "#ffd54f", label: "AB", strokeOpacity: 0 });
  expect(all.filter(s => s.parentId === group("filled")).map(s => s.type)).toEqual(["geo", "line"]);
  expect(all.filter(s => s.parentId === group("dots")).map(s => s.type)).toEqual(["geo", "arc"]);
  expect(group("filled")).toBeTruthy(); expect(group("dots")).toBeTruthy(); expect(group("filled")).not.toBe(group("dots"));
  // Text above them pushes the surface and its line down together.
  const look = await picture(page, [80, 280], [600, 460]);
  await reopen(page);
  expect(await different(page, await picture(page, [80, 280], [600, 460]), look)).toBeLessThan(EDGES);
  await button(page, "取り消す").isDisabled();
});

test("線を全部なぞって消しても、図形に付いた文字は残る。線ごと消すと一緒に消える", async ({ page }) => {
  const words = [{ type: "paragraph", id: "t_a", children: [{ type: "text", text: "A" }] }];
  await open(page, note(lined("side", "polyline", [240, 300], [[0, 0], [200, 0]]),
    { id: "name", type: "text", x: 320, y: 320, rotation: 0, anchor: { type: "shape", shapeId: "side", dx: 80, dy: 20 }, props: { w: 30, h: 24, blocks: words, color: "#1f2937", size: "m" } }));
  const before = (await el(page, "name").boundingBox())!;
  await eraser(page);
  await rub(page, [230, 300], [450, 300]);
  expect((await kept(page)).map(s => s.id)).toEqual(["name"]);
  const after = (await el(page, "name").boundingBox())!;
  expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(1);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await kept(page)).map(s => s.id)).toEqual(["side", "name"]);
  await eraser(page, "線ごと消す");
  await rub(page, [300, 290], [300, 310]);
  expect(await kept(page)).toEqual([]);
});

test("立体・グラフ・表・文字の箱・動画の枠は、縁をなぞっても欠けない", async ({ page }) => {
  const words = [{ type: "paragraph", id: "t_a", children: [{ type: "text", text: "箱の文字" }] }];
  const doc = note(geo("sphere", "sphere", [60, 240], [100, 100]), geo("prism", "prism", [200, 240], [100, 100], { baseSides: 3 }),
    { id: "words", type: "text", x: 340, y: 250, rotation: 0, props: { w: 120, h: 40, blocks: words, color: "#1f2937", size: "m" } },
    { ...geo("locked", "rectangle", [500, 240], [120, 90]), locked: true },
    geo("video", "rectangle", [60, 720], [240, 135], { fill: "solid", fillColor: "#f1f1f1", radius: 8, label: "YouTube" }));
  Object.assign(doc.pageLayout!.overlay.overlaySnapshot, { extensions: { "sigma.video": { video: { url: "https://www.youtube.com/watch?v=abcdefghijk" } } } });
  await open(page, doc);
  await button(page, "図形").click(); await button(page, "座標軸").click();
  await stylus(page, line(...(await onScreen(page, [[60, 420]]))[0], ...(await onScreen(page, [[300, 620]]))[0]));
  await button(page, "挿入").click();
  await page.locator(".notebook-pop[data-menu=insert]").getByRole("button", { name: "表", exact: true }).click();
  await expect.poll(async () => (await types(page)).sort()).toEqual(["geo", "geo", "geo", "geo", "graph2dShape", "tableShape", "text"]);
  await eraser(page);
  const before = await kept(page);
  for (const { id } of before) {
    const { x, y, width, height } = (await el(page, id).first().boundingBox())!, middle = [x + width / 2, y + height / 2];
    await stylus(page, line(middle[0], y - 14, middle[0], y + 14)); await stylus(page, line(x - 14, middle[1], x + 14, middle[1]));
  }
  expect(await kept(page)).toEqual(before);
});

test("何を消すかで図形を外すと、図形はこすっても残る", async ({ page }) => {
  await open(page, note(geo("box", "rectangle", [240, 300], [200, 140])));
  await eraser(page);
  await button(page, "図形を消す").click();
  await rub(page, [340, 280], [340, 320]);
  expect(await types(page)).toEqual(["geo"]);
});

test("図形に付いた文字と手書きは、図形が欠けても、本文が増えても、図形と一緒の所にある", async ({ page }) => {
  const words = [{ type: "paragraph", id: "t_a", children: [{ type: "text", text: "名前" }] }];
  await open(page, note(geo("box", "rectangle", [240, 300], [200, 140]),
    { id: "label", type: "text", x: 450, y: 310, rotation: 0, anchor: { type: "shape", shapeId: "box", dx: 210, dy: 10 }, props: { w: 60, h: 24, blocks: words, color: "#1f2937", size: "m" } },
    { ...lined("stroke", "freehand", [260, 380], [[0, 0], [30, 14], [60, 20]]),
      props: { kind: "freehand", points: [{ x: 0, y: 0 }, { x: 30, y: 14 }, { x: 60, y: 20 }], closed: false, color: "#1f2937", dash: "solid", size: "m",
        ink: { version: 1, brush: "pen", width: 3, pin: { type: "figure", shapeId: "box", rx: .1, ry: 80 / 140 } } } }));
  const places = async () => Promise.all(["stroke", "label"].map(async name => (await el(page, name).first().boundingBox())!));
  const moved = async () => Math.max(...(await places()).map((b, i) => Math.hypot(b.x - before[i].x, b.y - before[i].y)));
  const before = await places();
  await eraser(page);
  await button(page, "ペンを消す").click();
  await rub(page, [340, 280], [340, 320]);
  await rub(page, [420, 440], [460, 440]);
  const pieces = (await kept(page)).filter(s => s.type === "line");
  expect(pieces).toHaveLength(2);
  expect(pieces.map(s => s.id)).toContain((await strokes(page)).find(s => s.id === "stroke")?.props.ink.pin.shapeId);
  expect(await moved()).toBeLessThan(1);
  await reopen(page);
  expect(await moved()).toBeLessThan(1);
  // More text pushes everything down by the same.
  const top = (await el(page, pieces[0].id).first().boundingBox())!.y;
  await button(page, "テキスト・数式").click();
  const first = await glyph(page, "数列");
  await page.mouse.click(first.x + 1, first.y + 8);
  await page.keyboard.press("Home"); await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  const down = (await el(page, pieces[0].id).first().boundingBox())!.y - top;
  expect(down).toBeGreaterThan(20);
  for (const [i, box] of (await places()).entries()) expect(Math.abs(box.y - before[i].y - down)).toBeLessThan(1);
});

test("線ごと消す消しゴムは、塗りのある図形も、線に触れたら丸ごと消す", async ({ page }) => {
  await open(page, note(geo("plain", "rectangle", [100, 300], [160, 120]), geo("filled", "ellipse", [340, 300], [160, 120], { fill: "solid", fillColor: "#ffd54f" })));
  await eraser(page, "線ごと消す");
  // On the surface nothing goes: it is a place to write on.
  await rub(page, [380, 350], [460, 370]);
  expect(await types(page)).toEqual(["geo", "geo"]);
  await rub(page, [420, 290], [420, 312], { lift: false });
  await expect(el(page, "filled")).toBeHidden();
  await stylus(page, await onScreen(page, [[420, 312]]), { down: false });
  expect((await kept(page)).map(s => s.id)).toEqual(["plain"]);
  await rub(page, [90, 360], [110, 360]);
  expect(await kept(page)).toEqual([]);
  await button(page, "取り消す").click(); await button(page, "取り消す").click();
  await expect.poll(() => types(page)).toEqual(["geo", "geo"]);
});
