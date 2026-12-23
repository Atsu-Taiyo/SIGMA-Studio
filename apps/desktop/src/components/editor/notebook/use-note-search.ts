import { useEffect, useMemo, useRef, useState } from "react";
import { isOverlayRichTextShape } from "@/features/drawing";
import type { SigmaDocument } from "@/features/document";
import { textRuns } from "../page-canvas/block-text-dom";
import { findBlockElement, findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { shownClientRects } from "../page-canvas/layout-snapshot";
import { scrollToShownElement } from "../page-canvas/visible-block-pieces";
import { canvasSpace } from "./ink-geometry";
import { afterReplacing, asOnPaper, findInNote, replaceInNote, sameHit, type HiddenParts, type Hit } from "./note-search";
import { fittedBox, followsItsText, textOfBox, type BoxSize } from "./text-format";
import { textBoxRoom } from "./use-text-boxes";

/** What each line of a box is drawn as (`OverlayTextBlocksView`, and the editor of a box). */
const BOX_LINES = "p,h1,h2,h3,pre,[data-sigma-doc-list-item-text]";

const lineOf = (canvas: HTMLElement, { blockId, box, line }: Hit) =>
  box ? textOfBox(canvas, box)?.querySelectorAll<HTMLElement>(BOX_LINES)[line] : findBlockElement(canvas, blockId) ?? undefined;

/** The letters of a hit in its line, where they still are the ones which are looked for. */
function lettersIn(line: HTMLElement, { offset, box }: Hit, query: string): Range | undefined {
  if (offset === undefined) return;
  const own = !box && line.dataset.sigmaDocId !== undefined, range = document.createRange();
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

/** A hit as it lies on the paper: a box as a whole, for that is what lies beside the lines of the body. */
function placeOf(canvas: HTMLElement, hit: Hit, query: string): DOMRect | undefined {
  if (hit.box) return findOverlayShapeElement(canvas, hit.box)?.getBoundingClientRect();
  const line = lineOf(canvas, hit);
  return line && shownClientRects(line, lettersIn(line, hit, query)?.getBoundingClientRect())[0];
}

interface Shown { hit: Hit; index: number; query: string }
/** The words are marked here, in the space of the paper. `now`: the one which is shown, and replaced next. */
export interface FoundMark { x: number; y: number; w: number; h: number; now: boolean }
const sameMarks = (a: readonly FoundMark[], b: readonly FoundMark[]) => a.length === b.length && a.every((mark, i) => mark.now === b[i].now
  && (["x", "y", "w", "h"] as const).every(side => Math.abs(mark[side] - b[i][side]) < .1));

/**
 * The search of a note on the iPad: the words in the body and in the boxes on the paper, one after the other from the
 * top. The one which is shown has a mark of its own, for that is the one which is replaced.
 */
export function useNoteSearch({ canvas, doc, query: typed, hidden, commit, select, replaced }: {
  canvas: HTMLElement; doc: SigmaDocument; query: string; hidden: HiddenParts;
  commit(change: (doc: SigmaDocument) => SigmaDocument, options?: { coalesce: true }): boolean;
  /** The block of the body in which something is shown. */
  select(blockId: string): void;
  /** All were replaced at once. */
  replaced(count: number): void;
}) {
  const query = typed.trim(), { blocks, shapes } = hidden;
  const hits = useMemo(() => findInNote(doc, query, { blocks, shapes }), [doc, query, blocks, shapes]);
  const [at, setAt] = useState<Shown>();
  const [marks, setMarks] = useState<readonly FoundMark[]>([]);
  const goThere = useRef(false);
  const order = () => asOnPaper(hits, hit => placeOf(canvas, hit, query));
  const current = (all: readonly Hit[]) => at ? all.findIndex(hit => sameHit(hit, at.hit)) : -1;
  const show = (next: Omit<Shown, "query"> | undefined) => {
    goThere.current = !!next;
    setAt(next && { ...next, query });
    if (next && !next.hit.box) select(next.hit.blockId);
  };

  useEffect(() => {
    let frame = 0;
    const mark = () => {
      frame = 0;
      const all = order(), found = current(all);
      // Its words are gone, as after an undo: what has come to its place is the one now.
      const index = found < 0 && at?.query === query ? Math.min(at.index, all.length - 1) : found, now = all[index] as Hit | undefined;
      if (at && (at.hit !== now || at.index !== index || at.query !== query)) setAt(now && { hit: now, index, query });
      const space = canvasSpace(canvas);
      // In the body the editor marks all of them (`search-highlight-extension.ts`).
      const next = hits.filter(hit => hit.box || hit === now).flatMap(hit => {
        const line = lineOf(canvas, hit), letters = line && lettersIn(line, hit, query);
        return letters ? piecesOf(line, letters).map(piece => ({ ...space.box(piece), now: hit === now })) : [];
      });
      setMarks(before => sameMarks(before, next) ? before : next);
      const line = now && lineOf(canvas, now), letters = line && lettersIn(line, now, query);
      // The paper does not have the change yet.
      if (!goThere.current || !line || (now.offset !== undefined && !letters)) return;
      goThere.current = false;
      scrollToShownElement(line, "smooth", "center", letters?.getBoundingClientRect());
    };
    const soon = () => { frame ||= requestAnimationFrame(mark); };
    soon();
    // The paper draws a change a little later, and the words are somewhere else then.
    const paper = new MutationObserver(soon), size = new ResizeObserver(soon);
    paper.observe(canvas, { childList: true, characterData: true, subtree: true });
    size.observe(canvas);
    return () => { paper.disconnect(); size.disconnect(); cancelAnimationFrame(frame); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `order` and `current` are made of these.
  }, [canvas, hits, at, query]);

  const step = (by: 1 | -1) => {
    const all = order(), now = current(all), index = now < 0 ? (by > 0 ? 0 : all.length - 1) : (now + by + all.length) % all.length;
    if (all.length) show({ hit: all[index], index });
  };
  /** Goes to the first one from there on which can be replaced. */
  const toReplace = (all: readonly Hit[], from: number) => {
    const can = [...all.keys()].filter(i => !all[i].fixed), index = can.find(i => i >= from) ?? can[0];
    if (index !== undefined) show({ hit: all[index], index });
  };
  /** Asked before: the boxes whose words change become as large as their text is drawn then, in the same step of undo. */
  const boxesFollow = (changed: readonly Hit[]) => {
    const ids = new Set(changed.map(hit => hit.box)), sizes = new Map<string, BoxSize>();
    const follows = (doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).flatMap(box => ids.has(box.id) && isOverlayRichTextShape(box) ? [[box.id, followsItsText(canvas, box)] as const] : []);
    const fit = () => {
      const now = new Map(sizes);
      sizes.clear();
      commit(d => fittedBox(d, now, x => textBoxRoom(x, d.pageLayout)), { coalesce: true });
    };
    return () => follows.forEach(([id, follow]) => follow?.(size => {
      if (!sizes.size) requestAnimationFrame(fit);
      sizes.set(id, { ...sizes.get(id), ...size });
    }));
  };
  return {
    marks,
    matches: hits.length,
    /** Which one of them is shown, from 1. */
    at: at?.query === query && hits.length ? at.index + 1 : undefined,
    next: () => step(1),
    previous: () => step(-1),
    /** Something can be replaced. */
    replaces: hits.some(hit => !hit.fixed),
    /** Shows what would be replaced first. */
    begin: () => { if (!at) toReplace(order(), 0); },
    /** Only what is shown is replaced. Where nothing is, the first press shows it. */
    replace: (by: string) => {
      const all = order(), now = current(all), hit = all[now] as Hit | undefined;
      if (!hit || hit.fixed) { toReplace(all, now + 1); return; }
      const follow = boxesFollow([hit]);
      if (!commit(d => replaceInNote(d, query, by, { only: hit }))) return;
      follow();
      show(afterReplacing(all, hit, query, by));
    },
    replaceAll: (by: string) => {
      const changed = hits.filter(hit => !hit.fixed), follow = boxesFollow(changed);
      if (!changed.length || !commit(d => replaceInNote(d, query, by, { hidden }))) return;
      follow();
      show(undefined);
      replaced(changed.length);
    },
  };
}
