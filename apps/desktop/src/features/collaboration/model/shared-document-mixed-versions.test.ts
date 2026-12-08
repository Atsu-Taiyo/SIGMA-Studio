import { describe, expect, it } from "vitest";
import type * as Y from "yjs";
import { SharedDocument as SharedDocument0547 } from "../../../../tests/fixtures/collaboration-v0.547.0/shared-document";
import { MAX_DOCUMENT_BYTES } from "./protocol";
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

describe("the record of the clients that repair (MISS.md R34)", () => {
  const recorded = (replica: Replica) => replica.doc.getMap("repairingClients").toJSON();
  function materialWithShape(filler = ""): ObjectValue {
    return {
      ...initialDocument(),
      metadata: { title: "混在", filler },
      pageLayout: { overlay: { overlaySnapshot: { shapes: [{ id: "shape", type: "geo", x: 0, y: 0, rotation: 0, props: { color: "black", w: 50, h: 50 } }], assets: {} } } },
    };
  }
  function seed(material: ObjectValue): SharedDocument {
    const doc = new SharedDocument();
    doc.doc.clientID = 1;
    doc.initialize(material, { sharedDocumentId: "shared-mixed", epoch: 1 });
    return new SharedDocument(doc.snapshot());
  }
  /**
   * Opens the material anew, as a device does each time (Yjs gives it a new client id), renames it,
   * types in a paragraph and moves its shape onto a line of text or off it to the page (its anchor
   * gets a new map each time). Returns what that opening sends.
   */
  function reopenAndEdit(version: new (state: Uint8Array) => Replica, state: Uint8Array, opening: number): Uint8Array {
    const replica = new version(state);
    replica.doc.clientID = 1000 + opening;
    const vector = replica.vector();
    let current = replica.project();
    const edits: ((value: ObjectValue) => void)[] = [
      (value) => { (value.metadata as ObjectValue).title = `題名 ${opening}`; },
      (value) => setText(value, "p_new", `新しい版の段落 ${opening}`),
      (value) => {
        const shape = shapes(value)[0];
        shape.x = opening + 1;
        shape.anchor = opening % 2 === 0 ? { type: "line", line: { blockId: "p_new", offset: opening } } : { type: "page" };
      },
    ];
    for (const change of edits) {
      const next = structuredClone(current);
      change(next);
      replica.change(current, next);
      current = next;
    }
    return replica.difference(vector);
  }
  /** `openings` openings in turn, each sent through the server's check; the server's copy after them. */
  function openings(version: new (state: Uint8Array) => Replica, server: SharedDocument, count: number): SharedDocument {
    for (let opening = 0; opening < count; opening++) {
      const update = reopenAndEdit(version, server.snapshot(), opening);
      server.prepareUpdate(update, () => {}).destroy();
      server.applyUpdate(update);
    }
    return server;
  }

  it("does not grow when the material is opened again and renamed, typed in and its shape moved and anchored", () => {
    const server = openings(SharedDocument, seed(materialWithShape()), 128);
    expect(recorded(server)).toEqual({});
    expect((server.project().metadata as ObjectValue).title).toBe("題名 127");
    // The same openings cost what they did before the record (0.547.0 is that code).
    expect(server.snapshot().byteLength).toBe(openings(SharedDocument0547, seed(materialWithShape()), 128).snapshot().byteLength);
  });

  it("lets the same edits through near the size limit as the code before the record", () => {
    const count = 8;
    const slack = 64;
    // The size the same openings reach with the code before the record, measured on a smaller material.
    const measured = 3_000_000;
    const before = openings(SharedDocument0547, seed(materialWithShape("x".repeat(measured))), count);
    const filler = measured + MAX_DOCUMENT_BYTES - slack - before.snapshot().byteLength;
    const projected = new TextEncoder().encode(JSON.stringify(before.project())).byteLength;
    expect(projected + filler - measured).toBeLessThan(MAX_DOCUMENT_BYTES);
    // Every opening, the last one at `slack` bytes under the limit, passes the server's check.
    const server = openings(SharedDocument, seed(materialWithShape("x".repeat(filler))), count);
    expect(server.snapshot().byteLength).toBe(MAX_DOCUMENT_BYTES - slack);
    expect(recorded(server)).toEqual({});
  }, 120_000);

  it("is recorded once by the client that makes the figure layer, and kept by the old version's writes, undo and redo", () => {
    const { older, newer, relay, history } = firstShapesAtOnce("new");
    const record = { [String(newer.doc.clientID)]: 1 };
    expect(recorded(newer)).toEqual(record);
    edit(older, (value) => { (value.metadata as ObjectValue).title = "古い版の題名"; });
    addShape(older, "more_from_old", 300);
    history.get(older)!.undo();
    history.get(older)!.redo();
    edit(newer, (value) => setText(value, "p_new", "新しい版の次の編集"));
    addShape(newer, "more_from_new", 400);
    relay.sync(older, newer);
    expect(shapeIds(older)).toEqual(["from_new", "from_old", "more_from_new", "more_from_old"]);
    for (const replica of [older, newer, ...relay.servers]) expect(recorded(replica)).toEqual(record);
  });
});

describe("putting back a lost shape near the size limit (MISS.md R34)", () => {
  /**
   * First shapes went in at once on a material made `filler` characters larger: "lost" is no
   * longer shown, "kept" is. The server's copy.
   */
  function lostShapeMaterial(filler: number): SharedDocument {
    const seed = new SharedDocument();
    seed.doc.clientID = 1;
    seed.initialize({ ...initialDocument(), metadata: { title: "混在", filler: "x".repeat(filler) } }, { sharedDocumentId: "shared-mixed", epoch: 1 });
    const state = seed.snapshot();
    seed.destroy();
    const server = new SharedDocument(state);
    // Of two figure layers made at once, the one by the higher client id stays.
    for (const [clientID, id, x] of [[2, "lost", 10], [3, "kept", 200]] as const) {
      const device = new SharedDocument(state);
      device.doc.clientID = clientID;
      addShape(device, id, x);
      server.applyUpdate(device.difference(server.vector()));
      device.destroy();
    }
    expect(shapeIds(server)).toEqual(["kept"]);
    return server;
  }
  let nearLimitFiller: number | undefined;
  /** The material `slack` bytes under the size limit (Internal #46's review used 64). */
  function nearLimit(slack: number): SharedDocument {
    if (nearLimitFiller === undefined) {
      const measured = 3_000_000;
      const probe = lostShapeMaterial(measured);
      nearLimitFiller = measured + MAX_DOCUMENT_BYTES - probe.snapshot().byteLength;
      probe.destroy();
    }
    const server = lostShapeMaterial(nearLimitFiller - slack);
    expect(server.snapshot().byteLength).toBe(MAX_DOCUMENT_BYTES - slack);
    return server;
  }
  /** What `writer` sends for `write`: each of its transactions, in order, as the app sends them. */
  function sent(writer: Replica, write: () => void): Uint8Array[] {
    const updates: Uint8Array[] = [];
    const record = (update: Uint8Array) => updates.push(update);
    writer.doc.on("update", record);
    try {
      write();
    } finally {
      writer.doc.off("update", record);
    }
    return updates;
  }
  /** Passes `updates` in order through each server's check, as the room takes a write. */
  function accept(servers: Replica[], updates: Uint8Array[]) {
    for (const update of updates)
      for (const server of servers) {
        server.prepareUpdate(update, () => {}).destroy();
        server.applyUpdate(update);
      }
  }
  type Writer = new (state: Uint8Array) => Replica;
  /** Short writes. The server writes an approved proposal and the catalog's title on a copy of its document, and commits the difference. */
  const WRITES: Record<string, (server: SharedDocument, writer: Writer) => Uint8Array[]> = {
    "an approved proposal written by the server": (server, writer) => {
      const candidate = new writer(server.snapshot());
      candidate.doc.clientID = 10;
      edit(candidate, (value) => setText(value, "p_new", "新しい版の段落。"));
      return [candidate.difference(server.vector())];
    },
    "the catalog's title written by the server": (server, writer) => {
      const candidate = new writer(server.snapshot());
      candidate.doc.clientID = 10;
      edit(candidate, (value) => { (value.metadata as ObjectValue).title = "題名"; });
      return [candidate.difference(server.vector())];
    },
    "an edit from a device": (server, writer) => {
      const device = new writer(server.snapshot());
      device.doc.clientID = 10;
      return sent(device, () => edit(device, (value) => setText(value, "p_new", "新しい版の段落。")));
    },
  };
  /** A device's next edit, which the server takes on the next sync. */
  function nextEdit(server: SharedDocument, writer: Writer): Uint8Array[] {
    const device = new writer(server.snapshot());
    device.doc.clientID = 20;
    return sent(device, () => edit(device, (value) => setText(value, "p_old", "古い版の段落。")));
  }

  it.each(Object.keys(WRITES))("takes %s 64 bytes under the limit, and the next edit, leaving the repair for later", (name) => {
    const write = (writer: Writer) => {
      const server = nearLimit(64);
      // 0.547.0's copy is the one the server in use has (before the repair, MISS.md R34).
      const older = new SharedDocument0547(server.snapshot());
      accept([server, older], WRITES[name](server, writer));
      accept([server, older], nextEdit(server, writer));
      older.destroy();
      return server;
    };
    // 0.547.0's code takes both, and does not repair.
    const reference = write(SharedDocument0547);
    const server = write(SharedDocument);
    // Nothing more was written: the shape waits for room.
    expect(server.snapshot().byteLength).toBe(reference.snapshot().byteLength);
    expect(shapeIds(server)).toEqual(["kept"]);
    // The server's later requests read the material (its snapshot).
    expect(() => server.project()).not.toThrow();
  }, 120_000);

  it.each(Object.keys(WRITES))("still puts the lost shape back with %s when there is room", (name) => {
    const server = lostShapeMaterial(3_000_000);
    accept([server], WRITES[name](server, SharedDocument));
    expect(shapeIds(server)).toEqual(["kept", "lost"]);
  });

  it("writes nothing for the shape while there is no room, and puts it back once there is", () => {
    // Within a whole update of the limit, besides the repair.
    const filler = MAX_DOCUMENT_BYTES - 1_500_000;
    const edits = (device: Replica) => [1, 2, 3].flatMap((round) =>
      sent(device, () => edit(device, (value) => setText(value, "p_new", `新しい版の編集 ${round}`))));
    const reference = lostShapeMaterial(filler);
    const before = new SharedDocument0547(reference.snapshot());
    before.doc.clientID = 10;
    accept([reference], edits(before));
    const server = lostShapeMaterial(filler);
    const device = new SharedDocument(server.snapshot());
    device.doc.clientID = 10;
    accept([server], edits(device));
    // Three edits cost what they did without a repair, and leave the shape where it was.
    expect(server.snapshot().byteLength).toBe(reference.snapshot().byteLength);
    expect(shapeIds(device)).toEqual(["kept"]);
    // Another device clears the large field: the next edit after it puts the shape back.
    const other = new SharedDocument(server.snapshot());
    other.doc.clientID = 20;
    accept([server], sent(other, () => edit(other, (value) => { (value.metadata as ObjectValue).filler = ""; })));
    device.applyUpdate(server.difference(device.vector()));
    accept([server], sent(device, () => edit(device, (value) => setText(value, "p_new", "空いた後の編集"))));
    expect(shapeIds(device)).toEqual(["kept", "lost"]);
    expect(shapeIds(server)).toEqual(["kept", "lost"]);
  }, 120_000);
});
