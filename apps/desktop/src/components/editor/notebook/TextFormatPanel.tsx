import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TextAlign } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { TEXT_ALIGN_OPTIONS } from "../editor-shell/constants";
import type { GraphSettingsPanelRect } from "../graph-settings-panel-placement";
import { GraphSettingsPanelFrame } from "../GraphSettingsPanel";
import { topRoom } from "./bottom-room";
import { EDGE_PX, makeRoom, MIN_WIDTH, WIDTH } from "./FormatPanel";
import styles from "./FormatPanel.module.css";
import { useRecentColors } from "./recent-colors";
import { TextFormatRows, type TextPage } from "./TextFormatRows";
import { textFormatFor, type SendFormat, type TextFormat } from "./text-format";
import type { ScreenPoint } from "./views";

const BLOCK = ":is(p, h1, h2, h3, h4, h5, h6, li, td, th, pre)", BOX = ".notebook-shape-editor, [data-overlay-shape-id]";
const blockAt = (node?: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest(BLOCK);
const editorOf = (element: Element | null) => element?.closest<HTMLElement & { editor?: Editor }>(".ProseMirror")?.editor;

/** The text being written on the paper, on the screen: the box, the row of the cell, or in the body the lines which are selected. */
function writtenText(canvas: HTMLElement): DOMRect | undefined {
  const active = document.activeElement, selection = window.getSelection();
  if (!active || !canvas.contains(active) || !active.closest("[contenteditable=true]")) return;
  const box = active.closest(BOX)?.getBoundingClientRect(), cell = active.closest("td")?.getBoundingClientRect();
  if (box) return cell ? new DOMRect(box.left, cell.top, box.width, cell.height) : box;
  const range = selection?.rangeCount && active.contains(selection.anchorNode) ? selection.getRangeAt(0) : undefined;
  const block = blockAt(range?.startContainer)?.getBoundingClientRect(), lines = range?.getBoundingClientRect();
  if (!block || !lines) return block;
  // An empty line has no place of its own. A line is kept free as wide as its paragraph.
  return lines.height ? new DOMRect(Math.min(block.left, lines.left), lines.top, Math.max(block.width, lines.width), lines.height) : block;
}

/** The tools of a table or a text which is open to be written. They stay in reach beside the panel. */
const toolsRect = () => document.querySelector(".overlay-table-floating-toolbar")?.getBoundingClientRect() ?? null;

/** The side to which the lines at the caret of a box or a cell go. The toolbar knows it only for the body. */
function alignInBox(): TextAlign | undefined {
  const active = document.activeElement;
  if (!active?.closest("[contenteditable=true]") || !active.closest(BOX)) return;
  const block = blockAt(window.getSelection()?.anchorNode), align = block && getComputedStyle(block).textAlign;
  return TEXT_ALIGN_OPTIONS.find(({ value }) => value === align)?.value ?? "left";
}

/**
 * All settings of the text being written. The caret and what is selected stay, so that each change is seen at once.
 * The panel lies beside the text; it goes elsewhere only when the text would come under it.
 */
export function TextFormatPanel({ canvas, toolbar, send, cell, page, open, close, ribbon, paragraph }: {
  canvas: HTMLElement; toolbar: TextFormat; page: TextPage; open(page: TextPage): void; close(): void; ribbon?: () => void;
  /** Opens the menu of the part of the body at a point, at a place on the screen (`use-body-menu.tsx`). */
  paragraph?(at: ScreenPoint, place: ScreenPoint): void;
  /** Where the changes of a text go which has an editor of its own (`NotebookShapeEditor`): the toolbar does not reach that. */
  send?: SendFormat;
  /** As in the toolbar, a cell of a table has neither lists nor a height of its lines. */
  cell?: boolean;
}) {
  const t = useT("editor");
  const [recent, colorUsed] = useRecentColors();
  const content = useRef<HTMLDivElement>(null);
  const held = useRef<GraphSettingsPanelRect | undefined>(undefined), seen = useRef(0);
  const place = useCallback(() => {
    const height = window.visualViewport?.height ?? window.innerHeight, text = writtenText(canvas);
    const panel = content.current?.closest("[data-graph-settings-panel]")?.getBoundingClientRect();
    const covers = text && panel && text.left < panel.right && text.right > panel.left && text.top < panel.bottom && text.bottom > panel.top;
    if (text && (!held.current || covers || height !== seen.current)) { held.current = text; seen.current = height; }
    // With nothing written it lies at the right edge.
    return held.current ?? { left: window.innerWidth - WIDTH - EDGE_PX * 2, top: topRoom(), width: 0, height: 0 };
  }, [canvas]);
  useEffect(() => { const text = writtenText(canvas); if (text) makeRoom(canvas, text); }, [canvas]);
  // Looked at again when the caret goes elsewhere, and after each change of the text.
  const [now, setNow] = useState<{ at?: string; align?: TextAlign }>({});
  useEffect(() => {
    const look = () => {
      const text = writtenText(canvas), at = text && [text.left, text.top, text.width, text.height].map(Math.round).join(), align = alignInBox();
      // A field of the panel is being written in: the text is as it was.
      if (at) setNow(before => before.at === at && before.align === align ? before : { at, align });
    };
    look();
    document.addEventListener("selectionchange", look);
    return () => document.removeEventListener("selectionchange", look);
  });

  // The search of the fonts takes the focus from the text. A button, or Escape, gives it back before it acts: all goes on as without a search.
  useEffect(() => {
    let text = editorOf(document.activeElement);
    const moved = (e: FocusEvent) => { text = editorOf(e.target as Element) ?? text; };
    const back = (e: Event) => {
      const button = e.target instanceof Element && e.target.closest("button");
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : !button || button.closest("[data-search-field]")) return;
      if (document.activeElement?.closest("[data-graph-settings-panel]") && text && !text.isDestroyed) text.view.focus();
    };
    document.addEventListener("focusin", moved);
    for (const type of ["click", "keydown"]) window.addEventListener(type, back, true);
    return () => {
      document.removeEventListener("focusin", moved);
      for (const type of ["click", "keydown"]) window.removeEventListener(type, back, true);
    };
  }, []);

  /** Only the body has parts: a box and a cell are told by the side their lines go to. */
  const actOnParagraph = paragraph && now.at && !now.align ? () => {
    const text = writtenText(canvas);
    if (text) { close(); paragraph({ x: text.left + 1, y: text.top + 1 }, { x: text.left, y: text.bottom }); }
  } : undefined;

  const known = send ? textFormatFor(toolbar, send, { canBlockStructure: !cell }) : toolbar;
  const text = { ...known.text, ...(now.align && { textAlign: now.align }) };
  const format: TextFormat = { ...known, setLineHeight: cell ? undefined : known.setLineHeight, text: { ...text,
    setTextColor: color => { colorUsed(color); text.setTextColor(color); },
    setTextBackgroundColor: color => { if (color) colorUsed(color); text.setTextBackgroundColor(color); } } };
  return <GraphSettingsPanelFrame shapeId="notebook-text" title={t("notebook.format")} ariaLabel={t("notebook.format")} width={WIDTH} minWidth={MIN_WIDTH}
    fitVisibleViewport keepFocus anchorRect={place} avoidRect={toolsRect} placementKey={now.at} viewportTop={topRoom()} onClose={close}>
    <div ref={content} className={styles.format} data-notebook-control="">
      <TextFormatRows format={format} page={page} open={open} recent={recent} ribbon={ribbon} paragraph={actOnParagraph}/>
    </div>
  </GraphSettingsPanelFrame>;
}
