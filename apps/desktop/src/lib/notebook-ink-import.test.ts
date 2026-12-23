import { afterEach, describe, expect, it, vi } from "vitest";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { getNotebookIssues, INK_CHUNK_MAX_BYTES, inkChunkBytes } from "@/features/document/model/notebook-validation";
import { createBlankDocument } from "@/lib/blank-document";
import { allInkStrokes, createInkLine, inkShapes, settleInk, withInkShapes } from "@/lib/notebook-ink";
import { withImportedInk } from "@/lib/notebook-ink-import";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";

const note = parseSigmaDocument({ ...createBlankDocument("取り込み"), version: "2.1", content: [{ type: "pageSection", id: "sheet" }, { type: "paragraph", id: "p", children: [] }] });
/** `from`: the number of the first stroke, which its place says as well. */
const strokes = (count: number, { from = 0, points = 3, ...layer }: { from?: number; points?: number } & Partial<OverlayShape> = {}): OverlayShape[] => Array.from({ length: count }, (_, i) => {
  const n = from + i, x = 10 + n % 50 * 12, y = 20 + Math.floor(n / 50) * 9;
  const line = createInkLine(Array.from({ length: points }, (_, k) => ({ x: x + 6 * Math.sin(k + n), y: y + 5 * Math.cos(k * .7), pressure: .5 + .4 * Math.sin(k), time: k * 8 })), "pen", "#1f4e9e", 2, { type: "sheet", sectionId: "sheet", leaf: 0, dx: x, dy: y });
  return { ...line, id: `stroke_${n}`, ...layer } as OverlayShape;
});
const box = (id: string): OverlayShape => ({ id, type: "geo", x: 1, y: 2, props: { geo: "rectangle", w: 40, h: 30, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } }) as OverlayShape;
const names = Array.from({ length: 20 }, (_, i) => `ink_chunk_note_${i}`);
const ids = (shapes: readonly OverlayShape[]) => shapes.map(shape => shape.id);
const sizes = (doc: SigmaDocument) => doc.ink!.chunks.map(chunk => chunk.strokes.length);

afterEach(() => vi.restoreAllMocks());

describe("取り込んだ手書きを、まとまりに分ける", () => {
  it("少ない線では、1本ずつ書いたときと同じ教材になる。間の図形と、層の違いで分ける", () => {
    const shapes = [...strokes(3), box("a"), ...strokes(2, { from: 3 }), ...strokes(2, { from: 5, opacity: .4 }), ...strokes(1, { from: 7, stackLayer: "background" }), ...strokes(2, { from: 8, stackLayer: "foreground" }), ...strokes(1, { from: 10 }), box("b")];
    const doc = withImportedInk(note, shapes, names);
    expect(doc).toEqual(withInkShapes(note, shapes, undefined, { reuse: names }));
    expect(sizes(doc)).toEqual([3, 2, 2, 1, 3]);
    expect(ids(inkShapes(doc))).toEqual(ids(shapes));
  });

  it("手書きの無いノートと、もう手書きのあるノートは、今までと同じ", () => {
    const plain = { ...note, version: "2.0" as const, content: [] };
    expect(withImportedInk(plain, [box("a")])).toEqual(withInkShapes(plain, [box("a")]));
    const written = withInkShapes(note, strokes(2)), more = [...inkShapes(written), ...strokes(1, { from: 2 })];
    expect(withImportedInk(written, more)).toEqual(withInkShapes(written, more));
  });

  it("何千本でも順番と点が変わらず、どのまとまりも上限までで、読むたびに同じになる", () => {
    const shapes = [...strokes(2_300), box("a"), ...strokes(1_200, { from: 2_300 })];
    const doc = withImportedInk(note, shapes, names);
    expect(sizes(doc)).toEqual([1_000, 1_000, 300, 1_000, 200]);
    expect(doc.ink!.chunks.map(chunk => chunk.id)).toEqual(names.slice(0, 5));
    // The strokes below the box stay below it.
    expect(ids(inkShapes(doc))).toEqual(ids(shapes));
    expect(allInkStrokes(doc)).toEqual(shapes.flatMap(shape => withInkShapes(note, [shape]).ink?.chunks[0].strokes ?? []));
    expect(getNotebookIssues(doc)).toEqual([]);
    expect(settleInk(doc)).toBe(doc);
    expect(withImportedInk(note, shapes, names)).toEqual(doc);
  });

  it("点の多い線は、本数ではなく大きさで、入るだけ入れて分ける", () => {
    const shapes = strokes(700, { points: 150 }), doc = withImportedInk(note, shapes);
    expect(sizes(doc)).toEqual(sizes(withInkShapes(note, shapes)));
    expect(sizes(doc).length).toBeGreaterThan(1);
    for (const [i, chunk] of doc.ink!.chunks.entries()) {
      expect(inkChunkBytes(chunk)).toBeLessThanOrEqual(INK_CHUNK_MAX_BYTES);
      const next = doc.ink!.chunks[i + 1]?.strokes[0];
      if (next) expect(inkChunkBytes({ ...chunk, strokes: [...chunk.strokes, next] })).toBeGreaterThan(INK_CHUNK_MAX_BYTES);
    }
  });

  it("1本で上限を超える線は、1本のまとまりにする", () => {
    const long = createInkLine(Array.from({ length: 60_000 }, (_, k) => ({ x: k * 7_919 % 1_000, y: k * 7_907 % 1_000, pressure: k % 7 / 7, time: k * 8 })), "pen", "#1f4e9e", 2);
    const shapes = [...strokes(1), long, ...strokes(2, { from: 1 })];
    const doc = withImportedInk(note, shapes);
    expect(inkChunkBytes(doc.ink!.chunks[1])).toBeGreaterThan(INK_CHUNK_MAX_BYTES);
    expect(sizes(doc)).toEqual([1, 1, 2]);
    expect(getNotebookIssues(doc)).toEqual([]);
  });

  it.each([["本数", 3_000, 3], ["大きさ", 1_200, 150]])("%sで分けるときも、線の大きさを量るのは1本につき決まった回数だけ", (_, count, points) => {
    const shapes = strokes(count, { points }), encode = vi.spyOn(TextEncoder.prototype, "encode");
    const doc = withImportedInk(note, shapes);
    const weighed = encode.mock.calls.reduce((sum, [text]) => sum + (text?.length ?? 0), 0);
    expect(sizes(doc).length).toBeGreaterThan(2);
    expect(weighed / JSON.stringify(doc.ink).length).toBeLessThan(5);
  });
});
