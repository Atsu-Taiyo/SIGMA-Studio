import { useEffect, useMemo, useRef, useState } from "react";
import { isOverlayRichTextShape } from "@/features/drawing";
import type { SigmaDocument } from "@/features/document";
import { textRuns } from "../page-canvas/block-text-dom";
import { blockElementFinder, findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { shownClientRects } from "../page-canvas/layout-snapshot";
import { scrollToShownElement } from "../page-canvas/visible-block-pieces";
import { markOver, piecesOf, sameMarks, type FoundMark } from "./found-marks";
import { areaOnScreen, writtenLines, type ReadHandwriting } from "./handwriting";
import { canvasSpace } from "./ink-geometry";
import { afterReplacing, asOnPaper, findInHandwriting, findInNote, firstFrom, replaceInNote, sameHit, type HiddenParts, type Hit } from "./note-search";
import { onPageView, pageFigureBounds } from "./page-view";
import { scrollToArea } from "./reference-places";
import { textOfBox } from "./text-format";
import { useBoxSizes } from "./use-box-sizes";
import { useHandwriting } from "./use-handwriting";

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
      const [words] = hit.ink ? writtenLines(canvas, hit.ink) : [];
      if (hit.ink) return words;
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

/** The material which is looked through. */
export interface SearchedNote {
  doc: SigmaDocument; hidden: HiddenParts;
  /** The block which is selected: the search goes on from there. Something which is shown in the body selects its own. */
  selected: string | null;
  select(blockId: string): void;
  /** Reads what is written by hand in it. Without this, handwriting is not looked through. */
  handwriting?: ReadHandwriting;
}

/**
 * The search of a material: the words in the body, in the boxes on the paper and in the handwriting, one after the other from the top.
 * The one which is shown has a mark of its own, for that is the one which is replaced.
 */
export function useNoteSearch({ canvas, doc, query: typed, hidden: { blocks, shapes, before }, selected, commit, select, handwriting, replaced, bring }: SearchedNote & {
  canvas: HTMLElement; query: string;
  commit(change: (doc: SigmaDocument) => SigmaDocument, options?: { coalesce: true }): boolean;
  /** All were replaced at once. */
  replaced(count: number): void;
  /** Moves a board, which does not scroll, until this part of the screen is in sight. */
  bring?(part: DOMRect): void;
}) {
  const query = typed.trim();
  const { sheets, reading } = useHandwriting({ canvas, doc, read: handwriting, on: !!query });
  const typedHits = useMemo(() => findInNote(doc, query, { blocks, shapes, before }), [doc, query, blocks, shapes, before]);
  const written = useMemo(() => findInHandwriting(sheets, query, { shapes, before }), [sheets, query, shapes, before]);
  const hits = useMemo(() => [...typedHits, ...written], [typedHits, written]);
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
    if (next && !next.hit.box && !next.hit.ink) select(next.hit.blockId);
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
      const next = hits.filter(hit => hit.box || hit.ink || hit === now).flatMap(hit => {
        const line = hit.ink ? undefined : lineOf(hit), letters = line && lettersOf(line, hit);
        const pieces = hit.ink ? writtenLines(canvas, hit.ink).map(area => areaOnScreen(space, area)) : letters ? piecesOf(line, letters) : [];
        return pieces.map(piece => markOver(piece, space, hit === now));
      });
      setMarks(before => sameMarks(before, next) ? before : next);
      if (!goThere.current || !now) return;
      if (now.ink) {
        const [area] = writtenLines(canvas, now.ink);
        goThere.current = !area;
        if (area && bring) bring(areaOnScreen(space, area)); else if (area) scrollToArea(canvas, area);
        return;
      }
      const line = lineOf(now), letters = line && lettersOf(line, now), far = !line && now.box ? pageFigureBounds(canvas, now.box) : undefined;
      // The box is drawn when its page is near, and is looked at again then.
      if (far && !bring) scrollToArea(canvas, { left: far.x, top: far.y, width: far.w, height: far.h }, "instant");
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
    // Strokes which are moved are the same elements as before.
    const leave = onPageView(canvas, soon);
    return () => { paper.disconnect(); size.disconnect(); leave(); cancelAnimationFrame(frame); };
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
    searching: reading,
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
