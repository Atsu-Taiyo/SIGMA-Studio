import { describe, expect, it } from "vitest";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * The version is part of a shared material's identity: a shared 2.0 material never becomes 2.1 by an update,
 * and no update may change the version. Using 2.1 content in it asks for the upgrade to a new epoch
 * (VERSION_UPGRADE_REQUIRED); the app never drops the 2.1 parts or writes them as 2.0.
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
    // 書く端末は、2.1 の内容を書かずに教材ごとの移行を求める。版を 2.0 のままにした 2.1 の内容も同じ。
    expect(() => write(shared(), addSection)).toThrow("VERSION_UPGRADE_REQUIRED");
    const lines = shared();
    const state = lines.snapshot();
    expect(() => write(lines, (value) => { (value.pageLayout as ObjectValue).background = "lines"; })).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(lines.snapshot()).toEqual(state);

    const writer = shared();
    const reader = new SharedDocument(writer.snapshot());
    const vector = reader.vector();
    writer.doc.transact(() => writer.doc.getMap("document").set("version", "2.1"));
    expect(() => reader.prepareUpdate(writer.difference(vector), () => undefined)).toThrow("DOCUMENT_IDENTITY_CHANGED");
  });

  it.each(["cornell", "halves", "checklist", "staff"])("requires a new epoch for %s in 2.0 and 2.1 and accepts it in 2.2", background => {
    const change = (value: ObjectValue) => { (value.pageLayout as ObjectValue).background = background; };
    const old = shared();
    expect(() => write(old, change)).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(old.project().pageLayout).toEqual({});
    const previous = shared("2.1");
    const state = previous.snapshot();
    expect(() => write(previous, change)).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(() => write(previous, value => {
      (value.content as ObjectValue[]).unshift({ type: "pageSection", id: "page", background });
    })).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(previous.snapshot()).toEqual(state);
    // A writer that only changes a field in the existing layout, bypassing change().
    const writer = new SharedDocument(state);
    const layout = writer.doc.getMap("document").get("pageLayout") as { set(key: string, value: string): void };
    writer.doc.transact(() => layout.set("background", background));
    expect(() => previous.prepareUpdate(writer.difference(previous.vector()), () => {})).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(previous.snapshot()).toEqual(state);
    writer.destroy();
    const current = shared("2.2");
    write(current, change);
    expect(new SharedDocument(current.snapshot()).project().pageLayout).toEqual({ background });
  });

  it("refuses to lower a 2.1 material, or to move to an unknown version", () => {
    expect(() => write(shared("2.1"), (value) => { value.version = "2.0"; })).toThrow("DOCUMENT_IDENTITY_CHANGED");
    expect(() => write(shared(), (value) => { value.version = "2.3"; })).toThrow("DOCUMENT_IDENTITY_CHANGED");

    const writer = shared("2.1");
    const reader = new SharedDocument(writer.snapshot());
    const vector = reader.vector();
    writer.doc.transact(() => writer.doc.getMap("document").set("version", "2.0"));
    expect(() => reader.prepareUpdate(writer.difference(vector), () => undefined)).toThrow("DOCUMENT_IDENTITY_CHANGED");
  });
});
