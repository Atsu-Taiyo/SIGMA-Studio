import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { sanitizePagedClone } from "@/components/print/paged-render/page-windows";
import { readContinuations, readDrawnBands, type BlockBand } from "../page-canvas/layout-snapshot";
import { measuredText, shellText, type ShellText } from "../page-canvas/measured-text";
import { flowUnitPieces } from "../page-canvas/visible-block-pieces";
import { visibleBlockClientRect } from "../page-canvas/visible-block-rect";
import { HeadingNumberingProvider } from "../text-flow/HeadingNumberingContext";
import { TextFlowStaticBlock, type TextFlowStaticBlockNode } from "../text-flow/TextFlowStaticBlock";
import { canvasSpace } from "./ink-geometry";

/**
 * The text of the pages for their small pictures, taken from the paper. Every picture of a page is made with these parts,
 * so that what the paper shows of the text (the number of a problem, its frame, a line which goes on) is on all of them.
 */
export interface PagePart {
  /** On the paper. Far from the view a long material has only the measure of its text there: then this is the block itself. */
  source: HTMLElement | TextFlowStaticBlockNode;
  /** Changes with what is in it. A picture which stays open is made anew then. */
  version?: string;
  /** Where it starts, from the start of the page, and how wide it is. */
  x: number; y: number; w: number;
  /** Only this much of it is on the page, from so far below its start. */
  cut?: { from: number; height: number; ends: boolean };
  /** The typeface around it, which a problem can have of its own. */
  font?: string;
  text?: ShellText;
}

/** What is drawn as one: a block with all that is in it, and an area of a problem with its number, its frame and its typeface. */
const PART = "[data-sigma-doc-id], [data-problem-area]";
/** The part which holds this. */
export function partAround(node: Node) {
  let part = (node instanceof Element ? node : node.parentElement)?.closest(PART);
  for (let outer = part; outer; outer = outer.parentElement?.closest(PART)) part = outer;
  return part;
}

/** The places at which a part is seen. What of it went on to another page or column has left its box. */
function seenRects(part: HTMLElement): DOMRect[] {
  if (part.hasAttribute("data-flow-unit-id")) return flowUnitPieces([part]).map(piece => piece.rect);
  return [part, ...part.querySelectorAll<HTMLElement>("[data-flow-dy]")].map(el => visibleBlockClientRect(el) ?? el.getBoundingClientRect());
}

/** What the paper shows of the text on each of its first pages. */
export function partsOnPages(canvas: HTMLElement, count: number): PagePart[][] {
  const space = canvasSpace(canvas), { stride } = space, pages = Array.from({ length: count }, (): PagePart[] => []);
  for (const source of canvas.querySelectorAll<HTMLElement>(`.page-flow :is(${PART})`)) {
    if (source.parentElement?.closest(PART)) continue;
    const { x, y, w } = space.box(source.getBoundingClientRect()), on = new Set<number>();
    for (const rect of seenRects(source)) {
      const { y: top, h } = space.box(rect);
      for (let i = Math.max(0, Math.floor(top / stride)); i < count && i * stride < top + h; i++) on.add(i);
    }
    for (const i of on) pages[i].push({ source, x, y: y - i * stride, w });
  }
  const place = (source: PagePart["source"], bands: readonly BlockBand[], from: Element, more?: Partial<PagePart>) => {
    const font = bands.length ? getComputedStyle(from).fontFamily : undefined;
    for (const [i, { x, y, width, height, sourceOffsetY }] of bands.entries()) {
      // The first line of a page can be measured a hair above its edge.
      const page = Math.floor((y + .5) / stride);
      pages[page]?.push({ source, x, y: y - page * stride, w: width, cut: { from: sourceOffsetY, height, ends: i === bands.length - 1 }, font, ...more });
    }
  };
  // The lines which go on from another page or column.
  for (const source of canvas.querySelectorAll<HTMLElement>(".page-flow [data-box-fragment-source-id]")) {
    place(source, readContinuations(canvas, source.dataset.boxFragmentSourceId!), source.parentElement!);
  }
  for (const shell of canvas.querySelectorAll<HTMLElement>(".page-flow [data-measured-text]")) {
    const text = shellText.get(shell), { y } = space.box(shell.getBoundingClientRect());
    const measured = new Map(measuredText.get(shell)?.entries.map(({ block }) => [block.id, block]));
    for (const block of text?.blocks ?? []) {
      const rect = measured.get(block.id);
      if (rect) place(block, readDrawnBands(canvas, block.id, { x: rect.left ?? 0, y: y + rect.top, width: rect.width ?? 0, height: rect.height ?? 0 }), shell, { text });
    }
  }
  return pages;
}

/** The paper is searched by these, also for what lies on a page it has not mounted. A picture must not be found in its place. */
const NAMES = ["id", "data-sigma-doc-id", "data-id", "data-flow-unit-id", "data-page-section-id", "data-problem-id", "data-inline-math-field-id", "data-overlay-shape-id"];
const NAMED = NAMES.map(name => `[${name}]`).join();
export function unname(root: Element) {
  for (const el of [root, ...root.querySelectorAll(NAMED)]) {
    // What a drawing looks up by its id (an arrowhead) stays.
    if (!(el instanceof SVGElement)) for (const name of NAMES) el.removeAttribute(name);
  }
}

/** What is on the paper for its editing alone. A picture does without: an old iPad draws a list full of them. */
const EDITING = ".problem-action-button, .sigma-doc-block-action-button, .problem-area-side-note, .layout-section-side-note, .problem-area-resize-handle, .text-flow-side-selection-gutter";
function copyOf(source: HTMLElement): HTMLElement {
  const copy = source.cloneNode(true) as HTMLElement;
  for (const el of copy.querySelectorAll(EDITING)) el.remove();
  sanitizePagedClone(copy);
  if (copy.hasAttribute("contenteditable")) copy.setAttribute("contenteditable", "false");
  unname(copy);
  return copy;
}

/** The rules of the paper for its text are bound to these: how high a line is, where it breaks, how far a list stands in. */
const TEXT = "ProseMirror text-flow-editor";

/** Larger than any margin of the text. */
const FAR = 999;

/** A block or an area as it is on the paper: a copy in which nothing can be edited, at the place it was measured at. */
function Whole({ part: { source, version, x, y, w } }: { part: PagePart }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const paper = source as HTMLElement, copy = copyOf(paper);
    Object.assign(copy.style, { position: "relative", left: "auto", top: "auto", width: w + "px", margin: `-${FAR}px 0 0`, transform: "none" });
    // The text around the block has no box of its own here: the place counts from the page.
    holder.current!.className = paper.parentElement?.matches(".text-flow-editor") ? TEXT : "";
    holder.current!.replaceChildren(copy);
  }, [source, version, w]);
  // The margin of the first line can reach out of a part, whose place does not count it. Two larger ones, which cancel each other, take it in here.
  return <div style={{ position: "absolute", left: x, top: y }}><div style={{ marginTop: FAR }}><div ref={holder} style={{ display: "contents" }}/></div></div>;
}

/** Some lines of a block, seen through a window as those which go on to another page are on the paper (`EditorBoxBlockFragmentPreview`). */
function Lines({ part: { source, version, x, y, w, cut, font, text } }: { part: PagePart }) {
  const holder = useRef<HTMLDivElement>(null), numbers = useMemo(() => new Map(Object.entries(text?.headingNumbers ?? {})), [text]);
  useLayoutEffect(() => {
    if (!(source instanceof HTMLElement)) return;
    const copy = copyOf(source);
    // The window says what is seen of it, and where.
    copy.classList.remove("text-flow-box-fragment-source");
    for (const name of ["position", "left", "top"]) copy.style.removeProperty(name);
    holder.current!.replaceChildren(copy);
  }, [source, version]);
  return <div className="editor-box-fragment-viewport" data-fragment-end={cut!.ends ? "" : undefined} style={{ left: x, top: y, width: w, height: cut!.height }}>
    <div className="editor-box-fragment-editor" style={{ position: "relative", top: -cut!.from, fontFamily: font }}>
      <div className="text-flow-shell"><div className="text-flow-fragment-content"><div ref={holder} className={TEXT}>
        {!(source instanceof HTMLElement) && <HeadingNumberingProvider numbers={numbers}>
          <TextFlowStaticBlock block={source} mathFractionSizing={text?.mathFractionSizing} editorTrailingBreak omitBlockIds/>
        </HeadingNumberingProvider>}
      </div></div></div>
    </div>
  </div>;
}

/** The text of one page as the paper shows it. */
export const PageText = memo(function PageText({ parts }: { parts: readonly PagePart[] }) {
  return <div className="notebook-page-text">{parts.map((part, i) => part.cut ? <Lines key={i} part={part}/> : <Whole key={i} part={part}/>)}</div>;
});
