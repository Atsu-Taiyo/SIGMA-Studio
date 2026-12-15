import { markReferenceId, referenceTargetId, type DocumentReference } from "@/features/document";

export { markReferenceId, referenceTargetId };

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
