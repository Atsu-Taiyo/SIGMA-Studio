import type { OverlayShape, SigmaCommentAnchor, SigmaCommentThread } from "@/features/document";
import { isInk } from "@/features/drawing";
import type { Translate } from "@/lib/i18n";
import type { CommentMentionCandidate } from "../comment-mentions";
import { createOverlaySelectionCommentAnchor } from "../editor-shell/overlay-helpers";
import { chosenUnits } from "./figure-actions";
import type { Area } from "./figures";

// A standalone file has no live member directory. Keep the stored IDs, including
// those of distinct people with the same name. Never guess a user's own identity.
export function peopleInNotebook(threads: readonly SigmaCommentThread[] = []): CommentMentionCandidate[] {
  const names = new Map<string, string>();
  for (const thread of threads) for (const message of thread.messages) {
    if (message.authorId && message.authorName && !message.agent) {
      names.set(message.authorId, message.authorName);
    }
    for (const node of message.body) {
      if (node.type !== "text" || !node.mentionUserId || names.has(node.mentionUserId)) continue;
      const name = node.text.trim().replace(/^[@＠]/, "").trim();
      if (name) names.set(node.mentionUserId, name);
    }
  }
  return Array.from(names, ([userId,name]) => ({userId,name}));
}

/**
 * Where a comment goes: to the figures which are chosen, as in the editor of the material, and along with them when they
 * move. What the lasso went around (`region`) and handwriting, whose strokes are cut and joined, are a place on the
 * paper. Else it goes to the paragraph in which text is written (`writing`), and without one to the whole file (`null`).
 */
export function commentPlace({ region, area, chosen, ids, writing }: {
  region?: Area; area?: Area; chosen: readonly OverlayShape[]; ids: ReadonlySet<string>; writing: SigmaCommentAnchor | null;
}, t: Translate<"editor">): SigmaCommentAnchor | null {
  const place = region ?? (chosen.some(isInk) ? area : undefined);
  return createOverlaySelectionCommentAnchor(place
    ? { region: { x: place.left, y: place.top, w: place.width, h: place.height }, selectedShapeIds: [], selectedShapes: [] }
    : { selectedShapeIds: chosenUnits(chosen, ids).map(s => s.id), selectedShapes: [...chosen] }, t) ?? writing;
}
