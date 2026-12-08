import { describe, expect, it } from "vitest";
import type * as Y from "yjs";
import { SharedDocument as SharedDocument0547 } from "../../../../tests/fixtures/collaboration-v0.547.0/shared-document";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * A device on the public 0.547.0 and one on this version share a material (MISS.md R34). 0.547.0
 * does not repair lost entries, and its undo deletes exactly what its step wrote: an entity it
 * inserted goes, whatever lists it now. This version must never list again such an entity, or the
 * old device's next undo leaves an entry naming nothing (MISSING_ENTITY), which neither device nor
 * the server can read.
 */
type Replica = Pick<SharedDocument, "doc" | "project" | "vector" | "difference" | "applyUpdate" | "createUndoManager"> & {
  change(before: ObjectValue, after: ObjectValue): void;
  prepareUpdate(update: Uint8Array, validate: (document: ObjectValue) => void): { destroy(): void };
};

function initialDocument(): ObjectValue {
  const paragraph = (id: string, text: string) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
  return {
    docId: "doc-mixed", version: 1, metadata: { title: "混在" },
    content: [paragraph("p_old", "古い版の段落"), paragraph("p_new", "新しい版の段落")],
    pageLayout: {},
  };
}
function edit(doc: Replica, change: (value: ObjectValue) => void) {
  const before = doc.project();
  const after = structuredClone(before);
  change(after);
  doc.change(before, after);
}
function setText(value: ObjectValue, id: string, text: string) {
  const paragraph = (value.content as ObjectValue[]).find((block) => block.id === id)!;
  paragraph.children = [{ type: "text", text }];
}
const texts = (doc: Replica) =>
  (doc.project().content as ObjectValue[]).map((block) => (block.children as ObjectValue[])[0].text);
function shapes(value: ObjectValue): ObjectValue[] {
  const overlay = (value.pageLayout as ObjectValue).overlay as ObjectValue | undefined;
  return ((overlay?.overlaySnapshot as ObjectValue | undefined)?.shapes as ObjectValue[] | undefined) ?? [];
}
const shapeIds = (doc: Replica) => shapes(doc.project()).map((shape) => shape.id).sort();
function addShape(doc: Replica, id: string, x: number) {
  edit(doc, (value) => {
    const layout = value.pageLayout as ObjectValue;
    layout.overlay ??= { overlaySnapshot: { shapes: [], assets: {} } };
    shapes(value).push({ id, type: "geo", x, y: 0, rotation: 0, props: { color: "black", w: 50, h: 50 } });
  });
}

/** Passes writes on as the server does: each must pass the check of both server versions. */
class Relay {
  readonly servers: Replica[];
  constructor(state: Uint8Array) {
    this.servers = [new SharedDocument(state), new SharedDocument0547(state)];
  }
  sync(...replicas: Replica[]) {
    for (const replica of replicas)
      for (const server of this.servers) {
        const update = replica.difference(server.vector());
        server.prepareUpdate(update, () => {}).destroy();
        server.applyUpdate(update);
      }
    for (const replica of replicas) replica.applyUpdate(this.servers[0].difference(replica.vector()));
  }
}

/**
 * Each device writes its own paragraph, then its first shape, before seeing the other's: only one
 * figure layer stays, and the shape of `lost` loses its place.
 */
function firstShapesAtOnce(lost: "old" | "new") {
  const seed = new SharedDocument();
  seed.initialize(initialDocument(), { sharedDocumentId: "shared-mixed", epoch: 1 });
  const state = seed.snapshot();
  const older = new SharedDocument0547(state);
  const newer = new SharedDocument(state);
  // Of two maps set at once, the one by the higher client id stays.
  [older.doc.clientID, newer.doc.clientID] = lost === "old" ? [1, 0xfffffffe] : [0xfffffffe, 1];
  const relay = new Relay(state);
  const history = new Map<Replica, Y.UndoManager>([older, newer].map((doc) => [doc, doc.createUndoManager()]));
  edit(older, (value) => setText(value, "p_old", "古い版の編集"));
  edit(newer, (value) => setText(value, "p_new", "新しい版の編集"));
  history.forEach((manager) => manager.stopCapturing());
  addShape(older, "from_old", 10);
  addShape(newer, "from_new", 200);
  history.forEach((manager) => manager.stopCapturing());
  relay.sync(older, newer);
  expect(shapeIds(newer)).toEqual([lost === "old" ? "from_new" : "from_old"]);
  return { older, newer, relay, history };
}

describe("a material shared between 0.547.0 and this version (MISS.md R34)", () => {
  const CASES = (["old", "new"] as const).flatMap((lost) =>
    (["before any edit", "after this version's edit"] as const).flatMap((when) =>
      (["old", "new"] as const).map((undoer) => [lost, when, undoer] as const)));

  it.each(CASES)("with the %s version's first shape lost, %s, undo and redo on the %s version leave both devices editing", (lost, when, undoer) => {
    const { older, newer, relay, history } = firstShapesAtOnce(lost);
    const self = undoer === "old" ? older : newer;
    const own = undoer === "old" ? "from_old" : "from_new";
    let steps = 1;
    if (when === "after this version's edit") {
      edit(newer, (value) => setText(value, "p_new", "新しい版の次の編集"));
      relay.sync(older, newer);
      // This version's undo takes back that edit first.
      if (undoer === "new") steps = 2;
    }
    /** Every device and both servers read the same material. */
    const agree = () => {
      relay.sync(older, newer);
      const [first, ...rest] = [older, newer, ...relay.servers].map((replica) => replica.project());
      for (const projection of rest) expect(projection).toEqual(first);
    };
    for (let step = 0; step < steps; step++) history.get(self)!.undo();
    agree();
    expect(shapeIds(self)).not.toContain(own);
    for (let step = 0; step < steps; step++) history.get(self)!.redo();
    agree();
    if (undoer === "new") expect(shapeIds(self)).toContain(own);
    // Both devices go on editing, and each sees the other's edit.
    edit(older, (value) => setText(value, "p_old", "古い版のその後"));
    edit(newer, (value) => setText(value, "p_new", "新しい版のその後"));
    agree();
    expect(texts(older)).toEqual(["古い版のその後", "新しい版のその後"]);
  });

  it("does not list again a shape the old version inserted, as before this version", () => {
    const { older, newer, relay } = firstShapesAtOnce("old");
    edit(newer, (value) => setText(value, "p_new", "新しい版の次の編集"));
    relay.sync(older, newer);
    expect(shapeIds(newer)).toEqual(["from_new"]);
    expect(shapeIds(older)).toEqual(["from_new"]);
  });

  it("lists again a shape this version inserted, on the old version's screen too", () => {
    const { older, newer, relay } = firstShapesAtOnce("new");
    edit(newer, (value) => setText(value, "p_new", "新しい版の次の編集"));
    relay.sync(older, newer);
    expect(shapeIds(newer)).toEqual(["from_new", "from_old"]);
    expect(shapeIds(older)).toEqual(["from_new", "from_old"]);
  });

  // Bringing a shape to the front lists it under a new entry. 0.547.0's undo of the shape leaves
  // that entry naming nothing (between two 0.547.0 devices too); this version's takes it out.
  it.each(["old", "new"] as const)("takes out its shape after the %s version brought it to the front", (mover) => {
    const seed = new SharedDocument();
    seed.initialize({ ...initialDocument(), pageLayout: { overlay: { overlaySnapshot: { shapes: [], assets: {} } } } }, { sharedDocumentId: "shared-mixed", epoch: 1 });
    const state = seed.snapshot();
    const older = new SharedDocument0547(state);
    const newer = new SharedDocument(state);
    const relay = new Relay(state);
    const history = newer.createUndoManager();
    addShape(older, "from_old", 10);
    addShape(newer, "from_new", 200);
    relay.sync(older, newer);
    edit(mover === "old" ? older : newer, (value) => {
      const list = shapes(value);
      list.push(...list.splice(list.findIndex((shape) => shape.id === "from_new"), 1));
    });
    relay.sync(older, newer);
    history.undo();
    relay.sync(older, newer);
    for (const replica of [older, newer, ...relay.servers]) expect(shapeIds(replica)).toEqual(["from_old"]);
    history.redo();
    edit(older, (value) => setText(value, "p_old", "古い版のその後"));
    relay.sync(older, newer);
    for (const replica of [older, newer, ...relay.servers]) expect(shapeIds(replica)).toEqual(["from_new", "from_old"]);
    expect(texts(newer)).toEqual(["古い版のその後", "新しい版の段落"]);
  });
});
