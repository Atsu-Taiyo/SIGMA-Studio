import { normalizeOverlayGroups } from "../overlay-group-normalization";
import type { OverlayAsset, OverlayShape, OverlaySnapshot } from "../overlay-model";
import { mergeEntity3 } from "./three-way-merge";

/**
 * What a figure layer writes: only what it changed since `base`, applied to the document's `current`
 * overlay (MISS.md R33).
 *
 * A figure layer edits its own copy of the shapes and, while a shape is being edited (a 3D figure's
 * direct edit, typing in a text box), does not take in shapes others add or move. Writing that copy
 * whole erased those shapes and put the moved ones back. `base` is the overlay the copy was last made
 * from (the document's, taken in, or the layer's own last write), so `local` minus `base` is this
 * layer's edit and nothing else.
 *
 * - Shapes this layer added, changed or deleted are applied. Everything else is `current`'s.
 * - A shape both sides changed is merged by field with `mergeEntity3`: a field only one side changed
 *   takes that side's value, text both sides typed into is kept from both, and a value both set
 *   differently takes this layer's (it is the edit being made now).
 * - A deletion wins over a change, whichever side made it, as in the shared document (a delayed edit
 *   cannot bring back a deleted entity). The layer's copy also changes anchored shapes' positions by
 *   itself, so "changed here" cannot tell an edit from a re-anchor.
 * - Order: this layer's order when it reordered shapes, `current`'s otherwise; a shape only one side
 *   has goes after the shape it followed on that side.
 *
 * Returns `local` itself when `current` is still `base`, which is every write without another writer.
 */
export function mergeOverlaySnapshot(
  base: OverlaySnapshot,
  local: OverlaySnapshot,
  current: OverlaySnapshot | undefined,
): OverlaySnapshot {
  if (!current || current === base || sameValue(current, base)) return local;

  const baseShapes = byId(base.shapes);
  const localShapes = byId(local.shapes);
  const currentShapes = byId(current.shapes);
  const removedHere = new Set([...baseShapes.keys()].filter((id) => !localShapes.has(id)));
  const kept = new Map<string, OverlayShape>();
  for (const shape of current.shapes) {
    if (removedHere.has(shape.id)) continue;
    const before = baseShapes.get(shape.id);
    const mine = localShapes.get(shape.id);
    kept.set(shape.id, before && mine && !sameValue(mine, before) ? mergeShape(before, mine, shape) : shape);
  }
  for (const shape of local.shapes) {
    if (!baseShapes.has(shape.id) && !currentShapes.has(shape.id)) kept.set(shape.id, shape);
  }

  const localIds = local.shapes.map((shape) => shape.id);
  const currentIds = current.shapes.map((shape) => shape.id);
  const reordered = !sameOrder(base.shapes.map((shape) => shape.id), localIds);
  const order = interleave(reordered ? localIds : currentIds, reordered ? currentIds : localIds, kept);
  const shapes = normalizeOverlayGroups(order.map((id) => kept.get(id)!));

  const extensions = mergeEntity3(base.extensions, local.extensions, current.extensions).value;
  const assets: Record<string, OverlayAsset> = { ...mergeEntity3(base.assets, local.assets, current.assets).value };
  // An asset a kept shape still uses is not this layer's to drop (another writer's shape may use it).
  const referenced = JSON.stringify([shapes, extensions ?? null]);
  for (const [id, asset] of Object.entries({ ...local.assets, ...current.assets })) {
    if (!assets[id] && referenced.includes(JSON.stringify(id))) assets[id] = asset;
  }
  return { version: 1, shapes, assets, ...(extensions ? { extensions } : {}) };
}

/** This layer is `ours`. A merge that repeats an id inside the shape is not a valid shape: keep this layer's. */
function mergeShape(base: OverlayShape, local: OverlayShape, current: OverlayShape): OverlayShape {
  if (sameValue(current, base)) return local;
  // The kernel tells formulas apart by object identity, so the sides must not share objects.
  const merged = mergeEntity3(base, structuredClone(local), structuredClone(current));
  return merged.report.duplicateIds.length > 0 ? local : merged.value;
}

/** `primary`'s order, with each id only `secondary` has placed after the id it followed there. */
function interleave(primary: string[], secondary: string[], kept: ReadonlyMap<string, unknown>): string[] {
  const order = primary.filter((id) => kept.has(id));
  const placed = new Set(order);
  secondary.forEach((id, index) => {
    if (placed.has(id) || !kept.has(id)) return;
    let previous = index - 1;
    while (previous >= 0 && !placed.has(secondary[previous])) previous -= 1;
    order.splice(previous < 0 ? 0 : order.indexOf(secondary[previous]) + 1, 0, id);
    placed.add(id);
  });
  return order;
}

/** Whether the ids both lists have come in the same order in each. */
function sameOrder(base: string[], local: string[]): boolean {
  const inBase = new Set(base);
  const inLocal = new Set(local);
  const before = base.filter((id) => inLocal.has(id));
  const after = local.filter((id) => inBase.has(id));
  return before.every((id, index) => after[index] === id);
}

function byId(shapes: OverlayShape[]): Map<string, OverlayShape> {
  return new Map(shapes.map((shape) => [shape.id, shape]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON equality: key order and `undefined` members do not count, as when the document is saved. */
function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => sameValue(value, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const keys = (record: Record<string, unknown>) => Object.keys(record).filter((key) => record[key] !== undefined);
  const leftKeys = keys(left);
  return leftKeys.length === keys(right).length && leftKeys.every((key) => sameValue(left[key], right[key]));
}
