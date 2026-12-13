import type { DocumentReference } from "@/features/document";

export const DOCUMENT_REFERENCE_CANDIDATES_EVENT = "sigma-studio:reference-candidates";
export interface DocumentReferenceCandidate { reference: DocumentReference; label: string }
export interface ReferenceCandidatesRequest { candidates: DocumentReferenceCandidate[] }

export function readDocumentReference(value: unknown): DocumentReference | undefined {
  if (!value || typeof value !== "object") return;
  const { kind, id } = value as Record<string, unknown>;
  if ((kind === "document" || kind === "material") && typeof id === "string" && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(id)) return { kind, id };
}

export function referenceAttributes(reference: DocumentReference): Record<string, string> {
  return { "data-document-reference-kind": reference.kind, "data-document-reference-id": reference.id };
}

export function referenceAt(element: Element): DocumentReference | undefined {
  return readDocumentReference({ kind: element.getAttribute("data-document-reference-kind"), id: element.getAttribute("data-document-reference-id") });
}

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

const SHARED_DOCUMENT = /^catalog_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * A shared document is named by its catalog number, the one in its share link, which is the same on every
 * device and for every member. A `file_…` id names a file of one device.
 */
export function sharedDocumentReference(catalogNodeId: string): DocumentReference {
  return { kind: "document", id: `catalog_${catalogNodeId}` };
}

/** The catalog number of the shared document `reference` points to; undefined for a file of this device. */
export function sharedDocumentNodeId(reference: DocumentReference): string | undefined {
  return reference.kind === "document" ? SHARED_DOCUMENT.exec(referenceTargetId(reference.id))?.[1] : undefined;
}
