import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript-compiler-api";
import { describe, expect, it } from "vitest";
import type { SigmaDocument } from "./document";
import {
  COMMENT_ANCHOR_FIELDS,
  FIGURE_ANCHOR_FIELDS,
  followIdReferences,
  ID_REFERENCE_FIELDS,
  settleAnchorHolders,
  VALUE_REFERENCE_FIELDS,
  type AnchorFields,
} from "./id-references";

/** Fields named like an id that hold something other than a value of the document. */
const NOT_ID_REFERENCES: Record<string, string> = {
  authorId: "a user who wrote a comment",
  byCellId: "computed results of a table's formulas, keyed by cell; never saved",
  docId: "the document itself",
  layerId: "the handwriting layer of a line in the editor (lib/notebook-ink.ts); never saved",
  mentionUserId: "a user mentioned in a comment",
  styleId: "a box style from the style catalog",
};

const NAMED_LIKE_AN_ID = /^[a-z][A-Za-z]*Ids?(?:By[A-Z][A-Za-z]*)?$/;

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

/**
 * The kinds of the union `name` declared in `file` (its members are told apart by `type`), each with
 * its fields named like an id, read through the types the file declares (`start.blockId`).
 */
function anchorKindsIn(file: URL, name: string): Record<string, string[]> {
  const source = ts.createSourceFile(file.pathname, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const declared = new Map<string, ts.Node>();
  source.forEachChild((node) => {
    if (ts.isInterfaceDeclaration(node)) declared.set(node.name.text, node);
    if (ts.isTypeAliasDeclaration(node)) declared.set(node.name.text, node.type);
  });
  const resolve = (type: ts.Node | undefined): ts.Node | undefined => (
    type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) ? declared.get(type.typeName.text) : type
  );
  const fieldsOf = (node: ts.Node | undefined): ts.PropertySignature[] => (
    node && (ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) ? node.members.filter(ts.isPropertySignature) : []
  );
  const nameOf = (field: ts.PropertySignature) => (ts.isIdentifier(field.name) ? field.name.text : "");
  const idFields = (node: ts.Node | undefined, prefix: string): string[] => fieldsOf(node).flatMap((field) => (
    NAMED_LIKE_AN_ID.test(nameOf(field)) ? [`${prefix}${nameOf(field)}`] : idFields(resolve(field.type), `${prefix}${nameOf(field)}.`)
  ));
  const union = declared.get(name);
  if (!union || !ts.isUnionTypeNode(union)) throw new Error(`${name} is not a union declared in ${file.pathname}`);
  return Object.fromEntries(union.types.map((member) => {
    const node = resolve(member);
    const type = fieldsOf(node).find((field) => nameOf(field) === "type")?.type;
    if (!type || !ts.isLiteralTypeNode(type) || !ts.isStringLiteral(type.literal)) throw new Error(`a member of ${name} has no type`);
    return [type.literal.text, idFields(node, "").sort()];
  }));
}

const fieldsIn = ({ at, inside, covers }: AnchorFields) => [...at, ...Object.keys(inside), ...Object.values(inside), ...covers];
const listed = (table: Record<string, AnchorFields>) => Object.fromEntries(Object.entries(table).map(([kind, fields]) => [kind, fieldsIn(fields).sort()]));

describe("the tables of what points at an id", () => {
  it("list every field of the model named like an id, apart from those that hold something else", () => {
    const found = fieldsNamedLikeIds();

    expect([...found].filter((field) => !ID_REFERENCE_FIELDS.has(field) && !(field in NOT_ID_REFERENCES)).sort()).toEqual([]);
    expect([...ID_REFERENCE_FIELDS].filter((field) => !found.has(field)).sort()).toEqual([]);
    expect(Object.keys(NOT_ID_REFERENCES).filter((field) => !found.has(field) || ID_REFERENCE_FIELDS.has(field)).sort()).toEqual([]);
  });

  it("list every kind of anchor of a comment and of a figure, with each of its fields named like an id", () => {
    expect(listed(COMMENT_ANCHOR_FIELDS)).toEqual(anchorKindsIn(new URL("./comments.ts", import.meta.url), "SigmaCommentAnchor"));
    expect(listed(FIGURE_ANCHOR_FIELDS)).toEqual(anchorKindsIn(new URL("../overlay-model.ts", import.meta.url), "OverlayAnchor"));
  });

  it("name each field once: under one heading of a kind of anchor, and either in an anchor or outside", () => {
    for (const fields of [...Object.values(COMMENT_ANCHOR_FIELDS), ...Object.values(FIGURE_ANCHOR_FIELDS)]) {
      expect(fieldsIn(fields), "a field of an anchor has one meaning").toHaveLength(new Set(fieldsIn(fields)).size);
    }
    const outside = [...VALUE_REFERENCE_FIELDS.at, ...VALUE_REFERENCE_FIELDS.own];
    const inAnchors = [...Object.values(COMMENT_ANCHOR_FIELDS), ...Object.values(FIGURE_ANCHOR_FIELDS)].flatMap(fieldsIn).map((path) => path.split(".").pop());

    expect(outside).toHaveLength(new Set(outside).size);
    expect(outside.filter((field) => inAnchors.includes(field))).toEqual([]);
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

describe("settleAnchorHolders", () => {
  const math = (id: string) => ({ type: "mathInline", id, tex: "x", display: "inline" });
  const paragraph = (id: string, children: unknown[] = []) => ({ type: "paragraph", id, children });
  const thread = (id: string, anchor: Record<string, unknown>) => ({ id, anchor, createdAt: "2026-12-01T00:00:00.000Z", messages: [] });
  const textShape = (id: string, blocks: unknown[], anchor?: Record<string, unknown>) => ({
    id, type: "text", x: 0, y: 0, ...(anchor ? { anchor } : {}), props: { w: 80, h: 20, blocks },
  });
  /** A formula in a heading of a box, one in the box's title, one in a list item and one in a figure's text. */
  const documentWith = (comments: unknown[], shapes: unknown[] = []) => ({
    version: "2.0",
    docId: "doc",
    metadata: { title: "" },
    content: [
      paragraph("p_before"),
      { type: "boxBlock", id: "box", styleId: "fancybox", title: [math("m_title")], blocks: [{ type: "heading", id: "h_now", level: 3, children: [math("m_body")] }] },
      { type: "list", id: "list", listType: "bullet", items: [{ type: "listItem", id: "li", children: [math("m_item")] }] },
    ],
    comments,
    pageLayout: { overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [textShape("s_before", []), textShape("s_now", [paragraph("s_now_p", [math("m_figure")])]), ...shapes] } } },
  }) as unknown as SigmaDocument;
  const anchorsOf = (document: SigmaDocument) => (document.comments ?? []).map((comment) => comment.anchor);
  /** An item in the document, by the field that names what holds it, and what holds it there. */
  const placed = { blockId: { item: "m_body", holder: "h_now", before: "p_before" }, shapeId: { item: "m_figure", holder: "s_now", before: "s_before" } };

  it("names what holds the item now, for every kind of anchor that names a holder, and changes nothing else", () => {
    const kinds = Object.entries(COMMENT_ANCHOR_FIELDS).flatMap(([kind, fields]) => Object.entries(fields.inside).map(([itemField, holderField]) => ({ kind, itemField, holderField })));
    expect(kinds.map(({ kind }) => kind)).toEqual(["inlineMath", "overlayMath"]);

    for (const { kind, itemField, holderField } of kinds) {
      const { item, holder, before } = placed[holderField];
      const anchor = { type: kind, [itemField]: item, [holderField]: before, tex: "x", quote: "$x$" };
      const unnamed = { type: kind, [itemField]: item, tex: "x" };

      expect(anchorsOf(settleAnchorHolders(documentWith([thread("moved", anchor), thread("unnamed", unnamed)]))), kind).toEqual([
        { ...anchor, [holderField]: holder },
        { ...unnamed, [holderField]: holder },
      ]);
    }
  });

  it("reads the holder from the document: the nearest block around a formula of the body, the figure around one in its text", () => {
    const on = (mathInlineId: string) => thread(`on_${mathInlineId}`, { type: "inlineMath", blockId: "p_before", mathInlineId });
    const settled = settleAnchorHolders(documentWith([on("m_body"), on("m_title"), on("m_item"), on("m_figure")]));

    expect(anchorsOf(settled).map((anchor) => (anchor as { blockId: string }).blockId)).toEqual(["h_now", "box", "li", "p_before"]);
  });

  it("keeps the holder an anchor names while it still holds the item, in a document that holds one item id twice", () => {
    // A document from before ids were told apart: the same formula id in two paragraphs and in two figures.
    const twice = (comments: unknown[]) => {
      const document = documentWith(comments, [textShape("s_first", [paragraph("s_first_p", [math("m_twice_figure")])]), textShape("s_second", [paragraph("s_second_p", [math("m_twice_figure")])])]);
      return { ...document, content: [...document.content, paragraph("p_first", [math("m_twice")]), paragraph("p_second", [math("m_twice")])] } as SigmaDocument;
    };
    const inBody = (blockId: string) => thread(`on_${blockId}`, { type: "inlineMath", blockId, mathInlineId: "m_twice" });
    const inFigure = (shapeId: string) => thread(`on_${shapeId}`, { type: "overlayMath", shapeId, mathInlineId: "m_twice_figure" });

    const named = twice([inBody("p_first"), inBody("p_second"), inFigure("s_first"), inFigure("s_second")]);
    expect(settleAnchorHolders(named)).toBe(named);

    // What holds the item no longer: the first that does, in reading order.
    const elsewhere = settleAnchorHolders(twice([inBody("p_before"), inFigure("s_before")]));
    expect(anchorsOf(elsewhere)).toEqual([
      { type: "inlineMath", blockId: "p_first", mathInlineId: "m_twice" },
      { type: "overlayMath", shapeId: "s_first", mathInlineId: "m_twice_figure" },
    ]);
  });

  it("moves a holder only to what took the item in the edit, never to what held it before the edit", () => {
    // A document from before ids were told apart: the same formula id in two paragraphs and in two
    // figures, with a comment on the first of each. `first` is the formula the first of each holds.
    const twice = (first: string, takers: { content?: unknown[]; shapes?: unknown[] } = {}) => {
      const document = documentWith(
        [thread("on_body", { type: "inlineMath", blockId: "p_first", mathInlineId: "m_twice" }), thread("on_figure", { type: "overlayMath", shapeId: "s_first", mathInlineId: "m_twice_figure" })],
        [textShape("s_first", [paragraph("s_first_p", [math(`${first}_figure`)])]), textShape("s_second", [paragraph("s_second_p", [math("m_twice_figure")])]), ...(takers.shapes ?? [])],
      );
      return { ...document, content: [...document.content, paragraph("p_first", [math(first)]), paragraph("p_second", [math("m_twice")]), ...(takers.content ?? [])] } as SigmaDocument;
    };
    const before = twice("m_twice");

    // The edit wrote another formula where the commented one was. Nothing took the commented one, so
    // the comments stay: the second paragraph and figure held it before the edit as well.
    const rewritten = twice("m_rewritten");
    expect(settleAnchorHolders(rewritten, before)).toBe(rewritten);

    // The edit also put it somewhere new: the comments go there, past what held it all along.
    const moved = twice("m_rewritten", { content: [paragraph("p_taker", [math("m_twice")])], shapes: [textShape("s_taker", [paragraph("s_taker_p", [math("m_twice_figure")])])] });
    expect(anchorsOf(settleAnchorHolders(moved, before))).toEqual([
      { type: "inlineMath", blockId: "p_taker", mathInlineId: "m_twice" },
      { type: "overlayMath", shapeId: "s_taker", mathInlineId: "m_twice_figure" },
    ]);
  });

  it("leaves an anchor whose item is gone, and every anchor that names no holder, and then returns the document itself", () => {
    const comments = [
      thread("gone", { type: "inlineMath", blockId: "p_before", mathInlineId: "m_gone" }),
      thread("settled", { type: "inlineMath", blockId: "h_now", mathInlineId: "m_body" }),
      thread("range", { type: "textRange", start: { blockId: "p_gone", offset: 0 }, end: { blockId: "p_before", offset: 1 }, quote: "x", mathInlineIds: ["m_body"] }),
      thread("block", { type: "block", blockId: "p_gone" }),
      thread("shape", { type: "overlayShape", shapeIds: ["s_gone"] }),
      thread("region", { type: "canvasRegion", bounds: { x: 0, y: 0, w: 1, h: 1 } }),
      thread("whole", { type: "document" }),
    ];
    const shapes = [textShape("on_block", [], { type: "block", blockId: "p_gone", dy: 0 }), textShape("on_shape", [], { type: "shape", shapeId: "s_gone", dx: 0, dy: 0 }), textShape("on_page", [], { type: "page" })];
    const document = documentWith(comments, shapes);

    expect(settleAnchorHolders(document)).toBe(document);
  });
});
