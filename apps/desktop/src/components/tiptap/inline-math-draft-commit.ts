import type { Editor } from "@tiptap/core";

// Only active input views register a callback, until they are destroyed; the draft stays owned by its view.
const pendingCommits = new Map<Editor, Set<() => void>>();

export function registerInlineMathDraftCommit(editor: Editor, commit: () => void): () => void {
  let commits = pendingCommits.get(editor);
  if (!commits) {
    commits = new Set();
    pendingCommits.set(editor, commits);
  }
  commits.add(commit);
  return () => {
    commits.delete(commit);
    if (commits.size === 0 && pendingCommits.get(editor) === commits) pendingCommits.delete(editor);
  };
}

/** A formula is being written: what is drawn is not in the document yet. */
export function hasInlineMathDraft(editor: Editor): boolean {
  return pendingCommits.has(editor);
}

/** A formula is being written in some text of this window. Its field may have no focus yet, or stand outside the text. */
export function isWritingInlineMath(): boolean {
  return [...pendingCommits.keys()].some((editor) => !editor.isDestroyed);
}

/** Commit before building a mark transaction, which can replace its NodeView. */
export function commitInlineMathDrafts(editor: Editor): void {
  for (const commit of [...(pendingCommits.get(editor) ?? [])]) commit();
}

/** Before input stops in the whole window: a field drops its draft once its editor takes no more input. */
export function commitAllInlineMathDrafts(): void {
  [...pendingCommits.keys()].forEach(commitInlineMathDrafts);
}
