import type { ScreenPoint } from "./views";

/**
 * A finger has no Shift key beside it. Once it has pulled a handle for a moment, another finger anywhere on the screen
 * is that key, for as long as it stays there. Two fingers which come down together zoom the page as everywhere else,
 * also when one of them lands on a handle.
 */

/**
 * A finger pulls once it has gone this far on the screen and is there for this long. By then two fingers are no more the
 * tap which undoes (`StillTap` in `PencilInput.swift`).
 */
export const PULLED_PX = 12, PULLED_MS = 300;
/** Two fingers never leave at once. What Shift made stays until the one which pulls has gone on this far. */
const GONE_ON_PX = 6;

const far = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a.x - b.x, a.y - b.y);

/** What one finger which holds a handle has beside it. */
export class SecondFinger {
  /** The Shift key is down. */
  shift = false;
  private readonly since = performance.now();
  private at: ScreenPoint;
  private gone = 0;
  private left?: ScreenPoint;
  constructor(private readonly from: ScreenPoint) { this.at = from; }

  /** Another finger which comes now is the Shift key. */
  get wanted() { return this.gone > PULLED_PX && performance.now() - this.since >= PULLED_MS; }
  comes() { this.shift = true; this.left = undefined; }
  goes() { if (this.shift) this.left = this.at; }
  /** The finger which holds the handle is here now. */
  pulls(to: ScreenPoint) {
    this.at = to;
    this.gone = Math.max(this.gone, far(to, this.from));
    if (this.left && far(to, this.left) > GONE_ON_PX) { this.shift = false; this.left = undefined; }
  }
}

/** Two fingers which come to move or zoom the paper never land at once, but within this time of each other. */
export const TOGETHER_MS = 300;
const calledOff = new WeakSet<Event>();
/**
 * Everyone who hears of this finger lets go of what it has begun, as when iPadOS scrolls with it. Nothing of that stays. The
 * finger is still on the glass (`isCalledOff`), as one of two which move or zoom the paper (`useTwoFingers`).
 */
export function callOff(on: EventTarget, pointerId: number, { x, y }: ScreenPoint) {
  const event = new PointerEvent("pointercancel", { bubbles: true, pointerId, pointerType: "touch", clientX: x, clientY: y });
  calledOff.add(event);
  on.dispatchEvent(event);
}
export const isCalledOff = (e: Event) => calledOff.has(e);

let holding: SecondFinger | undefined;
/** The finger which holds a handle now, for the page around it. There is one page, and one hand on it. */
export const holdsHandle = (finger: SecondFinger | undefined) => { holding = finger; };
/** Whether another finger which comes now is a Shift key. It neither moves nor zooms the page then. */
export const isShiftFinger = () => !!holding?.wanted;
