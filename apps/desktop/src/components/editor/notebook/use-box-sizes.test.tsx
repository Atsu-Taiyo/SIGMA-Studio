// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerInlineMathDraftCommit } from "@/components/tiptap/inline-math-draft-commit";
import { DocumentHistoryController, getPageMetrics, inlineNodesToPlainText, type InlineNode, type OverlayTextShape, type SigmaDocument } from "@/features/document";
import { DEFAULT_TEXT_SHAPE_WIDTH, isOverlayRichTextShape } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { OverlayTextShapeStaticView } from "../overlay-canvas/shape-renderer";
import type { TextShapeCommand } from "../overlay-canvas/text-format";
import { actOnFigures } from "./figure-actions";
import { replaceInNote } from "./note-search";
import { isWritten, NotebookShapeEditor } from "./NotebookShapeEditor";
import { linesEndAt, useBoxSizes } from "./use-box-sizes";

vi.mock("mathlive", () => ({}));

/**
 * A box as wide as its text, as the text tool makes one, in a note: changed as a whole, and opened again to be written in.
 * The rule itself is tried in `features/drawing/text-box-width.test.ts`, and on the canvas of the PC in `text-box-widths.test.tsx`.
 */
let root: Root;
/** How wide the formula in the text is drawn, how high a line is, and how wide a letter in a text of 1px. */
let formula = 0, line = 16, letter = .5;
beforeEach(() => {
  formula = 0; line = 16; letter = .5;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  // Nothing is laid out here. A letter is half as wide as the text is large, and nothing breaks the line of a copy.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    if (this.style.width !== "max-content") return 0;
    const px = Number.parseFloat(this.closest<HTMLElement>(".overlay-text-shape")!.style.fontSize) * 4 / 3;
    return Math.max(0, ...Array.from(this.children, row => {
      const formulas = Array.from(row.querySelectorAll(".inline-math-glue"), node => node.textContent ?? "");
      return ((row.textContent ?? "").length - formulas.join("").length) * px * letter + formulas.length * formula;
    }));
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 0, this.matches(".overlay-text-shape-content") ? line * this.children.length : 0);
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

const pass = (ms = 1000) => act(() => { vi.advanceTimersByTime(ms); });
const ignore = () => {};
const box = (text: string, w: number, { after = [], ...more }: Partial<OverlayTextShape> & { after?: InlineNode[] } = {}): OverlayTextShape => ({
  id: "box", type: "text", x: 100, y: 100, ...more,
  props: { w, h: 16, color: "#111111", size: "m", blocks: [{ type: "paragraph", id: "line", children: [...(text ? [{ type: "text" as const, text }] : []), ...after] }] },
});

/** A note with this box, and with its history as `EditorShell` keeps it. `opened`: the box is written in. */
function open(first: OverlayTextShape, { opened = false, board = false } = {}) {
  const history = new DocumentHistoryController<SigmaDocument, null>(20), blank = createBlankDocument(), writes: OverlayTextShape["props"][] = [];
  let doc = withInkShapes(board ? { ...blank, pageLayout: { ...blank.pageLayout!, preset: "whiteboard" } } : blank, [first]);
  let sizes: ReturnType<typeof useBoxSizes> | undefined, takes = opened;
  const now = () => inkShapes(doc)[0] as OverlayTextShape;
  const commit = (change: (doc: SigmaDocument) => SigmaDocument, options?: { coalesce?: boolean; historyGroup?: string }) => {
    const next = change(doc);
    if (next === doc) return false;
    if (!options?.coalesce) history.record({ document: doc, selection: null }, options?.historyGroup ? { coalescingKey: options.historyGroup } : undefined);
    doc = next;
    writes.push(now().props);
    draw();
    return true;
  };
  function Note({ doc }: { doc: SigmaDocument }) {
    const [canvas, setCanvas] = useState<HTMLElement | null>(null);
    const { changeText, fitHeight } = useBoxSizes(canvas, commit);
    const boxes = inkShapes(doc).filter(isOverlayRichTextShape), written = takes ? boxes.find(isWritten) : undefined;
    return <div ref={at => { setCanvas(at); sizes = { changeText, fitHeight }; }}>
      {boxes.map(shape => <div key={shape.id} data-overlay-shape-id={shape.id}><OverlayTextShapeStaticView shape={shape}/></div>)}
      {canvas && written && <NotebookShapeEditor shape={written} paper={linesEndAt(doc)} canvas={canvas} scale={1} commit={commit} close={ignore} chart={ignore}/>}
    </div>;
  }
  const draw = () => root.render(<Note doc={doc}/>);
  const show = () => { act(draw); pass(); };
  act(draw);
  pass();
  writes.length = 0;
  const editor = () => document.querySelector<HTMLElement & { editor: Editor }>(".notebook-shape-editor .ProseMirror")!.editor;
  return {
    writes, history, editor,
    box: now,
    state: () => ({ text: now().props.blocks.map(block => "children" in block ? inlineNodesToPlainText(block.children) : "").join("\n"), w: now().props.w }),
    change: (by: (doc: SigmaDocument) => SigmaDocument) => { act(() => { sizes!.changeText([now()], by); }); },
    format(command: TextShapeCommand, value?: string) { this.change(d => withInkShapes(d, actOnFigures(inkShapes(d), new Set(["box"]), { type: "text", command, value }).shapes)); },
    fitHeight: () => act(() => sizes!.fitHeight([now()])),
    commit: (change: (doc: SigmaDocument) => SigmaDocument) => act(() => { commit(change); }),
    type: (text: string) => act(() => { editor().chain().focus("end").insertContent(text).run(); }),
    write: (by: (editor: Editor) => void) => act(() => by(editor())),
    leave: () => { takes = false; show(); },
    /** `late`: the paper still draws what was there before as long as the box is looked at. */
    undo({ late = false } = {}) {
      doc = history.undo({ document: doc, selection: null })?.document ?? doc;
      if (late) pass();
      show();
    },
    width: () => document.querySelector<HTMLElement>(opened ? ".notebook-shape-editor" : ".overlay-text-shape")!.style.width,
  };
}

const metrics = getPageMetrics(), margin = metrics.margins.leftPx + metrics.content.widthPx;
/** Where the first letter of the box lies on the paper. */
const corner = ({ x, y, rotation = 0, props: { w, h } }: OverlayTextShape) =>
  [x + w / 2 - Math.cos(rotation) * w / 2 + Math.sin(rotation) * h / 2, y + h / 2 - Math.sin(rotation) * w / 2 - Math.cos(rotation) * h / 2];

describe("a box which is changed as a whole", () => {
  it("is as wide as its letters when they are made larger and smaller, each time in the same step of undo", () => {
    const note = open(box("abcdefgh", 66));
    note.format("fontSize", "18"); pass();
    expect(note.state().w).toBe(98);
    note.format("fontSize", "9"); pass();
    expect(note.state().w).toBe(50);
    note.undo();
    expect([note.state().w, note.box().props.fontSize]).toEqual([98, 18]);
    note.undo();
    expect([note.state().w, note.box().props.fontSize]).toEqual([66, undefined]);
    expect(note.history.undoDepth).toBe(0);
  });
  it("keeps up with one press right after the other", () => {
    const note = open(box("abcdefgh", 66));
    note.format("fontSize", "18"); note.format("fontSize", "24"); pass();
    expect(note.state().w).toBe(130);
    note.undo();
    expect([note.state().w, note.box().props.fontSize]).toEqual([98, 18]);
  });
  it("keeps a width of its own, also one which is a little wider than its text", () => {
    for (const w of [DEFAULT_TEXT_SHAPE_WIDTH, 76]) {
      const note = open(box("abcdefgh", w));
      note.format("fontSize", "9"); pass(); note.format("fontSize", "24"); pass();
      expect(note.state().w).toBe(w);
    }
  });
  it("keeps the width when only its color or its side changes", () => {
    // A pixel off, as another browser measures it.
    const note = open(box("abcdefgh", 67));
    note.format("color", "#ff0000"); pass(); note.format("textAlign", "center"); pass();
    expect(note.history.undoDepth).toBe(2);
    expect(note.writes.every(({ w }) => w === 67)).toBe(true);
  });
  it("breaks its lines at the margin, and comes back from there", () => {
    const x = margin - 90, note = open(box("abcdefgh", 66, { x }));
    note.format("fontSize", "24"); pass();
    expect(note.state().w).toBeCloseTo(90);
    note.format("fontSize", "9"); pass();
    expect(note.state().w).toBe(50);
  });
  it("goes on where there is no margin, as on a board", () => {
    const note = open(box("abcdefgh", 66, { x: margin - 90 }), { board: true });
    note.format("fontSize", "24"); pass();
    expect(note.state().w).toBe(130);
  });
  it("keeps the first letter in its place in a turned box, which has no margin either", () => {
    const first = box("abcdefgh", 66, { x: margin - 90, rotation: .5 }), note = open(first);
    note.format("fontSize", "24"); pass();
    expect(note.state().w).toBe(130);
    corner(note.box()).forEach((at, i) => expect(at).toBeCloseTo(corner(first)[i]));
  });
  it("goes with words which are replaced by longer and by shorter ones", () => {
    const note = open(box("abcdefgh", 66));
    note.change(d => replaceInNote(d, "cd", "123456")); pass();
    expect(note.state()).toEqual({ text: "ab123456efgh", w: 98 });
    note.change(d => replaceInNote(d, "123456", "")); pass();
    expect(note.state()).toEqual({ text: "abefgh", w: 50 });
    note.undo(); note.undo();
    expect(note.state()).toEqual({ text: "abcdefgh", w: 66 });
  });
  it("is left alone when the change is undone, or the text is changed by somebody else, before the paper has drawn it", () => {
    const note = open(box("abcdefgh", 66));
    note.format("fontSize", "18"); note.undo();
    expect(note.state().w).toBe(66);
    note.format("fontSize", "18"); note.commit(d => replaceInNote(d, "abcdefgh", "abcdefghij")); pass();
    expect(note.state()).toEqual({ text: "abcdefghij", w: 66 });
  });
  it("comes back with the height of its words when the replacement is undone and the paper draws that late", () => {
    const note = open(box("abcdefgh", 66));
    line = 48;
    note.change(d => replaceInNote(d, "cd", "123456")); note.undo({ late: true });
    expect(note.state()).toEqual({ text: "abcdefgh", w: 66 });
    expect(note.box().props.h).toBe(16);
  });
  it("is as wide as its text in a font which comes later", async () => {
    let come = () => {};
    const fonts = { status: "loading", ready: new Promise<void>(resolve => { come = resolve; }) };
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    const note = open(box("abcdefgh", 66));
    note.format("fontFamily", "Noto Serif JP"); pass();
    expect(note.state().w).toBe(66);
    letter = .75; fonts.status = "loaded";
    await act(async () => { come(); await fonts.ready; });
    pass();
    expect(note.state().w).toBe(98);
    note.undo();
    expect(note.state().w).toBe(66);
  });
  it("is as high as its lines are, in the step before: the frame around it goes by that", () => {
    const note = open(box("abcdefgh", 66));
    note.commit(d => withInkShapes(d, [{ ...note.box(), props: { ...note.box().props, w: 40 } }]));
    line = 32; note.fitHeight(); pass();
    expect(note.box().props).toMatchObject({ w: 40, h: 32 });
    expect(note.history.undoDepth).toBe(1);
  });
});

describe("a box which is opened again", () => {
  it("is as wide as what is written in it, and one undo takes back the letters and the width", () => {
    const note = open(box("abcd", 34), { opened: true });
    note.type("ef");
    // There is no moment at which the note has one without the other.
    expect(note.writes.map(({ w }) => w)).toEqual([50]);
    expect(note.state()).toEqual({ text: "abcdef", w: 50 });
    pass();
    note.write(editor => editor.commands.deleteRange({ from: 2, to: 7 }));
    expect(note.state()).toEqual({ text: "a", w: 32 });
    note.leave();
    note.undo();
    expect(note.state()).toEqual({ text: "abcd", w: 34 });
    expect(note.history.undoDepth).toBe(0);
  });
  it("is not written when it is only opened, nor made wider when it has a width of its own", () => {
    const tight = open(box("abcdef", 51), { opened: true });
    expect(tight.writes).toEqual([]);
    const wide = open(box("abcdef", DEFAULT_TEXT_SHAPE_WIDTH), { opened: true });
    wide.type("ghijklmnopqrstuvwxyz"); pass();
    expect(wide.state().w).toBe(DEFAULT_TEXT_SHAPE_WIDTH);
  });
  it("stops at the margin", () => {
    const note = open(box("abcd", 34, { x: margin - 90 }), { opened: true });
    note.type("efghijklmnopqrstuvwxyz");
    expect(note.state().w).toBeCloseTo(90);
  });
});

describe("a formula which is being written in a box", () => {
  const begun = { type: "mathInline", id: "formula", tex: "", display: "inline" } as const;
  /** It is drawn in the text, and the note does not know it yet. */
  const draw = (width: number, height = 16) => { formula = width; line = height; document.querySelector(".notebook-shape-editor .inline-math-node > *")!.classList.toggle("drawn"); };
  const write = async (width: number, height?: number) => { await act(async () => { draw(width, height); await Promise.resolve(); }); pass(); };
  const end = (note: ReturnType<typeof open>, tex: string) => note.write(editor => editor.commands.command(({ tr }) => {
    tr.doc.descendants((node, at) => { if (node.type.name === "mathInline") tr.setNodeAttribute(at, "tex", tex); });
    return true;
  }));

  it("has room at once, and comes into the note with the width and the height which the box has by then", async () => {
    const note = open(box("", 32, { after: [begun] }), { opened: true });
    const close = registerInlineMathDraftCommit(note.editor(), ignore);
    await write(40); await write(80, 30);
    expect(note.width()).toBe("82px");
    expect(note.writes).toEqual([]);
    end(note, "\\frac{a}{b}"); close();
    expect(note.box().props).toMatchObject({ w: 82, h: 30 });
    expect(note.history.undoDepth).toBe(1);
    pass(); formula = 0; line = 16;
    note.leave(); note.undo();
    expect(note.box().props).toMatchObject({ w: 32, h: 16 });
  });
  it("has room also when more of it is written before the box is drawn again", async () => {
    const note = open(box("", 32, { after: [begun] }), { opened: true });
    registerInlineMathDraftCommit(note.editor(), ignore);
    await act(async () => { draw(40); await Promise.resolve(); vi.advanceTimersByTime(20); draw(60); });
    pass();
    expect(note.width()).toBe("62px");
    await write(80);
    expect(note.width()).toBe("82px");
  });
  it("leaves the box as it was when nothing comes of it", async () => {
    const note = open(box("abcdef", 51, { after: [begun] }), { opened: true });
    const close = registerInlineMathDraftCommit(note.editor(), ignore);
    await write(40);
    expect(note.width()).toBe("90px");
    close(); await write(0);
    expect(note.width()).toBe("51px");
    expect(note.writes).toEqual([]);
  });
});
