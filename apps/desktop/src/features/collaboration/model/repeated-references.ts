import * as Y from "yjs";
import { markReferenceId, referenceTargetId } from "@/lib/document-reference";
import { LOCAL_ORIGIN, type SharedDocument } from "./shared-document";
import { isObject, sameValue, type ObjectValue, type Value } from "./value";

/**
 * A shared document takes each `id` once, and a reference in the text (`reference: { kind, id }`) has one. The
 * same reference twice was refused whole (`DUPLICATE_ID`), and an edit makes two of one easily: formatting a part
 * of it splits its run, and so does a line break inside it; a copied paragraph, box or problem brings its
 * references along. The server and every released app make this check whenever they read the document, so the ids
 * have to differ in what is written. They differ in a mark that says nothing about the target
 * (`markReferenceId`), and only where the document would otherwise repeat one.
 *
 * - `separateReferences` is for a document about to be written: the edits of this device.
 * - `separateWrittenReferences` is for content about to be written into a document: the edits of an approved proposal.
 * - `separateMergedReferences` is for what two writers made together, each of them without repeating a reference.
 */

interface Run {
  node: ObjectValue;
  reference: ObjectValue;
  id: string;
  /** The nearest thing with an id that holds the run: a paragraph, a table cell, a figure. */
  holderId: string;
}

function readReference(value: Value | undefined): (ObjectValue & { id: string }) | undefined {
  return isObject(value) && typeof value.id === "string" ? value as ObjectValue & { id: string } : undefined;
}

function listRuns(value: Value, holderId: string, runs: Run[]): Run[] {
  if (Array.isArray(value)) value.forEach((child) => listRuns(child, holderId, runs));
  else if (isObject(value)) {
    const reference = value.type === "text" ? readReference(value.reference) : undefined;
    if (reference) runs.push({ node: value, reference, id: reference.id, holderId });
    else {
      const id = typeof value.id === "string" ? value.id : holderId;
      Object.values(value).forEach((child) => listRuns(child, id, runs));
    }
  }
  return runs;
}

function listRepeated<T extends { id: string }>(runs: readonly T[]): T[][] {
  const byId = new Map<string, T[]>();
  for (const run of runs) {
    const group = byId.get(run.id);
    if (group) group.push(run);
    else byId.set(run.id, [run]);
  }
  return [...byId.values()].filter(({ length }) => length > 1);
}

/** What else the run says of its text. */
function readFormat({ node }: Run): ObjectValue {
  const { text: _text, reference: _reference, ...format } = node;
  void [_text, _reference];
  return format;
}

const createMark = () => crypto.randomUUID().slice(0, 8);

function giveMark(run: Run, used: Set<string>, nextMark: () => string): void {
  let id: string;
  do id = markReferenceId(run.id, nextMark()); while (used.has(id));
  used.add(id);
  run.node.reference = { ...run.reference, id };
}

/**
 * Gives every reference `next` repeats a mark of its own; only `next` is modified. One of them keeps the id, the one
 * that was there in `before`, so the edit changes no text it did not mean to.
 */
export function separateReferences(before: ObjectValue, next: ObjectValue, nextMark: () => string = createMark): void {
  const runs = listRuns(next, "", []);
  const repeated = listRepeated(runs);
  if (repeated.length === 0) return;
  const used = new Set(runs.map(({ id }) => id));
  const previous = listRuns(before, "", []);
  for (const group of repeated) {
    const held = previous.filter(({ id }) => id === group[0].id);
    const isHeld = (run: Run) => held.some(({ holderId }) => holderId === run.holderId);
    const keeper = group.find((run) => isHeld(run) && held.some((old) => sameValue(readFormat(old), readFormat(run))))
      ?? group.find(isHeld) ?? group[0];
    for (const run of group) if (run !== keeper) giveMark(run, used, nextMark);
  }
}

/**
 * Gives the references of `parts`, which are written into `current` one after the other, a mark where they would repeat
 * one; only `parts` is modified. A reference keeps its id in the paragraph that has it, and else where it is written first.
 */
export function separateWrittenReferences(current: ObjectValue, parts: readonly ObjectValue[], nextMark: () => string): void {
  const holders = new Map(listRuns(current, "", []).map(({ id, holderId }) => [id, holderId]));
  const written = parts.map((part) => listRuns(part, "", []));
  const used = new Set([...holders.keys(), ...written.flat().map(({ id }) => id)]);
  for (const runs of written) {
    const kept = new Set<string>();
    for (const run of runs) {
      if (kept.has(run.id) || (holders.get(run.id) ?? run.holderId) !== run.holderId) giveMark(run, used, nextMark);
      else {
        kept.add(run.id);
        holders.set(run.id, run.holderId);
      }
    }
  }
}

/** Marks that come out the same for the same document: for content that is prepared more than once. */
export function createCountedMarks(): () => string {
  let count = 1;
  return () => String(count += 1);
}

/**
 * Separates the references `shared` repeats after a merge, and returns that edit; undefined when it repeats none.
 * A document that repeats one cannot be read (`isRepeatedIdError`). Two people who move one reference to different
 * places at once leave it in both, and an undo can bring back a mark that another reference has got since. The mark
 * names the first character of the run, so the devices that see the same text write the same marks.
 *
 * `isOthers` tells the text of the other writer by the first character of a run. It keeps the id, and the text of this
 * device gets the mark: the other writer may be moving theirs once more at this moment, and a format written on text
 * that is gone by then tells nothing apart, and falls on what they write in its place.
 */
export function separateMergedReferences(shared: SharedDocument, isOthers: (firstCharacter: Y.ID) => boolean = () => true): Uint8Array | undefined {
  const runs = listSharedRuns(shared);
  const repeated = listRepeated(runs);
  if (repeated.length === 0) return undefined;
  const used = new Set(runs.map(({ id }) => id));
  const vector = shared.vector();
  shared.doc.transact(() => {
    for (const group of repeated) {
      const keeper = group.find((run) => {
        const first = readFirstCharacter(run);
        return first && isOthers(first);
      }) ?? group[0];
      for (const run of group) {
        if (run === keeper) continue;
        const { text, offset, id, piece, next } = run;
        const first = readFirstCharacter(run);
        let separated = first ? markReferenceId(id, `${first.client.toString(36)}-${first.clock.toString(36)}`) : id;
        while (used.has(separated)) separated = markReferenceId(id, createMark());
        used.add(separated);
        // Written over the piece after it as well, and taken off there: the mark then ends by itself. It would
        // otherwise end where the run's own format does, and cover that piece once an undo takes the run away.
        piece.reference = { ...run.reference, id: separated };
        text.format(offset, piece.length + (next?.length ?? 0), { reference: piece.reference });
        if (next) text.format(offset + piece.length, next.length, { reference: next.reference });
      }
    }
  }, LOCAL_ORIGIN);
  return shared.difference(vector);
}

/**
 * Applies `marks`, which `separateMergedReferences` made without the later edits `shared` has. They are written over
 * what those edits did to the references there: one that was taken off or exchanged since would come back. Returns the
 * edit that puts those as they were, undefined when there are none.
 */
export function applyMarks(shared: SharedDocument, marks: Uint8Array): Uint8Array | undefined {
  const before = listTexts(shared).map((text) => ({ text, pieces: listPieces(text) }));
  shared.applyUpdate(marks);
  const vector = shared.vector();
  const overwritten = before.flatMap(({ text, pieces }) => listOverwritten(pieces, listPieces(text)).map((piece) => ({ text, ...piece })));
  if (overwritten.length === 0) return undefined;
  shared.doc.transact(() => {
    for (const { text, offset, length, reference } of overwritten) text.format(offset, length, { reference });
  }, LOCAL_ORIGIN);
  return shared.difference(vector);
}

/**
 * Where the same text leads somewhere else in `after`, with what `before` had there. Goes through both lists once:
 * a sync waits for it, and a text can be in a thousand pieces.
 */
function listOverwritten(before: readonly Piece[], after: readonly Piece[]): (Piece & { offset: number })[] {
  const overwritten: (Piece & { offset: number })[] = [];
  let offset = 0;
  let [beforeEnd, afterEnd] = [before[0]?.length ?? 0, after[0]?.length ?? 0];
  for (let [b, a] = [0, 0]; b < before.length && a < after.length;) {
    const end = Math.min(beforeEnd, afterEnd);
    const { reference } = before[b];
    if (readTarget(reference) !== readTarget(after[a].reference)) overwritten.push({ offset, length: end - offset, reference });
    offset = end;
    if (beforeEnd === end) beforeEnd += before[b += 1]?.length ?? 0;
    if (afterEnd === end) afterEnd += after[a += 1]?.length ?? 0;
  }
  return overwritten;
}

/** Whether a character was written after the state `vector` stands for. */
export function isWrittenAfter(vector: Uint8Array): (character: Y.ID) => boolean {
  const clocks = Y.decodeStateVector(vector);
  return ({ client, clock }) => clock >= (clocks.get(client) ?? 0);
}

/** What a document that repeats an id is refused with: here, and by the server as its reason. */
export const REPEATED_ID = "DUPLICATE_ID";

export function isRepeatedIdError(error: unknown): boolean {
  return error instanceof Error && error.message === REPEATED_ID;
}

/** A stretch of a text that is formatted alike. */
interface Piece { length: number; reference: Value }
interface SharedRun { text: Y.XmlText; offset: number; piece: Piece; next?: Piece; reference: ObjectValue; id: string }

const readFirstCharacter = ({ text, offset }: SharedRun) => Y.createRelativePositionFromTypeIndex(text, offset).item;

/** What a reference points to, whatever its mark. */
function readTarget(value: Value): string {
  const reference = readReference(value);
  return reference ? `${String(reference.kind)}:${referenceTargetId(reference.id)}` : "";
}

function listPieces(text: Y.XmlText): Piece[] {
  return (text.toDelta() as { insert: unknown; attributes?: ObjectValue }[]).map(({ insert, attributes }) => (
    { length: typeof insert === "string" ? insert.length : 1, reference: attributes?.reference ?? null }
  ));
}

function listTexts(shared: SharedDocument): Y.XmlText[] {
  const deleted = shared.doc.getMap<boolean>("deleted");
  const texts: Y.XmlText[] = [];
  const visit = (value: unknown): void => {
    if (value instanceof Y.XmlText) texts.push(value);
    else if (value instanceof Y.XmlFragment || value instanceof Y.Array) value.toArray().forEach(visit);
    else if (value instanceof Y.Map) [...value.keys()].sort().forEach((key) => visit(value.get(key)));
  };
  visit(shared.doc.getMap("document"));
  // The order of a map's keys is not the same on every device.
  const entities = shared.doc.getMap("entities");
  for (const id of [...entities.keys()].sort()) if (!deleted.get(id)) visit(entities.get(id));
  return texts;
}

function listSharedRuns(shared: SharedDocument): SharedRun[] {
  return listTexts(shared).flatMap((text) => {
    let offset = 0;
    return listPieces(text).flatMap((piece, index, pieces): SharedRun[] => {
      const reference = readReference(piece.reference);
      const run = reference && { text, offset, piece, next: pieces[index + 1], reference, id: reference.id };
      offset += piece.length;
      return run ? [run] : [];
    });
  });
}
