import { useCallback, useEffect, useRef } from "react";
import { useT } from "@/lib/i18n/react";
import type { GraphSettingsPanelRect } from "../graph-settings-panel-placement";
import { GraphSettingsPanelFrame } from "../GraphSettingsPanel";
import { topRoom } from "./bottom-room";
import { EDGE_PX, makeRoom, MIN_WIDTH, WIDTH } from "./FormatPanel";
import styles from "./FormatPanel.module.css";
import { TextFormatRows, type TextPage } from "./TextFormatRows";
import type { SendFormat, TextFormat } from "./text-format";
import type { ScreenPoint } from "./views";
import { useWrittenFormat, useWrittenPlace, writtenText } from "./written-text";

/** The tools of a table or a text which is open to be written. They stay in reach beside the panel. */
const toolsRect = () => document.querySelector(".overlay-table-floating-toolbar")?.getBoundingClientRect() ?? null;

/**
 * All settings of the text being written. The caret and what is selected stay, so that each change is seen at once.
 * The panel lies beside the text; it goes elsewhere only when the text would come under it.
 */
export function TextFormatPanel({ canvas, toolbar, send, cell, page, open, close, paragraph }: {
  canvas: HTMLElement; toolbar: TextFormat; page: TextPage; open(page: TextPage): void; close(): void;
  /** Opens the menu of the part of the body at a point, at a place on the screen (`use-body-menu.tsx`). */
  paragraph?(at: ScreenPoint, place: ScreenPoint): void;
  /** Both as `useWrittenFormat` takes them. */
  send?: SendFormat; cell?: boolean;
}) {
  const t = useT("editor");
  const { format, recent, body } = useWrittenFormat({ canvas, toolbar, send, cell }), at = useWrittenPlace(canvas);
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
  /** Only the body has parts. */
  const actOnParagraph = paragraph && body ? () => {
    const text = writtenText(canvas);
    if (text) { close(); paragraph({ x: text.left + 1, y: text.top + 1 }, { x: text.left, y: text.bottom }); }
  } : undefined;

  return <GraphSettingsPanelFrame shapeId="notebook-text" title={t("notebook.format")} ariaLabel={t("notebook.format")} width={WIDTH} minWidth={MIN_WIDTH}
    fitVisibleViewport keepFocus anchorRect={place} avoidRect={toolsRect} placementKey={at} viewportTop={topRoom()} onClose={close}>
    <div ref={content} className={styles.format} data-notebook-control="">
      <TextFormatRows format={format} page={page} open={open} recent={recent} paragraph={actOnParagraph}/>
    </div>
  </GraphSettingsPanelFrame>;
}
