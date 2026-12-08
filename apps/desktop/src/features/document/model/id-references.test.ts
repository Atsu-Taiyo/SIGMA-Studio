import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { followIdReferences, ID_REFERENCE_FIELDS } from "./id-references";

/** Fields named like an id that hold something other than a value of the document. */
const NOT_ID_REFERENCES: Record<string, string> = {
  authorId: "a user who wrote a comment",
  byCellId: "computed results of a table's formulas, keyed by cell; never saved",
  docId: "the document itself",
  mentionUserId: "a user mentioned in a comment",
  styleId: "a box style from the style catalog",
};

/** The type files that describe what a SigmaDoc holds. */
function modelTypeFiles(): URL[] {
  const model = new URL("./", import.meta.url);
  return [
    ...readdirSync(model).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).map((name) => new URL(name, model)),
    new URL("../overlay-model.ts", import.meta.url),
  ];
}

function fieldsNamedLikeIds(): Set<string> {
  const fields = new Set<string>();
  for (const file of modelTypeFiles()) {
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const [, field] of source.matchAll(/\b([a-z][A-Za-z]*Ids?(?:By[A-Z][A-Za-z]*)?)\??\s*:/g)) fields.add(field!);
  }
  return fields;
}

describe("ID_REFERENCE_FIELDS", () => {
  it("lists every field of the model named like an id, apart from those that hold something else", () => {
    const found = fieldsNamedLikeIds();

    expect([...found].filter((field) => !ID_REFERENCE_FIELDS.has(field) && !(field in NOT_ID_REFERENCES)).sort()).toEqual([]);
    expect([...ID_REFERENCE_FIELDS].filter((field) => !found.has(field)).sort()).toEqual([]);
    expect(Object.keys(NOT_ID_REFERENCES).filter((field) => !found.has(field) || ID_REFERENCE_FIELDS.has(field)).sort()).toEqual([]);
  });

  it("followIdReferences follows every listed field, in any shape it takes, and nothing else", () => {
    const follow = (id: string) => (id === "old" ? "new" : id);
    for (const field of ID_REFERENCE_FIELDS) {
      const value = {
        id: "old",
        text: "old",
        children: [
          { [field]: "old" },
          { [field]: ["old", "other"] },
          { nested: { [field]: { old: "old", list: ["old"] } } },
        ],
      };

      expect(followIdReferences(value, follow), field).toEqual({
        id: "old",
        text: "old",
        children: [
          { [field]: "new" },
          { [field]: ["new", "other"] },
          { nested: { [field]: { old: "new", list: ["new"] } } },
        ],
      });
    }
  });
});
