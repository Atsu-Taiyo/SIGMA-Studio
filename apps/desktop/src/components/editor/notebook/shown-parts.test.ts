import { describe, expect, it } from "vitest";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import type { MeasuredBlock } from "../overlay-canvas/anchor";
import { hangPlaced, seenNote } from "./shown-parts";

const figure = (id: string, y: number, more: object = {}) => ({ id, type: "geo", x: 100, y, props: { w: 40, h: 20, geo: "rectangle" }, ...more }) as unknown as OverlayShape;
const stroke = (id: string, pin: object) => ({ id, pin });
const note = (shapes: OverlayShape[], strokes: object[] = []) => ({
  version: "2.1", content: [], pageLayout: { overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } },
  ...(strokes.length && { ink: { chunks: [{ id: "chunk", strokes }] } }),
}) as unknown as SigmaDocument;
const shapes = (doc: SigmaDocument) => doc.pageLayout!.overlay!.overlaySnapshot!.shapes;
const one = (doc: SigmaDocument, id: string) => shapes(doc).find(s => s.id === id)!;

describe("the note as it is seen", () => {
  it("leaves out the hidden figures and strokes, and is the same note without any", () => {
    const doc = note([figure("a", 0), figure("b", 50)], [stroke("s1", { type: "text", blockId: "p" }), stroke("s2", { type: "sheet" })]);
    expect(seenNote(doc, new Set())).toBe(doc);
    expect(seenNote(doc, undefined)).toBe(doc);
    const seen = seenNote(doc, new Set(["b", "s1"]));
    expect(shapes(seen).map(s => s.id)).toEqual(["a"]);
    expect(seen.ink!.chunks.flatMap(c => c.strokes.map(s => s.id))).toEqual(["s2"]);
    // What it was made from is as it was.
    expect(shapes(doc)).toHaveLength(2);
    expect(doc.ink!.chunks[0].strokes).toHaveLength(2);
  });
});

describe("what is placed while parts of the problems are hidden", () => {
  const blocks: MeasuredBlock[] = [{ id: "first", top: 0, height: 30 }, { id: "second", top: 200, height: 30 }];
  const shown = { hidden: new Set(["away"]), blocks: () => blocks }, stride = 1159;
  const away = figure("away", 210), loose = figure("loose", 205), hung = figure("hung", 5, { anchor: { type: "block", blockId: "first", dy: 5 } });
  const before = note([away, loose, hung]);

  it("hangs on the text beside it, and nothing else does", () => {
    const next = note([away, loose, hung, figure("new", 204)]), after = hangPlaced(before, next, shown, stride);
    expect(one(after, "new")).toMatchObject({ x: 100, y: 204, anchor: { type: "block", blockId: "second", dy: 4 } });
    for (const s of [away, loose, hung]) expect(one(after, s.id)).toBe(s);
  });

  it("goes for a figure which was moved here, also one which hung on other text", () => {
    const after = hangPlaced(before, note([away, { ...loose, y: 8 }, figure("hung", 208)]), shown, stride);
    expect(one(after, "loose").anchor).toMatchObject({ type: "block", blockId: "first" });
    expect(one(after, "hung").anchor).toMatchObject({ type: "block", blockId: "second" });
    expect(one(after, "away")).toBe(away);
  });

  it("keeps the parts of a group together", () => {
    const group = figure("group", 202, { type: "group", props: { w: 40, h: 60 } }), member = figure("member", 240, { parentId: "group" });
    const placed = hangPlaced(before, note([away, loose, hung, group, member]), shown, stride);
    expect(one(placed, "group").anchor).toMatchObject({ type: "block", blockId: "second" });
    expect(one(placed, "member").anchor).toMatchObject({ type: "block", blockId: "second" });
    // Of a group which stays loose no part is hung by itself.
    const were = note([group, member]), next = note([group, { ...member, y: 244 }]);
    expect(hangPlaced(were, next, shown, stride)).toBe(next);
  });

  it("changes nothing when nothing was placed", () => {
    expect(hangPlaced(before, before, shown, stride)).toBe(before);
    const colored = note([away, { ...loose, props: { ...loose.props, color: "red" } } as OverlayShape, hung]);
    expect(hangPlaced(before, colored, shown, stride)).toBe(colored);
  });
});
