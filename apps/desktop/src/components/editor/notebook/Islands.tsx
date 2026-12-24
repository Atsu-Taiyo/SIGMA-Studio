import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { bottomRoom } from "./bottom-room";
import { inTheWay, islandRoom } from "./island-room";
import { isLeftHanded } from "./PencilPalette";

/** From the edges of the screen, from the bar and from one island to the next. */
const GAP = 8;
/** Let go this close to its place below the bar, the island returns there. */
const HOME = { x: 72, y: 32 };
const MOVED_PX = 4;
/** An island which gave way comes back when the pencil has been elsewhere for this long, not between two strokes. */
const BACK_MS = 500;

export interface IslandsControl {
  /** Where the pencil draws on the screen. Without a place it has left the paper. */
  draws(at?: { x: number; y: number }): void;
  /** Back to the place below the bar. */
  dock(): void;
}

/**
 * What floats over the paper below the bar of the iPad: undo and redo at the left, with a sign beside them while a
 * finger writes, and the settings of the tool in hand in the middle. The settings can be folded, and dragged anywhere by
 * their grip or by the button which folds them. Where they lie is not kept with the note, and moving them does not draw
 * the page again.
 *
 * While the pencil writes, no island takes a touch, and one which is in the way turns faint until it has gone on.
 */
export function Islands({ control, history, back, settings, spare, open, setOpen }: {
  control: Ref<IslandsControl>; history: ReactNode;
  /** Back to where a reference was followed from, for as long as there is a way back: an island of its own below undo and redo. */
  back?: ReactNode;
  /** The settings of the tool in the room there is, if it has any. */
  settings?(room: number): ReactNode;
  /** How much wider they get with another kind of the same tool. What they begin with then stays in its place. */
  spare?(room: number): number;
  open: boolean; setOpen(open: boolean): void;
}) {
  const t = useT("editor");
  const root = useRef<HTMLDivElement>(null), undo = useRef<HTMLDivElement>(null), island = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(0);
  const { grip, room } = islandRoom(space);
  /** Where it was dragged to. */
  const place = useRef<{ left: number; top: number }>(undefined);
  const drag = useRef<{ id: number; dx: number; dy: number; x: number; y: number }>(undefined), moved = useRef(false);

  const dock = () => {
    place.current = undefined;
    island.current?.removeAttribute("data-moved");
    island.current?.style.removeProperty("left");
    island.current?.style.removeProperty("top");
  };
  const put = (left: number, top: number) => {
    const el = island.current;
    if (!el) return;
    const x = Math.max(GAP, Math.min(innerWidth - el.offsetWidth - GAP, left));
    // Below the bar, and below the islands at the left where it reaches over them.
    const others = Array.from(root.current!.children, other => other.getBoundingClientRect()).filter((other, i) => root.current!.children[i] !== el && x < other.right + GAP - 1);
    const highest = Math.max(root.current!.getBoundingClientRect().top, ...others.map(other => other.bottom)) + GAP;
    const y = Math.max(highest, Math.min(innerHeight - el.offsetHeight - Math.max(12, bottomRoom()), top));
    place.current = { left: x, top: y };
    el.setAttribute("data-moved", "");
    el.style.left = x + "px";
    el.style.top = y + "px";
  };
  const fit = useRef(() => {});
  useLayoutEffect(() => { fit.current = () => { if (place.current) put(place.current.left, place.current.top); }; });

  const shown = !!settings;
  useLayoutEffect(() => {
    const measure = () => {
      setSpace(root.current!.clientWidth - undo.current!.offsetWidth - 3 * GAP);
      fit.current();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root.current!);
    observer.observe(undo.current!);
    if (island.current) observer.observe(island.current);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [shown]);

  /** Let go near its place, it goes there. */
  const land = () => {
    if (drag.current && moved.current && place.current) {
      const { left, top, width } = root.current!.getBoundingClientRect(), own = island.current!.offsetWidth;
      const home = Math.max(undo.current!.getBoundingClientRect().right + GAP, left + (width - own) / 2);
      if (place.current.top < top + GAP + HOME.y && Math.abs(place.current.left - home) < HOME.x) dock();
    }
    drag.current = undefined;
  };
  const handle = {
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      moved.current = false;
      if (!e.isPrimary || e.button !== 0) return;
      const { left, top } = island.current!.getBoundingClientRect();
      drag.current = { id: e.pointerId, dx: e.clientX - left, dy: e.clientY - top, x: e.clientX, y: e.clientY };
      if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove(e: PointerEvent) {
      const from = drag.current;
      if (!from || e.pointerId !== from.id) return;
      if (!moved.current && Math.hypot(e.clientX - from.x, e.clientY - from.y) < MOVED_PX) return;
      moved.current = true;
      put(e.clientX - from.dx, e.clientY - from.dy);
    },
    onPointerUp: land, onPointerCancel: land, onLostPointerCapture: land,
  };
  /** The click which ends a drag is none. */
  const press = (act: () => void) => { if (moved.current) moved.current = false; else act(); };
  const fold = () => {
    const end = island.current!.getBoundingClientRect().right;
    flushSync(() => setOpen(!open));
    // Dragged away, its end stays under the finger.
    if (place.current) put(end - island.current!.offsetWidth, place.current.top);
  };

  /** Only while the pencil is on the paper: where the islands are, and the hand which writes. */
  const writing = useRef<{ islands: { el: Element; box: DOMRect }[]; leftHanded: boolean }>(undefined);
  const waiting = useRef(new Map<Element, number>());
  const comeBack = (el: Element) => {
    if (!el.hasAttribute("data-away") || waiting.current.has(el)) return;
    waiting.current.set(el, window.setTimeout(() => { waiting.current.delete(el); el.removeAttribute("data-away"); }, BACK_MS));
  };
  useImperativeHandle(control, () => ({
    dock,
    draws(at) {
      const el = root.current;
      if (!el) return;
      if (!at) {
        writing.current = undefined;
        el.removeAttribute("data-writing");
        for (const child of el.children) comeBack(child);
        return;
      }
      if (!writing.current) {
        el.setAttribute("data-writing", "");
        writing.current = { islands: Array.from(el.children, child => ({ el: child, box: child.getBoundingClientRect() })), leftHanded: isLeftHanded() };
      }
      for (const { el: child, box } of writing.current.islands) {
        if (!inTheWay(box, at, writing.current.leftHanded)) { comeBack(child); continue; }
        window.clearTimeout(waiting.current.get(child));
        waiting.current.delete(child);
        child.setAttribute("data-away", "");
      }
    },
  }));
  useEffect(() => {
    const timers = waiting.current;
    return () => { for (const timer of timers.values()) window.clearTimeout(timer); };
  }, []);

  const foldLabel = t(open ? "notebook.foldSettings" : "notebook.unfoldSettings");
  return <div ref={root} className="notebook-islands">
    <div ref={undo} className="notebook-island" data-island="history" role="group" aria-label={t("notebook.history")}>{history}</div>
    {back && <div className="notebook-island" data-island="back">{back}</div>}
    {settings && <div ref={island} className="notebook-island" data-island="tool" data-folded={open ? undefined : ""} role="group" aria-label={t("notebook.palette")}
      style={{ marginRight: open && spare?.(room) || undefined }}>
      {open && grip && <Button iconOnly tone="ghost" className="notebook-grip" aria-label={t("notebook.movePalette")} title={t("notebook.movePalette")}
        {...handle} onClick={() => press(dock)}><GripVertical size={18}/></Button>}
      {open && settings(room)}
      <Button iconOnly tone="ghost" className="notebook-fold" aria-label={foldLabel} title={foldLabel} aria-expanded={open}
        {...handle} onClick={() => press(fold)}>{open ? <ChevronUp size={18}/> : <ChevronDown size={18}/>}</Button>
    </div>}
  </div>;
}
