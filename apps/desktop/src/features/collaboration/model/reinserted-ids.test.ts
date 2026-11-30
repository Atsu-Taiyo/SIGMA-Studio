import { describe, expect, it, vi } from "vitest";
import { reassignDeletedEntityIds } from "./reinserted-ids";
import type { ObjectValue } from "./value";

const clone = (value: ObjectValue) => JSON.parse(JSON.stringify(value)) as ObjectValue;
const options = (deleted: string[], remembered = new Map<string, string>()) => {
  let serial = 0;
  return { isDeleted: vi.fn((id: string) => deleted.includes(id)), createId: () => `fresh_${++serial}`, remembered };
};

describe("reassignDeletedEntityIds", () => {
  it("renames an added entity under a deleted id, with the references and keys that name it", () => {
    const untouched = { type: "paragraph", id: "p_keep", children: [{ type: "text", text: "そのまま" }] };
    const before: ObjectValue = { content: [untouched], widths: {}, anchors: [] };
    const after: ObjectValue = {
      content: [untouched, { type: "paragraph", id: "p_gone", children: [{ type: "text", text: "p_gone" }] }],
      widths: { p_gone: 120 },
      anchors: [{ type: "block", blockId: "p_gone" }, "p_gone"],
    };
    const next = clone(after);
    const settings = options(["p_gone"]);
    const result = reassignDeletedEntityIds(before, after, next, settings);
    expect([...result.reassigned]).toEqual([["p_gone", "fresh_1"]]);
    expect(result.ignored).toEqual([]);
    expect(next).toEqual({
      // Text that happens to spell the id is what someone wrote, not a reference.
      content: [untouched, { type: "paragraph", id: "fresh_1", children: [{ type: "text", text: "p_gone" }] }],
      widths: { fresh_1: 120 },
      anchors: [{ type: "block", blockId: "fresh_1" }, "fresh_1"],
    });
    // What the change shares with the projection it was made against is not walked.
    expect(settings.isDeleted).not.toHaveBeenCalledWith("p_keep");
    // The caller's own documents are left as they were.
    expect((after.content as ObjectValue[])[1].id).toBe("p_gone");
  });

  it("leaves inline runs alone: their ids are not entities and are never refused", () => {
    const before: ObjectValue = { content: [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "式" }] }] };
    const after: ObjectValue = { content: [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "式" }, { type: "mathInline", id: "math_gone", tex: "x" }] }] };
    const next = clone(after);
    const result = reassignDeletedEntityIds(before, after, next, options(["math_gone"]));
    expect(result.reassigned.size).toBe(0);
    expect(next).toEqual(after);
  });

  it("reports an edit of an entity the projection still had, and does not rename it", () => {
    const before: ObjectValue = { content: [{ type: "paragraph", id: "p_gone", children: [{ type: "text", text: "前" }] }] };
    const after: ObjectValue = { content: [{ type: "paragraph", id: "p_gone", children: [{ type: "text", text: "後" }] }] };
    const next = clone(after);
    const result = reassignDeletedEntityIds(before, after, next, options(["p_gone"]));
    expect(result.ignored).toEqual(["p_gone"]);
    expect(result.reassigned.size).toBe(0);
    expect(next).toEqual(after);
  });

  it("writes to the earlier replacement while it is alive, and picks another once it is deleted or in use", () => {
    const remembered = new Map([["p_gone", "p_alive"]]);
    const before: ObjectValue = { content: [{ type: "paragraph", id: "p_alive", children: [{ type: "text", text: "あ" }] }] };
    const after: ObjectValue = { content: [{ type: "paragraph", id: "p_gone", children: [{ type: "text", text: "あい" }] }] };
    let next = clone(after);
    expect([...reassignDeletedEntityIds(before, after, next, options(["p_gone"], remembered)).reassigned]).toEqual([["p_gone", "p_alive"]]);
    expect((next.content as ObjectValue[])[0].id).toBe("p_alive");

    next = clone(after);
    expect([...reassignDeletedEntityIds({ content: [] }, after, next, options(["p_gone", "p_alive"], remembered)).reassigned]).toEqual([["p_gone", "fresh_1"]]);
    expect(remembered.get("p_gone")).toBe("fresh_1");

    // The replacement is already written elsewhere by the same change: never two entities under one id.
    const both: ObjectValue = { content: [(before.content as ObjectValue[])[0], (after.content as ObjectValue[])[0]] };
    next = clone(both);
    const again = new Map([["p_gone", "p_alive"]]);
    expect([...reassignDeletedEntityIds(before, both, next, options(["p_gone"], again)).reassigned]).toEqual([["p_gone", "fresh_1"]]);
    expect((next.content as ObjectValue[]).map((block) => block.id)).toEqual(["p_alive", "fresh_1"]);
  });
});
