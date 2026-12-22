import { getDefaultPageLayout, type PageBackground, type SigmaDocument } from "@/features/document";
import { inkShapes, isInk } from "@/features/drawing";
import { ensureEditableBody } from "@/lib/document-tree";
import { notebookSections } from "@/lib/notebook";

/** Set when the page is built (`SIGMA_SECTIONS=yes`). Until the form of 2.1 is settled, a released app leaves it out. */
declare const SIGMA_SECTIONS: boolean | undefined;
export const CONVERTS = typeof SIGMA_SECTIONS !== "undefined" && SIGMA_SECTIONS;

/** What the app opens: the document as it is, or cut into sections. */
export const opened = (doc: SigmaDocument): SigmaDocument => CONVERTS ? withSections(doc) : doc;

/** The papers a file of version 2.0 can name. The desktop app refuses a file with any other. */
export const PAPERS_OF_2_0: readonly PageBackground[] = ["none", "grid", "dots"];

/**
 * A document as version 2.1, with its paper cut into sections.
 *
 * A page break set by hand begins a sheet, so a sheet can be added, moved or removed there without
 * tearing a text apart, and every line stays where it was: the break was already the start of a page.
 * In columns the same break means the next column and not the next paper, so that body is one section.
 *
 * Only `version` and `sections` are written. The names of the sections come from the document itself, so
 * the same document gives the same sections each time.
 */
export function withSections(doc: SigmaDocument): SigmaDocument {
  if (doc.pageLayout?.preset === "whiteboard") return doc.version === "2.1" ? doc : { ...doc, version: "2.1" };
  if (doc.pageLayout?.sections?.length) return doc;
  const whole = ensureEditableBody(doc).document;
  const sections = notebookSections(whole).slice();
  // Ink on the paper of an earlier note counts its pages from the first one.
  const counted = inkShapes(doc).some(s => isInk(s) && s.props.ink.pin?.type === "sheet");
  if (!counted && (doc.pageLayout?.flow.columnCount ?? 1) === 1) {
    for (const block of whole.content.slice(1)) {
      if (block.pagination?.break) sections.push({ id: "page_section_" + block.id, startBlockId: block.id });
    }
  }
  return { ...whole, version: "2.1", pageLayout: { ...(whole.pageLayout ?? getDefaultPageLayout()), sections } };
}

/**
 * The same note as a file of version 2.0, or nothing if that version cannot hold what is in it now.
 *
 * The desktop app in use opens 2.0 only, so the file of a material stays 2.0 for as long as its content
 * allows. Sections without a paper of their own say no more than the page breaks they begin with.
 */
export function for20(doc: SigmaDocument): SigmaDocument | undefined {
  if (inkShapes(doc).some(isInk)) return;
  if (!doc.pageLayout) return { ...doc, version: "2.0" };
  const { sections = [], ...pageLayout } = doc.pageLayout;
  if (!PAPERS_OF_2_0.includes(pageLayout.background ?? "none") || sections.some(s => s.background)) return;
  if (sections.length > 1 && pageLayout.flow.columnCount > 1) return;
  return { ...doc, version: "2.0", pageLayout };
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
  const rest = (doc: SigmaDocument) => JSON.stringify(doc.pageLayout, function (key, value) {
    return key === "updatedAt" && this === doc.pageLayout?.overlay || key === "anchor" ? undefined : value;
  });
  return rest(next) === rest(before);
}
