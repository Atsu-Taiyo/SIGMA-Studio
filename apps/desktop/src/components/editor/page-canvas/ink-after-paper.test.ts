import type { OverlayShape } from "@/features/document";
import { describe, expect, it } from "vitest";
import { DENSE_PAGE_STROKES, InkAfterPaper } from "./ink-after-paper";

const stroke = (id: string, brush = "pen") => ({
  id, type: "line", x: 0, y: 0, props: { kind: "freehand", closed: false, points: [{ x: 0, y: 0 }, { x: 4, y: 4 }], ink: { brush, width: 2 } },
}) as unknown as OverlayShape;
const box = (id: string) => ({ id, type: "geo", x: 0, y: 0, props: { geo: "rectangle", w: 4, h: 4 } }) as unknown as OverlayShape;
/** Pages of shapes, as the view of the note has them. */
function view(...pages: OverlayShape[][]) {
  const slices = pages.map((shapes, pageIndex) => ({ pageIndex, shapeIds: shapes.map(shape => shape.id) }));
  return { pageSlicesByLayer: { all: slices, foreground: slices, background: [] }, shapeById: new Map(pages.flat().map(shape => [shape.id, shape])) };
}
const page = (name: string, count: number) => Array.from({ length: count }, (_, i) => stroke(`${name}_${i}`));
/** What is held back after each time something was shown. */
function steps(ink: InkAfterPaper, seen: { start: number; end: number }) {
  const all: (ReadonlySet<string> | null)[] = [];
  let then: (() => void) | undefined;
  ink.subscribe(() => all.push(ink.current()));
  ink.release(seen, next => { then = next; });
  for (let next = then; next; next = then) { then = undefined; next(); }
  return all;
}

describe("InkAfterPaper", () => {
  it("holds nothing back in a note without a full page, nor where everything is needed at once", () => {
    expect(new InkAfterPaper(view(page("a", DENSE_PAGE_STROKES - 1), page("b", 20)), true).current()).toBeNull();
    expect(new InkAfterPaper(view(page("a", 3000)), false).current()).toBeNull();
  });

  it("holds back the strokes, but no figures and no tape, which hides what is under it", () => {
    const held = new InkAfterPaper(view([box("figure"), stroke("tape", "tape"), stroke("marker", "highlighter"), ...page("a", 500)]), true).current()!;
    expect([held.has("figure"), held.has("tape"), held.has("marker"), held.size]).toEqual([false, false, true, 501]);
  });

  it("never holds back a stroke written after the note was opened", () => {
    expect(new InkAfterPaper(view(page("a", 500)), true).current()!.has("written_now")).toBe(false);
  });

  it("shows the page on the screen first, then the ones around it, until all are there", () => {
    const ink = new InkAfterPaper(view(page("a", 900), page("b", 900), page("c", 900), page("d", 900)), true);
    const left = steps(ink, { start: 2, end: 2 }).map(held => ["a", "b", "c", "d"].map(name => [...held ?? []].filter(id => id.startsWith(name)).length));
    expect(left[0]).toEqual([900, 800, 0, 900]);
    expect(left.at(-1)).toEqual([0, 0, 0, 0]);
    for (let i = 1; i < left.length; i++) expect(left[i].every((count, k) => count <= left[i - 1][k])).toBe(true);
    // The page farthest away is the last one.
    expect(left.at(-2)![0]).toBeGreaterThan(0);
    expect(ink.current()).toBeNull();
  });
});
