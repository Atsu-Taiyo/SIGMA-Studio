import type { SigmaCommentThread } from "@/features/document";
import type { CommentMentionCandidate } from "../comment-mentions";

export type NotebookDiscussion = "all" | "mentions";

export function hasMention(thread: SigmaCommentThread, userId?: string) {
  return thread.messages.some(message => message.body.some(node =>
    node.type === "text" && Boolean(node.mentionUserId) && (!userId || userId === node.mentionUserId)));
}

export function discussionCounts(threads: readonly SigmaCommentThread[] = [], userId?: string) {
  const open = threads.filter(t => !t.resolved);
  return { all: open.length, mentions: open.filter(t => hasMention(t, userId)).length };
}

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
