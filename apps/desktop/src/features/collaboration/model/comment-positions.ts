import * as Y from "yjs";
import { richText, readRichFragment } from "./rich-text";
import { fromBase64, toBase64 } from "./protocol";
import { isObject, sameValue, type ObjectValue } from "./value";

/**
 * Where a range comment sits in the shared text. Its offsets count the characters of a paragraph and
 * not its line breaks, as the editor's mark and the selection do (`commentOffsetAt` in `lib/comments.ts`).
 * `start` and `end` were found counting the breaks too, so in a paragraph with line breaks they name
 * earlier characters, and an edit moves the comment by the wrong amount. `startText` and `endText` name
 * the marked characters. Both are written: versions up to 0.551 read only the first pair, and a comment
 * one of them recorded has no second, so it is still read the way it was recorded.
 */
export interface CommentPositions {
  start: string;
  end: string;
  startText?: string;
  endText?: string;
}

const textLength = (text: string, countBreaks: boolean) =>
  countBreaks ? text.length : text.replaceAll("\n", "").length;

/** The shortest start of `text` that holds `count` characters. */
function indexAfter(text: string, count: number, countBreaks: boolean): number {
  if (countBreaks) return Math.max(0, count);
  let index = 0;
  for (let seen = 0; index < text.length && seen < count; index++)
    if (text[index] !== "\n") seen++;
  return index;
}

function positionAt(
  fragment: Y.XmlFragment,
  offset: number,
  side: "start" | "end",
  countBreaks: boolean,
): string {
  let textOffset = 0;
  let yOffset = 0;
  for (const node of readRichFragment(fragment)) {
    const isText = node.type === "text";
    const length = isText
      ? textLength(String(node.text), countBreaks)
      : String(node.tex).length + 2;
    if (textOffset + length >= offset) {
      yOffset += isText
        ? indexAfter(String(node.text), offset - textOffset, countBreaks)
        : offset > textOffset
          ? 1
          : 0;
      break;
    }
    textOffset += length;
    yOffset += isText ? String(node.text).length : 1;
  }
  return toBase64(
    Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(
        richText(fragment),
        yOffset,
        side === "end" ? -1 : 0,
      ),
    ),
  );
}

export function recordCommentPositions(
  map: Y.Map<CommentPositions>,
  before: ObjectValue,
  after: ObjectValue,
  getFragment: (id: string) => Y.XmlFragment | undefined,
): void {
  const previous = new Map(
    (Array.isArray(before.comments) ? before.comments : [])
      .filter(isObject)
      .map((comment) => [comment.id, comment]),
  );
  for (const comment of Array.isArray(after.comments) ? after.comments : []) {
    if (
      !isObject(comment) ||
      typeof comment.id !== "string" ||
      !isObject(comment.anchor) ||
      comment.anchor.type !== "textRange"
    )
      continue;
    if (
      sameValue(previous.get(comment.id)?.anchor, comment.anchor) &&
      map.has(comment.id)
    )
      continue;
    const positions: Partial<CommentPositions> = {};
    for (const side of ["start", "end"] as const) {
      const endpoint = comment.anchor[side];
      if (
        !isObject(endpoint) ||
        typeof endpoint.blockId !== "string" ||
        typeof endpoint.offset !== "number"
      )
        continue;
      const fragment = getFragment(endpoint.blockId);
      if (!fragment) continue;
      positions[side] = positionAt(fragment, endpoint.offset, side, true);
      positions[`${side}Text`] = positionAt(fragment, endpoint.offset, side, false);
    }
    if (positions.start && positions.end)
      map.set(comment.id, positions as CommentPositions);
  }
}
export function resolveCommentPositions(
  map: Y.Map<CommentPositions>,
  document: ObjectValue,
  doc: Y.Doc,
): void {
  for (const comment of Array.isArray(document.comments)
    ? document.comments
    : []) {
    if (
      !isObject(comment) ||
      typeof comment.id !== "string" ||
      !isObject(comment.anchor) ||
      comment.anchor.type !== "textRange"
    )
      continue;
    const positions = map.get(comment.id);
    if (!positions) continue;
    for (const side of ["start", "end"] as const) {
      const endpoint = comment.anchor[side];
      if (!isObject(endpoint)) continue;
      const textPosition = positions[`${side}Text`];
      const countBreaks = textPosition === undefined;
      const position = Y.createAbsolutePositionFromRelativePosition(
        Y.decodeRelativePosition(fromBase64(textPosition ?? positions[side], 4096)),
        doc,
      );
      if (!position || !(position.type instanceof Y.XmlText)) continue;
      let yOffset = 0;
      let textOffset = 0;
      for (const item of position.type.toDelta()) {
        const length = typeof item.insert === "string" ? item.insert.length : 1;
        const node =
          item.insert instanceof Y.Map ? item.insert.get("node") : item.insert;
        const visible =
          typeof item.insert === "string"
            ? textLength(item.insert, countBreaks)
            : isObject(node)
              ? String(node.tex).length + 2
              : 0;
        if (yOffset + length >= position.index) {
          textOffset +=
            typeof item.insert === "string"
              ? textLength(item.insert.slice(0, position.index - yOffset), countBreaks)
              : position.index > yOffset
                ? visible
                : 0;
          break;
        }
        yOffset += length;
        textOffset += visible;
      }
      endpoint.offset = textOffset;
    }
  }
}
