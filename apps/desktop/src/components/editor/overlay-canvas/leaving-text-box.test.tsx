// @vitest-environment happy-dom

import type { Editor } from "@tiptap/core";
import { act, StrictMode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentHistoryController, inlineNodesToPlainText, type OverlayShape, type OverlayTextShape, type PageOverlay } from "@/features/document";

import { OwnSurfacesContext } from "../editor-input-context";
import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import { settleOwnSurfaces, type OverlayActionRequestInput, type OverlayChangeOptions } from "../page-overlay-types";

vi.mock("mathlive", () => ({}));

/** A text box which is placed, written in and left, on the whole canvas and with the history which the material keeps. */
let root: Root;
/** The material is shown. What is written while it is taken from the screen is kept, and not drawn any more. */
let shown = true;
beforeEach(() => {
  shown = true;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  // Nothing is laid out here. The canvas is as large as the page, and a box as high as one line.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.closest(".overlay-text-shape") ? new DOMRect(0, 0, 200, 16) : new DOMRect(0, 0, 800, 1000);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  shown = false;
  act(() => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** In steps, as what a timer changes is drawn before the next one: a box which was placed has the caret after this. */
const settle = () => { for (let i = 0; i < 8; i += 1) act(() => { vi.advanceTimersByTime(50); }); };
const ignore = () => {};
const textBox = (id: string, text: string): OverlayTextShape => ({
  id, type: "text", x: 500, y: 700, anchor: { type: "page" },
  props: { w: 200, h: 16, color: "#111111", size: "m", blocks: [{ type: "paragraph", id: `${id}-line`, children: [{ type: "text", text }] }] },
});
type CanvasProps = ComponentProps<typeof OverlayCanvasEditorClient>;

function open({ strict = false, ...first }: { strict?: boolean } & Partial<CanvasProps> = {}) {
  const history = new DocumentHistoryController<PageOverlay, null>(20);
  const writes: (OverlayChangeOptions | undefined)[] = [];
  const surfaces = new EventTarget();
  const seen = { chosen: 0, mode: "" };
  let overlay = { overlaySnapshot: { version: 1, shapes: [textBox("old", "before")] as OverlayShape[], assets: {} } } as PageOverlay;
  let changing = first, revision = 0, requests = 0;
  const draw = () => {
    if (!shown) return;
    const props: CanvasProps = {
      externalRevision: revision, documentId: "doc", overlay,
      canvasWidth: 800, canvasHeight: 1000, bleedValues: { x: 0, top: 0 }, imageInsertAreaWidth: 600, imageInsertAreaHeight: 800,
      commandRequest: null, imageRequest: null, actionRequest: null, selectPointRequest: null,
      onCommandHandled: ignore, onImageHandled: ignore, onActionHandled: ignore, onSelectPointHandled: ignore, onRequestTextMode: ignore,
      onSelectedCountChange: (count) => { seen.chosen = count; },
      onModeStatusChange: ({ id }) => { seen.mode = id; },
      onChange: (next, options) => {
        if (options?.history !== "coalesce") history.record({ document: overlay, selection: null });
        overlay = next;
        writes.push(options);
        draw();
      },
      ...changing,
    };
    const canvas = <OwnSurfacesContext.Provider value={surfaces}><OverlayCanvasEditorClient {...props} /></OwnSurfacesContext.Provider>;
    root.render(strict ? <StrictMode>{canvas}</StrictMode> : canvas);
  };
  act(draw);
  settle();
  const change = (next: Partial<CanvasProps>) => {
    changing = { ...changing, ...next };
    act(draw);
    settle();
  };
  const ask = (request: OverlayActionRequestInput) => change({ actionRequest: { ...request, id: requests += 1 } });
  const step = (direction: "undo" | "redo") => {
    overlay = history[direction]({ document: overlay, selection: null })?.document ?? overlay;
    revision += 1;
    act(draw);
    settle();
  };
  const shapes = () => overlay.overlaySnapshot?.shapes ?? [];
  const editor = () => (document.querySelector(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
  return {
    history, writes, seen, change, ask, shapes,
    /** What is written in each of the boxes. */
    boxes: () => shapes().map((shape) => shape.type !== "text" ? shape.type : shape.props.blocks.map((block) => (
      "children" in block ? inlineNodesToPlainText(block.children) : block.type
    )).join("\n")),
    /** As ⌥⌘T places it at the pointer. */
    place: (x = 100, y = 100) => ask({ type: "insertTextAtPoint", point: { x, y } }),
    write: (by: (editor: Editor) => void) => { act(() => by(editor())); settle(); },
    key: (key: string, { metaKey = false } = {}) => {
      act(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, bubbles: true, cancelable: true })); });
      settle();
    },
    press: (x: number, y: number, { shiftKey = false } = {}) => {
      const surface = document.querySelector(".overlay-canvas-bleed-surface")!;
      for (const type of ["pointerdown", "pointerup"]) {
        act(() => { surface.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, clientX: x, clientY: y, shiftKey })); });
      }
      settle();
    },
    leaveCanvas: () => { act(() => { shown = false; root.render(null); }); settle(); },
    leaveDocument: () => { act(() => settleOwnSurfaces(surfaces)); },
    undo: () => step("undo"),
    redo: () => step("redo"),
  };
}

describe("a text box which was placed and left with nothing in it", () => {
  it("goes away with a press beside it, and is no step of undo of its own", () => {
    const page = open();
    page.place();
    expect(page.boxes()).toEqual(["before", ""]);
    expect(page.history.undoDepth).toBe(1);

    page.press(300, 400);
    expect(page.boxes()).toEqual(["before"]);
    expect(page.writes.at(-1)).toMatchObject({ history: "coalesce" });
    expect(page.history.undoDepth).toBe(1);
    expect(page.seen).toEqual({ chosen: 0, mode: "overlay.select" });

    page.undo();
    expect(page.boxes()).toEqual(["before"]);
    expect(page.history.undoDepth).toBe(0);
  });

  it("goes away when the next one is placed", () => {
    const page = open();
    page.place(100, 100);
    page.place(100, 300);
    expect(page.boxes()).toEqual(["before", ""]);
    expect(page.shapes()[1]).toMatchObject({ y: 300 });
    expect(page.seen).toEqual({ chosen: 1, mode: "overlay.textEditing" });
  });

  it("goes away with the canvas", () => {
    const page = open();
    page.place();
    page.leaveCanvas();
    expect(page.boxes()).toEqual(["before"]);
    expect(page.history.undoDepth).toBe(1);
  });

  it("goes away before the document is left, while it is written in", () => {
    const page = open();
    page.place();
    page.leaveDocument();
    expect(page.boxes()).toEqual(["before"]);
    settle();
    expect(page.seen).toEqual({ chosen: 0, mode: "overlay.select" });
  });

  it("goes away as well when all that was written was deleted again, and undo gives that back", () => {
    const page = open();
    page.place();
    page.write((editor) => editor.commands.insertContent("a"));
    page.write((editor) => editor.commands.clearContent(true));
    page.press(300, 400);
    expect(page.boxes()).toEqual(["before"]);
    page.undo();
    expect(page.boxes()).toEqual(["before", "a"]);
  });
});

describe("a text box which stays", () => {
  it("has something in it, and also when that is deleted later", () => {
    const page = open();
    page.place();
    page.write((editor) => editor.commands.insertContent("a"));
    page.press(300, 400);
    expect(page.boxes()).toEqual(["before", "a"]);

    page.change({ selectPointRequest: { id: 1, point: { x: 110, y: 105 }, targetShapeId: page.shapes()[1].id, startCrop: true } });
    expect(page.seen.mode).toBe("overlay.textEditing");
    page.write((editor) => editor.commands.clearContent(true));
    page.press(300, 400);
    expect(page.boxes()).toEqual(["before", ""]);
  });

  it("holds a formula which is only begun", () => {
    const page = open();
    page.place();
    page.write((editor) => editor.commands.insertContent({ type: "mathInline", attrs: { id: "formula", tex: "" } }));
    page.press(300, 400);
    expect(page.boxes()).toEqual(["before", "$$"]);
  });

  it("is still chosen", () => {
    const page = open();
    page.place();
    page.key("Escape");
    expect(page.seen).toEqual({ chosen: 1, mode: "overlay.select" });
    expect(page.boxes()).toEqual(["before", ""]);
    page.key("ArrowRight");
    expect(page.shapes()[1].x).toBeGreaterThan(100);
    page.press(300, 400);
    expect(page.boxes()).toEqual(["before"]);
  });

  it("is locked, or held by an AI which writes there", () => {
    const page = open();
    page.place();
    page.key("Escape");
    page.ask({ type: "toggleLock" });
    page.press(300, 400);
    expect(page.boxes()).toEqual(["before", ""]);

    page.place(100, 300);
    page.change({ editPolicy: { lockedShapeIds: new Set([page.shapes()[2].id]) } });
    page.press(300, 400);
    expect(page.boxes()).toEqual(["before", "", ""]);
  });

  it("was only just placed when a function of the page is a new one, or when Strict Mode runs the effects again", () => {
    const page = open({ strict: true, actionRequest: { id: 0, type: "insertTextAtPoint", point: { x: 100, y: 100 } } });
    expect(page.boxes()).toEqual(["before", ""]);
    page.change({ bodyLinesAreSettled: () => true });
    page.change({ bodyLinesAreSettled: () => false });
    expect(page.boxes()).toEqual(["before", ""]);
    expect(page.seen).toEqual({ chosen: 1, mode: "overlay.textEditing" });
  });
});

describe("the figures after a text box was written in and left", () => {
  function written() {
    const page = open();
    page.place();
    page.write((editor) => editor.commands.insertContent("a"));
    page.press(300, 400);
    expect(page.seen).toEqual({ chosen: 0, mode: "overlay.select" });
    return page;
  }

  it("are chosen together with Shift", () => {
    const page = written();
    page.press(110, 105);
    expect(page.seen.chosen).toBe(1);
    page.press(510, 705, { shiftKey: true });
    expect(page.seen.chosen).toBe(2);
  });

  it("are all chosen with ⌘A", () => {
    const page = written();
    page.key("a", { metaKey: true });
    expect(page.seen.chosen).toBe(2);
  });

  it("get another one at the pointer", () => {
    const page = written();
    page.place(100, 300);
    expect(page.boxes()).toEqual(["before", "a", ""]);
    expect(page.seen).toEqual({ chosen: 1, mode: "overlay.textEditing" });
  });
});
