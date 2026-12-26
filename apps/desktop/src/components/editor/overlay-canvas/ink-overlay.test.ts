import { describe, expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, inkShapes, withBodyShapes, withInkShapes } from "@/lib/notebook-ink";
import { addStroke, foldFigureLayer, openInkOverlay } from "./ink-overlay";

const pen = (x: number) => createInkLine([{ x, y: 10 }, { x: x + 20, y: 12 }], "pen", "#111111", 2);
const box = { id: "box", type: "geo", x: 1, y: 2, props: { geo: "rectangle", w: 40, h: 30, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } };
const open = (doc: SigmaDocument) => openInkOverlay(doc.pageLayout?.overlay ?? {}, doc.ink).overlaySnapshot!.shapes;

describe("the handwriting as the editing surface has it", () => {
  const doc = withInkShapes(createBlankDocument("ノート"), [pen(0), pen(40), box] as never);

  it("retains layers on either side of a moved figure and only removes the erased line", () => {
    const before = withInkShapes(doc, [...open(doc), pen(60), pen(90)]);
    const shapes = open(before);
    const moved = foldFigureLayer(withBodyShapes(before, shapes.map(s => s.id === "box" ? { ...s, x: 30 } : s)), before);
    expect(moved.ink!.chunks).toHaveLength(2);
    expect(moved.ink!.chunks.map((chunk, i) => chunk === before.ink!.chunks[i])).toEqual([true, true]);
    const erased = foldFigureLayer(withBodyShapes(before, shapes.slice(0, -1)), before);
    expect(open(erased)).toEqual(shapes.slice(0, -1));
    expect(foldFigureLayer(before, before).ink).toEqual(before.ink);
  });

  it("is what the document says", () => {
    expect(open(doc)).toEqual(inkShapes(doc));
    const plain = createBlankDocument("教材");
    expect(openInkOverlay(plain.pageLayout?.overlay ?? {}, plain.ink)).toEqual(plain.pageLayout?.overlay ?? {});
  });

  it("keeps every stroke which did not change when one is written, moved or gone", () => {
    const [first, second] = open(doc), third = pen(80);
    const written = open(addStroke(doc, third));
    expect(written.map(shape => shape.id)).toEqual([first.id, second.id, "box", third.id]);
    expect([written[0] === first, written[1] === second]).toEqual([true, true]);
    const moved = open(withInkShapes(doc, inkShapes(doc).map(shape => shape.id === second.id ? { ...shape, x: shape.x + 5 } : shape)));
    expect(moved[0]).toBe(first);
    expect(moved[1]).toMatchObject({ id: second.id, x: second.x + 5 });
    expect(open(withInkShapes(doc, inkShapes(doc).slice(1)))[0]).toBe(second);
  });

  it("follows a change of the layer the stroke is on", () => {
    const [first] = open(doc);
    const locked = open(withInkShapes(doc, inkShapes(doc).map((shape, i) => i ? shape : { ...shape, locked: true })));
    expect(locked[0]).not.toBe(first);
    expect(locked[0]).toMatchObject({ id: first.id, locked: true });
    expect(open(doc)[0]).toEqual(first);
  });
});
