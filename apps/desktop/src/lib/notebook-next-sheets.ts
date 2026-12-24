import { createId } from "./id";
import { inlineNodesToPlainText, type OverlayShape, type PageBackground, type PageSectionBlock, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { hasPageSections, isPageSection, sectionsOf, type SectionRun } from "@/features/document/model/page-section";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { areSigmaDocumentsEquivalent } from "./document-equivalence";
import { convertToSections } from "./notebook";
import { areStructurallyEqual } from "./structural-equality";

/*
 * The sheets which come up below the last page while the user scrolls on. As long as nothing is on them, the note does
 * not have them: they are not saved, not counted, not shared, not printed, and no step of undo. The editor is given the
 * note with them (`withSheets`), and works on them as on any other page. Of what it makes of that, `takeSheets` puts
 * those into the note which have something on them now.
 */

/** A sheet without anything: its start in the body, and the paragraph on which a figure there can hang (`addSheet`). */
export interface BlankSheet { readonly section: string; readonly paragraph: string }
export const blankSheet = (): BlankSheet => ({ section: createId("page_section"), paragraph: createId("p") });

/** The starts of sheets which are only shown. */
const shownStarts = new WeakSet<object>();
/** Whether the sheet which begins with this block is only shown, and not in the note. */
export const isOnlyShown = (block: SigmaBlock) => shownStarts.has(block);

/** The blocks of a sheet stay the same ones, so that the page does not draw them anew. */
const made = new WeakMap<BlankSheet, { background?: PageBackground; blocks: SigmaBlock[] }>();
function blocksOf(sheet: BlankSheet, background: PageBackground | undefined): SigmaBlock[] {
  const known = made.get(sheet);
  if (known && known.background === background) return known.blocks;
  const start: PageSectionBlock = { type: "pageSection", id: sheet.section, ...(background && { background }) };
  const blocks: SigmaBlock[] = [start, known?.blocks[1] ?? { type: "paragraph", id: sheet.paragraph, children: [] }];
  shownStarts.add(start);
  made.set(sheet, { background, blocks });
  return blocks;
}

const shownNotes = new WeakMap<SigmaDocument, { sheets: readonly BlankSheet[]; shown: SigmaDocument }>();
const notes = new WeakMap<SigmaDocument, SigmaDocument>();

/** The note as the editor shows it: with those of the `sheets` at its end which it does not have. */
export function withSheets(note: SigmaDocument, sheets: readonly BlankSheet[]): SigmaDocument {
  if (!sheets.length) return note;
  const known = shownNotes.get(note);
  if (known && known.sheets.length === sheets.length && known.sheets.every((sheet, i) => sheet === sheets[i])) return known.shown;
  const own = pagesIn(note), blank = sheets.filter(sheet => !own.has(sheet)), broken = sheets.filter(({ paragraph }) => own.starts.has(paragraph));
  let shown = note;
  if (blank.length || broken.length) {
    const base = convertToSections(note), background = sectionsOf(base.content).at(-1)?.section.background;
    // The pages which it got from sheets keep the names they were shown with, and stay the same pages on the paper.
    const content = !broken.length ? base.content : base.content.map((block, i) => {
      const sheet = isPageSection(block) && broken.find(({ paragraph }) => base.content[i + 1]?.id === paragraph);
      return sheet ? { ...block, id: sheet.section } : block;
    });
    if (hasPageSections(base.content)) shown = { ...base, content: [...content, ...blank.flatMap(sheet => blocksOf(sheet, background))] };
  }
  shownNotes.set(note, { sheets, shown });
  if (shown !== note) notes.set(shown, note);
  return shown;
}

/** The note itself, of one which `withSheets` made. */
export const storedNote = (shown: SigmaDocument): SigmaDocument => notes.get(shown) ?? shown;

const startsIn = (content: readonly SigmaBlock[]) => new Set(content.filter(isPageSection).map(({ id }) => id));

/**
 * The pages of a note, to look up sheets in. A shared one of version 2.0 has no starts of pages, and gets a sheet as its
 * paragraph with a page break before it.
 */
export function pagesIn({ content }: SigmaDocument): { starts: ReadonlySet<string>; has(sheet: BlankSheet): boolean } {
  const starts = startsIn(content);
  if (!starts.size) for (const block of content) if (!isPageSection(block) && block.pagination?.break) starts.add(block.id);
  return { starts, has: ({ section, paragraph }) => starts.has(section) || starts.has(paragraph) };
}

export interface SheetChange {
  /** What was changed: the note as it is shown, or the note itself. */
  from: SigmaDocument;
  note: SigmaDocument;
  /** The sheets shown below the note, in order. One which is only coming up may be the last. */
  sheets: readonly BlankSheet[];
  /** How many of those which the note does not have it gets in any case: something new reaches there from above, or they were asked for. */
  reached?: number;
}

/**
 * The note after a change. A sheet stays when the change put something on it, with those above it. The others are left
 * out again, wherever they are by now. When nothing is left of the change, it is the same note.
 */
export function takeSheets(proposed: SigmaDocument, { from, note, sheets, reached = 0 }: SheetChange): SigmaDocument {
  const own = pagesIn(note), blank = sheets.filter(sheet => !own.has(sheet));
  if (proposed === from && !(reached && blank.length)) return note;
  /** The starts which the note got only to be shown with sheets (`convertToSections`). */
  const derived = from === note || hasPageSections(note.content) ? new Set<string>() : new Set([...startsIn(from.content)].filter(id => !blank.some(({ section }) => section === id)));
  if (!blank.length && !derived.size) return proposed;
  const named = namedIn(proposed, from, new Set([...blank.flatMap(sheet => [sheet.section, sheet.paragraph]), ...derived]));
  const runs = runsOf(proposed), before = runsOf(from);
  const used = blank.findLastIndex((sheet, i) => i < reached || named.has(sheet.section) || named.has(sheet.paragraph)
    || isWrittenOn(runs.get(sheet.section), sheet, before.get(sheet.section)?.section)) + 1;

  let next = used ? convertToSections(proposed) : proposed;
  // A sheet which something lies on before it was shown as a page.
  const missing = blank.slice(0, used).filter(sheet => !runs.has(sheet.section) && !before.has(sheet.section));
  if (missing.length) {
    const background = sectionsOf(next.content).at(-1)?.section.background;
    next = { ...next, content: [...next.content, ...missing.flatMap(sheet => blocksOf(sheet, background))] };
  }
  next = { ...next, content: leaveOut(next.content, blank.slice(used)).map(block => isOnlyShown(block) ? { ...block } : block) };
  if (!used && derived.size) next = withoutStarts(next, derived, named, note);
  return settle(next, note);
}

/** The note without sheets on which nothing is any more, as if they had never been written on. `before` is the note at that time. */
export function putBack(note: SigmaDocument, sheets: readonly BlankSheet[], before: SigmaDocument | undefined): SigmaDocument {
  const next = { ...note, content: leaveOut(note.content, sheets) };
  if (!before) return next;
  const derived = hasPageSections(before.content) ? new Set<string>() : startsIn(convertToSections(before).content);
  const bare = derived.size ? withoutStarts(next, derived, namedIn(next, before, derived), before) : next;
  return isSameNote(bare, before) ? before : bare;
}

/** The times at which it was saved do not count, nor an overlay on which nothing lies. The strokes do. */
const isSameNote = (a: SigmaDocument, b: SigmaDocument) => areStructurallyEqual(a.ink, b.ink) && areSigmaDocumentsEquivalent(untimed(a), untimed(b));
function untimed(note: SigmaDocument): SigmaDocument {
  if (!note.pageLayout?.overlay) return note;
  const { overlay, ...layout } = note.pageLayout;
  return { ...note, pageLayout: overlay.overlaySnapshot?.shapes.length ? { ...layout, overlay: { ...overlay, updatedAt: undefined } } : layout };
}

/**
 * What is on a sheet of the note. An empty text box is there while its first letter is awaited, and goes when none
 * comes (`use-text-boxes.ts`). `lies` tells whether a figure lies there which hangs on nothing of the sheet.
 */
export function whatIsOn(note: SigmaDocument, sheet: BlankSheet, lies: (shape: OverlayShape) => boolean = () => false): "nothing" | "box" | "something" {
  if (isWrittenOn(runsOf(note).get(sheet.section) ?? sectionsOf(convertToSections(note).content).find(({ blocks }) => blocks[0]?.id === sheet.paragraph), sheet)) return "something";
  const ids = new Set([sheet.section, sheet.paragraph]), names = (value: unknown) => namedBy(value, undefined, ids).size > 0;
  if (names(note.comments) || names(note.ink)) return "something";
  const there = (note.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).filter(shape => shape.type !== "inkLayer" && (names(shape) || lies(shape)));
  return !there.length ? "nothing" : there.every(isEmptyBox) ? "box" : "something";
}

function isEmptyBox(shape: OverlayShape): boolean {
  return shape.type === "text" && shape.props.blocks.every(block => "children" in block && Array.isArray(block.children) && !inlineNodesToPlainText(block.children).trim());
}

const runsOf = (doc: SigmaDocument) => new Map(sectionsOf(doc.content).map(run => [run.section.id, run]));

/** Whether the body of the sheet has more in it than it was made with, or its paper was chosen. */
function isWrittenOn(run: SectionRun | undefined, sheet: BlankSheet, start?: PageSectionBlock): boolean {
  return !!run && (!!start && !areStructurallyEqual(run.section, start) || run.blocks.some(block => !isBlank(block, sheet)));
}

function isBlank(block: SigmaBlock, sheet: BlankSheet): boolean {
  if (block.id !== sheet.paragraph || block.type !== "paragraph") return false;
  const { type, id, children, pagination, ...look } = block;
  void type; void id;
  // The break is the start of the page (`pagesIn`).
  return children.every(child => child.type === "text" && !child.text) && Object.entries(pagination ?? {}).every(([key, value]) => key === "break" || value === undefined)
    && Object.values(look).every(value => value === undefined);
}

function leaveOut(content: SigmaBlock[], sheets: readonly BlankSheet[]): SigmaBlock[] {
  return content.filter(block => !sheets.some(sheet => block.id === sheet.section || isBlank(block, sheet)));
}

/** Without the starts of `derived`, when there are no others and nothing hangs on them. */
function withoutStarts(next: SigmaDocument, derived: ReadonlySet<string>, named: ReadonlySet<string>, { version }: SigmaDocument): SigmaDocument {
  const plain = next.content.every(block => !isPageSection(block) || derived.has(block.id) && !block.background);
  if (!plain || [...derived].some(id => named.has(id))) return next;
  const bare = { ...next, content: next.content.filter(block => !isPageSection(block)) };
  return { ...bare, version: requiredSigmaDocVersion({ ...bare, version }) };
}

/** What is the same as in the note is the same object. */
function settle(next: SigmaDocument, note: SigmaDocument): SigmaDocument {
  const content = next.content.length === note.content.length && next.content.every((block, i) => block === note.content[i]) ? note.content : next.content;
  const settled = content === next.content ? next : { ...next, content };
  const fields = new Set([...Object.keys(settled), ...Object.keys(note)]) as Set<keyof SigmaDocument>;
  return [...fields].every(field => settled[field] === note[field]) ? note : settled;
}

/** Which of the `ids` are named by what is new in `next`: by a stroke, a figure, a comment or another block. */
function namedIn(next: SigmaDocument, before: SigmaDocument, ids: ReadonlySet<string>): Set<string> {
  const { content, ...rest } = next, others = content.filter(({ id }) => !ids.has(id));
  return new Set([...namedBy(rest, before, ids), ...namedBy(others, before.content, ids)]);
}

function namedBy(value: unknown, before: unknown, ids: ReadonlySet<string>, found = new Set<string>()): Set<string> {
  if (value === before) return found;
  if (typeof value === "string") {
    if (ids.has(value)) found.add(value);
  } else if (Array.isArray(value)) {
    const old = Array.isArray(before) ? before : [], kept = new Set<unknown>(old);
    const fresh = value.filter(child => !kept.has(child));
    const byId = fresh.length && old.length ? new Map(old.map(child => [idOf(child), child])) : undefined;
    for (const child of fresh) namedBy(child, idOf(child) === undefined ? undefined : byId?.get(idOf(child)), ids, found);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) namedBy(child, (before as Record<string, unknown> | undefined)?.[key], ids, found);
  }
  return found;
}
const idOf = (value: unknown) => value !== null && typeof value === "object" ? (value as { id?: unknown }).id : undefined;
