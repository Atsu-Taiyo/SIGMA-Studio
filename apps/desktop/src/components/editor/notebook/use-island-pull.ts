import { useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import { dockAt, dockThrown, isUpright, type Dock, type Region } from "./island-dock";
import { paperPressed } from "./page-panel";
import { besidePencil } from "./pencil-down";
import { passed, restOf, still, type Passed, type ScreenPoint } from "./views";

/** The grip and the button which folds the island are pulled at once. On the others a finger which presses may slip as far as anywhere. */
const PULLED_PX = { grip: 4, button: 12 };
/** A finger which rested so long on a button does not pull: it reads its name (`ToolHints`), or has the menu of a color (`IslandInks`). */
const HOLD_MS = 500;
const LANDS = { duration: 240, easing: "cubic-bezier(.2, .85, .25, 1)" }, TURNS = { duration: 120, easing: "ease" };

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const middle = (el: Element): ScreenPoint => { const { left, top, width, height } = el.getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; };

/**
 * Pulls an island to another edge of the screen, by any of its buttons. It lies under the finger as it will stand there,
 * in a row or upright, and `berth` around it is the place where it lands: it goes there when it is let go or thrown.
 *
 * What the island shows stays as it was while it is pulled. The pressed button is one of its parts, and iPadOS tells
 * nobody else where the finger is.
 */
export function useIslandPull({ region, spaces, dock, setDock, begins }: {
  /** Where the island can be. */
  region(): Region;
  /** How long it can be at each edge. */
  spaces: Readonly<Record<Dock, number>>;
  dock: Dock;
  /** Puts it at another edge, at once. */
  setDock(dock: Dock): void;
  /** What has opened from it closes: it would not come along. */
  begins(): void;
}) {
  const berth = useRef<HTMLDivElement>(null), island = useRef<HTMLDivElement>(null);
  /** The edge where it would land now, and how long it could be where it was taken. */
  const [pull, setPull] = useState<{ to: Dock; space: number }>();
  const hold = useRef<{ touch: boolean; giveUp(): void }>(undefined);
  const pulled = useRef(false);

  /** `change` puts it to its place, and it glides there from where it is seen. */
  const land = (change: () => void) => {
    const el = island.current;
    if (!el) { change(); return; }
    const from = middle(el), size = el.style.scale || "1";
    change();
    el.style.removeProperty("translate");
    el.style.removeProperty("scale");
    const to = middle(el), settled = () => { el.dispatchEvent(new Event("scroll")); };
    // What lies beside the island goes on from its new place (`ToolbarPopover`, the bar of what is chosen), as after scrolling.
    if (still()) settled();
    else el.animate([{ translate: `${from.x - to.x}px ${from.y - to.y}px`, scale: size }, { translate: "0px 0px", scale: "1" }], LANDS).finished.then(settled, () => {});
  };

  const take = (e: PointerEvent<HTMLElement>) => {
    const el = island.current!, pressed = e.target as Element;
    pulled.current = false;
    // React tells of the presses in what opens from the island as well.
    if (!e.isPrimary || e.button !== 0 || !el.contains(pressed) || (e.pointerType === "touch" && besidePencil())) return;
    hold.current?.giveUp();
    const on = pressed.closest("button") ?? pressed, grip = on.matches(".notebook-grip, .notebook-fold"), { pointerId } = e;
    const began: Passed = { x: e.clientX, y: e.clientY, time: e.timeStamp }, space = spaces[dock];
    let trail: Passed[] = [began], to = dock, held: { along: number; across: number } | undefined;
    const listening = new AbortController();
    const end = (at: Dock) => {
      listening.abort();
      hold.current = undefined;
      if (!held) return;
      pulled.current = true;
      land(() => { flushSync(() => setPull(undefined)); if (at !== dock) setDock(at); });
    };

    /** Another edge draws it to itself: it turns there, and the place where it lands shows. */
    const draw = (edge: Dock) => {
      to = edge;
      flushSync(() => setPull({ to, space }));
      if (still()) return;
      berth.current!.animate([{ opacity: 0 }, { opacity: 1 }], { ...TURNS, pseudoElement: "::before" });
      if (held) el.animate([{ opacity: .4 }, { opacity: 1 }], TURNS);
    };
    /** What was taken of it stays under the finger, and nothing of it goes beyond the region. */
    const lay = (at: ScreenPoint) => {
      const { left, top, right, bottom } = region(), upright = isUpright(to), { along, across } = held!;
      const size = clamp(spaces[to] / (upright ? el.offsetHeight : el.offsetWidth), .5, 1), width = el.offsetWidth * size, height = el.offsetHeight * size;
      const x = clamp(at.x - (upright ? across : along) * size, left, right - width) + width / 2, y = clamp(at.y - (upright ? along : across) * size, top, bottom - height) + height / 2;
      const place = middle(berth.current!);
      el.style.translate = `${x - place.x}px ${y - place.y}px`;
      el.style.scale = String(size);
    };
    const move = (e: globalThis.PointerEvent) => {
      // A mouse which was let go beyond the window.
      if (e.pointerType === "mouse" && !e.buttons) { end(dock); return; }
      const at = { x: e.clientX, y: e.clientY };
      if (!held) {
        if (Math.hypot(at.x - began.x, at.y - began.y) < (grip ? PULLED_PX.grip : PULLED_PX.button)) return;
        if (!grip && e.timeStamp - began.time > HOLD_MS) { end(dock); return; }
        const { left, top } = el.getBoundingClientRect(), taken = { x: began.x - left, y: began.y - top };
        // In the middle of a glide it is taken where it is seen.
        for (const glide of el.getAnimations()) glide.cancel();
        begins();
        // What has opened from a button of it closes, as when the pencil writes beside it.
        paperPressed(el);
        draw(dock);
        held = isUpright(dock) ? { along: taken.y, across: taken.x } : { along: taken.x, across: taken.y };
      }
      trail = passed(trail, { ...at, time: e.timeStamp });
      const next = dockAt(region(), at, to);
      if (next !== to) draw(next);
      lay(at);
    };
    const letGo = (e: globalThis.PointerEvent) => end(held ? dockThrown(region(), trail[trail.length - 1], restOf(trail, e.timeStamp), to) : dock);
    // Heard on the button itself, and only from the finger which took it.
    const listen = (type: "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture", act: (e: globalThis.PointerEvent) => void) =>
      (on as HTMLElement).addEventListener(type, e => { if (e.pointerId === pointerId) act(e); }, { signal: listening.signal });
    listen("pointermove", move);
    listen("pointerup", letGo);
    listen("pointercancel", () => end(dock));
    listen("lostpointercapture", () => end(dock));
    hold.current = { touch: e.pointerType === "touch", giveUp: () => end(dock) };
    if (e.isTrusted) on.setPointerCapture(pointerId);
  };

  return {
    berth, island, pull, land,
    /** For the island. A click which ends a pull is none. */
    handlers: {
      onPointerDown: take,
      onClickCapture(e: MouseEvent) { if (pulled.current && e.detail) { pulled.current = false; e.preventDefault(); e.stopPropagation(); } },
    },
    /** The pencil writes: a hand beside it pulls nothing, and what it has pulled goes back. */
    letGoOfHand() { if (hold.current?.touch) hold.current.giveUp(); },
  };
}
