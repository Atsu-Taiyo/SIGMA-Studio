import type { InkStroke } from "@/features/drawing";
import type { LiveInk } from "./live-ink";

/** Taking strokes into the material waits for the hand to rest this long, so that writing never waits for it. */
export const SETTLE_MS = 350;
/**
 * So many strokes are taken in even while the hand goes on. Taking in costs about the same for one stroke as for
 * many on a full page, so it waits for a rest as long as it can.
 */
const MOST = 400;

export interface PendingStroke {
  /** The stroke as it was drawn, in canvas coordinates and without an owner yet. */
  stroke: InkStroke;
  /** When the pencil left the glass. */
  at: number;
  /** The picture of it on the page, until the page draws it from the material. */
  live?: LiveInk;
}

/**
 * Strokes which are drawn on the page and not yet part of the material. Each one stays on the screen as it was
 * drawn (`LiveInk`) until the page draws it from the material. They are taken in together when the pencil rests,
 * one step of undo each and in the order they were written, and at once before anything else reads or changes
 * the material: undo, the eraser, the lasso, a menu, leaving the note.
 */
export class PendingInk {
  private queue: PendingStroke[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private down = false;
  /** `settle` takes the strokes into the material, in the order they were written. */
  constructor(private readonly settle: (strokes: PendingStroke[]) => void, private readonly wait = SETTLE_MS) {}

  get strokes(): readonly InkStroke[] { return this.queue.map(p => p.stroke); }
  get size() { return this.queue.length; }

  add(stroke: InkStroke, live?: LiveInk, at = performance.now()) {
    this.queue.push({ stroke, at, live });
    if (this.queue.length >= MOST) this.flush(); else this.later();
  }
  /** The pencil touched or left the glass. Nothing is taken in while it writes. */
  writing(down: boolean) {
    this.down = down;
    if (down) this.stop(); else this.later();
  }
  flush() {
    this.stop();
    if (!this.queue.length) return;
    const strokes = this.queue;
    this.queue = [];
    this.settle(strokes);
  }
  private stop() { if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined; }
  private later() {
    this.stop();
    if (this.queue.length && !this.down) this.timer = setTimeout(() => this.flush(), this.wait);
  }
}
