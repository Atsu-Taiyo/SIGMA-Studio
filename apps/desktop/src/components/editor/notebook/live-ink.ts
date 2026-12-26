import type { OverlayPoint } from "@/features/document";
import type { InkLine } from "@/features/drawing";
import { inkCorner, inkMarkup } from "@/features/rendering/adapters/react";

const element = (canvas: HTMLElement, id: string) =>
  canvas.querySelector<HTMLElement>('[data-overlay-shape-id="' + CSS.escape(id) + '"]');
function draw(into: SVGElement, { x, y, props }: InkLine, id: string) {
  into.innerHTML = inkMarkup(props.ink, props.points, { id, color: props.color, opacity: props.strokeOpacity, x, y });
  return into;
}
const svgElement = <T extends "svg" | "g">(name: T) => document.createElementNS("http://www.w3.org/2000/svg", name);

let count = 0;
/**
 * The stroke under the pencil. It is drawn by the same code as the finished one, in the same layer and with the same
 * blending, so that lifting the pencil changes nothing.
 */
export class LiveInk {
  private readonly svg = svgElement("svg");
  private readonly id = "live-" + ++count;
  constructor(private readonly canvas: HTMLElement) {
    this.svg.setAttribute("class", "overlay-vector-svg notebook-live");
    this.svg.setAttribute("aria-hidden", "true");
  }
  show(stroke: InkLine) {
    const layer = stroke.stackLayer === "background" ? ".page-overlay-background-layer" : ".page-overlay-layer";
    const parent = this.canvas.querySelector(layer) ?? this.canvas;
    if (this.svg.parentNode !== parent) parent.append(this.svg);
    this.svg.dataset.brush = stroke.props.ink.brush;
    const corner = inkCorner(stroke);
    this.svg.setAttribute("viewBox", `${corner.x} ${corner.y} 1 1`);
    Object.assign(this.svg.style, { left: corner.x + "px", top: corner.y + "px" });
    draw(this.svg, stroke, this.id);
  }
  /** The mark under a hovering pencil is drawn once and only moves from then on. It is not part of the note. */
  moveTo({ x, y }: OverlayPoint) {
    this.svg.dataset.hover = "";
    this.svg.style.transform = `translate(${x}px, ${y}px)`;
  }
  remove() { this.svg.remove(); }
  /** Stay until the page draws the stroke itself. An observer runs before the next picture, so nothing blinks or doubles. */
  handOver(id: string) {
    const done = () => { observer.disconnect(); clearTimeout(timer); this.remove(); };
    const observer = new MutationObserver(() => { if (element(this.canvas, id)) done(); });
    // A stroke which is out of sight by now never appears. A page full of strokes may take a while to draw it.
    const timer = setTimeout(done, 2000);
    observer.observe(this.canvas, { childList: true, subtree: true });
    if (element(this.canvas, id)) done();
  }
}

/** What an eraser has left of the strokes, shown in place of them until the document says the same. */
export class Rubbed {
  private readonly before = new Map<Element, ChildNode[]>();
  /** Where the strokes are drawn. To look for each of them again at every move takes long on a full page. */
  private readonly inks = new Map<string, Element>();
  constructor(private readonly canvas: HTMLElement) {}
  show(stroke: InkLine, rest: readonly InkLine[]) {
    const known = this.inks.get(stroke.id), ink = known?.isConnected ? known : element(this.canvas, stroke.id)?.querySelector("[data-ink]");
    if (!ink) return;
    this.inks.set(stroke.id, ink);
    if (!this.before.has(ink)) this.before.set(ink, Array.from(ink.childNodes));
    ink.replaceChildren(...rest.map((piece, i) => draw(svgElement("g"), piece, `${stroke.id}-${i}`)));
  }
  restore() {
    for (const [ink, nodes] of this.before) ink.replaceChildren(...nodes);
    this.before.clear();
  }
}

/** Strokes which a scribble is going to take away, shown faint while it is drawn, so that it is clear before lifting. */
export class Fading {
  private readonly faded = new Set<HTMLElement>();
  constructor(private readonly canvas: HTMLElement) {}
  show(ids: Iterable<string>) {
    const now = new Set<HTMLElement>();
    for (const id of ids) { const el = element(this.canvas, id); if (el) now.add(el); }
    for (const el of this.faded) if (!now.has(el)) el.style.removeProperty("opacity");
    for (const el of now) el.style.opacity = ".3";
    this.faded.clear();
    for (const el of now) this.faded.add(el);
  }
  clear() { this.show([]); }
}
