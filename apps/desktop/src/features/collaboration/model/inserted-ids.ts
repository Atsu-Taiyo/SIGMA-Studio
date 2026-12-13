import type { Graph3DSpec } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";

import { reassignDeletedEntityIds } from "./reinserted-ids";
import { isObject, type ObjectValue, type Value } from "./value";

/**
 * A shared document keeps every value with an `id` as one entity, so an id may appear once, and an
 * id that was deleted is never written again. What gets inserted does not know that: every table the
 * AI draws starts at `ai_table_col_1`, every 3D figure made from a template has a `parameter_s`, and
 * the AI may name a paragraph like one that was deleted earlier. Such an insertion was refused whole
 * (`DUPLICATE_ID`) or, under a deleted id, accepted and dropped without a trace (MISS R29).
 *
 * `SharedDocument.change` therefore passes what it is about to write through here. Only values the
 * change adds get a new id; what the document already had keeps its own. An id inside a figure is
 * renamed together with the figure's own references to it. Two blocks or figures with one id are
 * left alone: nothing here knows which of them the rest of the document means.
 *
 * Looking at this document is not enough for the parts of a figure. Another device may be adding the
 * same template at the same time, and the two writes of `solid_revolution` meet only after both are
 * made: the shared document keeps one of them and the other figure loses its parts (MISS R32). So a
 * part the change adds is written under its figure's id (`<figure>_solid_revolution`) unless its id
 * was minted on this device (`createId`'s random part) or is already under the figure's id. A figure's
 * id is minted, so its parts are then distinct on every device without seeing the others.
 * `onlyRepeated` keeps that for writes that start a shared document from content it already has.
 *
 * Returns `after` itself when there is nothing to rename, which is every ordinary edit.
 */
export function separateInsertedIds(
  before: ObjectValue,
  after: ObjectValue,
  isDeleted: (id: string) => boolean,
  beforeIds: ReadonlyMap<string, ObjectValue>,
  { onlyRepeated = false }: { onlyRepeated?: boolean } = {},
): ObjectValue {
  /** An id another device could write too: added by this change, and neither minted nor the figure's. */
  const isShared = (id: string, shapeId: string) =>
    !onlyRepeated && !beforeIds.has(id) && !id.startsWith(`${shapeId}_`) && !MINTED.test(id);
  const count = new Map<string, number>();
  let needed = false;
  walk(after, (object, id) => {
    const seen = count.get(id) ?? 0;
    count.set(id, seen + 1);
    needed ||= seen > 0 || (!beforeIds.has(id) && isDeleted(id));
    if (!needed && isObject(object.props)) walk(object.props, (_, inner) => { needed ||= isShared(inner, id); });
  });
  if (!needed) return after;

  const next = structuredClone(after);
  const shapes: { id: string; props: ObjectValue }[] = [];
  walk(next, (object, id) => {
    if (isObject(object.props)) shapes.push({ id, props: object.props });
  });
  // Ids that stay: everything outside a figure, and whatever a figure already had.
  const used = new Set(count.keys());
  const inside = new Map<string, number>();
  for (const shape of shapes) walk(shape.props, (_, id) => { inside.set(id, (inside.get(id) ?? 0) + 1); });
  for (const [id, total] of inside) if (total === count.get(id)) used.delete(id);
  const previousIds = new Map(shapes.map(({ id: shapeId, props }) => {
    const previous = new Set<string>();
    const previousProps = beforeIds.get(shapeId)?.props;
    if (previousProps) walk(previousProps, (_, id) => { previous.add(id); });
    walk(props, (_, id) => { if (previous.has(id)) used.add(id); });
    return [shapeId, previous] as const;
  }));

  // Charts last: they follow their table before their own ids are looked at.
  const isChart = ({ props }: { props: ObjectValue }) => Number(typeof props.sourceTableShapeId === "string");
  for (const { id: shapeId, props } of [...shapes].sort((a, b) => isChart(a) - isChart(b))) {
    const ids = new Set<string>();
    walk(props, (_, id) => { if (!previousIds.get(shapeId)?.has(id)) ids.add(id); });
    const renamed = new Map<string, string>();
    for (const id of ids) {
      if (!isShared(id, shapeId) && !used.has(id) && (beforeIds.has(id) || !isDeleted(id))) {
        used.add(id);
        continue;
      }
      // Made from the old id alone, so writing the same figure again gives the same ids.
      const base = `${shapeId}_${id}`;
      let replacement = base;
      for (let suffix = 2; used.has(replacement) || count.has(replacement) || isDeleted(replacement); suffix += 1) replacement = `${base}_${suffix}`;
      used.add(replacement);
      renamed.set(id, replacement);
    }
    if (renamed.size === 0) continue;
    // The hash that says which 3D figure a picture shows takes in the ids of the parts.
    const hashSpec = () => getGraph3DPreviewSourceHash(props.spec as unknown as Graph3DSpec);
    const hasCurrentPicture = props.previewSourceHash !== undefined && props.previewSourceHash === hashSpec();
    renameInsideShape(props, renamed);
    if (hasCurrentPicture) props.previewSourceHash = hashSpec();
    // A chart names its series after the rows or columns of its table, and keys their colours on them.
    const colors = isObject(props.spec) ? props.spec.seriesColors : undefined;
    if (isObject(colors)) for (const [id, replacement] of renamed) if (id in colors) colors[replacement] = colors[id];
    for (const other of shapes) if (other.props.sourceTableShapeId === shapeId) followChart(other.props, renamed);
  }

  // What is left under a deleted id is a block, a figure or a comment of its own.
  reassignDeletedEntityIds(before, next, next, { isDeleted, createId: (_, id) => `${id}_${crypto.randomUUID()}` });
  return next;
}

/** The random part of `createId` and `crypto.randomUUID`: no other device makes the same one. */
const MINTED = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function walk(value: Value, visit: (object: ObjectValue, id: string) => void): void {
  if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
  else if (isObject(value)) {
    if (typeof value.id === "string") visit(value, value.id);
    Object.values(value).forEach((child) => walk(child, visit));
  }
}

/** `rowId`, `objectIds`, … name something inside the same figure; `…ShapeId` and `…AssetId` do not. */
const REFERENCE_KEY = /(?:^id|(?<!Shape|Asset|^asset)Ids?)$/;
/** `labelTextShapeIdsByCurveId`: a record keyed on ids inside the figure. */
const RECORD_KEY = /By[A-Z]\w*Id$/;

/** Only ids and references change: an expression `x` or a label `P` may spell the same as an id. */
function renameInsideShape(value: Value, ids: ReadonlyMap<string, string>): void {
  if (Array.isArray(value)) {
    value.forEach((child) => renameInsideShape(child, ids));
    return;
  }
  if (!isObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (RECORD_KEY.test(key) && isObject(child)) {
      value[key] = Object.fromEntries(Object.entries(child).map(([id, shapeId]) => [ids.get(id) ?? id, shapeId]));
    } else if (REFERENCE_KEY.test(key) && typeof child === "string") value[key] = ids.get(child) ?? child;
    else if (REFERENCE_KEY.test(key) && Array.isArray(child)) {
      value[key] = child.map((id) => typeof id === "string" ? ids.get(id) ?? id : id);
    } else renameInsideShape(child, ids);
  }
}

/** A linked chart keys its series and their colours on the table's row and column IDs. */
export function followChart(chart: ObjectValue, trackIds: ReadonlyMap<string, string>): void {
  if (isObject(chart.spec) && isObject(chart.spec.seriesColors)) {
    chart.spec.seriesColors = Object.fromEntries(Object.entries(chart.spec.seriesColors).map(([key, color]) => {
      // A pie slice is keyed `<trackId>:<label>`.
      const separator = key.indexOf(":");
      const prefix = separator > 0 ? trackIds.get(key.slice(0, separator)) : undefined;
      return [trackIds.get(key) ?? (prefix ? `${prefix}${key.slice(separator)}` : key), color];
    }));
  }
  for (const series of isObject(chart.dataSnapshot) ? chart.dataSnapshot.series as Value[] ?? [] : []) {
    if (isObject(series) && typeof series.id === "string") series.id = trackIds.get(series.id) ?? series.id;
  }
}
