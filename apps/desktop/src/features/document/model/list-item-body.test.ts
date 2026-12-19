import { describe, expect, it } from "vitest";

import { sampleDocument } from "@/lib/sample-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import {
  listItemBody,
  listItemBodyBlocks,
  listItemBodyFields,
  listItemNestedPositions,
  withListItemBody,
  type ListItemNode,
  type ListNode,
  type ParagraphNode,
} from "@/features/document";

const paragraph = (id: string, text = id): ParagraphNode => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const list = (id: string): ListNode => ({
  type: "list",
  id,
  listType: "bullet",
  items: [{ type: "listItem", id: `${id}_item`, children: [{ type: "text", text: id }] }],
});
const ids = (item: Pick<ListItemNode, "continuations" | "nested" | "nestedAfter">) => listItemBodyBlocks(item).map((block) => block.id);

/**
 * 項目の続きの文と入れ子のリストの順 (item 308)。欄が無ければこの欄ができる前の並び (続きが先)、
 * 欄があればその順。決まりはこの 1 つだけで、推し量らない。
 */
describe("the order of a list item's continuations and nested lists", () => {
  it("draws every continuation before the nested lists when the item has no nestedAfter (documents before this field)", () => {
    expect(ids({ continuations: [paragraph("a"), paragraph("b")], nested: [list("n1"), list("n2")] })).toEqual(["a", "b", "n1", "n2"]);
  });

  it("puts nested[i] after the first nestedAfter[i] continuations", () => {
    const item = { continuations: [paragraph("a"), paragraph("b"), paragraph("c")], nested: [list("n1"), list("n2")], nestedAfter: [1, 2] };
    expect(ids(item)).toEqual(["a", "n1", "b", "n2", "c"]);
    expect(listItemBody(item).map((entry) => `${entry.kind}:${entry.index}`)).toEqual([
      "continuation:0", "nested:0", "continuation:1", "nested:1", "continuation:2",
    ]);
  });

  it("reads a value an older app left out of step without losing or repeating a block", () => {
    // 古いアプリは欄を知らずに続きや入れ子を足し引きする。数が合わなくても、すべて 1 回ずつ描く。
    const item = { continuations: [paragraph("a")], nested: [list("n1"), list("n2"), list("n3")], nestedAfter: [5, 0] };
    expect(listItemNestedPositions(item)).toEqual([1, 1, 1]);
    expect(ids(item)).toEqual(["a", "n1", "n2", "n3"]);
    expect(ids({ continuations: [paragraph("a"), paragraph("b")], nested: [list("n1")], nestedAfter: [] })).toEqual(["a", "b", "n1"]);
  });

  it("writes nestedAfter only when a nested list comes before a continuation", () => {
    expect(listItemBodyFields([paragraph("a"), list("n1")])).toEqual({ continuations: [paragraph("a")], nested: [list("n1")] });
    expect(listItemBodyFields([list("n1")])).toEqual({ nested: [list("n1")] });
    expect(listItemBodyFields([])).toEqual({});
    expect(listItemBodyFields([paragraph("a"), list("n1"), paragraph("b")])).toEqual({
      continuations: [paragraph("a"), paragraph("b")],
      nested: [list("n1")],
      nestedAfter: [1],
    });
  });

  it("round-trips any order through the fields", () => {
    const orders = [
      [list("n1"), paragraph("a")],
      [paragraph("a"), list("n1"), list("n2"), paragraph("b")],
      [list("n1"), paragraph("a"), list("n2"), paragraph("b"), paragraph("c")],
    ];
    for (const order of orders) {
      expect(listItemBodyBlocks(listItemBodyFields(order)).map((block) => block.id)).toEqual(order.map((block) => block.id));
    }
  });

  it("replaces an item's body without keeping a stale nestedAfter", () => {
    const item: ListItemNode = {
      type: "listItem", id: "li", children: [], align: "center",
      continuations: [paragraph("a")], nested: [list("n1")], nestedAfter: [0],
    };
    expect(withListItemBody(item, [paragraph("a"), list("n1")])).toEqual({
      type: "listItem", id: "li", children: [], align: "center", continuations: [paragraph("a")], nested: [list("n1")],
    });
  });
});

describe("nestedAfter in a saved material", () => {
  const document = (item: Record<string, unknown>) => ({
    ...sampleDocument,
    content: [{ type: "list", id: "list", listType: "ordered", items: [{ type: "listItem", id: "li", children: [{ type: "text", text: "ある時刻で P が次のいずれかにいる。" }], ...item }] }],
  });

  it("keeps the order through saving and reading", () => {
    const parsed = parseSigmaDocument(document({
      continuations: [paragraph("p_after", "ことを示せ。")],
      nested: [list("cases")],
      nestedAfter: [0],
    }));
    const item = (parsed.content[0] as ListNode).items[0];
    expect(item.nestedAfter).toEqual([0]);
    expect(ids(item)).toEqual(["cases", "p_after"]);
    expect(parseSigmaDocument(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("opens a material written before the field as it is, without adding the field", () => {
    const parsed = parseSigmaDocument(document({ continuations: [paragraph("p_after")], nested: [list("cases")] }));
    const item = (parsed.content[0] as ListNode).items[0];
    expect("nestedAfter" in item).toBe(false);
    expect(ids(item)).toEqual(["p_after", "cases"]);
  });

  it("drops a value of another shape and keeps the item (reads it in the order before the field)", () => {
    for (const nestedAfter of ["0", [-1], [0.5], { 0: 0 }, null]) {
      const parsed = parseSigmaDocument(document({ continuations: [paragraph("p_after")], nested: [list("cases")], nestedAfter }));
      const item = (parsed.content[0] as ListNode).items[0];
      expect(item.nestedAfter, JSON.stringify(nestedAfter)).toBeUndefined();
      expect(ids(item)).toEqual(["p_after", "cases"]);
    }
  });
});
