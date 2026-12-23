import { sameValue } from "@/features/collaboration/model/value";
import type { PageBackground, ParagraphNode, SigmaDocument } from "@/features/document";
import { sectionsOf } from "@/features/document/model/page-section";
import { isNotebookVersion, requiredSigmaDocVersion } from "@/features/document/model/version";
import { ensureEditableBody } from "@/lib/document-tree";
import { convertToSections } from "@/lib/notebook";

/**
 * What the app opens. A note of version 2.1 or 2.2 gets its sections at once, so that what is written on its paper is fixed
 * to the sheet and goes with it. A material of version 2.0 stays as it is until its pages are changed.
 */
export const opened = (doc: SigmaDocument): SigmaDocument => isNotebookVersion(doc.version) ? convertToSections(ensureEditableBody(doc).document) : doc;

/** The papers a file of version 2.0 can name. The desktop app refuses a file with any other. */
export const PAPERS_OF_2_0: readonly PageBackground[] = ["none", "grid", "dots"];

/**
 * The same note as a file of version 2.0, or nothing if that version cannot hold what is in it now.
 *
 * The file of a material stays 2.0 for as long as its content allows, so that every version of the desktop app opens
 * it. A section without a paper of its own says no more than a page break: its first block takes the break, and an
 * empty page a paragraph. In columns the same break means the next column and not the next paper.
 */
export function for20(doc: SigmaDocument): SigmaDocument | undefined {
  const runs = sectionsOf(doc.content);
  if (!PAPERS_OF_2_0.includes(doc.pageLayout?.background ?? "none") || runs.some(run => run.section.background)) return;
  if (runs.length > 1 && (doc.pageLayout?.flow.columnCount ?? 1) > 1) return;
  const content = !runs.length ? doc.content : runs.flatMap(({ section, blocks }, i) => {
    const [first, ...rest] = blocks.length ? blocks : [{ type: "paragraph", id: "p_" + section.id, children: [] } satisfies ParagraphNode];
    return [i && !first.pagination?.break ? { ...first, pagination: { ...first.pagination, break: true } } : first, ...rest];
  });
  const plain: SigmaDocument = { ...doc, version: "2.0", content };
  return requiredSigmaDocVersion(plain) === "2.0" ? plain : undefined;
}

/** The title is part of the paper where the header or the footer prints it. */
export function printsTitle({ pageLayout }: SigmaDocument): boolean {
  return [pageLayout?.header, pageLayout?.footer].some(region => region?.enabled && JSON.stringify(region).includes("{title}"));
}

/**
 * A figure which hangs on no text is tied to the text beside it when a material opens. It stays where it
 * is, and nobody has edited anything: that alone is no reason to write to the file.
 */
export function anchoredOnly(next: SigmaDocument, before: SigmaDocument): boolean {
  if (next.content !== before.content || next.metadata !== before.metadata || next.comments !== before.comments) return false;
  const rest = ({ ink, pageLayout }: SigmaDocument) => {
    const { overlay, ...paper } = pageLayout ?? {};
    const shapes = overlay?.overlaySnapshot?.shapes.map(shape => ({ ...shape, anchor: undefined }));
    return { ink, paper, overlay: { ...overlay, updatedAt: undefined, overlaySnapshot: { ...overlay?.overlaySnapshot, shapes } } };
  };
  return sameValue(rest(next), rest(before));
}
