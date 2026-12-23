import type { OverlayShape, SigmaDocument } from "@/features/document";
import { bodyBlocks, isPageSection } from "@/features/document/model/page-section";
import { isInk } from "@/features/drawing";
import { inkShapes } from "@/lib/notebook-ink";
import { sameValue } from "../model/value";

/** Whether a shared material has everything of a note, so that the note can go. A note with other text is one of its own. */
export function hasAllOf(material: SigmaDocument, note: SigmaDocument): boolean {
  const shapes = new Map(inkShapes(material).map(shape => [shape.id, shape])), blocks = new Map(bodyBlocks(material.content).map(block => [block.id, block]));
  // A note has its images inside, and the material names them.
  const drawn = (shape?: OverlayShape) => shape?.type === "image" ? { ...shape, props: { ...shape.props, src: "" } } : shape;
  const papers = ({ content, pageLayout }: SigmaDocument) => [pageLayout?.background ?? "none", ...content.map(block => isPageSection(block) ? block.background : undefined)];
  const have = new Set([undefined, ...papers(material)]);
  return inkShapes(note).every(shape => isInk(shape) ? shapes.has(shape.id) : sameValue(drawn(shapes.get(shape.id)), drawn(shape)))
    && bodyBlocks(note.content).every(block => sameValue(blocks.get(block.id), block))
    && papers(note).every(paper => have.has(paper))
    && (note.comments ?? []).every(({ id }) => material.comments?.some(comment => comment.id === id));
}
