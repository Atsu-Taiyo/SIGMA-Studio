import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Redo2, Undo2, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { INK_COLORS, type InkChoices, type InkPreferences } from "./ink-preferences";
import { isDrawingTool, type NotebookTool } from "./tool-state";
import {
  ARC, arcPath, handDirection, itemPoints, nearestItem, outerAngles, outerPoints, paletteItems, placeArc, squeezeStep,
  type ArcLayout, type Bounds, type OuterArc, type PaletteItem, type Point, type SqueezePhase, type SqueezeState,
} from "./pencil-palette";

/** Where the pencil was when the side of it was used, from `UIPencilHoverPose` when it was near the glass. */
export interface PencilPose { x?: number; y?: number; azimuth?: number; at?: number }
export interface PencilPaletteControl { gesture(phase: SqueezePhase | undefined, pose: PencilPose): void }

/** The hand the person writes with, learnt from the pencil while writing. Kept for the next squeeze far from the glass. */
const HAND_KEY = "sigma-notebook-hand";
const OUTER_COUNT = 3;

function screenBounds(): Bounds {
  const bar = document.querySelector(".notebook-tools")?.getBoundingClientRect();
  return { left: 0, top: bar?.bottom ?? 0, right: innerWidth, bottom: innerHeight };
}
/** The azimuth of the cap, from Pointer Events. Before iOS 18.2 only the tilts are known. */
function capAzimuth({ altitudeAngle, azimuthAngle, tiltX, tiltY }: PointerEvent): number | undefined {
  if (azimuthAngle !== undefined && altitudeAngle !== undefined && altitudeAngle < Math.PI / 2 - 0.05) return azimuthAngle;
  if (!tiltX && !tiltY) return undefined;
  return Math.atan2(Math.tan(tiltY * Math.PI / 180), Math.tan(tiltX * Math.PI / 180));
}

/**
 * The arc of tools beside the tip. It reads the tool from `tool-state.ts` through `tool` and `choose`, and the inks
 * through `preferences`, like the bar; it only knows whether it is open and where.
 */
export function PencilPalette({ control, tool, preferences, change, choose, undo, redo, looks }: {
  control: Ref<PencilPaletteControl>;
  tool: NotebookTool; preferences: InkPreferences; change(next: Partial<InkPreferences>): void;
  choose(tool: NotebookTool): void; undo(): void; redo(): void;
  looks: Record<NotebookTool, readonly [string, LucideIcon]>;
}) {
  const t = useT("editor");
  const [squeeze, setSqueeze] = useState<SqueezeState>({ open: false });
  const [place, setPlace] = useState<{ tip: Point; azimuth?: number; at?: number }>();
  const [outer, setOuter] = useState<OuterArc>();
  const [hover, setHover] = useState<Point>();
  const root = useRef<HTMLDivElement>(null);
  /** The last place and slant of the pencil on or above the page. */
  const pen = useRef<{ tip?: Point; azimuth?: number }>({});
  /** The same as `squeeze`, for the listeners. Both change together. */
  const state = useRef(squeeze);

  const close = () => { state.current = { open: false }; setSqueeze(state.current); setOuter(undefined); setHover(undefined); };
  useImperativeHandle(control, () => ({
    gesture(phase, pose) {
      const was = state.current.open, next = squeezeStep(state.current, phase);
      state.current = next;
      setSqueeze(next);
      if (!next.open) { setOuter(undefined); setHover(undefined); return; }
      // Open already: it stays where it is.
      if (was) return;
      const tip = pose.x !== undefined && pose.y !== undefined ? { x: pose.x, y: pose.y }
        : pen.current.tip ?? { x: innerWidth / 2, y: innerHeight / 2 };
      setPlace({ tip, azimuth: pose.azimuth ?? pen.current.azimuth, at: pose.at });
      setOuter(undefined);
    },
  }));

  // The pencil is followed everywhere, without taking anything from the page. Touching the glass outside of the
  // arc closes it, and the stroke which began there goes on.
  useEffect(() => {
    const follow = (e: PointerEvent) => {
      if (e.pointerType !== "pen") return;
      const azimuth = capAzimuth(e);
      pen.current = { tip: { x: e.clientX, y: e.clientY }, azimuth: azimuth ?? pen.current.azimuth };
      if (azimuth !== undefined && e.buttons) try { localStorage.setItem(HAND_KEY, Math.cos(azimuth) < 0 ? "left" : "right"); } catch { /* Not kept. */ }
      if (state.current.open) setHover(e.buttons ? undefined : { x: e.clientX, y: e.clientY });
    };
    const down = (e: PointerEvent) => {
      follow(e);
      if (state.current.open && !(e.target instanceof Node && root.current?.contains(e.target))) close();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && state.current.open) close(); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", follow, { capture: true, passive: true });
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", follow, true);
      window.removeEventListener("keydown", key);
    };
  }, []);

  const items = paletteItems(tool);
  const ink = tool === "shape" ? "shape" : isDrawingTool(tool) ? tool : undefined;
  const current: InkChoices | undefined = ink && preferences[ink];
  const outerIndex = (name: OuterArc) => items.indexOf(name);
  const [bounds, setBounds] = useState<Bounds>();
  useLayoutEffect(() => {
    if (!squeeze.open) return;
    const fit = () => setBounds(screenBounds());
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [squeeze.open]);

  // The time from the squeeze to the frame which shows the arc, for the measurements (`palette.spec.ts`).
  useLayoutEffect(() => {
    if (!squeeze.open || !place) return;
    requestAnimationFrame(() => {
      const shown = performance.timeOrigin + performance.now();
      window.dispatchEvent(new CustomEvent("sigma-arc-shown", { detail: { sent: place.at, shown } }));
    });
  }, [squeeze.open, place]);

  if (!squeeze.open || !place || !bounds) return null;
  let leftHanded = false;
  try { leftHanded = localStorage.getItem(HAND_KEY) === "left"; } catch { /* Right-handed. */ }
  const layout: ArcLayout = placeArc({ tip: place.tip, hand: handDirection(place.azimuth, leftHanded), count: items.length, bounds,
    outer: (["color", "width"] as const).map(outerIndex).filter(i => i >= 0).map(index => ({ index, count: OUTER_COUNT })) });
  const points = itemPoints(layout);
  const outerAt = outer ? outerIndex(outer) : -1;
  const outerSpots = outerAt >= 0 ? outerPoints(layout, outerAt, OUTER_COUNT) : [];
  const near = nearestItem([...points, ...outerSpots], hover);
  const palette = ink === "shape" ? "pen" : ink;

  const label = (item: PaletteItem) => item === "undo" ? t("notebook.undo") : item === "redo" ? t("notebook.redo")
    : item === "color" ? t("notebook.arcColor") : item === "width" ? t("notebook.arcWidth") : looks[item][0];
  const press = (item: PaletteItem) => {
    if (item === "undo") return undo();
    if (item === "redo") return redo();
    if (item === "color" || item === "width") return setOuter(outer === item ? undefined : item);
    // A tool is ready to write with at once.
    if (item !== tool) choose(item);
    close();
  };
  const set = (next: Partial<InkChoices>) => ink && current && change({ [ink]: { ...current, ...next } });
  const swatch = (item: "color" | "width", i: number) => item === "color"
    ? <span className="notebook-arc-color" style={{ background: current!.colors[i] }}/>
    : <span className="notebook-arc-width" style={{ height: Math.min(14, Math.max(2, palette === "pen" ? current!.widths[i] : current!.widths[i] / 3)) }}/>;
  const face = (item: PaletteItem) => {
    if ((item === "color" || item === "width") && current) return swatch(item, item === "color" ? current.color : current.width);
    const Icon = item === "undo" ? Undo2 : item === "redo" ? Redo2 : looks[item as NotebookTool][1];
    return <Icon size={18} strokeWidth={1.8}/>;
  };
  const spot = ({ x, y }: Point) => ({ left: x, top: y });

  return createPortal(<div ref={root} className="notebook-arc" data-notebook-control="" role="toolbar" aria-label={t("notebook.arc")}>
    <svg aria-hidden="true">
      <path className="notebook-arc-rim" d={arcPath(layout.center, layout.radius, layout.angles, layout.turn)}/>
      <path className="notebook-arc-band" d={arcPath(layout.center, layout.radius, layout.angles, layout.turn)}/>
      {outerAt >= 0 && <>
        <path className="notebook-arc-rim" d={arcPath(layout.center, layout.radius + ARC.outer, outerAngles(layout, outerAt, OUTER_COUNT), layout.turn)}/>
        <path className="notebook-arc-band" d={arcPath(layout.center, layout.radius + ARC.outer, outerAngles(layout, outerAt, OUTER_COUNT), layout.turn)}/>
      </>}
    </svg>
    {items.map((item, i) => <Button key={item} tone="ghost" iconOnly aria-label={label(item)} title={label(item)} style={spot(points[i])}
      data-arc-item={item} data-near={near === i || undefined}
      aria-pressed={item === tool || undefined} aria-expanded={item === "color" || item === "width" ? item === outer : undefined}
      onClick={() => press(item)}>{face(item)}</Button>)}
    {outer && current && palette && outerSpots.map((p, i) => {
      const value = outer === "color" ? current.colors[i] : current.widths[i];
      const name = outer === "color" ? t("notebook.color", { value: INK_COLORS[palette].indexOf(value as string) + 1 }) : t("notebook.width", { value });
      const selected = i === (outer === "color" ? current.color : current.width);
      return <Button key={outer + i} tone="ghost" iconOnly className="notebook-arc-choice" aria-label={name} title={name} style={spot(p)}
        data-near={near === points.length + i || undefined} aria-pressed={selected}
        onClick={() => set(outer === "color" ? { color: i } : { width: i })}>{swatch(outer, i)}</Button>;
    })}
  </div>, document.body);
}
