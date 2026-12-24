// @vitest-environment happy-dom

import type { Editor } from "@tiptap/core";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inlineNodesToPlainText, type OverlayShape, type OverlayTextShape, type PageOverlay } from "@/features/document";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import type { OverlayActionRequest } from "../page-overlay-types";

vi.mock("mathlive", () => ({}));

/** A text box which is placed, written in and left, on the whole canvas. */
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  // Nothing is laid out here. The canvas is as large as the page, and a box as high as one line.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.closest(".overlay-text-shape") ? new DOMRect(0, 0, 200, 16) : new DOMRect(0, 0, 800, 1000);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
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

function open() {
  const seen = { chosen: 0, mode: "" };
  let overlay = { overlaySnapshot: { version: 1, shapes: [textBox("old", "before")] as OverlayShape[], assets: {} } } as PageOverlay;
  let actionRequest: OverlayActionRequest | null = null, requests = 0;
  const draw = () => {
    const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
      externalRevision: 0, documentId: "doc", overlay, actionRequest,
      canvasWidth: 800, canvasHeight: 1000, bleedValues: { x: 0, top: 0 }, imageInsertAreaWidth: 600, imageInsertAreaHeight: 800,
      commandRequest: null, imageRequest: null, selectPointRequest: null,
      onCommandHandled: ignore, onImageHandled: ignore, onActionHandled: ignore, onSelectPointHandled: ignore, onRequestTextMode: ignore,
      onSelectedCountChange: (count) => { seen.chosen = count; },
      onModeStatusChange: ({ id }) => { seen.mode = id; },
      onChange: (next) => {
        overlay = next;
        draw();
      },
    };
    root.render(<OverlayCanvasEditorClient {...props} />);
  };
  act(draw);
  settle();
  return {
    seen,
    /** What is written in each of the boxes. */
    boxes: () => overlay.overlaySnapshot?.shapes.map((shape) => shape.type !== "text" ? shape.type : shape.props.blocks.map((block) => (
      "children" in block ? inlineNodesToPlainText(block.children) : block.type
    )).join("\n")),
    /** As ⌥⌘T places it at the pointer. */
    place: (x = 100, y = 100) => {
      actionRequest = { id: requests += 1, type: "insertTextAtPoint", point: { x, y } };
      act(draw);
      settle();
    },
    write: (by: (editor: Editor) => void) => {
      act(() => by((document.querySelector(".ProseMirror") as HTMLElement & { editor: Editor }).editor));
      settle();
    },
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
  };
}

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
