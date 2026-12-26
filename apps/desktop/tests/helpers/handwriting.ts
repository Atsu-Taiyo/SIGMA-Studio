import { addStroke } from "../../src/components/editor/overlay-canvas/ink-overlay";
import type { SigmaBlock, SigmaDocument } from "../../src/features/document";
import { createBlankDocument } from "../../src/lib/blank-document";
import { allInkStrokes, createInkLine, mapInkStrokes } from "../../src/lib/notebook-ink";
import { parseSigmaDocument } from "../../src/lib/sigma-doc-schema";

/** 段落「a」「b」のノート。線は、書く道具と同じ部品で足す。線の ID は渡した名前のまま。 */
export function noteWithStrokes(...names: string[]): SigmaDocument {
  const paragraph = (id: string) => ({ type: "paragraph", id, children: [{ type: "text", text: id }] });
  return writeStrokes(parseSigmaDocument({
    ...createBlankDocument("手書き"), docId: "doc_note", version: "2.1", content: [{ type: "pageSection", id: "s0" }, paragraph("a"), paragraph("b")],
  }), ...names);
}

export function writeStrokes(document: SigmaDocument, ...names: string[]): SigmaDocument {
  return names.reduce((note, id, row) => {
    const points = Array.from({ length: 12 }, (_, k) => ({ x: 60 + k * 6, y: 80 + row * 12 + (k % 3), pressure: 0.5, time: k * 8 }));
    return addStroke(note, { ...createInkLine(points, "pen", "#222222", 2), id });
  }, document);
}

export const eraseStrokes = (document: SigmaDocument, ...names: string[]): SigmaDocument =>
  mapInkStrokes(document, (stroke) => names.includes(stroke.id) ? null : stroke);

export const strokeNames = (document: SigmaDocument): string[] => allInkStrokes(document).map(({ id }) => id);

/** 本文の段落 `id` の文字だけを変える。 */
export const writeText = (document: SigmaDocument, id: string, text: string): SigmaDocument => ({
  ...document, content: document.content.map((block) => block.id === id ? { type: "paragraph", id, children: [{ type: "text", text }] } as SigmaBlock : block),
});
