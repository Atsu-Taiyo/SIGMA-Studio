// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayShape, PageOverlay, SigmaDocument } from "@/features/document";
import { noteLocalEdit, noteRestoredBody, useFiguresFollowText } from "./use-figures-follow-text";

type Input = Parameters<typeof useFiguresFollowText>[0];
/** The page of these tests: ten letters in a line, each as wide as 10 px, and lines as high as 20 px. */
const LETTERS = 10, WIDE = 10, HIGH = 20;
const lines = (p: Element) => Math.max(1, Math.ceil(p.textContent!.length / LETTERS));
const top = (p: Element): number => p.previousElementSibling ? top(p.previousElementSibling) + lines(p.previousElementSibling) * HIGH : 0;
const body = (texts: Record<string, string>): SigmaDocument["content"] => (
  Object.entries(texts).map(([id, text]) => ({ type: "paragraph", id, children: [{ type: "text", text }] })));

let root: Root, input: Input, overlay: PageOverlay;
function Probe() { useFiguresFollowText({ ...input, overlay }); return null; }
/** The page is drawn with this body, and measured. */
const show = async (content: Input["content"]) => {
  input.flowRef.current!.replaceChildren(...content.map(block => {
    const p = document.createElement("p");
    p.id = block.id;
    p.textContent = "children" in block ? block.children.map(node => "text" in node ? node.text : "").join("") : "";
    p.getBoundingClientRect = () => new DOMRect(0, top(p), LETTERS * WIDE, lines(p) * HIGH);
    return p;
  }));
  input = { ...input, content, blockRects: new Map() };
  await act(async () => root.render(<Probe />));
};
/** The line that the figure hangs from. */
const line = () => { const { anchor } = overlay.overlaySnapshot!.shapes[0]; return anchor?.type === "block" ? `${anchor.blockId} ${anchor.line?.index}` : anchor; };

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
    const at = this.startOffset;
    return new DOMRect(at % LETTERS * WIDE, top(this.startContainer.parentElement!) + Math.floor(at / LETTERS) * HIGH, WIDE, HIGH);
  });
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
    const p = this.startContainer as Element;
    return Array.from({ length: lines(p) }, (_, i) => new DOMRect(0, top(p) + i * HIGH, LETTERS * WIDE, HIGH)) as unknown as DOMRectList;
  });
  // Around the letter F, in the second line.
  const ring: OverlayShape = { id: "ring", type: "geo", x: 45, y: 22, anchor: { type: "block", blockId: "a", dy: 22, line: { index: 1, dy: 2 } },
    props: { w: 20, h: 16, geo: "ellipse", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" } };
  overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [ring] } };
  input = {
    enabled: true, docId: "doc", content: [], zoomFactor: 1, fontRevision: 0, blockRects: new Map(), overlay, fontsAreLoaded: () => true,
    flowRef: { current: document.createElement("div") }, preservedShapeIdsRef: { current: new Set() },
    overlayRef: { get current() { return overlay; }, set current(next) { overlay = next; } }, commitRef: { current: next => { overlay = next; } },
  };
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); vi.restoreAllMocks(); });

// The page is drawn a moment after an edit, and much later where it is heavy or the machine is busy. Undo does not wait for it.
describe("a line is broken before the figure's words, and undone or edited on before that is on the screen", () => {
  let before: Input["content"], broken: typeof before, twice: typeof before;
  beforeEach(() => {
    before = body({ a: "0123456789ABCDEFGHIJ" });
    broken = body({ a: "0123456789ABCDE", b: "FGHIJ" });
    twice = body({ a: "0123456789", c: "ABCDE", b: "FGHIJ" });
  });

  it("the figure goes with its words when redo brings the new line back", async () => {
    await show(before);
    noteLocalEdit(broken); noteRestoredBody(before);
    noteRestoredBody(broken); await show(broken);
    expect(line()).toBe("b 0");
  });

  it("the figure goes with its words when undo takes only the later edit back", async () => {
    await show(before);
    const first = overlay;
    noteLocalEdit(broken); noteLocalEdit(twice); await show(twice);
    expect(line()).toBe("b 0");
    // Undo brings the anchors from the time of the first edit, which it had not followed.
    overlay = first; noteRestoredBody(broken); await show(broken);
    expect(line()).toBe("b 0");
  });
});
