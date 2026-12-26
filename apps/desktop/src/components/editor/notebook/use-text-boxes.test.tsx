// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { commitInlineMathDrafts, registerInlineMathDraftCommit } from "@/components/tiptap/inline-math-draft-commit";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { BODY_WRITING, endWriting, insertFormula, onceConverted, useTextBoxes } from "./use-text-boxes";

/** What the text tool does with the focus. The keyboard and the presses themselves are tried in WebKit (`apps/ipad/tests/browser/`). */
const editors: Editor[] = [];
const write = (within: string, content: string) => {
  const editor = new Editor({ element: document.querySelector<HTMLElement>(within)!, extensions: createRichTextEngineExtensions(), content });
  editors.push(editor);
  return editor;
};
let canvas: HTMLElement, body: Editor;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = `<div class="editor-canvas"><div class="page-canvas">
    <div class="page-flow"></div><div class="page-running-direct-editor"></div><div class="notebook-actions" data-text=""><button>B</button></div></div></div><p id="beside"></p>`;
  canvas = document.querySelector(".page-canvas")!;
  body = write(".page-flow", "<p>数列の極限</p>");
});
afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy());
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("a box which was let go while it still opened", () => {
  const open = () => {
    canvas.insertAdjacentHTML("beforeend", `<div data-overlay-shape-id="b"><div class="box"></div></div>`);
    const box = write(".box", "<p></p>").view.dom;
    box.focus();
    endWriting();
    return box;
  };
  it("does not take the focus which Tiptap gives it once more", () => {
    const box = open();
    expect(document.activeElement).toBe(document.body);
    box.focus();
    expect(document.activeElement).toBe(document.body);
  });
  it("is written in again once it is pressed", () => {
    const box = open();
    box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    box.focus();
    expect(document.activeElement).toBe(box);
  });
});

describe("what was chosen before, when a text gets the caret", () => {
  /** The text tool, with a graph chosen by the tools. */
  function choose() {
    const boxes = { busy: () => false, release: vi.fn(), body: vi.fn(), write: vi.fn() }, chosen = { any: vi.fn(() => true), clear: vi.fn(() => { chosen.any.mockReturnValue(false); }), take: vi.fn() };
    const root = createRoot(document.createElement("div")), doc = createBlankDocument();
    function Tool() { useTextBoxes({ canvas, doc, active: true, finger: false, boxes, chosen, commit: () => true }); return null; }
    act(() => root.render(<Tool/>));
    editors.push({ destroy: () => act(() => root.unmount()) } as Editor);
    return { boxes, chosen };
  }

  it("lets go when the body is pressed", () => {
    const { boxes, chosen } = choose();
    act(() => { onText("pointerdown"); onText("pointerup"); body.view.dom.focus(); });
    expect(chosen.clear).toHaveBeenCalledOnce();
    expect(boxes.body).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(body.view.dom);
    expect(canvas.hasAttribute(BODY_WRITING)).toBe(true);
  });
  it("stays when undo gives the caret back to the body by itself, and the body does not take what is typed", () => {
    const { boxes, chosen } = choose();
    act(() => body.view.dom.focus());
    expect(chosen.clear).not.toHaveBeenCalled();
    expect(boxes.body).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(body.view.dom);
    expect(canvas.hasAttribute(BODY_WRITING)).toBe(false);
  });
  it("lets go when a header is written in", () => {
    const header = write(".page-running-direct-editor", "<p></p>"), { chosen } = choose();
    act(() => header.view.dom.focus());
    expect(chosen.clear).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(header.view.dom);
  });
});

/** As long as the text can not be written in, the iPad puts no caret under what rests there: its keyboard would come over the menu (`useHeldMenu`). */
describe("a press on the text of the body", () => {
  const boxes = { busy: () => false, release: vi.fn(), body: vi.fn(), write: vi.fn() }, place = vi.fn(() => { const range = document.createRange(); range.setStart(body.view.dom.querySelector("p")!.firstChild!, 2); return range; });
  const look = () => ({ written: document.activeElement === body.view.dom, open: canvas.hasAttribute(BODY_WRITING), caret: place.mock.calls.length && window.getSelection()!.anchorOffset });
  const hear = (by: string, ...types: string[]) => act(() => { for (const type of types) onText(type, by); });
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(document, "caretRangeFromPoint", { configurable: true, value: place });
    const chosen = { any: () => false, clear: vi.fn(), take: vi.fn() }, root = createRoot(document.createElement("div")), doc = createBlankDocument();
    function Tool() { useTextBoxes({ canvas, doc, active: true, finger: false, boxes, chosen, commit: () => true }); return null; }
    act(() => root.render(<Tool/>));
    editors.push({ destroy: () => { act(() => root.unmount()); Reflect.deleteProperty(document, "caretRangeFromPoint"); } } as Editor);
  });

  it.each(["touch", "pen"])("puts the caret there when it leaves, and not before (%s)", by => {
    hear(by, "pointerdown");
    expect(look()).toEqual({ written: false, open: false, caret: 0 });
    hear(by, "pointerup");
    expect(look()).toEqual({ written: true, open: true, caret: 2 });
    expect(boxes.body).toHaveBeenCalledOnce();
    expect(boxes.release, "no box was open").not.toHaveBeenCalled();
  });
  it.each(["touch", "pen"])("puts none there once a menu has opened under it (%s)", by => {
    hear(by, "pointerdown", "pointercancel", "pointerup");
    expect(look()).toEqual({ written: false, open: false, caret: 0 });
  });
  it.each(["touch", "pen"])("is one of the iPad where the text is written in already (%s)", by => {
    act(() => body.view.dom.focus());
    hear(by, "pointerdown", "pointerup");
    expect(look()).toEqual({ written: true, open: true, caret: 0 });
  });
  it("opens the text at once for a mouse, which selects from there", () => {
    hear("mouse", "pointerdown");
    expect(look()).toEqual({ written: false, open: true, caret: 0 });
  });
  // The caret would go to the beginning of the text otherwise, and the paper with it.
  it("is not what opens the text when the caret comes back by itself: it is open before the editor puts its caret there", () => {
    const heard = vi.fn(() => look().open);
    body.on("focus", heard);
    act(() => body.view.dom.focus());
    expect(heard).toHaveReturnedWith(true);
  });
});

// The line comes above the keyboard in the next frame. That is long in a heavy note or on a busy machine.
describe("a line written under the keyboard", () => {
  let scrollBy: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const root = createRoot(document.createElement("div")), doc = createBlankDocument(), chosen = { any: () => false, clear: vi.fn(), take: vi.fn() };
    const boxes = { busy: () => false, release: vi.fn(), body: vi.fn(), write: vi.fn() };
    function Tool() { useTextBoxes({ canvas, doc, active: true, finger: false, boxes, chosen, commit: () => true }); return null; }
    act(() => root.render(<Tool/>));
    editors.push({ destroy: () => act(() => root.unmount()) } as Editor);
    scrollBy = document.querySelector<HTMLElement>(".editor-canvas")!.scrollBy = vi.fn();
    onPaper();
    vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(100, window.innerHeight, 90, 20)] as unknown as DOMRectList);
    act(() => { body.view.dom.focus(); body.commands.setTextSelection(3); });
    body.view.dom.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });

  it("comes into sight", () => {
    vi.advanceTimersToNextFrame();
    expect(scrollBy).toHaveBeenCalledOnce();
  });
  it("does not take the paper back from a finger which has pulled it before that", () => {
    tap(body.view.dom, { clientX: 700, clientY: 300 });
    vi.advanceTimersToNextFrame();
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

/** What the page hears of a press on the first line of the body. */
function onText(type: string, pointerType = "touch") {
  const line = body.view.dom.querySelector("p")!;
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [line] });
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(100, 300, 90, 20)] as unknown as DOMRectList);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 794, 1123));
  line.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType, isPrimary: true, clientX: 150, clientY: 310 }));
}
/** Whatever is open there: only the paper is under a press. */
function onPaper() {
  const flow = document.querySelector(".page-flow");
  for (const [name, under] of [["elementFromPoint", flow], ["elementsFromPoint", [flow]]] as const) Object.defineProperty(document, name, { configurable: true, value: () => under });
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 794, 1123));
}
/** Whether the tool took it. The finger leaves where the paper is by then. */
function tap(target: Element, at: { clientX: number; clientY: number }) {
  const finger = { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", isPrimary: true, ...at }, down = new PointerEvent("pointerdown", finger);
  act(() => { target.dispatchEvent(down); });
  act(() => { (target.isConnected ? target : document.querySelector(".page-flow")!).dispatchEvent(new PointerEvent("pointerup", finger)); });
  return down.defaultPrevented;
}

it("leaves a press alone on what opens a menu as a button does: nothing is written there, and the caret stays", () => {
  const boxes = { busy: () => false, release: vi.fn(), body: vi.fn(), write: vi.fn() }, chosen = { any: () => false, clear: vi.fn(), take: vi.fn() };
  const root = createRoot(document.createElement("div")), doc = createBlankDocument(), forMenu = vi.fn(({ x }: { x: number }) => x < 60);
  function Tool() { useTextBoxes({ canvas, doc, active: true, finger: false, boxes, chosen, forMenu, commit: () => true }); return null; }
  act(() => root.render(<Tool/>));
  editors.push({ destroy: () => act(() => root.unmount()) } as Editor);
  act(() => body.view.dom.focus());
  onPaper();
  const flow = document.querySelector(".page-flow")!;
  expect(tap(flow, { clientX: 40, clientY: 700 }), "the text does not lose the focus").toBe(true);
  expect(forMenu).toHaveBeenLastCalledWith({ x: 40, y: 700 }, true);
  expect([boxes.write, boxes.release].map(told => told.mock.calls.length)).toEqual([0, 0]);
  expect(document.activeElement).toBe(body.view.dom);
  tap(flow, { clientX: 400, clientY: 700 });
  expect(boxes.write.mock.calls).toEqual([[{ x: 400, y: 700 }]]);
});

/** The page is drawn a moment after a press. A box which was let go is open until then, and may close in the middle of the next press. */
describe("a tap on a box which was written in just before", () => {
  const AT = { clientX: 330, clientY: 46 }, BESIDE = { clientX: 400, clientY: 700 };
  /** The text tool with the caret in a box. `earlier` hears a press before the tool does. */
  function written() {
    const shape = buildInsertShape({ kind: "insert", command: "text" }, { x: 300, y: 30 }, { x: 500, y: 30 }, "b")!;
    canvas.insertAdjacentHTML("beforeend", `<div data-overlay-shape-id="b"><div class="box"></div></div>`);
    const box = write(".box", "<p>箱</p>").view.dom, line = box.querySelector("p")!, flow = document.querySelector<HTMLElement>(".page-flow")!;
    const heard = new AbortController(), earlier = vi.fn();
    window.addEventListener("pointerdown", earlier, { capture: true, signal: heard.signal });
    const boxes = { busy: () => box.contains(document.activeElement), release: vi.fn(() => box.blur()), body: vi.fn(), write: vi.fn() };
    const chosen = { any: () => false, clear: vi.fn(), take: vi.fn() }, doc = withInkShapes(createBlankDocument(), [shape]), root = createRoot(document.createElement("div"));
    function Tool() { useTextBoxes({ canvas, doc, active: true, finger: false, boxes, chosen, commit: () => true }); return null; }
    act(() => root.render(<Tool/>));
    editors.push({ destroy: () => { heard.abort(); act(() => root.unmount()); } } as Editor);
    act(() => box.focus());
    onPaper();
    return { boxes, box, line, flow, earlier, tap: (target: Element, at = AT) => tap(target, at) };
  }

  it.each([
    ["the body", ({ boxes }: ReturnType<typeof written>) => { act(() => body.view.dom.focus()); expect(boxes.body).toHaveBeenCalled(); }],
    ["the free paper", ({ boxes, flow, tap }: ReturnType<typeof written>) => { tap(flow, BESIDE); expect(boxes.release).toHaveBeenCalledOnce(); }],
  ])("opens it anew while it is still open, after a press on %s: the caret would go when it closes", (_, leave) => {
    const page = written();
    leave(page);
    expect(page.tap(page.line)).toBe(true);
    expect(page.boxes.write.mock.calls).toEqual([[{ x: AT.clientX, y: AT.clientY }]]);
  });
  it("opens it as well when it closes in the middle of the press, and what was pressed is gone", () => {
    const { boxes, box, line, earlier, tap } = written();
    act(() => body.view.dom.focus());
    earlier.mockImplementation(() => { line.remove(); box.closest("[data-overlay-shape-id]")!.remove(); });
    expect(tap(line)).toBe(true);
    expect(boxes.write.mock.calls).toEqual([[{ x: AT.clientX, y: AT.clientY }]]);
  });
  it("moves the caret in a box which is written in, also after the keyboard was put away, and once it is written in again", () => {
    const { boxes, box, line, tap } = written();
    expect(tap(line)).toBe(false);
    act(() => box.blur());
    expect(tap(line)).toBe(false);
    act(() => body.view.dom.focus());
    act(() => box.focus());
    expect(tap(line)).toBe(false);
    expect(boxes.write).not.toHaveBeenCalled();
  });
});

/** As on the PC (`isBlankTextBox`): what can be seen without a letter is kept. */
describe("a new box which is left without a letter", () => {
  /** What is in the note once a box was begun with a tap on free paper, got this look, and was left again. */
  async function left(look: Partial<Extract<OverlayShape, { type: "text" }>["props"]>) {
    const begun = buildInsertShape({ kind: "insert", command: "text" }, { x: 300, y: 500 }, { x: 500, y: 500 }, "b")!, root = createRoot(document.createElement("div"));
    const boxes = { busy: () => false, release: vi.fn(), body: vi.fn(), write: vi.fn() }, chosen = { any: () => false, clear: vi.fn(), take: vi.fn() };
    let doc = createBlankDocument();
    const commit = (change: (doc: SigmaDocument) => SigmaDocument) => { doc = change(doc); return true; };
    function Tool({ doc }: { doc: SigmaDocument }) { useTextBoxes({ canvas, doc, active: true, finger: false, boxes, chosen, commit }); return null; }
    const show = (shapes: OverlayShape[]) => act(() => { doc = withInkShapes(doc, shapes); root.render(<Tool doc={doc}/>); });
    editors.push({ destroy: () => act(() => root.unmount()) } as Editor);
    show([]);
    onPaper();
    tap(document.querySelector(".page-flow")!, { clientX: 300, clientY: 500 });
    expect(boxes.write).toHaveBeenCalledOnce();
    canvas.insertAdjacentHTML("beforeend", `<div data-overlay-shape-id="b"><div class="box"></div></div>`);
    const box = write(".box", "<p></p>").view.dom;
    show([begun]);
    act(() => box.focus());
    show([{ ...begun, props: { ...begun.props, ...look } } as OverlayShape]);
    expect(inkShapes(doc)).toHaveLength(1);
    act(() => box.blur());
    await act(() => new Promise<void>(resolve => { setTimeout(resolve); }));
    return inkShapes(doc);
  }
  it("goes when there is nothing to see", async () => {
    expect(await left({})).toEqual([]);
  });
  it.each<[string, Parameters<typeof left>[0]]>([
    ["a frame", { dash: "solid" }],
    ["a fill", { fill: "solid" }],
    ["underlined blanks, to write on", { blocks: [{ type: "paragraph", id: "line", children: [{ type: "text", text: "\u3000\u3000", marks: ["underline"] }] }] }],
  ])("stays with %s", async (_, look) => {
    expect(await left(look)).toMatchObject([{ id: "b", props: look }]);
  });
});

describe("a formula in the box which is open", () => {
  /** With a formula in it which is being written, and which the caret has all of. The note knows it once it is closed. */
  const writing = (within: string, tex: string) => {
    canvas.insertAdjacentHTML("beforeend", '<div data-overlay-shape-id="box"></div><div class="notebook-shape-editor"></div>');
    const box = write(within, "<p>ab</p>");
    box.commands.insertContentAt(3, { type: "mathInline", attrs: { id: "first", tex: "" } });
    box.commands.setTextSelection({ from: 3, to: 4 });
    const close = registerInlineMathDraftCommit(box, () => { box.commands.command(({ tr }) => { tr.setNodeAttribute(3, "tex", tex); return true; }); close(); });
    return box;
  };
  const read = (editor: Editor) => editor.state.doc.firstChild!.children.map(({ text, attrs }) => text ?? `$${attrs.tex}$`);

  it.each(["[data-overlay-shape-id]", ".notebook-shape-editor"])("comes after the one which is written there, and that one is kept: %s", within => {
    const box = writing(within, "x+1");
    expect(insertFormula(canvas)).toBe(true);
    expect(read(box)).toEqual(["ab", "$x+1$", "$$"]);
    expect(box.state.doc.nodeAt(4)!.attrs.id).not.toBe("first");
  });
  it("comes after it also when its field was closed by the press", () => {
    const box = writing(".notebook-shape-editor", "x+1");
    commitInlineMathDrafts(box);
    insertFormula(canvas);
    expect(read(box)).toEqual(["ab", "$x+1$", "$$"]);
  });
  it("takes the place of one in which nothing was written", () => {
    const box = writing("[data-overlay-shape-id]", "");
    insertFormula(canvas);
    expect(read(box)).toEqual(["ab", "$$"]);
  });
  it("does not go into the body when no box is open", () => {
    body.view.dom.focus();
    expect(insertFormula(canvas)).toBe(false);
    expect(read(body)).toEqual(["数列の極限"]);
  });
});

/** Japanese: what is typed is seen as letters which are not confirmed yet. */
describe("a change of the text in the middle of a conversion", () => {
  const bold = () => { body.commands.toggleBold(); }, larger = () => { body.commands.setFontSize(24); };
  const type = (typed: string) => body.view.dispatch(body.state.tr.insertText(typed));
  const convert = () => {
    vi.useFakeTimers();
    body.commands.setTextSelection(body.state.doc.content.size - 1);
    body.view.dom.focus();
    body.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    type("へん");
    expect(body.view.composing).toBe(true);
  };
  const ends = () => { document.activeElement!.dispatchEvent(new CompositionEvent("compositionend", { data: "へん", bubbles: true })); vi.advanceTimersByTime(1); };
  /** Beside the text. */
  const finger = (type: string, clientY = 0) => document.querySelector("#beside")!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientY }));
  const runs = () => body.state.doc.firstChild!.children.map(({ text, marks }) => [text, ...marks.map(({ type, attrs }) => type.name === "styledText" ? attrs.fontSize : type.name)]);
  /** All goes on in the body, and the next letters have the new look. The word before them was there already. */
  const goesOn = () => {
    expect(document.activeElement).toBe(body.view.dom);
    expect(document.querySelector("body > input")).toBeNull();
    type("次");
    expect(runs()).toEqual([["数列の極限へん"], ["次", 24, "bold"]]);
  };

  it("is made at once without one", () => {
    body.commands.setTextSelection(1);
    body.view.dom.focus();
    const change = vi.fn();
    onceConverted(change);
    expect(change).toHaveBeenCalledOnce();
  });
  it("waits until it has ended, with another field in between so that the keyboard stays. All that is pressed meanwhile counts, in its order", () => {
    convert();
    const order: string[] = [];
    onceConverted(() => { order.push("bold"); bold(); });
    expect(document.activeElement).toBe(document.querySelector("body > input"));
    document.querySelector("button")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    onceConverted(() => { order.push("larger"); larger(); });
    expect(order).toEqual([]);
    ends();
    expect(order).toEqual(["bold", "larger"]);
    goesOn();
  });
  it("is made after a while when nothing tells of the end, once, and an end which is told later takes nothing back", () => {
    convert();
    const change = vi.fn(() => { bold(); larger(); });
    onceConverted(change);
    vi.advanceTimersByTime(399);
    expect(change).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(change).toHaveBeenCalledOnce();
    // By the source of WebKit the text which was converted is written once more: the look of the next letter is lost with it.
    body.view.dispatch(body.state.tr.setStoredMarks(null));
    ends();
    expect(change).toHaveBeenCalledOnce();
    goesOn();
  });
  it("tells the editor of the end, also when it sets nothing for the next letter, such as the side of the lines", () => {
    convert();
    onceConverted(() => {});
    ends();
    expect(body.view.composing).toBe(false);
    expect(runs()).toEqual([["数列の極限へん"]]);
  });
  it("waits as well for a finger which moves the paper meanwhile", () => {
    convert();
    const change = vi.fn(() => { bold(); larger(); });
    onceConverted(change);
    finger("pointerdown");
    ends();
    expect(change).not.toHaveBeenCalled();
    finger("pointerup", 40);
    expect(change).toHaveBeenCalledOnce();
    goesOn();
  });
  it("is dropped when something else is tapped before the end", () => {
    convert();
    const change = vi.fn();
    onceConverted(change);
    finger("pointerdown"); finger("pointerup");
    vi.advanceTimersByTime(1000);
    expect(change).not.toHaveBeenCalled();
    expect(document.querySelector("body > input")).toBeNull();
    // Nothing waits any more.
    body.view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    vi.advanceTimersByTime(100);
    onceConverted(change);
    expect(change).toHaveBeenCalledOnce();
  });
});
