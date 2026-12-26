import "../../../desktop/tests/electron/node-mathlive";
import { TABLE_CLICK_CELL } from "../../../desktop/src/components/editor/overlay-canvas/shapes/table";
import { buildInsertShape } from "../../../desktop/src/components/editor/overlay-canvas/shapes/create-shape";
import { LONG, sample, text } from "./notebook";

/**
 * One finger moves the paper, whatever tool the pencil has, whatever the finger lands on and whatever was done before.
 * Only on what is already chosen, and on its handles, it moves that. This is the table of all three, with the note in
 * which every place can be found. `one-finger.spec.ts` goes through it.
 */
type Point = [x: number, y: number];
export type At = readonly [x: number, y: number];
export const TOOLS = ["ボールペン", "蛍光ペン", "マスキングテープ", "消しゴム", "なげなわ", "図形", "テキスト・数式", "赤のポインタ"];
/** What a finger can land on. `CHOSEN` are there only while the figure is chosen, and `BESIDE` is free paper as well. */
export const PLACES = ["空いた紙", "本文の文字", "図形の中", "図形の線", "塗った図形", "線", "固定した図形", "グラフ", "立体", "画像", "表", "文字の箱", "手書き", "本文の脇", "紙の外", "ページの境目"] as const;
export const CHOSEN = ["選んでいる物", "つまみ"] as const, BESIDE = "表の下";
export type Place = (typeof PLACES)[number] | (typeof CHOSEN)[number] | typeof BESIDE;

const PEN = { color: "#1f2937", labelColor: "#1f2937", dash: "solid", size: "m" }, HEADS = { arrowheadStart: "none", arrowheadEnd: "none" };
const make = (command: string, id: string, [x, y]: Point, [w, h]: Point) =>
  ({ ...buildInsertShape({ kind: "insert", command, tableCellSize: TABLE_CLICK_CELL } as Parameters<typeof buildInsertShape>[0], { x, y }, { x: x + w, y: y + h }, id)! });
const box = (id: string, [x, y]: Point, [w, h]: Point, props: object = {}, more: object = {}) =>
  ({ id, type: "geo", x, y, rotation: 0, ...more, props: { geo: "rectangle", w, h, fill: "none", fillColor: "#ffffff", ...PEN, ...props } });
const picture = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" width="160" height="120"><rect width="160" height="120" fill="#ccd"/></svg>');
const figures = () => [
  box("open", [90, 330], [140, 100]), box("filled", [270, 330], [140, 100], { fill: "solid", fillColor: "#ffd54f" }),
  { id: "line", type: "line", x: 440, y: 330, rotation: 0, props: { kind: "polyline", points: [{ x: 0, y: 0 }, { x: 130, y: 100 }], closed: false, fill: "none", ...HEADS, ...PEN } },
  box("locked", [600, 330], [130, 100], {}, { locked: true }),
  make("graph", "graph", [90, 470], [200, 160]), make("graph3d", "solid", [310, 470], [200, 160]),
  { id: "photo", type: "image", x: 540, y: 470, rotation: 0, stackLayer: "background", props: { assetId: "asset_a", w: 160, h: 120 } },
  make("table", "table", [90, 670], [0, 0]),
  { id: "words", type: "text", x: 330, y: 670, rotation: 0, props: { w: 180, h: 60, blocks: [text("p_words", "箱の文字を入れた箱")], color: PEN.color, size: "m" } },
  { type: "line", id: "ink", x: 560, y: 690, stackLayer: "foreground", props: { kind: "freehand", closed: false, color: "#1e263b", dash: "solid", size: "xl", strokeScale: .4, strokeOpacity: 1,
    points: Array.from({ length: 40 }, (_, i) => ({ x: i * 3, y: Math.sin(i / 3) * 8 })), ink: { brush: "pen", width: 2, pin: { type: "sheet", sectionId: "section_0", leaf: 0, dx: 560, dy: 690 } } } },
];
/** Text, one figure of each kind and handwriting on the first of six pages. `board`: the figures on a whiteboard. `ink`: with the handwriting. */
export function everything({ board = false, ink = true } = {}) {
  const body = [...["p_x", "p_y", "p_z"].map(id => text(id, "")), text("p_a", LONG), text("p_b", LONG), ...Array.from({ length: 5 }, (_, i) => ({ ...text("p_" + i, LONG), pagination: { break: true } }))];
  const doc = sample(board ? [] : body, figures().filter(figure => ink || figure.id !== "ink"), "2.1") as ReturnType<typeof sample> & { pageLayout: { overlay: { overlaySnapshot: { assets: object } } } };
  doc.pageLayout.overlay.overlaySnapshot.assets = { asset_a: { id: "asset_a", type: "image", props: { w: 160, h: 120, name: "photo", isAnimated: false, fileSize: 200, mimeType: "image/svg+xml", src: picture } } };
  return board ? { ...doc, pageLayout: { ...doc.pageLayout, preset: "whiteboard", canvas: { type: "whiteboard" }, background: "dots" } } : doc;
}

/** Runs in the page: where a finger lands for that place. */
export function find(place: Place): At {
  const surface = document.querySelector<HTMLElement>(".tablet-editor:not([hidden]) .editor-canvas")!;
  const canvas = surface.querySelector<HTMLElement>(".whiteboard-canvas") ?? surface.querySelector<HTMLElement>(".page-canvas")!, sheet = canvas.getBoundingClientRect(), scale = sheet.width / canvas.offsetWidth;
  const on = (x: number, y: number): At => [Math.round(sheet.left + x * scale), Math.round(sheet.top + y * scale)];
  const of = (name: string, partX = .5, partY = .5): At => {
    const { x, y, width, height } = surface.querySelector(name)!.getBoundingClientRect();
    return [Math.round(x + width * partX), Math.round(y + height * partY)];
  };
  const figure = (id: string, partX?: number, partY?: number) => of(`[data-overlay-shape-id="${id}"]`, partX, partY);
  const word = (value: string): DOMRect => {
    const walk = document.createTreeWalker(canvas, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const node = walk.currentNode as Text, at = node.data.indexOf(value), range = document.createRange();
      if (at < 0) continue;
      range.setStart(node, at); range.setEnd(node, at + 1);
      return range.getBoundingClientRect();
    }
    throw Error("no text " + value);
  };
  switch (place) {
    case "空いた紙": return on(420, 860);
    case "表の下": return on(160, 860);
    case "本文の文字": { const { x, y, width, height } = word("有界性"); return [Math.round(x + width / 2), Math.round(y + height / 2)]; }
    case "本文の脇": return [on(20, 0)[0], Math.round(word("有界性").bottom)];
    case "図形の中": return figure("open");
    case "図形の線": return figure("open", .02);
    case "塗った図形": return figure("filled");
    case "線": return figure("line");
    case "固定した図形": return figure("locked");
    case "グラフ": return figure("graph", .3, .3);
    case "立体": return figure("solid");
    case "画像": return figure("photo");
    case "表": return figure("table", .3, .3);
    case "文字の箱": return figure("words", .3, .4);
    case "手書き": return figure("ink");
    case "紙の外": return [2, on(0, 640)[1]];
    case "ページの境目": return on(400, 1123 + 12);
    case "選んでいる物": return of(".notebook-selection");
    case "つまみ": return of(".notebook-grips > [data-room]");
  }
}

/**
 * Runs in the page: what lies on the paper in the window and keeps a finger to itself, by its class. iPadOS scrolls with a
 * finger only where nothing on the way to the scroller says otherwise, and where nothing else lies over it. Bars, islands
 * and lists are seen, and are pressed.
 */
export function stops(): string[] {
  const scroller = document.querySelector<HTMLElement>(".tablet-editor:not([hidden]) .editor-canvas")!, found = new Set<string>();
  const named = (el: Element) => (el.getAttribute("class") || el.tagName).split(" ").slice(0, 2).join(".");
  for (let y = 4; y < innerHeight; y += 8) for (let x = 2; x < innerWidth; x += 8) {
    const hit = document.elementFromPoint(x, y);
    if (!hit) continue;
    if (!scroller.contains(hit)) { if (!hit.closest("[data-notebook-control]:not(.notebook-grips), [data-toast] button")) found.add("over the paper: " + named(hit)); continue; }
    for (let at: Element | null = hit; at && at !== scroller; at = at.parentElement)
      if (!/auto|manipulation|pan-y/.test(getComputedStyle(at).touchAction)) { found.add(named(at)); break; }
  }
  return [...found].sort();
}
