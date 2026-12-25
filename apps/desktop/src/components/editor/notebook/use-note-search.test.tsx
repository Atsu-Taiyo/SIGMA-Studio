// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { withInkShapes } from "@/lib/notebook-ink";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { usePublishPageView } from "./page-view";
import { useNoteSearch } from "./use-note-search";

/** A note of forty lines with the word at two places in each, and a box with the word beside the second one. */
const LINES = Array.from({ length: 40 }, (_, i) => ({ id: "line-" + i, words: "関数と関数" }));
const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] }) as SigmaBlock;
const box = (id: string, y: number) => ({ id, type: "text", x: 0, y, props: { w: 100, h: 20, color: "#111111", size: "m", blocks: [paragraph("in-" + id, "関数")] } }) as unknown as OverlayShape;
const noteWith = (...boxes: OverlayShape[]): SigmaDocument =>
  withInkShapes({ ...createBlankDocument("関数"), content: LINES.map(({ id, words }) => paragraph(id, words)) }, boxes);
const doc = noteWith(box("box", 30)), hidden = { blocks: new Set<string>(), shapes: new Set<string>() };

type Search = ReturnType<typeof useNoteSearch>;
let root: Root, search: Search;
const commit = vi.fn<Parameters<typeof useNoteSearch>[0]["commit"]>(() => true), select = vi.fn(), replaced = vi.fn(), scrollBy = vi.fn(), tell = (next: Search) => { search = next; };
/** What the paper knows of its figures, also of those too far away to be drawn (`page-view.ts`). */
const figures = (places: Record<string, number>) =>
  ({ boundsById: new Map(Object.entries(places).map(([id, y]) => [id, { x: 0, y, w: 100, h: 20 }])) }) as unknown as ResolvedOverlayView;
const noFigures = figures({});
function Panel({ canvas, tell, view = noFigures, selected = null, ...given }: { canvas: HTMLElement; tell(search: Search): void; view?: ResolvedOverlayView } & Partial<Parameters<typeof useNoteSearch>[0]>) {
  usePublishPageView({ current: canvas }, view);
  const found = useNoteSearch({ canvas, doc, query: "関数", hidden, selected, commit, select, replaced, ...given });
  useEffect(() => tell(found));
  return null;
}
const frames = () => act(async () => { await vi.advanceTimersByTimeAsync(100); });
const show = (panel: React.ReactNode) => { act(() => root.render(panel)); return frames(); };
const press = (button: "next" | "previous" | "begin", times = 1) => { for (let i = 0; i < times; i++) act(() => search[button]()); return frames(); };

/** The paper: each line is 20 high, and each letter 10 wide. */
function paper(lines = LINES) {
  const surface = document.body.appendChild(document.createElement("div")), canvas = surface.appendChild(document.createElement("div"));
  surface.className = "editor-canvas";
  surface.scrollBy = scrollBy;
  canvas.append(...lines.map(({ id, words }, i) => {
    const line = document.createElement("p");
    line.dataset.sigmaDocId = id;
    line.textContent = words;
    line.getBoundingClientRect = () => new DOMRect(0, 20 * i, 50, 20);
    return line;
  }));
  return canvas;
}
function draw(canvas: HTMLElement, id: string, y: number) {
  const box = canvas.appendChild(document.createElement("div"));
  box.dataset.overlayShapeId = id;
  box.innerHTML = '<div class="overlay-text-shape-content"><p>関数</p></div>';
  box.getBoundingClientRect = box.querySelector("p")!.getBoundingClientRect = () => new DOMRect(0, y, 100, 20);
}
beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const at = ({ startContainer: { parentElement }, startOffset, endOffset }: Range) =>
    new DOMRect(startOffset * 10, parentElement!.getBoundingClientRect().top, (endOffset - startOffset) * 10, 20);
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) { return at(this); });
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) { return [at(this)] as unknown as DOMRectList; });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); document.body.replaceChildren(); });

it("goes through the places as they lie on the paper, and measures all of them with a few ranges", async () => {
  const canvas = paper(), ranges = vi.spyOn(document, "createRange");
  draw(canvas, "box", 30);
  await show(<Panel canvas={canvas} tell={tell}/>);
  expect([search.matches, search.at]).toEqual([81, undefined]);
  const inBox = { x: 0, y: 30, w: 20, h: 20 };
  await press("begin");
  expect([search.at, search.marks]).toEqual([1, [{ x: 0, y: 0, w: 20, h: 20, now: true }, { ...inBox, now: false }]]);
  await press("next", 3);
  expect([search.at, search.marks]).toEqual([4, [{ x: 30, y: 20, w: 20, h: 20, now: true }, { ...inBox, now: false }]]);
  await press("next");
  expect([search.at, search.marks]).toEqual([5, [{ ...inBox, now: true }]]);
  await press("next");
  expect([search.at, search.marks]).toEqual([6, [{ x: 0, y: 40, w: 20, h: 20, now: true }, { ...inBox, now: false }]]);
  // With every node which leaves the page the browser goes through all ranges there are, also those nobody needs any
  // more. With one for each of 3,200 places, taking a replacement back took half a minute.
  expect(ranges.mock.calls.length).toBeLessThan(LINES.length);
});

it("begins in the block which is selected, in both directions", async () => {
  const canvas = paper();
  draw(canvas, "box", 30);
  await show(<Panel canvas={canvas} tell={tell} selected="line-9"/>);
  await press("next");
  // Nine lines and the box come before it.
  expect(search.at).toBe(20);
  expect(select).toHaveBeenLastCalledWith("line-9");
  await press("next");
  expect(search.at).toBe(21);
  await show(<Panel canvas={canvas} tell={tell} selected="line-9" query="数"/>);
  await press("previous");
  expect(search.at).toBe(19);
  expect(select).toHaveBeenLastCalledWith("line-8");
});

it("goes to a box which is too far away to be drawn, and shows its words once it is", async () => {
  const canvas = paper(), far = figures({ far: 390 });
  const note = noteWith(box("far", 390));
  await show(<Panel canvas={canvas} tell={tell} view={far} doc={note} selected="line-19"/>);
  await press("next", 2);
  scrollBy.mockClear();
  // It lies beside the last letters of line 19, and not behind the whole body.
  await press("next");
  expect([search.at, search.marks]).toEqual([41, []]);
  expect(scrollBy).toHaveBeenCalledTimes(1);
  expect(scrollBy.mock.lastCall![0]).toMatchObject({ top: 390, behavior: "instant" });
  draw(canvas, "far", 390);
  await frames();
  await frames();
  expect(search.marks).toEqual([{ x: 0, y: 390, w: 20, h: 20, now: true }]);
  expect(scrollBy.mock.lastCall![0]).toMatchObject({ behavior: "smooth" });
  // It is there now. The paper is not moved again.
  scrollBy.mockClear();
  act(() => { canvas.append(document.createElement("i")); });
  await frames();
  expect(scrollBy).not.toHaveBeenCalled();
});

it("replaces only what is shown, and leaves a note without figures without them", async () => {
  const plain: SigmaDocument = { ...createBlankDocument("関数"), content: LINES.map(({ id, words }) => paragraph(id, words)) };
  const written = () => (commit.mock.lastCall![0](plain).content as { children: { text: string }[] }[]).map(({ children }) => children[0].text);
  await show(<Panel canvas={paper()} tell={tell} doc={plain} selected="line-3"/>);
  // Nothing is shown yet. The first press shows what would be replaced.
  act(() => search.replace("式"));
  expect(commit).not.toHaveBeenCalled();
  await frames();
  expect(search.at).toBe(7);
  act(() => search.replace("式"));
  expect(written()).toEqual(LINES.map(({ words }, i) => i === 3 ? "式と関数" : words));
  expect(commit.mock.lastCall![0](plain).pageLayout).toBe(plain.pageLayout);
  act(() => search.replaceAll("式"));
  expect(written()).toEqual(LINES.map(() => "式と式"));
  expect(replaced).toHaveBeenCalledWith(80);
});

/** A note which takes what is replaced in it, as the editor does. What it says then, line by line. */
async function written(...words: string[]) {
  const lines = words.map((words, i) => ({ id: "line-" + i, words })), canvas = paper(lines);
  let now: SigmaDocument;
  const keep = (note: SigmaDocument) => { now = note; };
  function Note() {
    const [note, setNote] = useState<SigmaDocument>(() => ({ ...createBlankDocument("needle"), content: lines.map(({ id, words }) => paragraph(id, words)) }));
    useEffect(() => keep(note));
    return <Panel canvas={canvas} tell={tell} doc={note} query="needle" commit={change => { setNote(change); return true; }}/>;
  }
  await show(<Note/>);
  return {
    replace: (by: string) => { act(() => search.replace(by)); return frames(); },
    says: () => (now.content as unknown as { children: { text: string }[] }[]).map(({ children }) => children[0].text),
  };
}

it("replaces the one which was found, not the first of the note, and goes on to the next", async () => {
  const { replace, says } = await written("needle 1, needle 2", "-", "needle 3", "needle 4");
  await press("next", 3);
  await replace("pin");
  expect(says()).toEqual(["needle 1, needle 2", "-", "pin 3", "needle 4"]);
  expect([search.at, select.mock.lastCall]).toEqual([3, ["line-3"]]);
  await replace("pin");
  expect(says()).toEqual(["needle 1, needle 2", "-", "pin 3", "pin 4"]);
  // After the last one it begins again with those which were left out.
  expect([search.at, search.matches, select.mock.lastCall]).toEqual([1, 2, ["line-0"]]);
});

it("goes on behind the new words, also where the words which are looked for are in them", async () => {
  const { replace, says } = await written("needle 1, needle 2", "-", "needle 3");
  await press("begin");
  await replace("needles");
  expect([search.at, search.matches]).toEqual([2, 3]);
  await replace("needles");
  expect(says()).toEqual(["needles 1, needles 2", "-", "needle 3"]);
  await replace("needles");
  expect(says()).toEqual(["needles 1, needles 2", "-", "needles 3"]);
});
