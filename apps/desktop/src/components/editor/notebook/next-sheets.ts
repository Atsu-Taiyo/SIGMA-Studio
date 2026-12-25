import type { OverlayShape, SigmaDocument } from "@/features/document";
import { getRotatedShapeVisualBounds, inkPoint, isBlankTextBox, isInk } from "@/features/drawing";
import { allInkStrokes, inkShapes } from "@/lib/notebook-ink";
import { blankSheet, pagesIn, putBack, takeSheets, whatIsOn, withSheets, type BlankSheet } from "@/lib/notebook-next-sheets";
import { pagesDownTo } from "@/lib/notebook-pages";

/** The pages as they are laid out, with the sheets which are shown below the note. */
export interface LaidOut {
  /** Pages which the text takes, and those down to the lowest figure. */
  text: number; figures: number;
  /** From one page to the next, and the height of one, at the size of the paper. */
  stride: number; height: number;
  /** The page on which each section starts, from 0. */
  starts: Readonly<Record<string, number>>;
  /** Strokes at the place where they are drawn. */
  drawn?(strokes: OverlayShape[], note: SigmaDocument): OverlayShape[];
}

export interface Taken {
  note: SigmaDocument;
  /** The note with nothing but the sheets which come into it for good, when something was put on them. */
  pages(): SigmaDocument | undefined;
  /** `after`: the note as it is now. A shared one can have given other names to what is new. */
  done(after: SigmaDocument): void;
}

const NONE: readonly BlankSheet[] = [];
/** A stroke kept through a crash comes back where it was written. Farther down than this its place is not known. */
const FAR_PAGES = 20;

/**
 * The sheets which the user has pulled up below the last page (`NextSheet.tsx`). The note does not have them as long as
 * nothing is on them (`lib/notebook-next-sheets.ts`). One which was written on stays known here: when that is undone, the
 * page is still in sight, and blank.
 */
export class NextSheets {
  /** Unknown until the paper is laid out. There are no sheets before that. */
  laid?: LaidOut;
  private docId?: string;
  private list = NONE;
  /** Every one there was. The paper can still show one which has gone a moment ago. */
  private readonly made = new Set<BlankSheet>();
  /** Sheets which came into the note for an empty text box, and the note before that. */
  private boxed?: { sheets: readonly BlankSheet[]; before: SigmaDocument };
  private readonly listeners = new Set<() => void>();

  constructor(private readonly note: () => SigmaDocument) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  /** In order, with those which the note has by now. */
  readonly get = (): readonly BlankSheet[] => this.docId === this.note().docId ? this.list : NONE;
  private set(list: readonly BlankSheet[]) {
    this.docId = this.note().docId;
    this.list = list;
    for (const listener of this.listeners) listener();
  }

  /** Those which the note does not have. */
  private blank(): readonly BlankSheet[] {
    const sheets = this.get(), own = sheets.length ? pagesIn(this.note()) : undefined;
    return own ? sheets.filter(sheet => !own.has(sheet)) : sheets;
  }
  /**
   * How many pages there are: of the text of the note alone, of the note, and with the sheets below it. Figures can make
   * more pages than the text.
   */
  pages(laid = this.laid): { text: number; own: number; all: number } {
    if (!laid) return { text: 1, own: 1, all: 1 };
    const has = this.made.size ? pagesIn(this.note()) : undefined, blank = this.blank().length;
    let { text } = laid;
    for (const sheet of this.made) if (!has!.has(sheet)) text = Math.min(text, laid.starts[sheet.section] ?? text);
    // Those which were written on a moment ago are not laid out yet.
    for (const sheet of this.get()) if (has!.has(sheet) && laid.starts[sheet.section] === undefined) text++;
    const own = Math.max(text, laid.figures);
    return { text, own, all: blank ? Math.max(own, text + blank) : own };
  }
  /** The page of a sheet (from 0), also of one which is not laid out yet: those come last, one below the other. */
  private pageOf({ section }: BlankSheet): number {
    const sheets = this.get();
    return this.laid?.starts[section] ?? this.pages().text + this.blank().length - sheets.length + sheets.findIndex(sheet => sheet.section === section);
  }

  /** Shows so many pages. Those of the note stay, whatever the number. */
  resize(wantedPages: number) {
    if (!this.laid) return;
    const { text, own } = this.pages(), blank = this.blank(), wanted = wantedPages > own ? wantedPages - text : 0;
    if (wanted < blank.length) {
      const gone = new Set(blank.slice(wanted));
      this.set(this.get().filter(sheet => !gone.has(sheet)));
    } else if (wanted > blank.length) {
      const more = Array.from({ length: wanted - blank.length }, blankSheet);
      for (const sheet of more) this.made.add(sheet);
      this.set([...this.get(), ...more]);
    }
  }
  clear() { if (this.get().length) this.set(NONE); }
  /** The sheet which is on a page (from 0). One which the note does not have is shown from now on, with those above it. */
  at(page: number): BlankSheet | undefined {
    const { own, all } = this.pages();
    if (!this.laid || page >= own + FAR_PAGES) return;
    if (page >= all) this.resize(page + 1);
    return this.get().find(sheet => this.pageOf(sheet) === page);
  }

  /** Somebody else took pages out of a shared note. Those are no sheets below it again. */
  left(before: SigmaDocument, after: SigmaDocument) {
    if (!this.get().length) return;
    const had = pagesIn(before), has = pagesIn(after), kept = this.get().filter(sheet => !had.has(sheet) || has.has(sheet));
    if (kept.length !== this.get().length) this.set(kept);
  }

  /** The note as it is shown. */
  shown(note: SigmaDocument): SigmaDocument { return withSheets(note, this.get()); }

  /**
   * The note after a change of `from`, which is the note or what is shown of it. `pages`: it has so many pages in any
   * case. `derived`: nobody put anything at a place on the paper. The change follows from another one, or is one of pages.
   */
  take(proposed: SigmaDocument, from: SigmaDocument, { pages = 0, derived }: { pages?: number; derived?: boolean } = {}): Taken {
    const note = this.note(), sheets = this.get();
    if (!sheets.length) return { note: proposed, pages: () => undefined, done: () => {} };
    const { text, own: count } = this.pages(), blank = this.blank(), own = pagesIn(note), { boxed } = this;
    const down = Math.max(pages, blank.length && !derived ? this.reaches(proposed, from, count) : 0);
    let next = takeSheets(proposed, { from, note, sheets, reached: down > count ? down - text : 0 });
    const left = boxed && this.whatIsOn(next, boxed.sheets.filter(own.has), boxed.before);
    // The box was left without a letter.
    if (left === "nothing") next = putBack(next, boxed!.sheets, boxed!.before);
    // Pages which were asked for are the whole change.
    const came = pages ? [] : blank.filter(pagesIn(next).has), put = this.whatIsOn(next, came, from);

    return { note: next, pages: () => put === "something" ? takeSheets(from, { from, note, sheets, reached: came.length }) : undefined, done: after => {
      const has = pagesIn(after), taken = pagesIn(next), before = pagesIn(from), wanted = pagesIn(proposed);
      const kept = sheets.filter(sheet => !(before.has(sheet) && !wanted.has(sheet)) && !(taken.has(sheet) && !has.has(sheet)));
      const fresh = kept.filter(sheet => has.has(sheet) && !own.has(sheet));
      if (fresh.length) this.boxed = put === "box" ? { sheets: fresh, before: note } : undefined;
      else if (left !== "box") this.boxed = undefined;
      if (kept.length !== sheets.length) this.set(kept);
    } };
  }

  /** The most that was put on any of the sheets since the note was as `before`, also from above. Undefined without sheets. */
  private whatIsOn(note: SigmaDocument, sheets: readonly BlankSheet[], before: SigmaDocument): ReturnType<typeof whatIsOn> | undefined {
    if (!sheets.length) return;
    const found = sheets.map(sheet => whatIsOn(note, sheet)), first = Math.min(...sheets.map(sheet => this.pageOf(sheet)));
    if (found.includes("something") || this.reaches(note, before, first, shape => !isBlankTextBox(shape))) return "something";
    return found.includes("box") || this.reaches(note, before, first) ? "box" : "nothing";
  }

  /** The page down to which something reaches that was put or moved there, when it is one after the first `count`. */
  private reaches(next: SigmaDocument, from: SigmaDocument, count: number, counts: (shape: OverlayShape) => boolean = () => true): number {
    const { laid } = this;
    if (!laid) return 0;
    const { stride } = laid;
    let page = 0;
    if (next.pageLayout?.overlay !== from.pageLayout?.overlay) {
      const downTo = (shape: OverlayShape) => { const { y, h } = getRotatedShapeVisualBounds(shape); return pagesDownTo(y + h, laid); };
      const before = new Map(figures(from).map(shape => [shape.id, shape]));
      for (const shape of figures(next)) {
        const down = downTo(shape), old = before.get(shape.id);
        if (down > Math.max(count, page) && counts(shape) && !(old && downTo(old) >= down)) page = down;
      }
    }
    if (next.ink !== from.ink) {
      const before = new Set<unknown>(allInkStrokes(from)), fresh = new Set(allInkStrokes(next).filter(stroke => !before.has(stroke)).map(({ id }) => id));
      const strokes = fresh.size ? inkShapes(next).filter(shape => fresh.has(shape.id)) : [];
      for (const stroke of laid.drawn?.(strokes, next) ?? strokes) {
        if (isInk(stroke)) for (const point of stroke.props.points) page = Math.max(page, Math.floor(inkPoint(stroke, point).y / stride) + 1);
      }
    }
    if (next.comments !== from.comments) {
      const before = new Set(from.comments);
      for (const thread of next.comments ?? []) if (!before.has(thread) && thread.anchor.type === "canvasRegion") {
        page = Math.max(page, Math.floor((thread.anchor.bounds.y + thread.anchor.bounds.h) / stride) + 1);
      }
    }
    return page > count ? page : 0;
  }
}

const figures = (note: SigmaDocument) => (note.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).filter(shape => shape.type !== "inkLayer" && !isInk(shape));
