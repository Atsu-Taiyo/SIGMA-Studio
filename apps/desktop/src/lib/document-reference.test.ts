import { expect, it } from "vitest";
import { markReferenceId, readDocumentReference, referenceTargetId, sharedDocumentNodeId, sharedDocumentReference } from "./document-reference";

const NODE = "3f2a7c10-1b2c-4d5e-8f90-a1b2c3d4e5f6";

it("names a shared document by its catalog number, whatever mark tells the reference from another", () => {
  const reference = sharedDocumentReference(NODE);
  expect(reference).toEqual({ kind: "document", id: `catalog_${NODE}` });
  for (const id of [reference.id, markReferenceId(reference.id, "2"), markReferenceId(`${reference.id}#r1`, "k3x-1a")]) {
    expect(readDocumentReference({ kind: "document", id })).toEqual({ kind: "document", id });
    expect(referenceTargetId(id)).toBe(reference.id);
    expect(sharedDocumentNodeId({ kind: "document", id })).toBe(NODE);
  }
  expect(markReferenceId(`${reference.id}#r1`, "2")).toBe(`${reference.id}#2`);
});

it("leaves a file or a material of this device as it is", () => {
  for (const id of ["file_3f2a7c10", "file_3f2a7c10#2"]) {
    expect(referenceTargetId(id)).toBe("file_3f2a7c10");
    expect(sharedDocumentNodeId({ kind: "document", id })).toBeUndefined();
  }
  expect(sharedDocumentNodeId({ kind: "material", id: `catalog_${NODE}` })).toBeUndefined();
  expect(sharedDocumentNodeId({ kind: "document", id: "catalog_not-a-number" })).toBeUndefined();
  // An id from elsewhere that only happens to hold a `#`.
  expect(referenceTargetId("教材 #3 の控え")).toBe("教材 #3 の控え");
});
