import type { OverlayPoint } from "@/features/document";
import { getLineSvgPath } from "@/features/drawing";
import type { PointerMode } from "./ink-preferences";

/** Trails which fade stay for this long after the hand has stopped. Until then all of them are there, so that several words can be written. */
export const STAY_MS = 1100;
/** How long they take to go, as in `notebook.css`. */
const FADE_MS = 400;
/** A note which is read again gets new paper. Its trails go on there if that comes within this time, as a stroke does (`use-ink-gestures.ts`). */
const CARRY_MS = 1000;
/** A trail is drawn in pieces of so many points. Only the last one changes while the hand goes on, however long the trail is. */
const PIECE = 48;
/**
 * The light of a trail, from the outside in: how wide each layer is on the screen, how strong, and how much of the bright
 * core is in its red. The glow has so many of them that no step is seen, and needs no blur, which WebKit draws slowly.
 */
const LAYERS: readonly (readonly [wide: number, strength: number, core: number])[] = [
  [28, .015, 0], [24.4, .02, 0], [21, .026, 0], [18, .037, 0], [15.2, .055, 0], [12.8, .082, 0], [10.6, .121, 0], [8.6, .188, 0],
  [7, 1, 0], [4, 1, 17], [2.7, 1, 45], [1.5, 1, 82],
];

/** How long trails stay: until the hand has stopped, or until they are cleared. */
type Stays = Exclude<PointerMode, "dot">;
const svg = <T extends "svg" | "g" | "path">(name: T) => document.createElementNS("http://www.w3.org/2000/svg", name);

/**
 * Trails which are seen together and go together. A layer has all of them, and is as strong as it is only as a whole:
 * where trails cross, or one crosses itself, they run into one another as light does.
 */
class Trails {
  readonly el = svg("svg");
  private readonly layers = LAYERS.map(([wide, strength, core]) => {
    const layer = this.el.appendChild(svg("g"));
    for (const [name, value] of [["--wide", `${wide}px`], ["--strength", `${strength}`], ["--core", `${core}%`]]) layer.style.setProperty(name, value);
    return layer;
  });
  /** The last piece of the trail under the hand: its points, and its line in every layer. */
  private points: OverlayPoint[] = [];
  private lines = this.piece();
  private placed = false;

  constructor() { this.el.setAttribute("class", "notebook-trails"); }
  go(on: readonly OverlayPoint[]) {
    if (!this.placed && on.length) {
      // Its surface begins here, and not at the corner of the first page.
      this.placed = true;
      for (const [name, value] of [["--from-x", on[0].x], ["--from-y", on[0].y]] as const) this.el.style.setProperty(name, `${value}px`);
    }
    for (const { x, y } of on) {
      if (this.points.length === PIECE) {
        // Between two points the line is straight in the middle. Cut there, the two pieces are one smooth line.
        const last = this.points[PIECE - 1], middle = { x: (last.x + x) / 2, y: (last.y + y) / 2 };
        this.draw([...this.points, middle]);
        this.points = [middle];
        this.lines = this.piece();
      }
      this.points.push({ x, y });
    }
    if (this.points.length) this.draw(this.points);
  }
  /** Others lie among these from now on. */
  join(others: Trails) {
    this.layers.forEach((layer, i) => layer.append(...others.layers[i].childNodes));
    others.el.remove();
  }
  fade() { this.el.setAttribute("data-gone", ""); window.setTimeout(() => this.el.remove(), FADE_MS); }

  private piece() { return this.layers.map(layer => layer.appendChild(svg("path"))); }
  private draw(points: readonly OverlayPoint[]) {
    const [first] = points;
    // A tap leaves a point of light: the round end of a line, which needs a length to be drawn.
    const d = getLineSvgPath(points.length > 1 ? [...points] : [first, { x: first.x + .01, y: first.y }], "freehand");
    for (const line of this.lines) line.setAttribute("d", d);
  }
}

/**
 * The light of the red pointer on one note. It lies on the paper, in the places of the paper, and is no part of the note:
 * nothing of it is saved, undone, sent, printed or put into a picture.
 *
 * It is drawn here and not by React: the tools are not asked anew in every move of the hand.
 */
export class RedPointer {
  private paper?: HTMLElement;
  private light?: HTMLElement;
  /** The hand is on the glass. */
  private pressed = false;
  /** Trails by how they stay. */
  private readonly trails: { [stays in Stays]?: Trails } = {};
  /** The one under the hand has a surface of its own until it is lifted: however many there are, they are not painted anew with it. */
  private drawn?: { trail: Trails; stays: Stays };
  private timer = 0;
  private leaving = 0;
  private readonly listeners = new Set<() => void>();

  /** Trails lie on the paper until they are cleared. */
  lasts = () => !!this.trails.lasting;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  /** The paper is there, with what was on the one before it. Gone for good, with the note or its tools, it takes the light along. */
  attach(paper: HTMLElement) {
    window.clearTimeout(this.leaving);
    this.light ??= document.createElement("i");
    this.light.className = "notebook-light";
    this.paper = paper;
    paper.replaceChildren(...[this.trails.lasting, this.trails.fading, this.drawn?.trail].flatMap(trails => trails?.el ?? []), this.light);
    return () => {
      if (this.paper !== paper) return;
      this.paper = undefined;
      this.shine();
      this.leaving = window.setTimeout(this.clear, CARRY_MS);
    };
  }

  /** The tip is here, on the glass or above it, or is gone. */
  shine(at?: OverlayPoint) {
    if (!this.light) return;
    this.light.toggleAttribute("data-lit", !!at);
    if (at) this.light.style.transform = `translate(${at.x}px, ${at.y}px) scale(calc(1 / var(--pointer-scale)))`;
  }

  /** The hand points: where it has gone on since the last time, that it is lifted, or that this was never meant (a second finger zooms the page). */
  point(on: readonly OverlayPoint[], state: "drawn" | "lifted" | "off", mode: PointerMode) {
    if (state === "drawn") {
      if (!this.pressed && mode !== "dot") {
        this.drawn = { trail: new Trails(), stays: mode };
        this.light?.before(this.drawn.trail.el);
        window.clearTimeout(this.timer);
      }
      this.pressed = true;
      this.drawn?.trail.go(on);
      this.shine(on[on.length - 1]);
      return;
    }
    if (!this.pressed) return;
    this.pressed = false;
    this.shine();
    if (this.drawn) {
      const { trail, stays } = this.drawn, others = this.trails[stays];
      if (state === "off") trail.el.remove(); else if (others) others.join(trail); else this.trails[stays] = trail;
      this.drawn = undefined;
      this.timer = window.setTimeout(() => this.take("fading"), STAY_MS);
    }
    this.tell();
  }

  /** All trails fade away, also one which was begun on paper which is gone. */
  clear = () => {
    window.clearTimeout(this.timer);
    this.pressed = false;
    this.drawn?.trail.fade();
    this.drawn = undefined;
    this.take("fading");
    this.take("lasting");
    this.tell();
  };

  private take(stays: Stays) { this.trails[stays]?.fade(); this.trails[stays] = undefined; }
  private tell() { for (const listener of this.listeners) listener(); }
}

const pointers = new Map<string, RedPointer>();
/** The light on a note (its `docId`), which outlives the paper it is on. */
export function pointerOn(note: string): RedPointer {
  const pointer = pointers.get(note) ?? new RedPointer();
  pointers.set(note, pointer);
  return pointer;
}
