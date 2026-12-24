// @vitest-environment happy-dom

import type { Editor } from "@tiptap/core";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerInlineMathDraftCommit } from "@/components/tiptap/inline-math-draft-commit";
import { DocumentHistoryController, getPageMetrics, inlineNodesToPlainText, type InlineNode, type OverlayTextShape, type PageOverlay } from "@/features/document";
import { DEFAULT_TEXT_SHAPE_WIDTH } from "@/features/drawing";

import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import type { OverlayChangeOptions, OverlaySelectPointRequest } from "../page-overlay-types";

vi.mock("mathlive", () => ({}));

/**
 * A text box which is as wide as its text, as the iPad app makes them, on the canvas of the PC: with the editor in it, with
 * the toolbar, and with the history which the material keeps of it.
 */
let root: Root;
/** How wide the formula in the text is drawn, and a letter in a text of 1px. */
let formula = 0;
let letter = 0.5;
beforeEach(() => {
  formula = 0;
  letter = 0.5;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 1000));
  // Nothing is laid out here. A letter is half as wide as the text is large, and nothing breaks the line of a copy.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    if (this.style.width !== "max-content") return 0;
    const px = Number.parseFloat(this.closest<HTMLElement>(".overlay-text-shape")!.style.fontSize) * 4 / 3;
    return Math.max(0, ...[...this.children].map((line) => {
      const formulas = [...line.querySelectorAll(".inline-math-glue")].map((node) => node.textContent ?? "");
      return ((line.textContent ?? "").length - formulas.join("").length) * px * letter + formulas.length * formula;
    }));
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "fonts");
  document.body.replaceChildren();
});

const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const ignore = () => {};
const textBox = (text: string, w: number, ...after: InlineNode[]): OverlayTextShape => ({
  id: "box", type: "text", x: 100, y: 100, anchor: { type: "page" },
  props: { w, h: 16, color: "#111111", size: "m", blocks: [{ type: "paragraph", id: "line", children: [...(text ? [{ type: "text" as const, text }] : []), ...after] }] },
});

/** The canvas in a material which keeps what is written, and its history as `EditorShell` does. */
function open(shape: OverlayTextShape, { editing = true, ...sheet }: { editing?: boolean } & Pick<ComponentProps<typeof OverlayCanvasEditorClient>, "placementMetrics" | "insertionBounds"> = {}) {
  const history = new DocumentHistoryController<PageOverlay, null>(20);
  const writes: { w: number; text: string; options?: OverlayChangeOptions }[] = [];
  let overlay = { overlaySnapshot: { version: 1, shapes: [shape], assets: {} } } as PageOverlay, revision = 0;
  const box = () => {
    const found = overlay.overlaySnapshot?.shapes.find(({ id }) => id === shape.id) as OverlayTextShape;
    return { w: found.props.w, text: found.props.blocks.map((block) => "children" in block ? inlineNodesToPlainText(block.children) : "").join("\n") };
  };
  const request: OverlaySelectPointRequest = { id: 1, point: { x: 110, y: 105 }, targetShapeId: shape.id, startCrop: editing };
  const draw = () => {
    const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
      externalRevision: revision, documentId: "doc", overlay, ...sheet,
      canvasWidth: 800, canvasHeight: 1000, bleedValues: { x: 0, top: 0 }, imageInsertAreaWidth: 600, imageInsertAreaHeight: 800,
      commandRequest: null, imageRequest: null, actionRequest: null, selectPointRequest: request,
      onCommandHandled: ignore, onImageHandled: ignore, onActionHandled: ignore, onSelectPointHandled: ignore, onRequestTextMode: ignore,
      onChange: (next, options) => {
        if (options?.history !== "coalesce") history.record({ document: overlay, selection: null });
        overlay = next;
        writes.push({ ...box(), options });
        draw();
      },
    };
    root.render(<OverlayCanvasEditorClient {...props} />);
  };
  act(draw);
  pass(50);
  const show = (next: PageOverlay | undefined) => {
    if (next) overlay = next;
    revision += 1;
    act(draw);
    pass(400);
  };
  const editor = () => (document.querySelector(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
  return {
    box, writes, history, editor,
    type: (text: string) => { act(() => { editor().chain().focus("end").insertContent(text).run(); }); },
    change: (by: (editor: Editor) => void) => { act(() => by(editor())); },
    format: (command: string, value?: string) => act(() => {
      window.dispatchEvent(new CustomEvent("sigma-studio:format-text", { detail: { target: "overlay", command, value } }));
    }),
    undo: () => show(history.undo({ document: overlay, selection: null })?.document),
    redo: () => show(history.redo({ document: overlay, selection: null })?.document),
    /** Another program, or somebody who shares the material, writes there. */
    write: (next: OverlayTextShape) => show({ overlaySnapshot: { version: 1, shapes: [next], assets: {} } } as PageOverlay),
    width: () => document.querySelector<HTMLElement>(".overlay-text-shape")!.style.width,
  };
}

describe("a box which is as wide as its text", () => {
  it("gets wider with a letter, and one undo takes back the letter and the width", () => {
    const page = open(textBox("ab", 32));
    page.type("cde");
    pass(400);
    expect(page.box()).toEqual({ text: "abcde", w: 42 });
    page.type("f");
    // Written together: there is no moment at which the note has one without the other.
    expect(page.writes.at(-1)).toMatchObject({ text: "abcdef", w: 50, options: { history: "record" } });
    expect(page.width()).toBe("50px");
    pass(400);

    page.undo();
    expect(page.box()).toEqual({ text: "abcde", w: 42 });
    expect(page.width()).toBe("42px");
    page.redo();
    expect(page.box()).toEqual({ text: "abcdef", w: 50 });
    page.undo();
    page.undo();
    expect(page.box()).toEqual({ text: "ab", w: 32 });
    expect(page.history.undoDepth).toBe(0);

    page.type("xyz");
    expect(page.box()).toEqual({ text: "abxyz", w: 42 });
  });

  it("gets narrower when a letter is deleted", () => {
    const page = open(textBox("abcdef", 50));
    page.change((editor) => editor.commands.deleteRange({ from: 5, to: 7 }));
    expect(page.box()).toEqual({ text: "abcd", w: 34 });
  });

  it("is not written when it is only opened, nor when somebody else changes its text", () => {
    // A pixel off, as another browser measures it.
    const page = open(textBox("abcdef", 51));
    pass(1000);
    expect(page.writes.filter(({ w }) => w !== 51)).toEqual([]);

    page.write(textBox("abcdefgh", 51));
    pass(1000);
    expect(page.writes.filter(({ w }) => w !== 51)).toEqual([]);
    expect(page.box()).toEqual({ text: "abcdefgh", w: 51 });
  });

  it("keeps its width when its letters only get another colour or go to the other side", () => {
    const page = open(textBox("abcdef", 51));
    page.change((editor) => editor.chain().selectAll().setTextColor("#ff0000").run());
    page.change((editor) => editor.chain().selectAll().updateAttributes("paragraph", { textAlign: "center" }).run());
    pass(400);
    expect(page.writes.length).toBeGreaterThan(1);
    expect(page.box().w).toBe(51);
  });
});

describe("a box at the edge of the paper", () => {
  const metrics = getPageMetrics(), { leftPx } = metrics.margins, { widthPx: text } = metrics.content;
  /** The canvas of a page begins at the edge of the paper, the one of a header where its text does. */
  it.each([
    ["page", undefined, leftPx + text - 100],
    ["header", { x: -leftPx, y: -40, w: metrics.page.widthPx, h: metrics.page.heightPx }, text - 100],
  ])("goes no farther than the margin of the %s, and comes back from there", (_, insertionBounds, room) => {
    const page = open(textBox("abcdef", 50), { placementMetrics: metrics, insertionBounds });
    page.type("x".repeat(100));
    expect(page.box().w).toBeCloseTo(room);
    page.change((editor) => editor.commands.deleteRange({ from: 5, to: 107 }));
    expect(page.box()).toEqual({ text: "abcd", w: 34 });
  });

  it("goes on where there is none, as on a board", () => {
    const page = open(textBox("abcdef", 50));
    page.type("x".repeat(100));
    expect(page.box().w).toBe(850);
  });
});

describe("a box with a width of its own", () => {
  it("keeps the width of a box which was made by a click", () => {
    const page = open(textBox("", DEFAULT_TEXT_SHAPE_WIDTH));
    for (let i = 0; i < 6; i += 1) page.type("abcd");
    page.type("efgh");
    pass(400);
    expect(page.box()).toEqual({ text: `${"abcd".repeat(6)}efgh`, w: DEFAULT_TEXT_SHAPE_WIDTH });
    expect(page.writes.every(({ w }) => w === DEFAULT_TEXT_SHAPE_WIDTH)).toBe(true);
  });
});

describe("a box which is chosen, and not opened", () => {
  it("follows letters which the toolbar makes larger and smaller, each press a step of its own", () => {
    const page = open(textBox("abcdefgh", 66), { editing: false });
    page.format("fontSize", "18");
    expect(page.box().w).toBe(98);
    page.format("fontSize", "24");
    expect(page.box().w).toBe(130);
    // Quicker than the height is saved.
    page.undo();
    expect(page.box().w).toBe(98);
    page.undo();
    expect(page.box().w).toBe(66);
    page.format("fontSize", "9");
    pass(400);
    expect(page.box().w).toBe(50);
    page.undo();
    expect(page.box().w).toBe(66);
  });

  it("keeps a width of its own, and one which only gets another colour", () => {
    const wide = open(textBox("abcdefgh", DEFAULT_TEXT_SHAPE_WIDTH), { editing: false });
    wide.format("fontSize", "18");
    pass(400);
    expect(wide.box().w).toBe(DEFAULT_TEXT_SHAPE_WIDTH);
    act(() => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));

    const tight = open(textBox("abcdefgh", 67), { editing: false });
    tight.format("color", "#ff0000");
    pass(400);
    expect(tight.writes.length).toBeGreaterThan(0);
    expect(tight.box().w).toBe(67);
  });
});

describe("a formula which is being written", () => {
  const begun = { type: "mathInline", id: "formula", tex: "", display: "inline" } as const;
  /** It is drawn in the text, and the note does not know it yet. */
  const draw = (width: number) => {
    formula = width;
    document.querySelector(".inline-math-node > *")!.classList.toggle("drawn");
  };
  const write = async (width: number) => {
    await act(async () => { draw(width); await Promise.resolve(); });
    pass(400);
  };

  it("has room in the box at once, and is saved together with its width", async () => {
    const page = open(textBox("abcdef", 50, begun));
    pass(400);
    const written = page.writes.length;
    const close = registerInlineMathDraftCommit(page.editor(), ignore);
    await write(20);
    expect(page.width()).toBe("70px");
    await write(40);
    expect(page.width()).toBe("90px");
    expect(page.writes.length).toBe(written);

    page.change((editor) => editor.commands.command(({ tr }) => { tr.setNodeAttribute(7, "tex", "x"); return true; }));
    close();
    expect(page.writes.at(-1)).toMatchObject({ w: 90, options: { history: "record" } });
    pass(400);
    formula = 0;
    page.undo();
    expect(page.box().w).toBe(50);
    expect(page.history.undoDepth).toBe(0);
  });

  it("has room also when more of it is written before the box is drawn again", async () => {
    const page = open(textBox("abcdef", 50, begun));
    pass(400);
    registerInlineMathDraftCommit(page.editor(), ignore);
    await act(async () => {
      draw(20);
      await Promise.resolve();
      vi.advanceTimersByTime(20);
      draw(40);
    });
    pass(400);
    expect(page.width()).toBe("90px");
    await write(60);
    expect(page.width()).toBe("110px");
  });

  it("gives the width back when nothing comes of it", async () => {
    // A pixel off, as another browser measures it.
    const page = open(textBox("abcdef", 51, begun));
    pass(400);
    const written = page.writes.length;
    const close = registerInlineMathDraftCommit(page.editor(), ignore);
    await write(40);
    expect(page.width()).toBe("90px");
    close();
    await write(0);
    expect(page.width()).toBe("51px");
    expect(page.writes.length).toBe(written);
  });
});

describe("a font which has to be loaded first", () => {
  function loading() {
    let come = () => {};
    const fonts = { status: "loading", ready: new Promise<void>((resolve) => { come = resolve; }) };
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    return async () => { letter = 0.75; fonts.status = "loaded"; await act(async () => { come(); await fonts.ready; }); pass(400); };
  }

  it("makes the box as wide as its text is in that font, in the step in which it was chosen", async () => {
    const come = loading();
    const page = open(textBox("abcdefgh", 66), { editing: false });
    page.format("fontFamily", "Noto Serif JP");
    expect(page.box().w).toBe(66);
    await come();
    expect(page.box().w).toBe(98);
    expect(page.width()).toBe("98px");
    page.undo();
    expect(page.box().w).toBe(66);
  });

  it("does so in a box which is written in", async () => {
    const come = loading();
    const page = open(textBox("abcdefgh", 66));
    page.change((editor) => editor.chain().selectAll().setFontFamily("Noto Serif JP").run());
    expect(page.box().w).toBe(66);
    await come();
    expect(page.box().w).toBe(98);
    page.undo();
    expect(page.box().w).toBe(66);
  });

  it("leaves the box alone when the font was taken back meanwhile", async () => {
    const come = loading();
    const page = open(textBox("abcdefgh", 66), { editing: false });
    page.format("fontFamily", "Noto Serif JP");
    page.undo();
    await come();
    expect(page.box().w).toBe(66);
  });
});
