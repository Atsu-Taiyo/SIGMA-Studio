import type { InkStroke, SigmaDocument } from "@/features/document";
import { sectionsOf } from "@/features/document/model/page-section";
import { appendSheet } from "./notebook";
import { addInkStrokes } from "./notebook-ink";

/**
 * 置き場所が無くなって教材に戻せなかった線 (共有で、ページごと消えた後に届いた自分の線) を、最後に足した新しい紙に入れる。
 * 線はその紙に固定し、元の置き場所からのずれ (`dx`・`dy`) を保つ。比で持つ置き場所 (図形・数式) は紙の左上に寄せる。
 */
export function placeStrokesOnNewSheet(document: SigmaDocument, strokes: readonly InkStroke[], options: Parameters<typeof addInkStrokes>[2] = {}): SigmaDocument {
  if (!strokes.length || document.pageLayout?.preset === "whiteboard") return document;
  const next = appendSheet(document);
  const runs = sectionsOf(next.content);
  const sectionId = runs[runs.length - 1].section.id;
  const placed = strokes.map((stroke): InkStroke => {
    const pin = stroke.pin;
    const offset = "dx" in pin ? { dx: pin.dx, dy: pin.dy } : { dx: 0, dy: 0 };
    return { ...stroke, pin: { type: "sheet", sectionId, leaf: 0, ...offset } };
  });
  return addInkStrokes(next, placed, options);
}
