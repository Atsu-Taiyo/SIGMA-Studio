import type { OverlayPoint } from "@/features/document";

/** How far a finger goes on the screen before it pulls. One which stays within this has tapped. */
export const FINGER_SLACK_PX = 10;
/** Right after it has landed it goes this much further, which is over once it has been there for this long. */
const LANDING_PX = 14, LANDING_MS = 200;

/**
 * One finger which pulls something on the paper: a figure, one of its handles, the edge of a column.
 *
 * Two fingers which come to zoom the paper never land at once. Nearly always the second one is there within 0.1 s, and the
 * first has gone a little way by then. What lies under it must not move with that, and a finger which taps rolls as well.
 * So it pulls nothing until it has gone `FINGER_SLACK_PX`, and further while the other one may still come. It does not wait
 * for a time: a finger which means to pull is through at once.
 *
 * What it pulls does not jump to it then. It sets off from where it lies, and is under the finger again after twice that
 * way, where it stays from there on, also on the way back. The pencil and a mouse pull at once, without this.
 */
export class FingerPull {
  private farthest = 0;
  /** Where and when it landed, by the clock of the events. */
  constructor(readonly from: OverlayPoint, private readonly since: number) {}

  /** Which part of the way of the finger counts: from 0, as long as it pulls nothing, to 1. `time` is left out for one which leaves. */
  part({ x, y }: OverlayPoint, time = Infinity): number {
    this.farthest = Math.max(this.farthest, Math.hypot(x - this.from.x, y - this.from.y));
    const slack = FINGER_SLACK_PX + LANDING_PX * Math.max(0, 1 - (time - this.since) / LANDING_MS);
    return this.farthest > slack ? Math.min(1, 2 * (1 - slack / this.farthest)) : 0;
  }

  /** Where it pulls to on the screen. Nothing as long as it pulls nothing. */
  to(at: OverlayPoint, time?: number): OverlayPoint | undefined {
    const part = this.part(at, time), { from } = this;
    return part ? { x: from.x + (at.x - from.x) * part, y: from.y + (at.y - from.y) * part } : undefined;
  }
}
