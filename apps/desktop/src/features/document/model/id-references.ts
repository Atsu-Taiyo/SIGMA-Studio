/**
 * Every field of a SigmaDoc that holds the `id` of another value in the document, by its name. A
 * string, a list of strings, or a record whose values are ids (its keys are not followed: they are
 * names such as an axis or a graph's point).
 *
 * - In the body: `columnStartIds` (the children that start the columns of a layout section).
 * - In a comment's anchor: `blockId`, `mathInlineId`, `mathInlineIds`, `shapeId`, `shapeIds`. A figure's
 *   anchor uses `blockId` and `shapeId` too.
 * - Inside figures: grouping (`parentId`, `groupId`), images (`assetId`, `previewAssetId`), a chart's
 *   table (`sourceTableShapeId`), a graph's label shapes, a table's rows and columns, and the
 *   parameters, objects and cuts of a 3D figure.
 *
 * Not named like an id, and so not here: a chart's series (`id`, and the keys of `seriesColors`) repeat
 * its table's column or row ids. They stay inside the chart and follow its table (`followChart`).
 *
 * Code that gives a value a new id passes what it writes through `followIdReferences` so that nothing
 * keeps pointing at the old one (MISS R29). `id-references.test.ts` reads the model's type files and
 * fails when a field named like an id (`…Id`, `…Ids`, `…IdsBy…`) is neither here nor in its list of
 * fields that hold something else (a user, a style), so a new field cannot be missed.
 */
export const ID_REFERENCE_FIELDS: ReadonlySet<string> = new Set([
  "columnStartIds",
  "blockId",
  "mathInlineId",
  "mathInlineIds",
  "shapeId",
  "shapeIds",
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
  "rowId",
  "columnId",
  "beforeRowId",
  "beforeColumnId",
  "parameterId",
  "targetObjectIds",
  "objectIds",
  "cutId",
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
