/**
 * A reference's id may end in a mark, `#…`, that says nothing about where it points. A shared document takes
 * each `id` once (`SharedDocument`), so two references to one target differ in their marks.
 */
const MARK = /#[A-Za-z0-9_-]{1,64}$/;

/** `id` without its mark: what the reference points to. */
export function referenceTargetId(id: string): string {
  return id.replace(MARK, "");
}

/** `id` with `mark` in place of the one it has. */
export function markReferenceId(id: string, mark: string): string {
  return `${referenceTargetId(id)}#${mark}`;
}
