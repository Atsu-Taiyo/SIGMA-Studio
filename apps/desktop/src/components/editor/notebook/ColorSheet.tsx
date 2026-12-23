import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { GripHorizontal, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { Slider } from "@/components/ui/Slider";
import { Toast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n/react";
import { cssColor, sheetLayers, sheetLook } from "@/lib/color-sheet";
import { ColorPickerDialog } from "../ColorPickerDialog";
import { ToolbarPopover } from "../ToolbarPopover";
import { INK_COLORS } from "./ink-preferences";
import { ColorButton } from "./InkButtons";
import { bottomRoom, topRoom } from "./bottom-room";
import { dragSheet, placeSheet, SHEET_INKS, useSheetPreferences, type SheetBounds, type SheetEdge, type SheetRect } from "./sheet-preferences";
import styles from "./ColorSheet.module.css";

/** Held this long without moving, the grip lifts the sheet until it is let go. */
const PEEK_MS = 280;
const MOVE_PX = 6;
const GRIP_PX = 32;
/** How far the place to touch a corner reaches out of the sheet. */
const CORNER_PX = 14;
const CORNERS: SheetEdge[] = ["nw", "ne", "sw", "se"];

/** Where the part sheet may be: below the bar and the islands and with room for its grip, inside the screen, its corners off the bottom edge. */
function screenBounds(): SheetBounds {
  return { left: 8, top: topRoom() + GRIP_PX + 8, right: innerWidth - 8, bottom: innerHeight - bottomRoom() - CORNER_PX };
}

/**
 * A colored sheet over the page, like the red sheet on a notebook: ink of its color is gone, the rest reads. It lies
 * on the screen, not on the page: it does not move with the page, and nothing of it is in the note.
 *
 * The layers blend with all that is under them, the stroke being written included; the bars and menus lie above
 * them. They take no touches, so the pencil writes and buttons work through the sheet. Only the grip and the
 * corners are touched: drag to move, hold to look under the sheet, tap for its choices.
 */
/** Shown while it is on; taken away, it leaves nothing behind. */
export function ColorSheet({ host }: { host: Element }) {
  const t = useT("editor");
  const [preferences, change] = useSheetPreferences();
  const [rect, setRect] = useState<SheetRect>();
  const [peek, setPeek] = useState(false);
  const [choices, setChoices] = useState(false);
  const [picking, setPicking] = useState(false);
  // The first time only, one sentence on what the sheet does.
  const [hint, setHint] = useState(() => !preferences.told);
  const [draft, setDraft] = useState<string>();
  const grip = useRef<HTMLButtonElement>(null);
  const press = useRef<{ id: number; x: number; y: number; edge: SheetEdge; from: SheetRect; moved: boolean; timer: number; at?: SheetRect } | undefined>(undefined);
  const part = preferences.mode === "part";
  const ink = draft ?? preferences.ink;
  const layers = useMemo(() => sheetLayers(sheetLook({ ink, density: preferences.density })), [ink, preferences.density]);

  // The part sheet stays whole on the screen when the screen turns or the bar changes.
  useLayoutEffect(() => {
    if (!part) return;
    const fit = () => setRect(current => placeSheet(current ?? preferences.rect, screenBounds()));
    fit();
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [part, preferences.rect]);
  useEffect(() => { if (!preferences.told) change({ told: true }); }, [preferences.told, change]);
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(false), 6000);
    return () => clearTimeout(timer);
  }, [hint]);

  const area = part && rect ? rect : undefined;
  const place = area ? { left: area.x, top: area.y, width: area.width, height: area.height } : { inset: 0 };

  function down(edge: SheetEdge, e: ReactPointerEvent<HTMLElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
    const timer = edge === "move" ? window.setTimeout(() => { if (press.current && !press.current.moved) setPeek(true); }, PEEK_MS) : 0;
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, edge, from: rect ?? placeSheet(undefined, screenBounds()), moved: false, timer };
  }
  function move(e: ReactPointerEvent<HTMLElement>) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < MOVE_PX) return;
    if (!p.moved && peek) return;
    p.moved = true;
    clearTimeout(p.timer);
    if (part) setRect(p.at = dragSheet(p.from, p.edge, dx, dy, screenBounds()));
  }
  function up(e: ReactPointerEvent<HTMLElement>, cancelled = false) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = undefined;
    clearTimeout(p.timer);
    // The last move may not have been drawn yet: then `rect` is still the place before it.
    const end = p.at ?? rect;
    if (peek) setPeek(false);
    else if (p.moved && end) change({ rect: end });
    else if (!cancelled && p.edge === "move") setChoices(open => !open);
  }
  const cancel = (e: ReactPointerEvent<HTMLElement>) => up(e, true);
  const custom = SHEET_INKS.includes(preferences.ink as typeof SHEET_INKS[number]) ? undefined : preferences.ink;
  const inks = [...SHEET_INKS, ...(custom ? [custom] : [])];

  return createPortal(<>
    {/* Each layer has to blend with the page itself: a box around them would blend them with one another only. */}
    {!peek && layers.map((layer, i) => <i key={i} className={styles.layer} data-color-sheet={preferences.mode} aria-hidden="true"
      style={{ ...place, mixBlendMode: layer.mode, background: cssColor(layer.color) }}/>)}
    <div className={styles.frame} style={place} data-part={part || undefined} data-peek={peek || undefined} data-notebook-control="">
      <Button ref={grip} tone="ghost" iconOnly className={styles.grip} aria-label={t("notebook.sheetGrip")} title={t("notebook.sheetGrip")}
        aria-expanded={choices} onPointerDown={e => down("move", e)} onPointerMove={move} onPointerUp={e => up(e)} onPointerCancel={cancel} onClick={e => { if (e.detail === 0) setChoices(open => !open); }}>
        <GripHorizontal size={18}/>
      </Button>
      {part && CORNERS.map(corner => <span key={corner} className={styles.corner} data-corner={corner} aria-hidden="true"
        onPointerDown={e => down(corner, e)} onPointerMove={move} onPointerUp={e => up(e)} onPointerCancel={cancel}/>)}
    </div>
    {choices && <ToolbarPopover open anchorRef={grip} onClose={event => {
        if (event?.target instanceof Element && event.target.closest("[data-color-sheet-choices]")) return;
        setChoices(false); setPicking(false); setDraft(undefined);
      }} placement={part ? "bottom" : "top"} align="left" ariaLabel={t("notebook.sheet")} zIndex={250}>
      <div className={"notebook-pop " + styles.choices} data-menu="options" data-notebook-control="" data-color-sheet-choices="">
        {picking ? <ColorPickerDialog color={preferences.ink} opacity={undefined} side="right"
          onDraftChange={({ color }) => setDraft(color)} onCancel={() => { setDraft(undefined); setPicking(false); }}
          onSubmit={color => { change({ ink: color.toLowerCase() }); setDraft(undefined); setPicking(false); }}/> : <>
          <Segmented role="group" aria-label={t("notebook.sheetMode")} fill>
            <button type="button" aria-pressed={!part} onClick={() => change({ mode: "full" })}>{t("notebook.sheetFull")}</button>
            <button type="button" aria-pressed={part} onClick={() => change({ mode: "part" })}>{t("notebook.sheetPart")}</button>
          </Segmented>
          <div className={styles.row}>
            {inks.map(value => <ColorButton key={value} value={value} label={t("notebook.color", { value: Math.max(0, INK_COLORS.pen.indexOf(value)) + 1 })}
              selected={value === preferences.ink} choose={() => change({ ink: value })}/>)}
            <Button tone="ghost" iconOnly aria-label={t("notebook.sheetOtherColor")} title={t("notebook.sheetOtherColor")} onClick={() => setPicking(true)}>
              <Plus size={18}/>
            </Button>
          </div>
          <label className={styles.density}>
            <span>{t("notebook.sheetDensity")}</span>
            <Slider min={0} max={100} step={5} value={Math.round(preferences.density * 100)} aria-label={t("notebook.sheetDensity")}
              onChange={e => change({ density: Number(e.currentTarget.value) / 100 })}/>
          </label>
        </>}
      </div>
    </ToolbarPopover>}
    {hint && <Toast kind="info" className={styles.hint} onClose={() => setHint(false)}>{t("notebook.sheetHint")}</Toast>}
  </>, host);
}
