import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * An app that does not know a field writes a shared material and leaves the field there (`formal/shared-sync`,
 * Fields.lean `unseen_survives`). The table is the proved model's; here `SharedDocument.change` gives the same.
 */
type Row = [shared: ObjectValue, read: ObjectValue, written: ObjectValue, result: ObjectValue];
const rows = JSON.parse(readFileSync(path.resolve(__dirname, "../../../../../../formal/shared-sync/field-patches.json"), "utf8")) as Row[];
const material = (value: ObjectValue, content: ObjectValue[] = [{ type: "paragraph", id: "p", children: [{ type: "text", text: "本文" }] }]) =>
  JSON.parse(JSON.stringify({ ...createBlankDocument("項目"), docId: "doc_fields", metadata: { title: "項目", probe: value }, content })) as ObjectValue;
const shared = (document: ObjectValue) => {
  const replica = new SharedDocument();
  replica.initialize(document, { sharedDocumentId: "shared", epoch: 1 });
  return replica;
};

describe("a write by an app that reads less than the shared material holds", () => {
  it("changes what the proved model changes, and nothing else", () => {
    expect(rows.length).toBeGreaterThan(200);
    // Rows where the writer has not read a field that is there.
    expect(rows.filter(([before, read]) => JSON.stringify(before) !== JSON.stringify(read)).length).toBeGreaterThan(50);
    for (const [before, read, written, result] of rows) {
      const replica = shared(material(before));
      replica.change(material(read), material(written));
      expect((replica.project().metadata as ObjectValue).probe, JSON.stringify([before, read, written])).toEqual(result);
      replica.destroy();
    }
  });

  it("keeps the margin of a box that a version without margins gives another padding", () => {
    const boxed = (frame: ObjectValue) => material({}, [{ type: "boxBlock", id: "box", frame, blocks: [{ type: "paragraph", id: "p", children: [{ type: "text", text: "本文" }] }] }]);
    const replica = shared(boxed({ paddingPx: 8, marginPx: 12 }));
    replica.change(boxed({ paddingPx: 8 }), boxed({ paddingPx: 16 }));
    expect((replica.project().content as ObjectValue[])[0].frame).toEqual({ paddingPx: 16, marginPx: 12 });
  });

  it("loses what such a version has not read in a value that is replaced whole", () => {
    // Bugs.lean `whole_value_loses_unseen`: a point without an id is one value. A field added to one needs a new SigmaDoc version.
    const replica = shared(material({ at: { x: 1, y: 2, later: 3 } }));
    replica.change(material({ at: { x: 1, y: 2 } }), material({ at: { x: 5, y: 2 } }));
    expect((replica.project().metadata as ObjectValue).probe).toEqual({ at: { x: 5, y: 2 } });
  });
});
