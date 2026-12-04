import { isInlineContent } from "./rich-text";
import type { SharedDocument } from "./shared-document";
import { isObject, type ObjectValue, type Value } from "./value";

/**
 * A shared document never brings a deleted entity back. `SharedDocument.change` records every id a
 * change removes, and from then on drops, without a trace, any insertion or edit under that id
 * together with everything written inside it ("Delayed edits cannot resurrect a deleted entity").
 * The rule protects a peer's deletion from another replica's late edit of the same entity.
 *
 * It must not swallow a deliberate new insertion that merely reuses an id. The editor derives the
 * id of an empty problem area's paragraph from the problem (`…_lead_empty`), so an area that was
 * filled, emptied and typed into again was written under a deleted id: the text never reached the
 * document, and the editing surface stayed apart from it (MISS R26).
 *
 * A replica therefore renames, in its own change, every entity the change adds under a deleted id
 * (`reassignDeletedEntityIds`) before the change reaches the shared document. The shared
 * document does the same for a writer that has not (`separateInsertedIds`), such as the server applying an AI proposal.
 */

/** Whether the shared document has recorded this entity id as deleted. */
export function deletedEntityIds(shared: SharedDocument): (id: string) => boolean {
  // `SharedDocument` keeps its tombstones in the Y.Map of this name and offers no reader for them.
  const deleted = shared.doc.getMap<boolean>("deleted");
  return (id) => deleted.get(id) === true;
}

export interface DeletedEntityWrites {
  /** Added entities whose id was deleted before: old id → the id they are written under instead. */
  reassigned: Map<string, string>;
  /** Entities the change still writes under a deleted id (the projection it was made against had them). */
  ignored: string[];
}

export interface ReassignDeletedEntityIdsOptions {
  isDeleted(id: string): boolean;
  createId(entity: ObjectValue, id: string): string;
  /**
   * Earlier choices of this replica, old id → replacement. A replacement that is still alive is
   * used again, so a surface that keeps writing the old id keeps writing the same entity.
   */
  remembered?: Map<string, string>;
}

/**
 * Renames the entities `after` adds under a deleted id, and every reference to them, in `next`.
 *
 * `before` and `after` are the documents of the change as the caller holds them; subtrees they share
 * by reference are skipped, so an ordinary edit costs a walk over what it touched. `next` is the
 * JSON copy of `after` that will be handed to the shared document; only it is modified.
 */
export function reassignDeletedEntityIds(
  before: ObjectValue,
  after: ObjectValue,
  next: ObjectValue,
  options: ReassignDeletedEntityIdsOptions,
): DeletedEntityWrites {
  const written = new Map<string, ObjectValue>();
  collectDeletedEntityWrites(after, before, options.isDeleted, written);
  const result: DeletedEntityWrites = { reassigned: new Map(), ignored: [] };
  if (written.size === 0) return result;

  const beforeIds = collectEntityIds(before);
  const nextIds = collectEntityIds(next);
  const used = new Set<string>();
  for (const [id, entity] of written) {
    if (beforeIds.has(id)) {
      // The caller still saw this entity: a late edit of something a peer deleted. Deletion wins.
      result.ignored.push(id);
      continue;
    }
    let replacement = options.remembered?.get(id);
    // An earlier replacement that is still alive and not written elsewhere by this change: the
    // surface is still writing the entity it was given, under the id it started with.
    const reusable = replacement !== undefined
      && !options.isDeleted(replacement)
      && !nextIds.has(replacement)
      && !used.has(replacement);
    if (!reusable) {
      do replacement = options.createId(entity, id);
      while (beforeIds.has(replacement) || nextIds.has(replacement) || used.has(replacement) || options.isDeleted(replacement));
    }
    used.add(replacement!);
    result.reassigned.set(id, replacement!);
    options.remembered?.set(id, replacement!);
  }
  if (result.reassigned.size > 0) renameIds(next, result.reassigned);
  return result;
}

/** Entities written by `value` (not shared with `previous`) whose id is deleted. */
function collectDeletedEntityWrites(
  value: Value | undefined,
  previous: Value | undefined,
  isDeleted: (id: string) => boolean,
  result: Map<string, ObjectValue>,
): void {
  if (value === previous || value === undefined) return;
  if (Array.isArray(value)) {
    // Inline runs live in a rich-text fragment, not as entities; their ids are never refused.
    if (isInlineContent(value)) return;
    const shared = Array.isArray(previous) ? new Set<Value>(previous) : undefined;
    let previousById: Map<string, ObjectValue> | undefined;
    value.forEach((item, index) => {
      if (shared?.has(item)) return;
      let counterpart: Value | undefined;
      if (Array.isArray(previous)) {
        if (isObject(item) && typeof item.id === "string") {
          previousById ??= new Map(previous.filter(isObject).flatMap((entry) => typeof entry.id === "string" ? [[entry.id, entry] as const] : []));
          counterpart = previousById.get(item.id);
        } else counterpart = previous[index];
      }
      collectDeletedEntityWrites(item, counterpart, isDeleted, result);
    });
    return;
  }
  if (!isObject(value)) return;
  if (typeof value.id === "string" && isDeleted(value.id)) result.set(value.id, value);
  const counterpart = isObject(previous) ? previous : undefined;
  for (const [key, child] of Object.entries(value)) collectDeletedEntityWrites(child, counterpart?.[key], isDeleted, result);
}

function collectEntityIds(value: Value, result = new Map<string, ObjectValue>()): Map<string, ObjectValue> {
  if (Array.isArray(value)) {
    if (!isInlineContent(value)) value.forEach((child) => collectEntityIds(child, result));
  } else if (isObject(value)) {
    if (typeof value.id === "string") result.set(value.id, value);
    Object.values(value).forEach((child) => collectEntityIds(child, result));
  }
  return result;
}

/** What a person wrote: never an id, even when it happens to spell one. */
const PROSE_KEYS: ReadonlySet<string> = new Set(["text", "tex", "label", "labelTex", "name", "expr"]);

/**
 * Replaces the ids wherever they appear as a whole string value or as a key: the entity's own `id`
 * and the references other parts of the document hold to it (anchors, column starts, comment targets).
 */
function renameIds(value: Value, ids: ReadonlyMap<string, string>): void {
  if (Array.isArray(value)) {
    value.forEach((child, index) => {
      if (typeof child === "string") {
        const renamed = ids.get(child);
        if (renamed !== undefined) value[index] = renamed;
      } else renameIds(child, ids);
    });
    return;
  }
  if (!isObject(value)) return;
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (typeof child === "string") {
      const renamed = PROSE_KEYS.has(key) ? undefined : ids.get(child);
      if (renamed !== undefined) value[key] = renamed;
    } else renameIds(child, ids);
    const renamedKey = ids.get(key);
    if (renamedKey !== undefined && !(renamedKey in value)) {
      value[renamedKey] = value[key];
      delete value[key];
    }
  }
}
