import { useMemo, useRef } from "react";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { countTextMatches } from "@/features/text-editing";

/** The search of the editor: the body only. */
export interface BodySearch {
  query: string;
  change(value: string): void;
  next(): void;
  previous(): void;
  matches: number;
}

const element = (canvas: HTMLElement, id: string) =>
  canvas.querySelector<HTMLElement>(`[data-overlay-shape-id="${CSS.escape(id)}"]`) ?? canvas.ownerDocument.getElementById(id);

/**
 * The search of a note on the iPad: the text of the body, and that of the text boxes on the paper. What is found is
 * gone through as it lies on the paper, from the top. A box found is selected and shown; a block of the body is
 * shown as the body's search shows it. Elsewhere (on a PC) the search stays that of the body.
 */
export function useNoteSearch({ enabled, doc, canvas, body, hidden, showBlock, showBox }: {
  enabled: boolean;
  doc: SigmaDocument;
  canvas: HTMLElement | null;
  body: BodySearch;
  /** What is not on the paper now, with parts of the problems hidden. It is not looked through. */
  hidden: { blocks: ReadonlySet<string>; shapes: ReadonlySet<string> };
  showBlock(id: string): void;
  showBox(id: string): void;
}): BodySearch {
  const shown = useRef<string | undefined>(undefined);
  const query = body.query.trim();
  const boxes = useMemo(() => {
    if (!enabled || !query) return [];
    return (doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).flatMap(shape => {
      if (shape.type !== "text" || hidden.shapes.has(shape.id)) return [];
      const count = countTextMatches(shape.props.blocks as SigmaBlock[], query);
      return count ? [{ id: shape.id, count }] : [];
    });
  }, [enabled, doc.pageLayout?.overlay?.overlaySnapshot?.shapes, query, hidden.shapes]);
  if (!enabled || !boxes.length || !canvas) return body;

  /** What is found, from the top of the paper. */
  const found = () => [
    ...doc.content.filter(block => countTextMatches([block], query, hidden.blocks) > 0).map(block => ({ id: block.id, box: false })),
    ...boxes.map(({ id }) => ({ id, box: true })),
  ].flatMap(hit => {
    const rect = element(canvas, hit.id)?.getBoundingClientRect();
    return rect ? [{ ...hit, top: rect.top, left: rect.left }] : [];
  }).sort((a, b) => a.top - b.top || a.left - b.left);
  const go = (step: 1 | -1) => {
    const hits = found();
    if (!hits.length) return;
    const at = hits.findIndex(hit => hit.id === shown.current);
    const hit = hits[at < 0 ? (step > 0 ? 0 : hits.length - 1) : (at + step + hits.length) % hits.length];
    shown.current = hit.id;
    if (hit.box) showBox(hit.id);
    else showBlock(hit.id);
  };
  return {
    ...body,
    matches: body.matches + boxes.reduce((sum, box) => sum + box.count, 0),
    next: () => go(1),
    previous: () => go(-1),
  };
}
