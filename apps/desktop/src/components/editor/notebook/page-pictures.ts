import { createOverlayReferenceScope, type OverlayShape, type PageBackground, type PageLayout, type SigmaDocument, type SigmaTableSpec } from "@/features/document";
import { notebookSections } from "@/lib/notebook";
import { sheetLengths } from "@/lib/notebook-pages";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { canvasSpace, sheetPlaces } from "./ink-geometry";
import { partAround, partsOnPages, type PagePart } from "./page-parts";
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
/** The name of a page in the list: its section, and how many pages further down it is. It stays when sheets change places. */
export const pageKey = (section: string, leaf: number) => leaf ? section + ":" + leaf : section;
/** What all pages have in common. It stays the same object while strokes are written. */
export interface PagePaper { width: number; height: number; stride: number; layout?: PageLayout; title: string }
export interface PageMark { shape: OverlayShape; /** The table a chart reads. */ table: SigmaTableSpec | null }
/** What is on one page. Its lists stay the same objects while nothing in them changes, so that only changed pages are drawn. */
export interface PageLook {
  page: number; text: readonly PagePart[]; under: readonly PageMark[]; over: readonly PageMark[];
  assets: ResolvedOverlayView["assets"];
}
export interface PagesShown { pages: readonly PageEntry[]; editable: boolean; paper: PagePaper }

/** The paper has come to rest: this long nothing was written, typed or moved. */
const REST_MS = 450;
/** While pages are added, moved or taken away, the paper and the note do not agree for a moment. */
const AGREE_MS = 600;
const DRAWN_PER_FRAME = 3;
const KEPT_PICTURES = 24;

/** How the paper divides a part among its pages: which of its blocks were moved on, and how much is seen of those which are cut. */
function divided(part: HTMLElement) {
  const cut = (el: HTMLElement) => Math.round(parseFloat(el.style.getPropertyValue("--text-flow-box-fragment-visible-height")) || 0);
  return [cut(part), ...Array.from(part.querySelectorAll<HTMLElement>("[data-flow-dy], [data-box-fragment-source-id]"),
    el => [el.dataset.flowDx, el.dataset.flowDy].map(by => Math.round(Number(by) || 0)) + "/" + cut(el))].join();
}
/** Everything of the layout but what lies on the paper, which changes with each stroke. */
function samePaper(a: PageLayout | undefined, b: PageLayout | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)] as (keyof PageLayout)[])].every(key => key === "overlay" || a[key] === b[key]);
}
const near = (a: number, b: number) => Math.abs(a - b) < .5;
const sameCut = (a: PagePart["cut"], b: PagePart["cut"]) => !a || !b ? a === b : near(a.from, b.from) && near(a.height, b.height) && a.ends === b.ends;
const samePart = (a: PagePart, b: PagePart) => a.source === b.source && a.version === b.version && near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w)
  && sameCut(a.cut, b.cut) && a.font === b.font && a.text?.headingNumbers === b.text?.headingNumbers && a.text?.mathFractionSizing === b.text?.mathFractionSizing;
const sameText = (a: readonly PagePart[], b: readonly PagePart[]) => a.length === b.length && a.every((part, i) => samePart(part, b[i]));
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
  const text = sameText(before.text, after.text) ? before.text : after.text;
  const under = sameMarks(before, after, "under") ? before.under : after.under;
  const over = sameMarks(before, after, "over") ? before.over : after.over;
  return before.page === after.page && text === before.text && under === before.under && over === before.over ? before
    : { ...after, text, under, over };
}

function paperOf(canvas: HTMLElement, doc: SigmaDocument): PagePaper {
  const width = parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth, height = Number(canvas.dataset.pageHeight) || width * 1.414;
  return { width, height, stride: canvasSpace(canvas).stride, layout: doc.pageLayout, title: doc.metadata.title };
}

// createOverlayPageSlices stores only non-empty pages, sorted by page number.
function shapesOnPage(slices: ResolvedOverlayView["pageSlicesByLayer"]["foreground"], page: number) {
  let lo = 0, hi = slices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, slice = slices[mid];
    if (slice.pageIndex === page) return slice.shapeIds;
    if (slice.pageIndex < page) lo = mid + 1;
    else hi = mid;
  }
  return [];
}

interface Taken { view?: ResolvedOverlayView; text: PagePart[][]; tables?: ReadonlyMap<string, SigmaTableSpec> }
function lookAt(page: number, taken: Taken, hidden?: ReadonlySet<string>): PageLook {
  const { view, text } = taken;
  const marks = (layer: "background" | "foreground") => (view ? shapesOnPage(view.pageSlicesByLayer[layer], page) : []).flatMap((id): PageMark[] => {
    const shape = view!.shapeById.get(id);
    if (!shape || hidden?.has(id)) return [];
    const read = shape.type === "chartShape" ? shape.props.sourceTableShapeId : undefined;
    return [{ shape, table: read ? (taken.tables ??= createOverlayReferenceScope(view!.shapes).tablesById).get(read) ?? null : null }];
  });
  return { page, text: text[page] ?? [], under: marks("background"), over: marks("foreground"), assets: view?.assets ?? {} };
}
/** Where the canvas is seen, and how large. */
function seenAt(canvas: HTMLElement) {
  const { left, top, width } = canvas.getBoundingClientRect();
  return [left, top, width].join();
}
/** The first page as the paper has it now: the cover of the note. */
export const firstPage = (canvas: HTMLElement, doc: SigmaDocument, hidden?: ReadonlySet<string>) =>
  ({ paper: paperOf(canvas, doc), look: lookAt(0, { view: pageViewOf(canvas), text: partsOnPages(canvas, 1) }, hidden) });

/**
 * The small pictures of the pages, made from what the paper shows. They are looked at anew once the paper has come to
 * rest, never while the pencil is on the glass, and only the pages in sight are drawn, a few in a frame: writing goes
 * on beside the list as without it.
 */
export class PagePictures {
  private shown: PagesShown;
  private readonly indices = new Map<string, number>();
  private readonly looks = new Map<string, PageLook>();
  private readonly cells = new Map<string, Set<() => void>>();
  private readonly listeners = new Set<() => void>();
  /** What the looks are taken from: the paper at one moment. */
  private taken?: Taken;
  /** Where the canvas was when that began. */
  private from = "";
  private stale = new Set<string>();
  private wanted = new Set<string>();
  private readonly versions = new WeakMap<Element, number>();
  private current = 0;
  private timer = 0;
  private frame = 0;
  private asleep = true;

  constructor(readonly canvas: HTMLElement, private note: PagedNote) {
    this.shown = this.arrange();
    this.indexPages();
  }

  private indexPages() {
    this.indices.clear();
    this.shown.pages.forEach(({ key }, index) => this.indices.set(key, index));
  }

  // A frame that fills or evicts a picture wakes just that cell, not the whole grid.
  picture(key: string) { return this.looks.get(key); }
  subscribePicture(key: string, changed: () => void) {
    const listeners = this.cells.get(key) ?? new Set<() => void>();
    listeners.add(changed);
    this.cells.set(key, listeners);
    return () => {
      listeners.delete(changed);
      if (!listeners.size) this.cells.delete(key);
    };
  }

  readonly get = () => this.shown;
  readonly subscribe = (changed: () => void) => { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; };
  private show(next: Partial<PagesShown>) {
    const pages = this.shown.pages;
    this.shown = { ...this.shown, ...next };
    if (this.shown.pages !== pages) this.indexPages();
    for (const changed of this.listeners) changed();
  }

  /** Notes which parts of the text change. The paper writes the place of every block anew with each stroke, which changes nothing that is seen of it. */
  watch(): () => void {
    const flow = this.canvas.querySelector(".page-flow");
    const text = new MutationObserver(records => {
      for (const { type, target, attributeName } of records) {
        if (type === "attributes" && (attributeName === "style" || attributeName?.startsWith("data-flow")) && (target as Element).matches("[data-sigma-doc-id]:not([data-flow-unit-id])")) continue;
        const part = partAround(target);
        if (part) this.versions.set(part, (this.versions.get(part) ?? 0) + 1);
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
  private look(arranged?: PagesShown) {
    // With the pencil on the glass nothing is looked at. It is tried again when it may have left.
    if (!arranged && isWriting(this.canvas)) { this.later(); return; }
    const next = arranged ?? this.arrange();
    // Behind another note nothing has a place. It is looked at when it comes back in sight (`want`).
    const taken = this.canvas.clientWidth ? { view: pageViewOf(this.canvas), text: partsOnPages(this.canvas, next.pages.length) } : undefined;
    // A paper which glides (beside the opening list, or to another zoom) does so in WebKit also between two looks of one frame. What was
    // read last is then beside its place, the more so the further down it is. It is looked at again once it rests: until then the pictures stay.
    if (seenAt(this.canvas) !== this.from) { this.later(); if (!arranged) return; }
    this.taken = taken;
    this.stale = new Set(this.looks.keys());
    if (next.pages !== this.shown.pages || next.paper !== this.shown.paper || next.editable !== this.shown.editable) this.show(next);
    this.paintSoon();
  }

  /** The pages as the paper has them. What did not change is the same object as before. */
  private arrange(): PagesShown {
    const { canvas, note: { doc, paged, count, partial } } = this;
    this.from = seenAt(canvas);
    const places = sheetPlaces(canvas, paged, count), lengths = partial ? undefined : sheetLengths(paged, places), sections = notebookSections(paged);
    const pages = lengths ? this.entries(lengths) : Array.from({ length: count }, (_, i): PageEntry => {
      const background = sections.findLast(({ id }) => (places.pages.get(id) ?? count) <= i)?.background ?? doc.pageLayout?.background;
      return { key: String(i), ...(background && { background }) };
    });
    return { editable: !!lengths, pages: this.same(pages), paper: this.paper() };
  }
  private entries(lengths: ReadonlyMap<string, number>) {
    const { doc, paged } = this.note;
    return this.same(notebookSections(paged).flatMap(({ id, background = doc.pageLayout?.background }) =>
      Array.from({ length: lengths.get(id)! }, (_, leaf): PageEntry => ({ key: pageKey(id, leaf), id, ...(background && { background }) }))));
  }
  private same(pages: readonly PageEntry[]) {
    const old = this.shown?.pages;
    return old?.length === pages.length && pages.every(({ key, id, background }, i) => key === old[i].key && id === old[i].id && background === old[i].background) ? old : pages;
  }
  private paper(): PagePaper {
    const paper = paperOf(this.canvas, this.note.doc), old = this.shown?.paper;
    return old && old.width === paper.width && old.height === paper.height && old.stride === paper.stride && old.title === paper.title && samePaper(old.layout, paper.layout) ? old : paper;
  }
  private take(page: number): PageLook {
    const look = lookAt(page, this.taken!, this.note.hidden);
    return { ...look, text: look.text.map(part => part.source instanceof HTMLElement
      ? { ...part, version: (this.versions.get(partAround(part.source)!) ?? 0) + " " + divided(part.source) } : part) };
  }

  private paintSoon() { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.paint(); }); }
  private paint() {
    if (!this.taken) {
      // It was out of sight when it was looked at last.
      if (this.wanted.size && this.canvas.clientWidth) this.look();
      return;
    }
    const looks = this.looks, changed: string[] = [];
    const waiting = Array.from(this.wanted).flatMap(key => {
      const index = this.indices.get(key);
      return index !== undefined && (this.stale.has(key) || !looks.has(key)) ? [{ key, index }] : [];
    }).sort((a, b) => Math.abs(a.index - this.current) - Math.abs(b.index - this.current) || a.index - b.index);
    for (const { key, index } of waiting) {
      if (changed.length === DRAWN_PER_FRAME) break;
      const before = looks.get(key), after = keepLook(before, this.take(index));
      this.stale.delete(key);
      if (after === before) continue;
      looks.delete(key); looks.set(key, after);
      changed.push(key);
    }
    if (changed.length === DRAWN_PER_FRAME) this.paintSoon();
    for (const key of looks.keys()) {
      if (looks.size <= KEPT_PICTURES) break;
      if (!this.wanted.has(key)) { looks.delete(key); changed.push(key); }
    }
    for (const key of changed) this.cells.get(key)?.forEach(notify => notify());
  }
}
