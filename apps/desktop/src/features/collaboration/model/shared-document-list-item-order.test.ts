import { describe, expect, it } from "vitest";
import { SharedDocument as SharedDocument0547 } from "../../../../tests/fixtures/collaboration-v0.547.0/shared-document";
import { listItemBodyBlocks, type ListItemNode, type ListNode } from "@/features/document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { sampleDocument } from "@/lib/sample-document";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * A list item's `nestedAfter` (text after a nested list, item 308) between this version and an app
 * that does not know the field (the public 0.547.0 build stands in for it). The older app reads the
 * material through a schema that drops the field, and writes by comparing to what it read, so the
 * field it never saw stays; whatever either side does, every block of the item stays exactly once.
 */
type Replica = Pick<SharedDocument, "project" | "vector" | "difference" | "applyUpdate"> & {
  change(before: ObjectValue, after: ObjectValue): void;
};

const text = (value: string) => [{ type: "text", text: value }];

function initialDocument(): ObjectValue {
  const document = {
    ...sampleDocument,
    docId: "doc-list-order",
    content: [{
      type: "list", id: "list", listType: "ordered",
      items: [{
        type: "listItem", id: "li", children: text("ある時刻で P が次のいずれかにいる。"),
        continuations: [{ type: "paragraph", id: "p_after", children: text("ことを示せ。") }],
        nested: [{
          type: "list", id: "cases", listType: "bullet",
          items: [
            { type: "listItem", id: "case_a", children: text("頂点 A") },
            { type: "listItem", id: "case_b", children: text("頂点 B") },
          ],
        }],
      }],
    }],
  };
  return JSON.parse(JSON.stringify(parseSigmaDocument(document))) as ObjectValue;
}

/** What an app that does not know `nestedAfter` holds after reading: the same material without it. */
function readByOlderApp(replica: Replica): ObjectValue {
  const value = structuredClone(replica.project());
  const visit = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object") {
      delete (node as Record<string, unknown>).nestedAfter;
      Object.values(node).forEach(visit);
    }
  };
  visit(value);
  return value;
}

function itemOf(value: ObjectValue): ListItemNode {
  return (parseSigmaDocument(value).content[0] as ListNode).items[0];
}
const order = (replica: Replica) => listItemBodyBlocks(itemOf(replica.project())).map((block) => block.id);
const allIds = (replica: Replica) => JSON.stringify(replica.project()).match(/"id":"[^"]+"/g)!.sort();

function edit(replica: Replica, before: ObjectValue, change: (item: Record<string, unknown>) => void) {
  const after = structuredClone(before);
  change(((after.content as ObjectValue[])[0].items as ObjectValue[])[0]);
  replica.change(before, after);
}

function sync(...replicas: Replica[]) {
  for (const from of replicas)
    for (const to of replicas)
      if (from !== to) to.applyUpdate(from.difference(to.vector()));
}

function devices() {
  const seed = new SharedDocument();
  seed.initialize(initialDocument(), { sharedDocumentId: "shared-list-order", epoch: 1 });
  const state = seed.snapshot();
  const newer = new SharedDocument(state);
  const older = new SharedDocument0547(state);
  // This version moves the text after the nested list.
  edit(newer, newer.project(), (item) => { item.nestedAfter = [0]; });
  sync(newer, older);
  return { newer, older };
}

describe("text after a nested list in a material shared with an app that does not know nestedAfter", () => {
  it("reaches the older app and its server untouched", () => {
    const { newer, older } = devices();
    expect(order(newer)).toEqual(["cases", "p_after"]);
    expect(older.project()).toEqual(newer.project());
  });

  it("keeps the order when the older app edits the item's text", () => {
    const { newer, older } = devices();
    edit(older, readByOlderApp(older), (item) => {
      item.children = text("ある時刻で点 P が次のいずれかにいる。");
      ((item.continuations as ObjectValue[])[0]).children = text("ことを証明せよ。");
    });
    sync(newer, older);
    expect(itemOf(newer.project()).nestedAfter).toEqual([0]);
    expect(order(newer)).toEqual(["cases", "p_after"]);
    expect(JSON.stringify(newer.project())).toContain("ことを証明せよ。");
    expect(older.project()).toEqual(newer.project());
  });

  it("keeps every block once when the older app adds and removes blocks under the item", () => {
    const { newer, older } = devices();
    edit(older, readByOlderApp(older), (item) => {
      // The older app shows the continuation first; a paragraph typed after it is one more continuation.
      (item.continuations as ObjectValue[]).push({ type: "paragraph", id: "p_more", children: text("追記") });
      (item.nested as ObjectValue[]).push({ type: "list", id: "more_cases", listType: "bullet", items: [{ type: "listItem", id: "case_c", children: text("頂点 C") }] });
    });
    sync(newer, older);
    expect(order(newer)).toEqual(["cases", "p_after", "p_more", "more_cases"]);
    edit(older, readByOlderApp(older), (item) => {
      item.continuations = (item.continuations as ObjectValue[]).filter((block) => block.id !== "p_after");
    });
    sync(newer, older);
    expect(order(newer)).toEqual(["cases", "p_more", "more_cases"]);
    expect(older.project()).toEqual(newer.project());
  });

  it("falls back to the order before the field, losing and repeating nothing, when the older app writes the item without it", () => {
    const { newer, older } = devices();
    const before = older.project();
    const idsBefore = allIds(older);
    // A write that starts from the raw shared value and puts back the older app's reading of it
    // (a whole-item rewrite such as an AI proposal the older app approves).
    older.change(before, readByOlderApp(older));
    sync(newer, older);
    expect(itemOf(newer.project()).nestedAfter).toBeUndefined();
    expect(order(newer)).toEqual(["p_after", "cases"]);
    expect(allIds(newer)).toEqual(idsBefore);
  });

  it("merges a reorder with the older app's concurrent text edit", () => {
    const seed = new SharedDocument();
    seed.initialize(initialDocument(), { sharedDocumentId: "shared-list-order", epoch: 1 });
    const state = seed.snapshot();
    const newer = new SharedDocument(state);
    const older = new SharedDocument0547(state);
    edit(newer, newer.project(), (item) => { item.nestedAfter = [0]; });
    edit(older, readByOlderApp(older), (item) => {
      ((item.continuations as ObjectValue[])[0]).children = text("ことを示せ (同時)。");
    });
    sync(newer, older);
    expect(order(newer)).toEqual(["cases", "p_after"]);
    expect(JSON.stringify(newer.project())).toContain("ことを示せ (同時)。");
    expect(older.project()).toEqual(newer.project());
  });

  it("keeps one writer's order, not a mix, when two devices of this version reorder at once", () => {
    const seed = new SharedDocument();
    const initial = initialDocument();
    const item = ((initial.content as ObjectValue[])[0].items as ObjectValue[])[0];
    item.continuations = [
      { type: "paragraph", id: "p1", children: text("一") },
      { type: "paragraph", id: "p2", children: text("二") },
    ];
    seed.initialize(initial, { sharedDocumentId: "shared-list-order", epoch: 1 });
    const state = seed.snapshot();
    const first = new SharedDocument(state);
    const second = new SharedDocument(state);
    edit(first, first.project(), (value) => { value.nestedAfter = [0]; });
    edit(second, second.project(), (value) => { value.nestedAfter = [1]; });
    sync(first, second);
    expect([[0], [1]]).toContainEqual(itemOf(first.project()).nestedAfter);
    expect(first.project()).toEqual(second.project());
  });
});
