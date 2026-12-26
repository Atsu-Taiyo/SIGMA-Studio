// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusUnderlyingEditorAtPoint } from "./caret-focus";

type CaretDocument = Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };

/**
 * A click from the shape canvas into the text (item 400). The canvas is above the text until it re-renders, and the
 * click is passed to the text two frames later. A key pressed before that must reach the text, at the click.
 */
describe("a click from the shape canvas into the text", () => {
  let canvas: HTMLDivElement;
  let text: HTMLDivElement;
  let words: Text;
  let clicks: string[];
  let pointerEventsAtCaret: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    canvas = document.body.appendChild(document.createElement("div"));
    canvas.tabIndex = 0;
    canvas.style.setProperty("pointer-events", "auto");
    text = document.body.appendChild(document.createElement("div"));
    text.setAttribute("contenteditable", "true");
    words = text.appendChild(document.createTextNode("abcdef"));
    canvas.focus();
    clicks = [];
    pointerEventsAtCaret = [];
    for (const type of ["mousedown", "click"]) text.addEventListener(type, () => clicks.push(type));
    // The canvas is on top until it re-renders: what is under the point, and the caret the point finds through it.
    // happy-dom has no hit testing; these stand in for it.
    for (const name of ["elementsFromPoint", "elementFromPoint"] as const) {
      Object.defineProperty(document, name, { configurable: true, writable: true, value: () => [] });
    }
    vi.spyOn(document, "elementsFromPoint").mockImplementation(() => [canvas, text, document.body]);
    vi.spyOn(document, "elementFromPoint").mockImplementation(() => canvas.style.getPropertyValue("pointer-events") === "none" ? text : canvas);
    (document as CaretDocument).caretRangeFromPoint = () => {
      pointerEventsAtCaret.push(canvas.style.getPropertyValue("pointer-events"));
      if (canvas.style.getPropertyValue("pointer-events") !== "none") return null;
      const range = document.createRange();
      range.setStart(words, 3);
      range.collapse(true);
      return range;
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, "caretRangeFromPoint");
    for (const name of ["elementsFromPoint", "elementFromPoint"] as const) {
      Reflect.deleteProperty(document, name);
    }
    canvas.remove();
    text.remove();
    vi.useRealTimers();
  });

  const caret = () => {
    const selection = window.getSelection()!;
    return { node: selection.anchorNode, offset: selection.anchorOffset };
  };
  const twoFrames = () => {
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
  };

  it("gives the text its focus and the caret at the click at once, through the canvas", () => {
    focusUnderlyingEditorAtPoint({ x: 10, y: 10 });
    expect(document.activeElement).toBe(text);
    expect(caret()).toEqual({ node: words, offset: 3 });
    // The canvas took clicks again as soon as the caret was found.
    expect(pointerEventsAtCaret[0]).toBe("none");
    expect(canvas.style.getPropertyValue("pointer-events")).toBe("auto");
  });

  it("passes the click two frames later when nothing was typed", () => {
    focusUnderlyingEditorAtPoint({ x: 10, y: 10 });
    expect(clicks).toEqual([]);
    // The canvas has stepped aside by then.
    canvas.style.setProperty("pointer-events", "none");
    twoFrames();
    expect(clicks).toEqual(["mousedown", "click"]);
    expect(document.activeElement).toBe(text);
  });

  it("leaves the caret where the typing put it", () => {
    focusUnderlyingEditorAtPoint({ x: 10, y: 10 });
    text.dispatchEvent(new KeyboardEvent("keydown", { key: "Z", bubbles: true }));
    words.insertData(3, "Z");
    window.getSelection()!.collapse(words, 4);
    canvas.style.setProperty("pointer-events", "none");
    twoFrames();
    expect(clicks).toEqual([]);
    expect(caret()).toEqual({ node: words, offset: 4 });
    expect(words.data).toBe("abcZdef");
  });

  it("leaves the text to the next press when one has begun", () => {
    focusUnderlyingEditorAtPoint({ x: 10, y: 10 });
    canvas.style.setProperty("pointer-events", "none");
    // The second press of a double click: it goes to the text itself and selects a word.
    text.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    window.getSelection()!.setBaseAndExtent(words, 2, words, 5);
    twoFrames();
    expect(clicks).toEqual([]);
    expect(window.getSelection()!.toString()).toBe("cde");
  });

  it("passes the click after keys that did not reach the text", () => {
    vi.mocked(document.elementsFromPoint).mockImplementation(() => [canvas, document.body]);
    focusUnderlyingEditorAtPoint({ x: 10, y: 10 });
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Z", bubbles: true }));
    canvas.style.setProperty("pointer-events", "none");
    twoFrames();
    expect(clicks).toEqual(["mousedown", "click"]);
  });

  it("waits for the canvas to step aside when no text is under it", () => {
    vi.mocked(document.elementsFromPoint).mockImplementation(() => [canvas, document.body]);
    focusUnderlyingEditorAtPoint({ x: 10, y: 10 });
    expect(document.activeElement).toBe(canvas);
    canvas.style.setProperty("pointer-events", "none");
    twoFrames();
    expect(clicks).toEqual(["mousedown", "click"]);
  });
});
