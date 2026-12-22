import { describe, expect, it } from "vitest";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * Until the sharing of 2.1 exists (stage 3: ink synced chunk by chunk), the version is part of a shared
 * material's identity: a shared 2.0 material never becomes 2.1, and no update may change the version.
 * The app stops before that with a reason (it never drops the 2.1 parts or writes them as 2.0).
 */
function shared(version = "2.0") {
  const a = new SharedDocument();
  a.initialize({
    version, docId: "doc-version", metadata: { title: "版" },
    content: [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "本文" }] }],
    pageLayout: {},
  }, { sharedDocumentId: "shared-version", epoch: 1 });
  return a;
}
function write(doc: SharedDocument, change: (value: ObjectValue) => void) {
  const before = doc.project();
  const after = structuredClone(before);
  change(after);
  doc.change(before, after);
}
const addSection = (value: ObjectValue) => {
  value.version = "2.1";
  (value.content as ObjectValue[]).unshift({ type: "pageSection", id: "page_section_1" });
};

describe("the version of a shared material", () => {
  it("refuses to move a shared 2.0 material to 2.1, on the writer and on the reader", () => {
    expect(() => write(shared(), addSection)).toThrow("DOCUMENT_IDENTITY_CHANGED");

    const writer = shared();
    const reader = new SharedDocument(writer.snapshot());
    const vector = reader.vector();
    writer.doc.transact(() => writer.doc.getMap("document").set("version", "2.1"));
    expect(() => reader.prepareUpdate(writer.difference(vector), () => undefined)).toThrow("DOCUMENT_IDENTITY_CHANGED");
  });

  it("refuses to lower a 2.1 material, or to move to an unknown version", () => {
    expect(() => write(shared("2.1"), (value) => { value.version = "2.0"; })).toThrow("DOCUMENT_IDENTITY_CHANGED");
    expect(() => write(shared(), (value) => { value.version = "2.2"; })).toThrow("DOCUMENT_IDENTITY_CHANGED");

    const writer = shared("2.1");
    const reader = new SharedDocument(writer.snapshot());
    const vector = reader.vector();
    writer.doc.transact(() => writer.doc.getMap("document").set("version", "2.0"));
    expect(() => reader.prepareUpdate(writer.difference(vector), () => undefined)).toThrow("DOCUMENT_IDENTITY_CHANGED");
  });
});
