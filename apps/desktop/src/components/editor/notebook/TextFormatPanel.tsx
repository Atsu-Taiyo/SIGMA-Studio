import { useCallback, useEffect, useRef } from "react";
import { useT } from "@/lib/i18n/react";
import type { GraphSettingsPanelRect } from "../graph-settings-panel-placement";
import { GraphSettingsPanelFrame } from "../GraphSettingsPanel";
import { EDGE_PX, makeRoom, MIN_WIDTH, WIDTH } from "./FormatPanel";
import styles from "./FormatPanel.module.css";
import { useRecentColors } from "./recent-colors";
import { TextFormatRows, type TextPage } from "./TextFormatRows";
import type { TextFormat } from "./text-format";

const BLOCK = ":is(p, h1, h2, h3, h4, h5, h6, li, td, th, pre)";

/** The text being written on the paper, on the screen: the box, the row of the cell, or in the body the lines which are selected. */
function writtenText(canvas: HTMLElement): DOMRect | undefined {
  const active = document.activeElement, selection = window.getSelection();
  if (!active || !canvas.contains(active) || !active.closest("[contenteditable=true]")) return;
  const box = active.closest(".notebook-shape-editor, [data-overlay-shape-id]")?.getBoundingClientRect(), cell = active.closest("td")?.getBoundingClientRect();
  if (box) return cell ? new DOMRect(box.left, cell.top, box.width, cell.height) : box;
  const range = selection?.rangeCount && active.contains(selection.anchorNode) ? selection.getRangeAt(0) : undefined;
  const node = range?.startContainer, block = (node instanceof Element ? node : node?.parentElement)?.closest(BLOCK)?.getBoundingClientRect();
  const lines = range?.getBoundingClientRect();
  if (!block || !lines) return block;
  // An empty line has no place of its own. A line is kept free as wide as its paragraph.
  return lines.height ? new DOMRect(Math.min(block.left, lines.left), lines.top, Math.max(block.width, lines.width), lines.height) : block;
}

/**
 * All settings of the text being written. The caret and what is selected stay, so that each change is seen at once.
 * The panel lies beside the text; it goes elsewhere only when the text would come under it.
 */
export function TextFormatPanel({ canvas, format, page, open, close, ribbon }: {
  canvas: HTMLElement; format: TextFormat; page: TextPage; open(page: TextPage): void; close(): void; ribbon?: () => void;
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
    return held.current ?? { left: window.innerWidth - WIDTH - EDGE_PX * 2, top: canvas.closest(".editor-canvas")?.getBoundingClientRect().top ?? 0, width: 0, height: 0 };
  }, [canvas]);
  useEffect(() => { const text = writtenText(canvas); if (text) makeRoom(canvas, text); }, [canvas]);

  const { text } = format;
  const colors: TextFormat = { ...format, text: { ...text,
    setTextColor: color => { colorUsed(color); text.setTextColor(color); },
    setTextBackgroundColor: color => { if (color) colorUsed(color); text.setTextBackgroundColor(color); } } };
  return <GraphSettingsPanelFrame shapeId="notebook-text" title={t("notebook.format")} ariaLabel={t("notebook.format")} width={WIDTH} minWidth={MIN_WIDTH}
    fitVisibleViewport keepFocus anchorRect={place} viewportTop={canvas.closest(".editor-canvas")?.getBoundingClientRect().top} onClose={close}>
    <div ref={content} className={styles.format} data-notebook-control="">
      <TextFormatRows format={colors} page={page} open={open} recent={recent} ribbon={ribbon}/>
    </div>
  </GraphSettingsPanelFrame>;
}
