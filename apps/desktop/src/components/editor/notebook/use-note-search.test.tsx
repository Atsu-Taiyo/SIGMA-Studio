// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { withInkShapes } from "@/lib/notebook-ink";
import { useNoteSearch } from "./use-note-search";

/** A note of forty lines with the word at two places in each, and a box with the word beside the second one. */
const LINES = Array.from({ length: 40 }, (_, i) => ({ id: "line-" + i, words: "関数と関数" }));
const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] }) as SigmaBlock;
const doc: SigmaDocument = withInkShapes({ ...createBlankDocument("関数"), content: LINES.map(({ id, words }) => paragraph(id, words)) },
  [{ id: "box", type: "text", x: 0, y: 30, props: { w: 100, h: 20, color: "#111111", size: "m", blocks: [paragraph("in-box", "関数")] } } as unknown as OverlayShape]);
const hidden = { blocks: new Set<string>() }, none = () => {};

type Search = ReturnType<typeof useNoteSearch>;
let root: Root, search: Search;
const tell = (next: Search) => { search = next; };
function Panel({ canvas, tell }: { canvas: HTMLElement; tell(search: Search): void }) {
  const found = useNoteSearch({ canvas, doc, query: "関数", hidden, commit: () => false, select: none, replaced: none });
  useEffect(() => tell(found));
  return null;
}

/** The paper: each line is 20 high, and each letter 10 wide. */
function paper() {
  const canvas = document.body.appendChild(document.createElement("div")), box = document.createElement("div");
  canvas.append(...LINES.map(({ id, words }) => { const line = document.createElement("p"); line.dataset.sigmaDocId = id; line.textContent = words; return line; }), box);
  box.dataset.overlayShapeId = "box";
  box.getBoundingClientRect = () => new DOMRect(0, 30, 100, 20);
  return canvas;
}
beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const at = ({ startContainer: { parentElement }, startOffset, endOffset }: Range) =>
    new DOMRect(startOffset * 10, 20 * LINES.findIndex(({ id }) => id === parentElement!.dataset.sigmaDocId), (endOffset - startOffset) * 10, 20);
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) { return at(this); });
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) { return [at(this)] as unknown as DOMRectList; });
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks(); document.body.replaceChildren(); });

it("goes through the places as they lie on the paper, and measures all of them with a few ranges", () => {
  const canvas = paper(), ranges = vi.spyOn(document, "createRange"), frames = () => act(() => { vi.advanceTimersByTime(100); });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<Panel canvas={canvas} tell={tell}/>));
  frames();
  expect(search.matches).toBe(81);
  act(() => search.begin());
  frames();
  expect([search.at, search.marks]).toEqual([1, [{ x: 0, y: 0, w: 20, h: 20, now: true }]]);
  const next = (times: number) => { for (let i = 0; i < times; i++) act(() => search.next()); frames(); };
  next(3);
  expect([search.at, search.marks]).toEqual([4, [{ x: 30, y: 20, w: 20, h: 20, now: true }]]);
  // The fifth is the box.
  next(2);
  expect([search.at, search.marks]).toEqual([6, [{ x: 0, y: 40, w: 20, h: 20, now: true }]]);
  // With every node which leaves the page the browser goes through all ranges there are, also those nobody needs any
  // more. With one for each of 3,200 places, taking a replacement back took half a minute.
  expect(ranges.mock.calls.length).toBeLessThan(LINES.length);
});
