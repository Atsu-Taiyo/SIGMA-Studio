import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icons";
import { keepTooltipOnScreen, TooltipSurface } from "@/components/ui/Tooltip";
import { useT } from "@/lib/i18n/react";
import { EraserSettingsFace, EraserSize, useEraserSettingsName } from "./EraserSettings";
import { colorsInSight, INK_COLORS, ownColors, paletteOf, widthOf, type InkChoices, type InkKey, type InkPreferences } from "./ink-preferences";
import { barOf, isWriteKind, WRITE_KINDS, type BarTool, type Hand } from "./tool-state";
import { useFigures } from "./ToolOptions";
import { LASSO_WAYS, POINTER_WAYS } from "./ToolRow";
import {
  ARC, arcPath, DWELL_MS, handDirection, hoverStep, itemPoints, nearestItem, opens, outerAngles, outerPoints, paletteItems, placeArc, squeezeStep,
  type ArcLayout, type Bounds, type HoverState, type OuterArc, type PaletteItem, type Point, type SqueezePhase, type SqueezeState,
} from "./pencil-palette";

/** Where the pencil was when the side of it was used, from `UIPencilHoverPose` when it was near the glass. */
export interface PencilPose { x?: number; y?: number; azimuth?: number; at?: number }
export interface PencilPaletteControl { gesture(phase: SqueezePhase | undefined, pose: PencilPose): void }

/** The hand the person writes with, learnt from the pencil while writing. Kept for the next squeeze far from the glass. */
const HAND_KEY = "sigma-notebook-hand";
export const isLeftHanded = () => { try { return localStorage.getItem(HAND_KEY) === "left"; } catch { return false; } };
/** The arc is placed so that this many entries fit beside the width and the color. More slide along their circle. */
const OUTER_ROOM = 3;
const COLORS = 6;
/** Where the pencil does not hover, a press which stays this long shows what a rest above the button shows. */
const HOLD_MS = 450;
/** Where an item is which is not shown now. */
const AWAY: Point = { x: Infinity, y: Infinity };
/** One thing to choose on the outer arc, one which `opens` something at its place, or one which is only done. */
interface Entry { name: string; face: ReactNode; selected?: boolean; opens?: true; press(at: Point): void }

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
 *
 * A hovering tip which rests on a button opens what can be chosen there on a second arc (`hoverStep`); only a press
 * chooses. Pressing works without it as well: a tool is taken at once, and the width and the color open.
 */
export function PencilPalette({ control, hand, preferences, change, choose, takeHand, setEraser, undo, redo, steps, looks, trails }: {
  control: Ref<PencilPaletteControl>;
  hand: Hand; preferences: InkPreferences; change(next: Partial<InkPreferences>): void;
  choose(tool: BarTool): void; takeHand(hand: Hand): void; undo(): void; redo(): void;
  /** Opens the settings of the eraser beside a place on the screen, with the eraser in hand. */
  setEraser(at: Point): void;
  /** What the arrows are called: what comes back. */
  steps: { undo: string; redo: string };
  /** As on the bar: "write" with the kind in hand. */
  looks: Record<BarTool, readonly [string, IconName]>;
  /** As in the island (`ToolRow`): clears the trails of the pointer, while some lie on the paper for good. */
  trails: { last: boolean; clear(): void };
}) {
  const t = useT("editor"), figures = useFigures(), nameOf = useIconName(), eraserSettings = useEraserSettingsName(preferences);
  const [squeeze, setSqueeze] = useState<SqueezeState>({ open: false });
  /** The items stay where they were when it opened, also when a tool without colors is taken. */
  const [place, setPlace] = useState<{ tip: Point; azimuth?: number; at?: number; items: PaletteItem[] }>();
  /** `on`: the button whose contents are open. It is `pressed` when a press opened them, and another press closes them. */
  const [effect, setEffect] = useState<{ on?: PaletteItem; pressed?: boolean }>({});
  const [hover, setHover] = useState<Point>();
  const root = useRef<HTMLDivElement>(null);
  /** What the listeners need of the last picture. */
  const shown = useRef<{ items: PaletteItem[]; spots: Point[]; center: Point }>(undefined);
  const hovering = useRef<HoverState>({}), rest = useRef(0);
  /** The last place and slant of the pencil on or above the page. */
  const pen = useRef<{ tip?: Point; azimuth?: number }>({});
  /** The same as `squeeze`, for the listeners. A gesture sets both, as it can begin and end at once. */
  const state = useRef(squeeze);
  useLayoutEffect(() => { state.current = squeeze; }, [squeeze]);

  const put = (on: PaletteItem | undefined, pressed = false) => { hovering.current = { on }; setEffect({ on, pressed }); };
  const close = useCallback(() => { setSqueeze({ open: false }); setHover(undefined); setEffect({}); }, []);
  // A tip which rests waits for nothing any more when the arc closes.
  useEffect(() => {
    if (squeeze.open) return () => window.clearTimeout(rest.current);
  }, [squeeze.open]);
  useImperativeHandle(control, () => ({
    gesture(phase, pose) {
      const was = state.current.open, next = squeezeStep(state.current, phase);
      state.current = next;
      setSqueeze(next);
      if (!next.open) { setHover(undefined); put(undefined); return; }
      // Open already: it stays where it is.
      if (was) return;
      const tip = pose.x !== undefined && pose.y !== undefined ? { x: pose.x, y: pose.y }
        : pen.current.tip ?? { x: innerWidth / 2, y: innerHeight / 2 };
      setPlace({ tip, azimuth: pose.azimuth ?? pen.current.azimuth, at: pose.at, items: paletteItems(hand) });
      setHover(undefined); put(undefined);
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
      // On the glass it hovers over nothing. What a long press shows stays while the tip trembles there.
      if (state.current.open && (!e.buttons || e.type === "pointerdown")) over(e.buttons ? undefined : { x: e.clientX, y: e.clientY });
    };
    /** The tip is above the glass at `tip`. Resting on a button counts also when it does not move at all. */
    const over = (tip: Point | undefined) => {
      const { items, spots, center } = shown.current ?? {};
      window.clearTimeout(rest.current);
      setHover(tip);
      if (!items || !spots || !center) return;
      const step = (time: number) => {
        const before = hovering.current, next = hoverStep(before, { tip, item: items[nearestItem(spots, tip)], center, time });
        hovering.current = next;
        if (next.on !== before.on) setEffect({ on: next.on });
      };
      const now = performance.now();
      step(now);
      const { rest: waits, on } = hovering.current;
      if (waits && waits.item !== on) rest.current = window.setTimeout(() => step(performance.now()), waits.since + DWELL_MS - now + 1);
    };
    const down = (e: PointerEvent) => {
      follow(e);
      if (!state.current.open) return;
      if (e.target instanceof Node && root.current?.contains(e.target)) setHover(undefined); else close();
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
  }, [close]);

  const tool = barOf(hand);
  const ink: InkKey | undefined = isWriteKind(hand) ? hand : hand === "shape" ? "shape" : undefined;
  const current: InkChoices | undefined = ink && preferences[ink];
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

  const items = place?.items ?? [];
  const open = squeeze.open && place && bounds;
  const layout: ArcLayout | undefined = open ? placeArc({ tip: place.tip, hand: handDirection(place.azimuth, isLeftHanded()), count: items.length, bounds,
    outer: (["color", "width"] as const).map(item => items.indexOf(item)).filter(i => i >= 0).map(index => ({ index, count: OUTER_ROOM })) }) : undefined;
  /** The width and the color belong to an ink: they are away while a tool without one is in hand. */
  const useful = (item: PaletteItem) => !!current || item !== "color" && item !== "width";
  const points = layout ? itemPoints(layout).map((p, i) => useful(items[i]) ? p : AWAY) : [];

  const palette = ink && paletteOf(ink), outer = effect.on && opens(effect.on) ? effect.on : undefined;
  const colorSwatch = (color: string) => <span className="notebook-arc-color" style={{ background: color }}/>;
  const widthSwatch = (value: number) =>
    <span className="notebook-arc-width" style={{ height: Math.min(14, palette === "pen" ? Math.max(1, value) : Math.max(3, value / 3)) }}/>;
  const icon = (name: IconName) => <Icon name={name} size={18}/>;
  const set = (next: Partial<InkChoices>) => { if (ink) change({ [ink]: { ...preferences[ink], ...next } }); };
  /** Choosing a size of the eraser takes the eraser as well. */
  const sizes = preferences.eraserSize, erase = (next: Partial<InkPreferences>) => { change(next); if (hand !== "eraser") choose("eraser"); };
  const around = (rectangle: boolean) => { change({ rectangle }); if (hand !== "lasso") choose("lasso"); close(); };
  const contents: Record<OuterArc, () => Entry[]> = {
    write: () => WRITE_KINDS.map(kind => ({ name: nameOf(kind), face: icon(kind), selected: kind === hand, press: () => { takeHand(kind); close(); } })),
    eraser: () => [
      ...sizes.widths.map((size, at) => ({ name: t("notebook.eraserSize", { value: size }), selected: at === sizes.at, press: () => erase({ eraserSize: { ...sizes, at } }),
        face: <EraserSize size={size} erases={preferences.erases}/> })),
      { name: eraserSettings, face: <EraserSettingsFace erases={preferences.erases}/>, opens: true, press: at => { close(); setEraser(at); } },
    ],
    lasso: () => LASSO_WAYS.map(([rectangle, way]) =>
      ({ name: nameOf(way), face: icon(way), selected: preferences.rectangle === rectangle, press: () => around(rectangle) })),
    shape: () => figures.first.map(({ command, label, icon }) =>
      ({ name: label, face: <Icon picture={icon} size={18}/>, selected: preferences.shape.command === command,
        press: () => { change({ shape: { ...preferences.shape, command } }); if (hand !== "shape") choose("shape"); close(); } })),
    pointer: () => [
      ...POINTER_WAYS.map(([pointer, way]) => ({ name: nameOf(way), face: icon(way), selected: preferences.pointer === pointer,
        press: () => { change({ pointer }); if (hand !== "pointer") choose("pointer"); close(); } })),
      ...(trails.last ? [{ name: nameOf("clearTrails"), face: icon("clearTrails"), press: () => { trails.clear(); close(); } }] : []),
    ],
    // The same widths and colors as in the island.
    width: () => !current ? [] : current.widths.map((width, at) =>
      ({ name: t("notebook.width", { value: width }), face: widthSwatch(width), selected: at === current.at, press: () => set({ at }) })),
    color: () => !current || !palette ? [] : colorsInSight(ownColors(preferences, palette), current.color, COLORS).map(color =>
      ({ name: t("notebook.color", { value: INK_COLORS[palette].indexOf(color) + 1 || color }), face: colorSwatch(color), selected: color === current.color, press: () => set({ color }) })),
  };
  const outerAt = outer ? items.indexOf(outer) : -1, entries = layout && outer && outerAt >= 0 ? contents[outer]() : [];
  const outerSpots = layout && entries.length ? outerPoints(layout, outerAt, entries.length, bounds) : [];
  const spots = [...points, ...outerSpots], near = nearestItem(spots, hover);
  useLayoutEffect(() => { shown.current = layout && { items, spots, center: layout.center }; });
  if (!layout) return null;

  const called = (item: PaletteItem) => item === "undo" || item === "redo" ? steps[item]
    : item === "color" ? t("notebook.arcColor") : item === "width" ? t("notebook.arcWidth") : looks[item][0];

  const under = near < 0 || !effect.on ? undefined
    : near < points.length ? { name: called(items[near]), at: points[near] } : { name: entries[near - points.length].name, at: outerSpots[near - points.length] };

  const press = (item: PaletteItem) => {
    if (item === "undo") return undo();
    if (item === "redo") return redo();
    // What the hovering tip has opened stays open with the first press.
    if (item === "color" || item === "width") return put(outer === item && effect.pressed ? undefined : item, true);
    // A tool is ready to write with at once.
    if (item !== tool) choose(item);
    close();
  };
  const face = (item: PaletteItem) => {
    if (item === "color" && current) return colorSwatch(current.color);
    if (item === "width" && current) return widthSwatch(widthOf(current));
    return icon(item === "undo" || item === "redo" ? item : looks[item as BarTool][1]);
  };
  const band = (radius: number, angles: number[]) => <>
    <path className="notebook-arc-rim" d={arcPath(layout.center, radius, angles, layout.turn)}/>
    <path className="notebook-arc-band" d={arcPath(layout.center, radius, angles, layout.turn)}/>
  </>;

  return createPortal(<><div ref={root} className="notebook-arc" data-notebook-control="" role="toolbar" aria-label={t("notebook.arc")}>
    <svg aria-hidden="true">
      {band(layout.radius, layout.angles.filter((_, i) => useful(items[i])))}
      {entries.length > 0 && band(layout.radius + ARC.outer, outerAngles(layout, outerAt, entries.length, bounds))}
    </svg>
    {items.map((item, i) => useful(item) && <ArcButton key={item} name={called(item)} at={points[i]} near={near === i}
      data-arc-item={item} aria-pressed={item === tool || undefined} aria-expanded={opens(item) ? item === outer : undefined}
      press={() => press(item)} hold={() => { setHover(points[i]); put(item, true); }}>{face(item)}</ArcButton>)}
    {entries.map((entry, i) => <ArcButton key={outer! + i} name={entry.name} at={outerSpots[i]} near={near === points.length + i}
      className="notebook-arc-choice" aria-pressed={entry.selected} aria-haspopup={entry.opens && "dialog"}
      press={() => entry.press(outerSpots[i])} hold={() => setHover(outerSpots[i])}>{entry.face}</ArcButton>)}
  </div>
  {under && <ArcName name={under.name} at={under.at} center={layout.center} radius={layout.radius + (entries.length ? ARC.outer : 0) + ARC.margin + 4}/>}</>, document.body);
}

/** A button of either arc. After a long press, letting go chooses nothing. */
function ArcButton({ name, at, near, press, hold, ...button }: { name: string; at: Point; near: boolean; press(): void; hold(): void }
  & Omit<ButtonProps, "onClick" | "onPointerDown" | "onPointerUp" | "onPointerCancel">) {
  const timer = useRef(0), held = useRef(false);
  const lift = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return <Button {...button} tone="ghost" iconOnly aria-label={name} title={name} style={{ left: at.x, top: at.y }} data-near={near || undefined}
    onPointerDown={e => {
      lift();
      held.current = false;
      if (e.pointerType !== "mouse") timer.current = window.setTimeout(() => { held.current = true; hold(); }, HOLD_MS);
    }} onPointerUp={lift} onPointerCancel={lift}
    onClick={() => { if (held.current) held.current = false; else press(); }}/>;
}

/** The name of the button under the tip. It lies outside of both arcs, on the far side from the hand. */
function ArcName({ name, at, center, radius }: { name: string; at: Point; center: Point; radius: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const far = Math.hypot(at.x - center.x, at.y - center.y), wayX = (at.x - center.x) / far, wayY = (at.y - center.y) / far;
  const x = center.x + wayX * radius, y = center.y + wayY * radius;
  useLayoutEffect(() => {
    const { width, height } = ref.current!.getBoundingClientRect();
    setPosition(keepTooltipOnScreen({ left: x + (wayX - 1) * width / 2, top: y + (wayY - 1) * height / 2 }, { width, height }));
  }, [name, x, y, wayX, wayY]);
  return <TooltipSurface ref={ref} label={name} position={position}/>;
}
