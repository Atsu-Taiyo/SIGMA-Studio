import { describe, expect, it } from "vitest";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * A shared 2.0 material moves to 2.1 the first time a device adds something only 2.1 has (a page
 * section, ink, ruled paper). The version is part of the document's identity otherwise: it may only
 * move forward, never back, and never to a version this app does not know.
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
  (value.pageLayout as ObjectValue).sections = [{ id: "page_section_1", startBlockId: "p1" }];
};

describe("the version of a shared material", () => {
  it("moves from 2.0 to 2.1 when a device writes a 2.1 feature", () => {
    const doc = shared();
    write(doc, addSection);
    expect(doc.project().version).toBe("2.1");
  });

  it("lets the server and the other devices take that update", () => {
    const writer = shared();
    const reader = new SharedDocument(writer.snapshot());
    const vector = reader.vector();
    write(writer, addSection);
    const candidate = reader.prepareUpdate(writer.difference(vector), () => undefined);
    expect(candidate.project().version).toBe("2.1");
    candidate.destroy();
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
