import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { normalizeOverlaySnapshot, type OverlayPoint, type OverlayShape } from "@/features/document";
import { getLineSvgPath, isInk, resolveShapeAnchorPositions, type InkLine } from "@/features/drawing";
import { serializeOverlaySvg, type OverlaySvgRenderers } from "@/features/rendering/adapters/svg";
import { overlayStrokeWidth } from "@/features/rendering/core";
import { createInkLine } from "@/lib/notebook-ink";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { cutFigure, takeFigure, withPieces } from "./cut-figure";
import { figureLines, type Figure } from "./figures";

const WIDTH = 420, HEIGHT = 340;
type Command = Parameters<typeof buildInsertShape>[0]["command"];
const make = (command: Command, props: object = {}, more: object = {}, points?: OverlayPoint[]): Figure => {
  const shape = buildInsertShape({ kind: "insert", command } as Parameters<typeof buildInsertShape>[0], { x: 100, y: 90 }, { x: 300, y: 230 }, command, points)!;
  return { ...shape, ...more, props: { ...shape.props, ...props } } as Figure;
};
const ZIGZAG = [{ x: 60, y: 60 }, { x: 160, y: 240 }, { x: 230, y: 70 }, { x: 350, y: 220 }];
const label: Figure = { id: "words", type: "text", x: 120, y: 100, props: { w: 60, h: 24, blocks: [{ type: "paragraph", id: "p", children: [{ type: "text", text: "A" }] }], color: "#000000", size: "m" } } as Figure;

/** The page is drawn this many times as large. A curve is drawn as exactly as the pixels ask for. */
const FINE = 4;
/** How opaque each point of the page is, as it is exported. */
async function picture(shapes: readonly OverlayShape[]) {
  const svg = serializeOverlaySvg([...shapes], {}, { width: WIDTH, height: HEIGHT }, {} as OverlaySvgRenderers), wide = WIDTH * FINE;
  const canvas = createCanvas(wide, HEIGHT * FINE), context = canvas.getContext("2d"), page = new Float32Array(WIDTH * HEIGHT);
  if (!svg) return page;
  context.drawImage(await loadImage(Buffer.from(svg.replace(/ width="\d+" height="\d+"/, ` width="${wide}" height="${HEIGHT * FINE}"`))), 0, 0);
  const { data } = context.getImageData(0, 0, wide, HEIGHT * FINE);
  for (let i = 3; i < data.length; i += 4) if (data[i]) page[Math.floor((i >> 2) / wide / FINE) * WIDTH + Math.floor((i >> 2) % wide / FINE)] += data[i] / FINE / FINE;
  return page;
}
const all = (rest: { base?: OverlayShape; pieces: readonly OverlayShape[] }) => [...(rest.base ? [rest.base] : []), ...rest.pieces];
const rubbed = (figure: Figure, places: readonly OverlayPoint[], radius = 8) => {
  const cut = cutFigure(figure)!;
  cut.rub(places, radius);
  return cut.rest();
};
/** The curve as it is drawn, in short steps. */
const curveOf = (points: OverlayPoint[]) => {
  let from = points[0];
  return getLineSvgPath(points, "curve").split(/(?=[MQL])/).flatMap((command): OverlayPoint[] => {
    const n = command.slice(1).trim().split(" ").map(Number), a = from, to = { x: n[n.length - 2], y: n[n.length - 1] };
    from = to;
    if (command[0] !== "Q") return [to];
    return Array.from({ length: 20 }, (_, i) => { const t = (i + 1) / 20, u = 1 - t; return { x: u * u * a.x + 2 * u * t * n[0] + t * t * to.x, y: u * u * a.y + 2 * u * t * n[1] + t * t * to.y }; });
  });
};
/** Somewhere on the line of the figure, from 0 to 1. */
const on = (figure: Figure, share: number): OverlayPoint => {
  const lines = figureLines(figure.type === "geo" ? { ...figure, props: { ...figure.props, fill: "none" } } : figure)![0];
  const line = figure.type === "line" && figure.props.kind !== "polyline" ? curveOf(lines) : lines;
  const steps = line.slice(1).map((p, i) => Math.hypot(p.x - line[i].x, p.y - line[i].y));
  let left = steps.reduce((sum, step) => sum + step, 0) * share;
  for (let i = 0; i < steps.length; i++) {
    if (left <= steps[i]) { const t = steps[i] && left / steps[i]; return { x: line[i].x + (line[i + 1].x - line[i].x) * t, y: line[i].y + (line[i + 1].y - line[i].y) * t }; }
    left -= steps[i];
  }
  return line[line.length - 1];
};
/** On the screen a box and a polygon are drawn one point inside their frame, and in an export on it. */
const onScreen = (figure: Figure): Figure => {
  if (figure.type !== "geo" || figure.props.geo === "ellipse" || figure.props.roundedDiamond || figure.props.roughness) return figure;
  const { w, h, apexX } = figure.props;
  return { ...figure, x: figure.x + 1, y: figure.y + 1, props: { ...figure.props, w: w - 2, h: h - 2, ...(apexX !== undefined && { apexX: apexX - 1 }) } };
};
/** Nothing of the line is left where the eraser was, and everywhere else the page looks the way it did. */
async function expectOnlyRubbedGone(figure: Figure, places: readonly OverlayPoint[], radius = 8) {
  const [before, after] = await Promise.all([picture([onScreen(figure)]), picture(all(rubbed(figure, places, radius)))]);
  let left = 0, changed = 0, gone = 0;
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    const i = y * WIDTH + x, far = Math.min(...places.map(p => Math.hypot(x + .5 - p.x, y + .5 - p.y)));
    if (far < radius - 2) { left = Math.max(left, after[i]); if (before[i] > 128) gone++; }
    else if (far > radius + 5) changed = Math.max(changed, Math.abs(before[i] - after[i]));
  }
  expect(gone, "the eraser was on the line").toBeGreaterThan(4);
  expect(left, "what is left under the eraser").toBeLessThan(8);
  expect(changed, "what changed beside it").toBeLessThan(64);
}

const FIGURES: [name: string, figure: Figure, line: string][] = [
  ["line", make("line"), "line"],
  ["arrow", make("arrow"), "arrow"],
  ["polyline", make("polyline", {}, {}, ZIGZAG), "line"],
  ["closed polyline", make("polyline", { closed: true }, {}, ZIGZAG), "line"],
  ["curve through three points", make("curve", {}, {}, ZIGZAG.slice(0, 3)), "line"],
  ["curve through four points", make("curve", {}, {}, ZIGZAG), "line"],
  ["curve drawn by hand", make("freehand", {}, {}, Array.from({ length: 40 }, (_, i) => ({ x: 60 + i * 7, y: 160 + 70 * Math.sin(i / 5) }))), "line"],
  ["rectangle", make("rectangle"), "line"],
  ["thick rectangle", make("rectangle", { size: "xl" }), "line"],
  ["rectangle with round corners", make("rectangle", { radius: 30 }), "line"],
  ["circle", make("circle", { w: 160, h: 160 }, { x: 120, y: 80 }), "arc"],
  ["ellipse", make("ellipse", { w: 220, h: 130 }, { x: 90, y: 90 }), "arc"],
  ["triangle", make("triangle", { apexX: 40 }), "line"],
  ["diamond", make("diamond"), "line"],
  ["diamond with round corners", make("diamond", { roundedDiamond: true }), "line"],
  ["octagon", make("octagon"), "line"],
  ["block arrow", make("blockArrow", { fill: "none" }), "line"],
  ["arc", make("arc", { r: 130, rx: 130, ry: 90 }, { x: 80, y: 80 }), "arc"],
  ["sector", make("sector", { r: 130, rx: 130, ry: 90, fill: "none" }, { x: 80, y: 80 }), "line"],
];
/** A line drawn by hand wobbles in its own way, and what is left of it goes on in the same way. */
const BY_HAND = FIGURES.filter(([, { type, props }]) => type !== "arc" && !("kind" in props && props.kind !== "polyline"))
  .map(([name, figure]): [string, Figure, string] => [name + " drawn by hand", { ...figure, props: { ...figure.props, roughness: 1 } } as Figure, "line"]);
const TURNED = FIGURES.map(([name, figure, line]): [string, Figure, string] => [name + ", turned and mirrored", { ...figure, rotation: .5, flipX: true } as Figure, line]);

describe("the eraser which takes only what it goes over", () => {
  it.each([...FIGURES, ...TURNED, ...BY_HAND])("cuts a %s and leaves the rest of it as it looked", async (_name, figure, type) => {
    // Not on a round corner, where the line does not go to the corner.
    for (const places of [[on(figure, .2)], [on(figure, .2), on(figure, .62)]]) {
      const { base, pieces } = rubbed(figure, places);
      expect(base).toBeUndefined();
      expect(new Set(pieces.map(s => s.type))).toEqual(new Set([type]));
      await expectOnlyRubbedGone(figure, places);
      // What is kept is a figure which every other version of the app can open.
      expect(normalizeOverlaySnapshot({ version: 1, shapes: pieces, assets: {} }).shapes).toEqual(pieces);
    }
  });

  it("makes one piece of a closed line and two of an open one", () => {
    const pieces = (command: Command, ...places: number[]) => { const f = make(command); return rubbed(f, places.map(p => on(f, p))).pieces.length; };
    expect([pieces("rectangle", .3), pieces("rectangle", 0), pieces("rectangle", .2, .7), pieces("circle", .3), pieces("circle", 0, .5)]).toEqual([1, 1, 2, 1, 2]);
    expect([pieces("line", .5), pieces("line", 0), pieces("line", 1), pieces("line", .3, .6)]).toEqual([2, 1, 1, 3]);
  });
  it("keeps the corners of a rectangle, and nothing else", () => {
    const figure = make("rectangle"), [piece] = rubbed(figure, [{ x: 200, y: 91 }]).pieces;
    if (piece.type !== "line") throw new Error("a line was expected");
    const { points, kind, closed } = piece.props;
    expect({ kind, closed }).toEqual({ kind: "polyline", closed: false });
    expect(points.map(p => ({ x: p.x + piece.x, y: p.y + piece.y }))).toEqual([
      { x: 208, y: 91 }, { x: 299, y: 91 }, { x: 299, y: 229 }, { x: 101, y: 229 }, { x: 101, y: 91 }, { x: 192, y: 91 }]);
  });
  it("takes a line as soon as its edge is touched, and nothing beside it", () => {
    const cut = cutFigure(make("rectangle", { size: "xl" }))!;
    expect(cut.rub([{ x: 200, y: 91 - 8 - 2.5 - .5 }], 8)).toBe(false);
    expect(cut.rub([{ x: 200, y: 160 }], 16)).toBe(false);
    expect(cut.rest()).toMatchObject({ pieces: [{ type: "geo" }] });
    expect(cut.rub([{ x: 200, y: 91 - 8 - 2 }], 8)).toBe(true);
    expect(cut.rest().pieces.map(s => s.type)).toEqual(["line"]);
  });
  it.each([["thin line", make("line", { size: "xs" })], ["line made thicker", make("line", { size: "xl", strokeScale: 2 })], ["thick rectangle", make("rectangle", { size: "xl" })],
    ["circle", make("circle", { w: 160, h: 160 })], ["curve", make("curve", {}, {}, ZIGZAG)]] as const)("goes by the edge of a %s, whether it takes the part or the whole", (_name, figure) => {
    const seen = onScreen(figure), at = on(seen, .25), next = on(seen, .2501), far = Math.hypot(next.x - at.x, next.y - at.y), { size, strokeScale } = figure.props as { size: "m"; strokeScale?: number };
    for (const radius of [1, 8]) for (const beside of [-.2, .2]) {
      const away = (radius + overlayStrokeWidth(size, strokeScale) / 2 + beside) / far;
      // Beside the line, on the outer side of one which goes around.
      const [place] = [1, -1].map(side => ({ x: at.x - side * (next.y - at.y) * away, y: at.y + side * (next.x - at.x) * away })).sort((a, b) => Math.hypot(b.x - 200, b.y - 160) - Math.hypot(a.x - 200, a.y - 160));
      expect([cutFigure(figure)!.rub([place], radius), takeFigure(figure)!.rub([place], radius)], `${radius}, ${beside}`).toEqual([beside < 0, beside < 0]);
    }
  });
  it("goes on with the same pieces while it moves, and leaves none in the end", () => {
    const figure = make("line"), cut = cutFigure(figure)!;
    cut.rub([on(figure, .5)], 8);
    const ids = cut.rest().pieces.map(s => s.id);
    expect(new Set([...ids, figure.id]).size).toBe(3);
    cut.rub([on(figure, .55)], 8);
    expect(cut.rest().pieces.map(s => s.id)).toEqual(ids);
    cut.rub(Array.from({ length: 51 }, (_, i) => on(figure, i / 50)), 8);
    expect(cut.rest().pieces).toEqual([]);
  });

  it.each(["rectangle", "circle", "arrow", "curve", "sector"] as const)("keeps the style of a %s", command => {
    const style = { color: "#ce4751", size: "l", dash: "dashed", dashPattern: [9, 4], strokeScale: 1.5, strokeOpacity: .6 };
    const place = { opacity: .5, stackLayer: "background", parentId: "group" };
    const figure = make(command, style, place, ZIGZAG);
    for (const piece of rubbed(figure, [on(figure, .3)]).pieces) {
      expect(piece).toMatchObject(place);
      expect(piece.props).toMatchObject(style);
    }
  });
  it.each(["rectangle", "diamond", "circle", "polyline", "arrow"] as const)("keeps a %s drawn by hand", command => {
    const figure = make(command, { roughness: 1 }, {}, ZIGZAG);
    for (const piece of rubbed(figure, [on(figure, .3)]).pieces) expect(piece.props).toMatchObject({ roughness: 1 });
  });
  it("keeps the inside of a frame free for what is in it", () => {
    const [piece] = rubbed(make("rectangle", { hitTestMode: "stroke" }), [{ x: 200, y: 91 }]).pieces;
    expect(piece.props).toMatchObject({ hitTestMode: "stroke" });
  });

  it.each([["arrow", make("arrow", { arrowheadStart: "dot", arrowheadEnd: "triangle" })], ["polyline", make("polyline", { arrowheadStart: "dot", arrowheadEnd: "triangle" }, {}, ZIGZAG)],
    ["arc", make("arc", { arrowheadStart: "dot", arrowheadEnd: "triangle" })], ["curve", make("curve", { arrowheadStart: "dot", arrowheadEnd: "triangle" }, {}, ZIGZAG)]] as const,
  )("leaves the heads of an %s on its own ends", (_name, figure) => {
    const heads = (places: number[]) => rubbed(figure, places.map(p => on(figure, p))).pieces.map(s => {
      const { arrowheadStart: start, arrowheadEnd: end } = s.props as { arrowheadStart?: string; arrowheadEnd?: string };
      return [start ?? "none", end ?? "none"];
    });
    expect(heads([.4])).toEqual([["dot", "none"], ["none", "triangle"]]);
    expect(heads([.3, .6])).toEqual([["dot", "none"], ["none", "none"], ["none", "triangle"]]);
    // A head goes with the end of the line it stands on, and never stays behind alone.
    expect(heads([1])).toEqual([["dot", "none"]]);
    expect(heads([0])).toEqual([["none", "triangle"]]);
    const end = on(figure, 1), before = on(figure, .97), far = Math.hypot(before.x - end.x, before.y - end.y);
    expect(rubbed(figure, [{ x: end.x + (before.x - end.x) * 10 / far, y: end.y + (before.y - end.y) * 10 / far }], 3).pieces.map(s => (s.props as { arrowheadEnd?: string }).arrowheadEnd ?? "none")).toEqual(["none"]);
  });

  it.each([["rectangle", make("rectangle", { fill: "solid", fillColor: "#ffd54f" })], ["circle", make("circle", { fill: "solid" })],
    ["sector", make("sector", { fill: "solid", fillColor: "#ffd54f" })], ["closed polyline", make("polyline", { fill: "solid", closed: true, fillPattern: "dots" }, {}, ZIGZAG)],
    ["figure with letters", make("rectangle", { label: "AB" })], ["line with letters", make("line", { label: "5 cm" })]] as const,
  )("leaves the surface and the letters of a filled %s, and takes only its line", async (_name, figure) => {
    const { base, pieces } = rubbed(figure, [on(figure, .3)]);
    expect(base).toEqual({ ...figure, groupId: base!.groupId, props: { ...figure.props, strokeOpacity: 0 } });
    expect(pieces.length).toBeGreaterThan(0);
    // They stay together: moved, colored and deleted as the one figure they were.
    expect(new Set(pieces.map(s => s.groupId))).toEqual(new Set([base!.groupId]));
    const { shapes } = normalizeOverlaySnapshot({ version: 1, shapes: withPieces([figure], [{ figure: figure as Figure, base, pieces }]), assets: {} });
    const [group] = shapes.filter(s => s.type === "group");
    expect(shapes.filter(s => s !== group).every(s => s.parentId === group.id)).toBe(true);
    // Only the line has gone where the eraser was, so the page is as full there as the surface is.
    const [before, after, bare] = await Promise.all([picture([figure]), picture(shapes), picture([base!])]);
    const at = on(figure, .3), i = Math.floor(at.y) * WIDTH + Math.floor(at.x);
    expect(before[i]).toBeGreaterThan(80); expect(after[i]).toBe(bare[i]);
    // And the line without its color is not rubbed again.
    expect(cutFigure(base as Figure)).toBeUndefined();
  });
  it("keeps a filled figure in the group it is in", () => {
    const figure = make("rectangle", { fill: "solid" }, { parentId: "group" });
    expect(all(rubbed(figure, [on(figure, .3)])).map(s => [s.parentId, s.groupId])).toEqual([["group", undefined], ["group", undefined]]);
  });

  it("has no part of a solid, a graph or a text to take", () => {
    for (const command of ["sphere", "pyramid4", "prism6", "graph"] as const) expect(cutFigure(make(command))).toBeUndefined();
    expect(cutFigure(label)).toBeUndefined();
  });
});

describe("what hangs on a figure which was cut", () => {
  const figure = make("rectangle", {}, { anchor: { type: "block", blockId: "p", dx: 20, dy: 30, line: { index: 1, dy: 4 } } });
  const rest = rubbed(figure, [{ x: 200, y: 91 }, { x: 130, y: 229 }]);
  const longest = rest.pieces.reduce((a, b) => JSON.stringify(b.props).length > JSON.stringify(a.props).length ? b : a);
  const others = (all: OverlayShape[]) => all.filter(s => !rest.pieces.includes(s));

  it("puts the pieces in the place of the figure, each on the same text", () => {
    const before = make("line", {}, { id: "before" }), after = make("line", {}, { id: "after" });
    const all = withPieces([before, figure, after], [rest]);
    expect(all.map(s => s.id)).toEqual(["before", ...rest.pieces.map(s => s.id), "after"]);
    for (const piece of all.slice(1, -1)) {
      const dx = piece.x - figure.x, dy = piece.y - figure.y;
      expect(piece.anchor).toEqual({ type: "block", blockId: "p", dx: 20 + dx, dy: 30 + dy, line: { index: 1, dy: 4 + dy } });
    }
  });
  it("keeps a label where it is, on the largest of the pieces", () => {
    for (const anchor of [{ type: "shape", shapeId: figure.id, dx: 20, dy: 10 }, { type: "shape", shapeId: figure.id, rx: .5, ry: 0, dx: -80, dy: 10 }] as const) {
      const all = withPieces([figure, { ...label, anchor }], [rest]), [hung] = others(all);
      expect(hung.anchor).toMatchObject({ type: "shape", shapeId: longest.id });
      expect(resolveShapeAnchorPositions(all).find(s => s.id === label.id)).toMatchObject({ x: 120, y: 100 });
    }
  });
  it("keeps handwriting where it is, on the largest of the pieces", () => {
    const word = createInkLine([{ x: 150, y: 125 }, { x: 170, y: 140 }], "pen", "#000000", 2);
    const stroke: InkLine = { ...word, props: { ...word.props, ink: { ...word.props.ink, pin: { type: "figure", shapeId: figure.id, rx: .25, ry: .25 } } } };
    const [hung] = others(withPieces([figure, stroke], [rest]));
    expect(hung).toMatchObject({ id: stroke.id, x: stroke.x, y: stroke.y });
    expect(isInk(hung) && hung.props.ink.pin).toMatchObject({ type: "figure", shapeId: longest.id });
  });
  it("lets go of an arrow which ends at the figure, without moving it", () => {
    const arrow = make("arrow", { startConnection: { shapeId: figure.id, rx: 1, ry: .5 }, endConnection: { shapeId: "other", rx: 0, ry: 0 } });
    const [free] = others(withPieces([figure, arrow], [rest]));
    expect(free).toEqual({ ...arrow, props: { ...arrow.props, startConnection: undefined } });
  });
  it("leaves what is connected to a whole end of an arrow connected", () => {
    const arrow = make("arrow", { startConnection: { shapeId: "a", rx: 1, ry: .5 }, endConnection: { shapeId: "b", rx: 0, ry: 0 } });
    const connections = (share: number) => rubbed(arrow, [on(arrow, share)]).pieces.map(s => {
      const { startConnection: start, endConnection: end } = s.props as { startConnection?: { shapeId: string }; endConnection?: { shapeId: string } };
      return [start?.shapeId, end?.shapeId];
    });
    expect(connections(.5)).toEqual([["a", undefined], [undefined, "b"]]);
    expect(connections(0)).toEqual([[undefined, "b"]]);
  });
  const everywhere = Array.from({ length: 101 }, (_, i) => on(figure, i / 100)), other = make("line", {}, { id: "other" });
  const hanging = { ...label, anchor: { type: "shape", shapeId: figure.id, dx: 20, dy: 10 } } as OverlayShape;
  it("takes only the figure away when nothing of its line is left, and leaves the label where it is", () => {
    const cut = cutFigure(figure)!;
    cut.rub(everywhere, 8);
    expect(withPieces([figure, hanging, other], [cut.rest()])).toEqual([label, other]);
  });
  it("leaves the surface and the letters alone, without a group, when nothing of the line is left", () => {
    const filled = make("rectangle", { fill: "solid", label: "AB" }), cut = cutFigure(filled)!;
    cut.rub(everywhere, 8);
    expect(withPieces([filled, other], [cut.rest()])).toEqual([{ ...filled, props: { ...filled.props, strokeOpacity: 0 } }, other]);
  });
  it("takes a whole figure away with the label on it", () => {
    const cut = takeFigure(figure)!;
    expect(cut.rub([{ x: 200, y: 160 }], 8)).toBe(false);
    expect(cut.rest()).toEqual({ figure, pieces: [figure] });
    expect(cut.rub([{ x: 200, y: 160 }, { x: 200, y: 95 }], 8)).toBe(true);
    expect(cut.rub([{ x: 200, y: 95 }], 8)).toBe(false);
    expect(withPieces([figure, hanging, other], [cut.rest()])).toEqual([other]);
    // By the line around a surface, and not by the surface. What has no line is not taken.
    const filled = make("rectangle", { fill: "solid" });
    expect(takeFigure(filled)!.rub([{ x: 200, y: 160 }], 8)).toBe(false);
    expect(takeFigure(filled)!.rub([{ x: 200, y: 95 }], 8)).toBe(true);
    for (const none of [label, make("graph"), rubbed(filled, everywhere).base as Figure]) expect(takeFigure(none)).toBeUndefined();
  });
});
