import { createOverlayReferenceScope, type OverlayShape, type PageBackground, type PageLayout, type SigmaDocument, type SigmaTableSpec } from "@/features/document";
import { notebookSections } from "@/lib/notebook";
import { sheetLengths } from "@/lib/notebook-pages";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { canvasSpace, sheetPlaces } from "./ink-geometry";
import { onPageView, pageViewOf } from "./page-view";
import { isWriting } from "./pencil-down";

/** The note as it is now. `paged`: the same with sections, which a material without them gets with its first edit. */
export interface PagedNote {
  doc: SigmaDocument; paged: SigmaDocument; count: number;
  /** Only some parts of the problems are on the paper, so its pages are not those of the note and cannot be changed. */
  partial?: boolean;
  /** The figures and strokes hidden with the other parts. */
  hidden?: ReadonlySet<string>;
}
export interface PageEntry { key: string; background?: PageBackground; /** The sheet it is on. The pages of one sheet, on which its text goes on, are changed together. */ id?: string }
/** What all pages have in common. It stays the same object while strokes are written. */
export interface PagePaper { width: number; height: number; stride: number; layout?: PageLayout; title: string }
export interface PlacedBlock { source: HTMLElement; version: number; x: number; y: number; w: number }
export interface PageMark { shape: OverlayShape; /** The table a chart reads. */ table: SigmaTableSpec | null }
/** What is on one page. Its lists stay the same objects while nothing in them changes, so that only changed pages are drawn. */
export interface PageLook {
  page: number; blocks: readonly PlacedBlock[]; under: readonly PageMark[]; over: readonly PageMark[];
  assets: ResolvedOverlayView["assets"];
}
export interface PagesShown { pages: readonly PageEntry[]; editable: boolean; paper: PagePaper; looks: ReadonlyMap<string, PageLook> }

/** The paper has come to rest: this long nothing was written, typed or moved. */
const REST_MS = 450;
/** While pages are added, moved or taken away, the paper and the note do not agree for a moment. */
const AGREE_MS = 600;
const DRAWN_PER_FRAME = 3;
const KEPT_PICTURES = 24;

const isBlock = "[data-sigma-doc-id]";
const outermost = (node: Node) => {
  let block = (node instanceof Element ? node : node.parentElement)?.closest(isBlock);
  for (let outer = block; outer; outer = outer.parentElement?.closest(isBlock)) block = outer;
  return block;
};
/** Everything of the layout but what lies on the paper, which changes with each stroke. */
function samePaper(a: PageLayout | undefined, b: PageLayout | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)] as (keyof PageLayout)[])].every(key => key === "overlay" || a[key] === b[key]);
}
const near = (a: number, b: number) => Math.abs(a - b) < .5;
const sameBlocks = (a: readonly PlacedBlock[], b: readonly PlacedBlock[]) => a.length === b.length && a.every((block, i) =>
  block.source === b[i].source && block.version === b[i].version && near(block.x, b[i].x) && near(block.y, b[i].y) && near(block.w, b[i].w));
const sameMarks = (a: PageLook, b: PageLook, layer: "under" | "over") => a[layer].length === b[layer].length && a[layer].every(({ shape, table }, i) =>
  shape === b[layer][i].shape && table === b[layer][i].table && (shape.type !== "image" || a.assets[shape.props.assetId] === b.assets[shape.props.assetId]));

/** How many pages each sheet has in the list. */
function lengthsOf(pages: readonly PageEntry[]) {
  const lengths = new Map<string, number>();
  for (const { id } of pages) if (id) lengths.set(id, (lengths.get(id) ?? 0) + 1);
  return lengths;
}

/** The same look when nothing on the page changed, and else what did not change of it. */
export function keepLook(before: PageLook | undefined, after: PageLook): PageLook {
  if (!before) return after;
  const blocks = sameBlocks(before.blocks, after.blocks) ? before.blocks : after.blocks;
  const under = sameMarks(before, after, "under") ? before.under : after.under;
  const over = sameMarks(before, after, "over") ? before.over : after.over;
  return before.page === after.page && blocks === before.blocks && under === before.under && over === before.over ? before
    : { ...after, blocks, under, over };
}

/**
 * The small pictures of the pages, made from what the paper shows. They are looked at anew once the paper has come to
 * rest, never while the pencil is on the glass, and only the pages in sight are drawn, a few in a frame: writing goes
 * on beside the list as without it.
 */
export class PagePictures {
  private shown: PagesShown;
  private readonly listeners = new Set<() => void>();
  /** What the looks are taken from: the paper at one moment. */
  private taken?: { view?: ResolvedOverlayView; blocks: PlacedBlock[][]; tables?: ReadonlyMap<string, SigmaTableSpec> };
  private stale = new Set<string>();
  private wanted = new Set<string>();
  private readonly versions = new WeakMap<Element, number>();
  private current = 0;
  private timer = 0;
  private frame = 0;
  private asleep = true;

  constructor(readonly canvas: HTMLElement, private note: PagedNote) { this.shown = this.arrange(); }

  readonly get = () => this.shown;
  readonly subscribe = (changed: () => void) => { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; };
  private show(next: Partial<PagesShown>) {
    this.shown = { ...this.shown, ...next };
    for (const changed of this.listeners) changed();
  }

  /** Notes which blocks of the text change. The paper writes the place of every block anew with each stroke, which changes nothing that is seen of it. */
  watch(): () => void {
    const flow = this.canvas.querySelector(".page-flow");
    const text = new MutationObserver(records => {
      for (const { type, target, attributeName } of records) {
        if (type === "attributes" && (attributeName === "style" || attributeName?.startsWith("data-flow")) && (target as Element).matches(isBlock)) continue;
        const block = outermost(target);
        if (block) this.versions.set(block, (this.versions.get(block) ?? 0) + 1);
      }
      this.later();
    });
    if (flow) text.observe(flow, { subtree: true, childList: true, characterData: true, attributes: true });
    return () => text.disconnect();
  }
  /** Looks after the pages while the list is open. */
  start(): () => void {
    const later = () => this.later();
    const forget = onPageView(this.canvas, later);
    document.fonts?.addEventListener("loadingdone", later);
    this.asleep = false;
    this.soon();
    return () => {
      this.asleep = true;
      forget();
      document.fonts?.removeEventListener("loadingdone", later);
      window.clearTimeout(this.timer); cancelAnimationFrame(this.frame);
      this.timer = this.frame = 0;
    };
  }

  /** The note changed, or another page is seen. New pages, another order and other papers are shown as soon as the paper has them. */
  update(note: PagedNote, current: number) {
    const before = this.note;
    this.note = note;
    this.current = current;
    if (this.asleep || (before.doc === note.doc && before.count === note.count && before.hidden === note.hidden && before.partial === note.partial)) return;
    if (this.structure(note) === this.structure(before) && note.count === before.count) { this.later(); return; }
    // Sheets which only changed places have the pages they had. The list shows it at once, and the paper a moment later.
    const lengths = lengthsOf(this.shown.pages);
    if (notebookSections(note.paged).every(({ id }) => lengths.has(id))) this.show({ pages: this.entries(lengths), paper: this.paper() });
    this.soon();
  }
  private structure({ paged, doc }: PagedNote) {
    return notebookSections(paged).map(s => s.id + ":" + (s.background ?? "")).join() + "|" + (doc.pageLayout?.background ?? "");
  }

  /** The pages in sight. */
  want(keys: ReadonlySet<string>) {
    this.wanted = new Set(keys);
    if (!this.asleep && keys.size) this.paintSoon();
  }

  private later() {
    if (this.asleep) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.look(), REST_MS);
  }
  private soon(until = performance.now() + AGREE_MS) {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const early = performance.now() < until;
      // The pencil which has just let go of a page may still count as on the glass.
      if (isWriting(this.canvas)) { if (early) this.soon(until); else this.later(); return; }
      const next = this.arrange(), before = lengthsOf(this.shown.pages);
      // Sheets are missing, or have other pages than before: the paper is still being laid out.
      if (early && ((this.shown.editable && !next.editable) || [...lengthsOf(next.pages)].some(([id, length]) => length !== (before.get(id) ?? length)))) {
        this.soon(until);
        return;
      }
      this.look(next);
    });
  }
  private look(next?: PagesShown) {
    // With the pencil on the glass nothing is looked at. It is tried again when it may have left.
    if (!next && isWriting(this.canvas)) { this.later(); return; }
    next ??= this.arrange();
    // Behind another note nothing has a place. It is looked at when it comes back in sight (`want`).
    this.taken = this.canvas.clientWidth ? { view: pageViewOf(this.canvas), blocks: this.measure(next) } : undefined;
    this.stale = new Set(next.looks.keys());
    if (next.pages !== this.shown.pages || next.paper !== this.shown.paper || next.editable !== this.shown.editable) this.show(next);
    this.paintSoon();
  }

  /** The pages as the paper has them. What did not change is the same object as before. */
  private arrange(): PagesShown {
    const { canvas, note: { doc, paged, count, partial }, shown } = this;
    const places = sheetPlaces(canvas, paged, count), lengths = partial ? undefined : sheetLengths(paged, places), sections = notebookSections(paged);
    const pages = lengths ? this.entries(lengths) : Array.from({ length: count }, (_, i): PageEntry => {
      const background = sections.findLast(({ id }) => (places.pages.get(id) ?? count) <= i)?.background ?? doc.pageLayout?.background;
      return { key: String(i), ...(background && { background }) };
    });
    return { editable: !!lengths, looks: shown?.looks ?? new Map(), pages: this.same(pages), paper: this.paper() };
  }
  private entries(lengths: ReadonlyMap<string, number>) {
    const { doc, paged } = this.note;
    return this.same(notebookSections(paged).flatMap(({ id, background = doc.pageLayout?.background }) =>
      Array.from({ length: lengths.get(id)! }, (_, leaf): PageEntry => ({ key: leaf ? id + ":" + leaf : id, id, ...(background && { background }) }))));
  }
  private same(pages: readonly PageEntry[]) {
    const old = this.shown?.pages;
    return old?.length === pages.length && pages.every(({ key, id, background }, i) => key === old[i].key && id === old[i].id && background === old[i].background) ? old : pages;
  }
  private paper(): PagePaper {
    const { canvas, note: { doc }, shown } = this, { stride } = canvasSpace(canvas);
    const width = parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth, height = Number(canvas.dataset.pageHeight) || width * 1.414;
    const paper: PagePaper = { width, height, stride, layout: doc.pageLayout, title: doc.metadata.title }, old = shown?.paper;
    return old && old.width === width && old.height === height && old.stride === stride && old.title === paper.title && samePaper(old.layout, paper.layout) ? old : paper;
  }
  private measure({ pages, paper: { stride } }: PagesShown): PlacedBlock[][] {
    const space = canvasSpace(this.canvas), placed = pages.map(() => [] as PlacedBlock[]);
    for (const source of this.canvas.querySelectorAll<HTMLElement>(".page-flow " + isBlock)) {
      if (source.parentElement?.closest(isBlock)) continue;
      const { x, y, w, h } = space.box(source.getBoundingClientRect()), version = this.versions.get(source) ?? 0;
      for (let i = Math.max(0, Math.floor(y / stride)); i < placed.length && i * stride < y + h; i++) placed[i].push({ source, version, x, y: y - i * stride, w });
    }
    return placed;
  }
  private take(page: number): PageLook {
    const { view, blocks } = this.taken!;
    const marks = (layer: "background" | "foreground") => (view?.pageSlicesByLayer[layer].find(slice => slice.pageIndex === page)?.shapeIds ?? []).flatMap((id): PageMark[] => {
      const shape = view!.shapeById.get(id);
      if (!shape || this.note.hidden?.has(id)) return [];
      const read = shape.type === "chartShape" ? shape.props.sourceTableShapeId : undefined;
      return [{ shape, table: read ? (this.taken!.tables ??= createOverlayReferenceScope(view!.shapes).tablesById).get(read) ?? null : null }];
    });
    return { page, blocks: blocks[page] ?? [], under: marks("background"), over: marks("foreground"), assets: view?.assets ?? {} };
  }

  private paintSoon() { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.paint(); }); }
  private paint() {
    if (!this.taken) {
      // It was out of sight when it was looked at last.
      if (this.wanted.size && this.canvas.clientWidth) this.look();
      return;
    }
    const looks = new Map(this.shown.looks);
    const waiting = this.shown.pages.map((page, index) => ({ key: page.key, index }))
      .filter(({ key }) => this.wanted.has(key) && (this.stale.has(key) || !looks.has(key)))
      .sort((a, b) => Math.abs(a.index - this.current) - Math.abs(b.index - this.current));
    let drawn = 0;
    for (const { key, index } of waiting) {
      if (drawn === DRAWN_PER_FRAME) break;
      const before = looks.get(key), after = keepLook(before, this.take(index));
      this.stale.delete(key);
      if (after === before) continue;
      looks.delete(key); looks.set(key, after);
      drawn++;
    }
    if (drawn) {
      for (const key of looks.keys()) if (looks.size > KEPT_PICTURES && !this.wanted.has(key)) looks.delete(key);
      this.show({ looks });
    }
    if (drawn === DRAWN_PER_FRAME) this.paintSoon();
  }
}
