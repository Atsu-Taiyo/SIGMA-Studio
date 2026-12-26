import { useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Toast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n/react";
import { cssColor, sheetLayers, sheetLook } from "@/lib/color-sheet";
import { changeSheet, useNoteSheet, useSheetPreferences, type SheetRect } from "./sheet-preferences";
import styles from "./ColorSheet.module.css";

/** What a hand does with the sheet which is out, as long as it does it. What stays of it is in `sheet-preferences.ts`. */
export interface SheetView {
  /** The part sheet goes with the hand. */
  pull(to: SheetRect): void;
  /** It is lifted, to look under it, until it is laid down again. */
  lift(up: boolean): void;
  /** It has the color which is being made, or its own again. */
  tint(ink?: string): void;
}

const place = ({ x, y, width, height }: SheetRect) =>
  ({ "--sheet-x": x + "px", "--sheet-y": y + "px", "--sheet-width": width + "px", "--sheet-height": height + "px" });

/**
 * A colored sheet over the page, like the red sheet on a notebook: ink of its color is gone, the rest reads. Nothing of
 * it is in the note.
 *
 * The whole sheet covers the screen, and the page moves below it. A part of it lies on the paper itself, so that whatever
 * moves or zooms the paper has the sheet with it in the same picture: nothing here follows the page. A hand moves the part
 * and pulls its sides (`useSheetTouch`).
 *
 * The layers blend with all that is under them, the stroke being written included. They take no touches: the pencil writes
 * through them.
 */
export function ColorSheet({ ref, note, canvas, board, scale, children }: {
  ref: Ref<SheetView>;
  /** The note it is out on (its `docId`). */
  note: string; canvas: HTMLElement; board: boolean;
  /** How large the paper is on the screen. */
  scale: number;
  /** What lies on the whole sheet: light, as below it nothing is brighter than the sheet. */
  children?: ReactNode;
}) {
  const t = useT("editor");
  const { mode, ink, density, told } = useSheetPreferences(), { rect } = useNoteSheet(note);
  const [lifted, lift] = useState(false);
  const [making, tint] = useState<string>();
  // The first time only, one sentence on what the sheet does.
  const [hint, setHint] = useState(!told);
  const part = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({
    // Drawn without React: the tools are not asked anew in every frame of a pull.
    pull: to => { for (const [name, value] of Object.entries(place(to))) part.current?.style.setProperty(name, value); },
    lift, tint,
  }), []);
  useEffect(() => { if (!told) changeSheet({ told: true }); }, [told]);
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(false), 6000);
    return () => clearTimeout(timer);
  }, [hint]);

  const colors = useMemo(() => sheetLayers(sheetLook({ ink: making ?? ink, density })), [making, ink, density]);
  /** Each layer has to blend with the page itself: a box around them would blend them with one another only. */
  const layers = !lifted && colors.map((layer, i) => <i key={i} className={mode === "full" ? styles.whole : undefined} data-color-sheet={mode} aria-hidden="true"
    style={{ mixBlendMode: layer.mode, background: cssColor(layer.color) }}/>);
  const host = canvas.closest(".tablet-editor") ?? document.body;
  return <>
    {mode === "full" ? createPortal(<>{layers}<div className={styles.whole}>{children}</div></>, host) : rect && createPortal(
      <div ref={part} className={styles.part} data-part-sheet={lifted ? "lifted" : ""} data-board={board || undefined} aria-hidden="true"
        style={{ ...place(rect), "--sheet-scale": scale } as CSSProperties}>
        {/* The layers blend with what lies on the same surface. The gray between two pages and the paper of a board are behind it: there they would find nothing. */}
        {!lifted && <i className={styles.ground}/>}
        {layers}
        <svg className={styles.edge}><rect/></svg>
        <svg className={styles.corners}><rect/></svg>
        <div className={styles.touch} data-sheet-touch=""/>
      </div>, canvas)}
    {hint && createPortal(<Toast kind="info" onClose={() => setHint(false)}>{t("notebook.sheetHint")}</Toast>, host)}
  </>;
}
