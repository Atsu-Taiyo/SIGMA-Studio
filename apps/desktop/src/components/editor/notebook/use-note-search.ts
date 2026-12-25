import { useEffect, useMemo, useRef, useState } from "react";
import { isOverlayRichTextShape } from "@/features/drawing";
import type { SigmaDocument } from "@/features/document";
import { textRuns } from "../page-canvas/block-text-dom";
import { blockElementFinder, findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { shownClientRects } from "../page-canvas/layout-snapshot";
import { scrollToShownElement } from "../page-canvas/visible-block-pieces";
import { canvasSpace } from "./ink-geometry";
import { afterReplacing, asOnPaper, findInNote, firstFrom, replaceInNote, sameHit, type HiddenParts, type Hit } from "./note-search";
import { pageFigureBounds } from "./page-view";
import { scrollToArea } from "./reference-places";
import { textOfBox } from "./text-format";
import { useBoxSizes } from "./use-box-sizes";

/** What each line of a box is drawn as (`OverlayTextBlocksView`, and the editor of a box). */
const BOX_LINES = "p,h1,h2,h3,pre,[data-sigma-doc-list-item-text]";

/** The letters of a hit in its line, where they still are the ones which are looked for. `range` is one for all hits, measured before the next (`glyphRect`). */
function lettersIn(line: HTMLElement, { offset, box }: Hit, query: string, range: Range): Range | undefined {
  if (offset === undefined) return;
  const own = !box && line.dataset.sigmaDocId !== undefined;
  let end = 0, text = "";
  for (const run of textRuns(line)) {
    // A list item holds the items under it, and a frame what is in it.
    if (own && run.parentElement?.closest("[data-sigma-doc-id]") !== line) continue;
    const from = Math.max(0, offset - end), to = Math.min(run.length, offset + query.length - end);
    end += run.length;
    if (from >= to) continue;
    if (!text) range.setStart(run, from);
    range.setEnd(run, to);
    text += run.data.slice(from, to);
  }
  return text === query ? range : undefined;
}

/** Where they are drawn on the screen, one piece for each line of the paper. */
function piecesOf(line: HTMLElement, letters: Range): DOMRect[] {
  const pieces: DOMRect[] = [];
  for (const rect of Array.from(letters.getClientRects()).filter(rect => rect.width > 0)) {
    const last = pieces.at(-1);
    // The format may change in the middle of the words.
    if (last && Math.abs(last.top - rect.top) < rect.height / 2) {
      const left = Math.min(last.left, rect.left), top = Math.min(last.top, rect.top);
      pieces[pieces.length - 1] = new DOMRect(left, top, Math.max(last.right, rect.right) - left, Math.max(last.bottom, rect.bottom) - top);
    } else pieces.push(rect);
  }
  return pieces.flatMap(piece => shownClientRects(line, piece));
}

/** The paper as it is drawn now. Its lines are looked up once, and one range measures all of them. */
function readPaper(canvas: HTMLElement, query: string) {
  const space = canvasSpace(canvas), range = document.createRange(), blockOf = blockElementFinder(canvas);
  /** Of the boxes only those near the pages in sight are drawn. */
  const lineOf = ({ blockId, box, line }: Hit) =>
    box ? textOfBox(canvas, box)?.querySelectorAll<HTMLElement>(BOX_LINES)[line] : blockOf(blockId) ?? undefined;
  const lettersOf = (line: HTMLElement, hit: Hit) => lettersIn(line, hit, query, range);
  return {
    space, lineOf, lettersOf,
    /** Where a hit lies in the note: a box as a whole, for that is what lies beside the lines of the body. */
    place(hit: Hit) {
      const bounds = hit.box ? pageFigureBounds(canvas, hit.box) : undefined;
      if (bounds) return { top: bounds.y, left: bounds.x };
      const line = hit.box ? findOverlayShapeElement(canvas, hit.box) : lineOf(hit);
      const rect = line && (hit.box ? line.getBoundingClientRect() : shownClientRects(line, lettersOf(line, hit)?.getBoundingClientRect())[0]);
      const at = rect && space.box(rect);
      return at && { top: at.y, left: at.x };
    },
  };
}

interface Shown { hit: Hit; index: number; query: string }
/** The words are marked here, in the space of the paper. `now`: the one which is shown, and replaced next. */
export interface FoundMark { x: number; y: number; w: number; h: number; now: boolean }
const sameMarks = (a: readonly FoundMark[], b: readonly FoundMark[]) => a.length === b.length && a.every((mark, i) => mark.now === b[i].now
  && (["x", "y", "w", "h"] as const).every(side => Math.abs(mark[side] - b[i][side]) < .1));

/** The material which is looked through. */
export interface SearchedNote {
  doc: SigmaDocument; hidden: HiddenParts;
  /** The block which is selected: the search goes on from there. Something which is shown in the body selects its own. */
  selected: string | null;
  select(blockId: string): void;
}

/**
 * The search of a material: the words in the body and in the boxes on the paper, one after the other from the top.
 * The one which is shown has a mark of its own, for that is the one which is replaced.
 */
export function useNoteSearch({ canvas, doc, query: typed, hidden: { blocks, shapes, before }, selected, commit, select, replaced, bring }: SearchedNote & {
  canvas: HTMLElement; query: string;
  commit(change: (doc: SigmaDocument) => SigmaDocument, options?: { coalesce: true }): boolean;
  /** All were replaced at once. */
  replaced(count: number): void;
  /** Moves a board, which does not scroll, until this part of the screen is in sight. */
  bring?(part: DOMRect): void;
}) {
  const query = typed.trim();
  const hits = useMemo(() => findInNote(doc, query, { blocks, shapes, before }), [doc, query, blocks, shapes, before]);
  const [at, setAt] = useState<Shown>();
  const [marks, setMarks] = useState<readonly FoundMark[]>([]);
  const goThere = useRef(false);
  const current = (all: readonly Hit[]) => at ? all.findIndex(hit => sameHit(hit, at.hit)) : -1;
  /** All of them as they lie on the paper, and from which one the search goes on while none is shown. */
  const order = () => {
    const { space, place } = readPaper(canvas, query), all = asOnPaper(hits, place, space.stride);
    return { all, now: current(all), first: () => firstFrom(all, doc, selected, place) };
  };
  const show = (next: Omit<Shown, "query"> | undefined) => {
    goThere.current = !!next;
    setAt(next && { ...next, query });
    if (next && !next.hit.box) select(next.hit.blockId);
  };

  useEffect(() => {
    let frame = 0;
    const mark = () => {
      frame = 0;
      const { space, place, lineOf, lettersOf } = readPaper(canvas, query), all = asOnPaper(hits, place, space.stride), found = current(all);
      // Its words are gone, as after an undo: what has come to its place is the one now.
      const index = found < 0 && at?.query === query ? Math.min(at.index, all.length - 1) : found, now = all[index] as Hit | undefined;
      if (at && (at.hit !== now || at.index !== index || at.query !== query)) setAt(now && { hit: now, index, query });
      // In the body the editor marks all of them (`search-highlight-extension.ts`).
      const next = hits.filter(hit => hit.box || hit === now).flatMap(hit => {
        const line = lineOf(hit), letters = line && lettersOf(line, hit);
        return letters ? piecesOf(line, letters).map(({ left, top, width, height }) =>
          ({ x: (left - space.rect.left) / space.scale, y: (top - space.rect.top) / space.scale, w: width / space.scale, h: height / space.scale, now: hit === now })) : [];
      });
      setMarks(before => sameMarks(before, next) ? before : next);
      if (!goThere.current || !now) return;
      const line = lineOf(now), letters = line && lettersOf(line, now), far = !line && now.box ? pageFigureBounds(canvas, now.box) : undefined;
      // The box is drawn when its page is near, and is looked at again then.
      if (far) scrollToArea(canvas, { left: far.x, top: far.y, width: far.w, height: far.h }, "instant");
      // The paper does not have the change yet.
      if (!line || (now.offset !== undefined && !letters)) return;
      goThere.current = false;
      const part = letters?.getBoundingClientRect();
      if (bring) bring(part ?? line.getBoundingClientRect()); else scrollToShownElement(line, "smooth", "center", part);
    };
    const soon = () => { frame ||= requestAnimationFrame(mark); };
    soon();
    // The paper draws a change a little later, and the words are somewhere else then.
    const paper = new MutationObserver(soon), size = new ResizeObserver(soon);
    paper.observe(canvas, { childList: true, characterData: true, subtree: true });
    size.observe(canvas);
    return () => { paper.disconnect(); size.disconnect(); cancelAnimationFrame(frame); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `current` is made of these.
  }, [canvas, hits, at, query, bring]);

  const step = (by: 1 | -1) => {
    const { all, now, first } = order(), from = now < 0 ? first() - (by > 0 ? 1 : 0) : now, index = (from + by + all.length) % all.length;
    if (all.length) show({ hit: all[index], index });
  };
  /** Goes to the first one from there on which can be replaced. */
  const toReplace = (all: readonly Hit[], from: number) => {
    const can = [...all.keys()].filter(i => !all[i].fixed), index = can.find(i => i >= from) ?? can[0];
    if (index !== undefined) show({ hit: all[index], index });
  };
  const { changeText } = useBoxSizes(canvas, commit);
  /** The boxes in which some of the words are. */
  const boxesOf = (some: readonly Hit[]) => {
    const ids = new Set(some.map(hit => hit.box));
    return (doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).filter(isOverlayRichTextShape).filter(box => ids.has(box.id));
  };
  return {
    marks,
    matches: hits.length,
    /** Which one of them is shown, from 1. */
    at: at?.query === query && hits.length ? at.index + 1 : undefined,
    next: () => step(1),
    previous: () => step(-1),
    /** Something can be replaced. */
    can: hits.some(hit => !hit.fixed),
    /** Shows what would be replaced first. */
    begin: () => { if (!at) { const { all, first } = order(); toReplace(all, first()); } },
    /** Only what is shown is replaced. Where nothing is, the first press shows it. */
    replace: (by: string) => {
      const { all, now, first } = order(), hit = all[now] as Hit | undefined;
      if (!hit || hit.fixed) { toReplace(all, hit ? now + 1 : first()); return; }
      if (!changeText(boxesOf([hit]), d => replaceInNote(d, query, by, { only: hit }))) return;
      show(afterReplacing(all, hit, query, by));
    },
    replaceAll: (by: string) => {
      const changed = hits.filter(hit => !hit.fixed);
      if (!changed.length || !changeText(boxesOf(changed), d => replaceInNote(d, query, by, { hidden: { blocks, shapes } }))) return;
      show(undefined);
      replaced(changed.length);
    },
  };
}
