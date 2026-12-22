import type { OverlayAnchor } from "../overlay-model";
import type { SigmaCommentAnchor } from "./comments";
import type { SigmaDocument } from "./document";

/**
 * What points at the `id` of another value in a SigmaDoc (MISS R29), kind by kind. Every field that
 * holds such an id is in one of the three tables below, under what it names:
 *
 * - `at`: a whole value by its id: a block, a figure, an asset. The id stays with its value, so an
 *   edit that keeps the value needs nothing, and one that does not leaves the reference pointing at
 *   nothing.
 * - `inside`: an item inside a block or a figure (a formula), and the field that names what holds it.
 *   The item is what the reference points at. Where it sits follows an AI edit that says where the
 *   item went (`settleAnchorHolders`, each time one is applied): a formula that keeps its id while it
 *   moves to another paragraph or box takes its comment along.
 * - `covers`: ids kept only as a record of what an anchor covered, like its quote (a text range points
 *   at offsets in its blocks; the formulas in it are not where it is).
 * - `own` (outside anchors): an item of the very value that holds the reference: the children that
 *   start a layout section's columns, a table's rows and columns, the parts of a 3D figure. No field
 *   names a holder, so there is none to settle.
 *
 * `id-references.test.ts` reads the model's type files and fails when a kind of anchor, a field of one
 * named like an id, or any other field named like an id (`…Id`, `…Ids`, `…IdsBy…`) is in no table (and
 * not in its own list of fields that hold something else: a user, a style), so none can be missed.
 */
export interface AnchorFields {
  readonly at: readonly string[];
  readonly inside: Readonly<Record<string, AnchorHolderField>>;
  readonly covers: readonly string[];
}

/** The field that names what holds an item: a block of the body, or a figure. */
export type AnchorHolderField = "blockId" | "shapeId";

/** A comment's anchor (`SigmaCommentAnchor`). */
export const COMMENT_ANCHOR_FIELDS: { readonly [Kind in SigmaCommentAnchor["type"]]: AnchorFields } = {
  textRange: { at: ["start.blockId", "end.blockId"], inside: {}, covers: ["mathInlineIds"] },
  inlineMath: { at: [], inside: { mathInlineId: "blockId" }, covers: [] },
  block: { at: ["blockId"], inside: {}, covers: [] },
  overlayShape: { at: ["shapeIds"], inside: {}, covers: [] },
  overlayMath: { at: [], inside: { mathInlineId: "shapeId" }, covers: [] },
  canvasRegion: { at: [], inside: {}, covers: [] },
  document: { at: [], inside: {}, covers: [] },
};

/** A figure's anchor (`OverlayAnchor`). */
export const FIGURE_ANCHOR_FIELDS: { readonly [Kind in OverlayAnchor["type"]]: AnchorFields } = {
  block: { at: ["blockId"], inside: {}, covers: [] },
  shape: { at: ["shapeId"], inside: {}, covers: [] },
  page: { at: [], inside: {}, covers: [] },
};

/**
 * The fields outside anchors: in the body (`columnStartIds`) and inside figures (grouping, images, a
 * chart's table, a graph's label shapes, a table's rows and columns, the parts of a 3D figure).
 *
 * Not named like an id, and so not here: a chart's series (`id`, and the keys of `seriesColors`) repeat
 * its table's column or row ids. They stay inside the chart and follow its table (`followChart`).
 */
export const VALUE_REFERENCE_FIELDS: { readonly at: readonly string[]; readonly own: readonly string[] } = {
  at: [
    "startBlockId",
    "sectionId",
    "parentId",
    "groupId",
    "assetId",
    "previewAssetId",
    "sourceTableShapeId",
    "axisLabelTextShapeIds",
    "labelTextShapeIds",
    "labelTextShapeIdsByCurveId",
    "pointLabelTextShapeIdsByPointId",
    "annotationTextShapeIdsByAnnotationId",
  ],
  own: [
    "columnStartIds",
    "rowId",
    "columnId",
    "beforeRowId",
    "beforeColumnId",
    "parameterId",
    "targetObjectIds",
    "objectIds",
    "cutId",
  ],
};

/**
 * Every field of a SigmaDoc that holds the `id` of another value in the document, by its name: the
 * fields of the tables above. A string, a list of strings, or a record whose values are ids (its keys
 * are not followed: they are names such as an axis or a graph's point).
 *
 * Code that gives a value a new id passes what it writes through `followIdReferences` so that nothing
 * in it keeps pointing at the old one.
 */
export const ID_REFERENCE_FIELDS: ReadonlySet<string> = new Set([
  ...[...Object.values(COMMENT_ANCHOR_FIELDS), ...Object.values(FIGURE_ANCHOR_FIELDS)]
    .flatMap(({ at, inside, covers }) => [...at, ...Object.keys(inside), ...Object.values(inside), ...covers])
    .map((path) => path.slice(path.lastIndexOf(".") + 1)),
  ...VALUE_REFERENCE_FIELDS.at,
  ...VALUE_REFERENCE_FIELDS.own,
]);

/**
 * `value` with every id in an `ID_REFERENCE_FIELDS` field replaced by `follow(id, holder)`; `id` fields
 * stay. `holder` is the nearest value with an `id` around the field (the field's own value when it has
 * one), such as the layout section whose `layout.columnStartIds` names its children.
 */
export function followIdReferences<T>(value: T, follow: (id: string, holder: object | undefined) => string): T {
  const followed = (reference: unknown, holder: object | undefined): unknown => {
    if (typeof reference === "string") return follow(reference, holder);
    if (Array.isArray(reference)) return reference.map((child) => followed(child, holder));
    if (reference !== null && typeof reference === "object") {
      return Object.fromEntries(Object.entries(reference).map(([key, child]) => [key, followed(child, holder)]));
    }
    return reference;
  };
  const visit = (node: unknown, holder: object | undefined): unknown => {
    if (Array.isArray(node)) return node.map((child) => visit(child, holder));
    if (node === null || typeof node !== "object") return node;
    const within = typeof (node as { id?: unknown }).id === "string" ? node : holder;
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [
      key,
      ID_REFERENCE_FIELDS.has(key) ? followed(child, within) : visit(child, within),
    ]));
  };
  return visit(value, undefined) as T;
}

/**
 * Every item with an id in `value` with what holds it, in reading order: `holder` when given (a figure,
 * at whatever depth the item sits in it), else the nearest value with an id around the item (a formula's
 * paragraph or list item, or the box whose title it is in).
 */
function itemHolders(value: unknown, holder?: string): [item: string, holder: string][] {
  const holders: [string, string][] = [];
  const visit = (node: unknown, around: string | undefined): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, around);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const id = (node as { id?: unknown }).id;
    if (typeof id === "string" && around !== undefined) holders.push([id, holder ?? around]);
    for (const child of Object.values(node)) visit(child, typeof id === "string" ? id : around);
  };
  visit(value, holder);
  return holders;
}

/** What holds each item an anchor can name the holder of, in reading order, by the field that names it. */
function indexHolders(entries: [string, string][]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const [id, parent] of entries) {
    const seen = result.get(id);
    if (seen) seen.push(parent);
    else result.set(id, [parent]);
  }
  return result;
}

function anchorHolders(document: SigmaDocument): Record<AnchorHolderField, Map<string, string[]>> {
  return {
    // The body only: a comment on a formula of the body names a block of the body.
    blockId: indexHolders(itemHolders(document.content)),
    shapeId: indexHolders((document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
      .flatMap((shape) => shape.type === "line" ? [] : itemHolders(shape.props, shape.id))),
  };
}

/**
 * `document`, the result of an edit of `before`, with the holder field of every anchor
 * (`AnchorFields.inside`) following its item where the edit says where the item went: what the anchor
 * names holds the item no longer, and something holds it that did not in `before`. The anchor then
 * names that holder, the first in reading order. In every other case it names what it named: while that
 * still holds the item, when nothing took the item in the edit (a document from before ids were told
 * apart may hold one formula id in two figures, and a comment on the one whose formula the edit rewrote
 * is not the other's), and when the item is no longer in the document (it points at nothing). Without
 * `before`, `document` is read alone and all that holds the item counts as having taken it. Returns
 * `document` itself when nothing changes.
 *
 * The one place where references follow an applied AI edit (MISS R29): the ids of the edit are decided
 * by then, and every draft is applied through `createAiEditSessionDocumentDraft`, which ends here.
 */
export function settleAnchorHolders<T extends SigmaDocument>(document: T, before?: SigmaDocument): T {
  let now: ReturnType<typeof anchorHolders> | undefined;
  let then: ReturnType<typeof anchorHolders> | undefined;
  const holding = (holders: ReturnType<typeof anchorHolders>, field: AnchorHolderField, item: string): string[] => (
    holders[field].get(item) ?? []
  );
  const settle = <Anchor extends { type: string }>(anchor: Anchor, fields: AnchorFields): Anchor => {
    let next = anchor;
    for (const [itemField, holderField] of Object.entries(fields.inside)) {
      const item = (anchor as Record<string, unknown>)[itemField];
      if (typeof item !== "string") continue;
      const holders = holding(now ??= anchorHolders(document), holderField, item);
      if (holders.some((holder) => holder === (next as Record<string, unknown>)[holderField])) continue;
      const held = before && holders.length > 0 ? holding(then ??= anchorHolders(before), holderField, item) : [];
      const taker = holders.find((holder) => !held.includes(holder));
      if (taker !== undefined) next = { ...next, [holderField]: taker };
    }
    return next;
  };

  let changed = false;
  const comments = document.comments?.map((thread) => {
    const anchor = settle(thread.anchor, COMMENT_ANCHOR_FIELDS[thread.anchor.type]);
    if (anchor === thread.anchor) return thread;
    changed = true;
    return { ...thread, anchor };
  });
  const overlay = document.pageLayout?.overlay;
  const snapshot = overlay?.overlaySnapshot;
  const shapes = snapshot?.shapes.map((shape) => {
    if (shape.type === "line" && shape.props.ink?.pin?.type === "formula") {
      const pin = shape.props.ink.pin;
      const target = settle(pin, COMMENT_ANCHOR_FIELDS.inlineMath);
      if (target === pin) return shape;
      changed = true;
      return {
        ...shape,
        ...(shape.anchor?.type === "block" ? { anchor: { ...shape.anchor, blockId: target.blockId } } : {}),
        props: { ...shape.props, ink: { ...shape.props.ink, pin: target } },
      };
    }
    if (!shape.anchor) return shape;
    const anchor = settle(shape.anchor, FIGURE_ANCHOR_FIELDS[shape.anchor.type]);
    if (anchor === shape.anchor) return shape;
    changed = true;
    return { ...shape, anchor };
  });
  if (!changed) return document;
  return {
    ...document,
    ...(comments ? { comments } : {}),
    ...(document.pageLayout && overlay && snapshot && shapes
      ? { pageLayout: { ...document.pageLayout, overlay: { ...overlay, overlaySnapshot: { ...snapshot, shapes } } } }
      : {}),
  };
}
