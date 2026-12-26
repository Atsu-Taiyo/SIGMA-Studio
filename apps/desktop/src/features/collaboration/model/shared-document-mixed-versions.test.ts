import { describe, expect, it } from "vitest";
import type * as Y from "yjs";
import { SharedDocument as SharedDocument0547 } from "../../../../tests/fixtures/collaboration-v0.547.0/shared-document";
import { MAX_DOCUMENT_BYTES } from "./protocol";
import { REPAIR_RESERVE_BYTES, SharedDocument } from "./shared-document";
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
  /** This version only: 0.547.0 does not repair. */
  offerRepair?(): Uint8Array | undefined;
};

function initialDocument(): ObjectValue {
  const paragraph = (id: string, text: string) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
  return {
    docId: "doc-mixed", version: 1, metadata: { title: "混在" },
    content: [paragraph("p_old", "古い版の段落"), paragraph("p_new", "新しい版の段落")],
    pageLayout: {},
  };
}
/** Shallow-clone plain objects/arrays while preserving immutable primitive strings by reference. */
function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) out[key] = cloneValue(entry);
    return out as T;
  }
  return value;
}
function edit(doc: Replica, change: (value: ObjectValue) => void) {
  const before = doc.project();
  const after = cloneValue(before);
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

/**
 * Sends the repair `writer` offers after its writes (MISS.md R34) alone, as a device does: taken
 * only when every server's check passes, dropped otherwise. The device gets it back from the server.
 */
function offer(servers: readonly Replica[], writer: Replica): boolean {
  const repair = writer.offerRepair?.();
  if (!repair) return false;
  try {
    for (const server of servers) server.prepareUpdate(repair, () => {}).destroy();
  } catch {
    return false;
  }
  for (const server of servers) server.applyUpdate(repair);
  return true;
}

/** Passes writes on as the server does: each must pass the check of both server versions. */
class Relay {
  readonly servers: Replica[];
  constructor(state: Uint8Array) {
    this.servers = [new SharedDocument(state), new SharedDocument0547(state)];
  }
  sync(...replicas: Replica[]) {
    for (const replica of replicas) {
      for (const server of this.servers) {
        const update = replica.difference(server.vector());
        server.prepareUpdate(update, () => {}).destroy();
        server.applyUpdate(update);
      }
      offer(this.servers, replica);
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

describe("server check for newly lost figures", () => {
  const concurrent = (["both current", "old winner", "old loser"] as const).flatMap(versions =>
    (["winner first", "loser first"] as const).map(order => [versions, order] as const));

  it.each(concurrent)("allows simultaneous first figures (R34, %s, %s)", (versions, order) => {
    const seed = new SharedDocument();
    seed.initialize(initialDocument(), { sharedDocumentId: "shared", epoch: 1 });
    const state = seed.snapshot();
    const winner = versions === "old winner" ? new SharedDocument0547(state) : new SharedDocument(state);
    const loser = versions === "old loser" ? new SharedDocument0547(state) : new SharedDocument(state);
    // The higher client id's map wins regardless of which update arrives first.
    winner.doc.clientID = 0xfffffffe;
    loser.doc.clientID = 1;
    addShape(winner, "winner", 10);
    addShape(loser, "loser", 200);
    const [first, second] = order === "winner first" ? [winner, loser] : [loser, winner];
    const before = seed.prepareUpdate(first.difference(seed.vector()), () => {});
    const after = before.prepareUpdate(second.difference(seed.vector()), () => {});
    expect(before.hasNewlyLostOverlayShapes(seed)).toBe(false);
    expect(shapeIds(after)).toEqual(["winner"]);
    expect(after.hasNewlyLostOverlayShapes(before)).toBe(false);
    expect(after.hasNewlyLostOverlayShapes(before.lostOverlayShapeIds())).toBe(false);
    expect([...after.lostOverlayShapeIds()]).toEqual([]);

    for (const device of [winner, loser]) device.applyUpdate(after.difference(device.vector()));
    const current = winner instanceof SharedDocument ? winner : loser;
    // R34 deliberately leaves a 0.547.0 insertion alone: that writer cannot undo a repair.
    expect(offer([after, winner, loser], current)).toBe(versions !== "old loser");
    for (const doc of [winner, loser, after])
      expect(shapeIds(doc)).toEqual(versions === "old loser" ? ["winner"] : ["loser", "winner"]);
    for (const doc of [seed, before, after, winner, loser]) doc.destroy();
  });

  it("leaves a late insert into an undone layer to the existing repair policy when another layer replaced it", () => {
    const server = new SharedDocument();
    server.initialize(initialDocument(), { sharedDocumentId: "shared", epoch: 1 });
    const old = new SharedDocument0547(server.snapshot());
    const history = old.createUndoManager();
    addShape(old, "first", 10);
    server.applyUpdate(old.difference(server.vector()));
    const late = new SharedDocument(server.snapshot());
    addShape(late, "late", 100);
    history.undo();
    server.applyUpdate(old.difference(server.vector()));
    expect((server.project().pageLayout as ObjectValue).overlay).toBeUndefined();
    const third = new SharedDocument(server.snapshot());
    addShape(third, "replacement", 200);
    server.applyUpdate(third.difference(server.vector()));
    const after = server.prepareUpdate(late.difference(server.vector()), () => {});
    expect(shapeIds(after)).toEqual(["replacement"]);
    expect(after.doc.getMap("entities").has("late")).toBe(true);
    expect(after.doc.getMap("placements").has("late")).toBe(true);
    // The late writer inserted into an existing list, so it did not register for repair.
    expect(after.offerRepair()).toBeUndefined();
    expect(after.hasNewlyLostOverlayShapes(server)).toBe(false);
    for (const doc of [server, old, late, third, after]) doc.destroy();
  });

  it.each(["undo first", "add first"])("detects the second write with an old queued undo (%s)", order => {
    const server = new SharedDocument();
    server.initialize(initialDocument(), { sharedDocumentId: "shared", epoch: 1 });
    const old = new SharedDocument0547(server.snapshot());
    const history = old.createUndoManager();
    addShape(old, "first", 10);
    server.applyUpdate(old.difference(server.vector()));
    const other = new SharedDocument(server.snapshot());
    addShape(other, "second", 100);
    history.undo();
    const undo = old.difference(server.vector());
    const add = other.difference(server.vector());
    const [first, second] = order === "undo first" ? [undo, add] : [add, undo];
    const before = server.prepareUpdate(first, () => {});
    expect(before.hasNewlyLostOverlayShapes(server)).toBe(false);
    const after = before.prepareUpdate(second, () => {});
    const unchanged = after.snapshot();
    expect(after.hasNewlyLostOverlayShapes(before)).toBe(true);
    expect(after.hasNewlyLostOverlayShapes(before.lostOverlayShapeIds())).toBe(true);
    expect([...after.lostOverlayShapeIds()]).toEqual(["second"]);
    expect(after.snapshot()).toEqual(unchanged);
    const next = new SharedDocument(unchanged);
    edit(next, value => setText(value, "p_new", "次の編集"));
    expect(next.hasNewlyLostOverlayShapes(after)).toBe(false);
    for (const doc of [server, old, other, before, after, next]) doc.destroy();
  });

  it("allows a normal move, explicit deletion and missing tokens in a surviving list", () => {
    const before = new SharedDocument();
    before.initialize(initialDocument(), { sharedDocumentId: "shared", epoch: 1 });
    addShape(before, "one", 10);
    addShape(before, "two", 100);
    const moved = new SharedDocument(before.snapshot());
    edit(moved, value => { shapes(value).reverse(); });
    expect(moved.hasNewlyLostOverlayShapes(before)).toBe(false);
    const removed = new SharedDocument(moved.snapshot());
    edit(removed, value => { delete (value.pageLayout as ObjectValue).overlay; });
    expect(removed.hasNewlyLostOverlayShapes(moved)).toBe(false);
    // A missing token in an existing list belongs to the R34 repair path.
    const broken = new SharedDocument(moved.snapshot());
    const placements = broken.doc.getMap<{ id: string; token: string; list: string }>("placements");
    placements.set("two", { ...placements.get("two")!, token: "missing" });
    expect(shapeIds(broken)).toEqual(["one"]);
    expect(broken.hasNewlyLostOverlayShapes(moved)).toBe(false);
    expect([...broken.lostOverlayShapeIds()]).toEqual([]);
    for (const doc of [before, moved, removed, broken]) doc.destroy();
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
      const next = cloneValue(current);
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
  }, 60_000);

  it("lets the same edits through near the size limit as the code before the record", () => {
    const count = 8;
    const slack = 64;
    // The size the same openings reach with the code before the record, measured on a smaller material.
    const measured = 3_000_000;
    const before = openings(SharedDocument0547, seed(materialWithShape("x".repeat(measured))), count);
    const filler = measured + MAX_DOCUMENT_BYTES - slack - before.snapshot().byteLength;
    const projected = Buffer.byteLength(JSON.stringify(before.project()), "utf8");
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
  /** The server's copies: this version's and 0.547.0's, the one the server in use has. */
  type Servers = [SharedDocument, InstanceType<typeof SharedDocument0547>];
  type Writer = new (state: Uint8Array) => Replica;
  /** A material made `filler` characters larger, with `text` as its second paragraph: the server's copy. */
  function material(filler: number, text = "新しい版の段落"): SharedDocument {
    const seed = new SharedDocument();
    seed.doc.clientID = 1;
    const document = { ...initialDocument(), metadata: { title: "混在", filler: "x".repeat(filler) } };
    setText(document, "p_new", text);
    seed.initialize(document, { sharedDocumentId: "shared-mixed", epoch: 1 });
    const state = seed.snapshot();
    seed.destroy();
    return new SharedDocument(state);
  }
  /** Two devices of this version add the first shapes at once: "lost" is no longer shown, "kept" is. */
  function loseFirstShape(servers: readonly [SharedDocument, ...Replica[]]) {
    const state = servers[0].snapshot();
    // Of two figure layers made at once, the one by the higher client id stays.
    for (const [clientID, id, x] of [[2, "lost", 10], [3, "kept", 200]] as const) {
      const device = new SharedDocument(state);
      device.doc.clientID = clientID;
      addShape(device, id, x);
      for (const server of servers) server.applyUpdate(device.difference(server.vector()));
      device.destroy();
    }
    expect(shapeIds(servers[0])).toEqual(["kept"]);
  }
  function lostShapeMaterial(filler: number, text?: string): SharedDocument {
    const server = material(filler, text);
    loseFirstShape([server]);
    return server;
  }
  const serversOf = (server: SharedDocument): Servers => [server, new SharedDocument0547(server.snapshot())];
  const jsonBytes = (doc: Replica) => Buffer.byteLength(JSON.stringify(doc.project()), "utf8");
  let nearLimitFiller: number | undefined;
  const nearLimitSnapshots = new Map<number, Uint8Array>();
  /** The material `slack` bytes under the size limit (Internal #46's review used 64). */
  function nearLimit(slack: number): SharedDocument {
    const cached = nearLimitSnapshots.get(slack);
    if (cached) return new SharedDocument(cached);
    if (nearLimitFiller === undefined) {
      const measured = 3_000_000;
      const probe = lostShapeMaterial(measured);
      nearLimitFiller = measured + MAX_DOCUMENT_BYTES - probe.snapshot().byteLength;
      probe.destroy();
    }
    const server = lostShapeMaterial(nearLimitFiller - slack);
    const snapshot = server.snapshot();
    expect(snapshot.byteLength).toBe(MAX_DOCUMENT_BYTES - slack);
    nearLimitSnapshots.set(slack, snapshot);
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
  /** A device's next edit, which the server takes on the next sync, then the repair it offers. */
  function nextEdit(servers: Servers, writer: Writer) {
    const device = new writer(servers[0].snapshot());
    device.doc.clientID = 20;
    accept(servers, sent(device, () => edit(device, (value) => setText(value, "p_old", "古い版の段落。"))));
    offer(servers, device);
  }

  /**
   * Short writes. The server writes an approved proposal and the catalog's title on a copy of its
   * document, and commits the difference: it never repairs. A device sends its edit, then its repair.
   */
  const WRITES: Record<string, (servers: Servers, writer: Writer) => void> = {
    "an approved proposal written by the server": (servers, writer) => {
      const candidate = new writer(servers[0].snapshot());
      candidate.doc.clientID = 10;
      edit(candidate, (value) => setText(value, "p_new", "新しい版の段落。"));
      accept(servers, [candidate.difference(servers[0].vector())]);
    },
    "the catalog's title written by the server": (servers, writer) => {
      const candidate = new writer(servers[0].snapshot());
      candidate.doc.clientID = 10;
      edit(candidate, (value) => { (value.metadata as ObjectValue).title = "題名"; });
      accept(servers, [candidate.difference(servers[0].vector())]);
    },
    "an edit from a device": (servers, writer) => {
      const device = new writer(servers[0].snapshot());
      device.doc.clientID = 10;
      accept(servers, sent(device, () => edit(device, (value) => setText(value, "p_new", "新しい版の段落。"))));
      offer(servers, device);
    },
  };

  it.each(Object.keys(WRITES))("takes %s 64 bytes under the limit, and the next edit, leaving the repair for later", (name) => {
    const write = (writer: Writer) => {
      const servers = serversOf(nearLimit(64));
      WRITES[name](servers, writer);
      nextEdit(servers, writer);
      return servers[0];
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

  it.each(Object.keys(WRITES))("still puts the lost shape back after %s and the next edit when there is room", (name) => {
    const servers = serversOf(lostShapeMaterial(3_000_000));
    WRITES[name](servers, SharedDocument);
    // A device's edit brings it back with the repair sent after it; the server's own writes do not.
    expect(shapeIds(servers[0])).toEqual(name.endsWith("by the server") ? ["kept"] : ["kept", "lost"]);
    nextEdit(servers, SharedDocument);
    for (const server of servers) expect(shapeIds(server)).toEqual(["kept", "lost"]);
  });

  it("offers the repair only while the material keeps REPAIR_RESERVE_BYTES of room after it", () => {
    /** The device's edit, on the material made `filler` characters larger, and the repair it offers then. */
    const offered = (filler: number) => {
      const device = lostShapeMaterial(filler);
      device.doc.clientID = 10;
      edit(device, (value) => setText(value, "p_new", "新しい版の段落。"));
      return { device, repair: device.offerRepair() };
    };
    /** The material's room after `repair`, in the measure the server's check is nearer to. */
    const roomAfter = (device: SharedDocument, repair: Uint8Array) => {
      const candidate = device.prepareUpdate(repair, () => {});
      const room = MAX_DOCUMENT_BYTES - Math.max(candidate.snapshot().byteLength, jsonBytes(candidate));
      candidate.destroy();
      return room;
    };
    const measured = 3_000_000;
    const probe = offered(measured);
    const filler = measured + roomAfter(probe.device, probe.repair!) - REPAIR_RESERVE_BYTES;
    probe.device.destroy();
    // The repair's client id is drawn at random, so its size varies by a few bytes: 16 either side.
    const spare = offered(filler - 16);
    expect(spare.repair).toBeDefined();
    expect(roomAfter(spare.device, spare.repair!)).toBeGreaterThanOrEqual(REPAIR_RESERVE_BYTES);
    const short = offered(filler + 16);
    expect(short.repair).toBeUndefined();
    // Not sent, it is tried again with the next writer's update, as when it does not fit at all.
    expect(shapeIds(short.device)).toEqual(["kept"]);
    for (const { device } of [spare, short]) device.destroy();
  }, 120_000);

  /** More than `REPAIR_RESERVE_BYTES`: with it missing, a device's copy has room for its repair. */
  const BEYOND_RESERVE = "。".repeat(23_000);

  it("takes a device's next edits after the server refuses its repair, which they do not build on", () => {
    /**
     * Another device's long edit, which this device has not received, leaves the server alone near
     * the limit; then this device appends to its paragraph three times, offering its repair after each.
     */
    const appends = (filler: number, writer: Writer) => {
      const servers = serversOf(lostShapeMaterial(filler));
      const device = new writer(servers[0].snapshot());
      device.doc.clientID = 10;
      const other = new SharedDocument0547(servers[0].snapshot());
      other.doc.clientID = 30;
      accept(servers, sent(other, () => edit(other, (value) => setText(value, "p_old", `古い版の段落${BEYOND_RESERVE}`))));
      const repairs = [1, 2, 3].map((count) => {
        accept(servers, sent(device, () => edit(device, (value) => setText(value, "p_new", `新しい版の段落${"。".repeat(count)}`))));
        return device.offerRepair?.();
      });
      return { servers, device, repairs };
    };
    // After the three appends by 0.547.0's code, the server is 8 bytes under the limit.
    const measured = 3_000_000;
    const filler = measured + MAX_DOCUMENT_BYTES - 8 - appends(measured, SharedDocument0547).servers[0].snapshot().byteLength;
    const reference = appends(filler, SharedDocument0547).servers[0];
    expect(reference.snapshot().byteLength).toBe(MAX_DOCUMENT_BYTES - 8);
    const { servers, device, repairs } = appends(filler, SharedDocument);
    // The repair after the first append fits the device's copy with room to spare, but not the server's.
    const [repair, ...later] = repairs;
    expect(repair).toBeDefined();
    for (const server of servers) expect(() => server.prepareUpdate(repair!, () => {})).toThrow("DOCUMENT_LIMIT");
    expect(later).toEqual([undefined, undefined]);
    // The server took every append, as 0.547.0's would, without the repair.
    for (const server of servers) expect(texts(server)[1]).toBe("新しい版の段落。。。");
    expect(servers[0].snapshot().byteLength).toBe(reference.snapshot().byteLength);
    expect(shapeIds(servers[0])).toEqual(["kept"]);
    // With the other device's edit, the device sees there is no room, and offers nothing.
    device.applyUpdate(servers[0].difference(device.vector()));
    expect(device.offerRepair?.()).toBeUndefined();
    expect(texts(device)).toEqual(texts(servers[0]));
  }, 120_000);

  /** About 1 MiB of quotes, twice that in JSON (Internal #46's review wrote 1,049,298 bytes of them). */
  const QUOTES = '"'.repeat(1_050_000);
  /**
   * Control characters, six times their size in JSON (`\u0001`). The device that takes back their
   * deletion keeps them for its undo, so its own copy is larger than the server's.
   */
  const CONTROLS = "\u0001".repeat(500_000);
  /** A write the server takes alone, on a material made `filler` characters larger: the server's copies after it. */
  type Row = (filler: number, writer: Writer) => Servers;
  const QUOTED_WRITES: Record<string, Row> = {
    "a device's edit of the body with quotes": (filler, writer) => {
      const servers = serversOf(lostShapeMaterial(filler));
      const device = new writer(servers[0].snapshot());
      device.doc.clientID = 10;
      accept(servers, sent(device, () => edit(device, (value) => setText(value, "p_new", QUOTES))));
      offer(servers, device);
      return servers;
    },
    "an approved proposal with quotes, written by the server": (filler, writer) => {
      const servers = serversOf(lostShapeMaterial(filler));
      const candidate = new writer(servers[0].snapshot());
      candidate.doc.clientID = 10;
      edit(candidate, (value) => setText(value, "p_new", QUOTES));
      accept(servers, [candidate.difference(servers[0].vector())]);
      return servers;
    },
    "the catalog's title written by the server on a material with quotes": (filler, writer) => {
      const servers = serversOf(lostShapeMaterial(filler, QUOTES));
      const candidate = new writer(servers[0].snapshot());
      candidate.doc.clientID = 10;
      edit(candidate, (value) => { (value.metadata as ObjectValue).title = "題名"; });
      accept(servers, [candidate.difference(servers[0].vector())]);
      return servers;
    },
    "a device's undo that brings back a paragraph of control characters": (filler, writer) => {
      const servers = serversOf(material(filler, CONTROLS));
      const device = new writer(servers[0].snapshot());
      device.doc.clientID = 10;
      const history = device.createUndoManager();
      accept(servers, sent(device, () => edit(device, (value) => setText(value, "p_new", ""))));
      history.stopCapturing();
      // Then the first shapes go in at once, and the device takes its edit back.
      loseFirstShape(servers);
      device.applyUpdate(servers[0].difference(device.vector()));
      accept(servers, sent(device, () => history.undo()));
      offer(servers, device);
      return servers;
    },
  };
  /** The filler that leaves the material's JSON `slack` bytes under the limit after `row` by 0.547.0's code, which does not repair. */
  function fillerFor(row: Row, slack: number): { filler: number; servers: Servers } {
    let filler = 1_000_000;
    for (let round = 0; round < 4; round++) {
      const servers = row(filler, SharedDocument0547);
      const size = jsonBytes(servers[0]);
      if (size === MAX_DOCUMENT_BYTES - slack) return { filler, servers };
      servers.forEach((server) => server.destroy());
      filler += MAX_DOCUMENT_BYTES - slack - size;
    }
    throw new Error("the material could not be sized");
  }

  it.each(Object.keys(QUOTED_WRITES))("takes %s that leaves the JSON 61 bytes under the limit, and the next edit, leaving the repair for later", (name) => {
    const row = QUOTED_WRITES[name];
    const { filler, servers: referenceServers } = fillerFor(row, 61);
    const finish = (servers: Servers, writer: Writer) => {
      nextEdit(servers, writer);
      servers[1].destroy();
      return servers[0];
    };
    // 0.547.0's code takes both, and does not repair.
    const reference = finish(referenceServers, SharedDocument0547);
    const server = finish(row(filler, SharedDocument), SharedDocument);
    // Nothing more was written: the shape waits for room.
    expect(server.snapshot().byteLength).toBe(reference.snapshot().byteLength);
    expect(jsonBytes(server)).toBe(jsonBytes(reference));
    expect(shapeIds(server)).toEqual(["kept"]);
    reference.destroy();
    server.destroy();
  }, 180_000);

  it.each(Object.keys(QUOTED_WRITES))("still puts the lost shape back after %s and the next edit when there is room", (name) => {
    const servers = QUOTED_WRITES[name](1_000, SharedDocument);
    expect(shapeIds(servers[0])).toEqual(name.includes("by the server") ? ["kept"] : ["kept", "lost"]);
    nextEdit(servers, SharedDocument);
    for (const server of servers) expect(shapeIds(server)).toEqual(["kept", "lost"]);
  }, 60_000);

  it("writes nothing for the shape while it does not fit, and puts it back on a later try that fits", () => {
    /**
     * Another device's edit, then this device's, three times over: each of this device's edits tries
     * again. The other device is on 0.547.0, which does not repair.
     */
    const rounds = (filler: number, writer: Writer) => {
      const servers = serversOf(lostShapeMaterial(filler, QUOTES));
      const device = new writer(servers[0].snapshot());
      device.doc.clientID = 10;
      const other = new SharedDocument0547(servers[0].snapshot());
      other.doc.clientID = 20;
      for (const [title, text] of [["題名", "古い版の編集"], ["表題", "古い版の変更"], ["件名", "古い版の修正"]]) {
        accept(servers, sent(other, () => edit(other, (value) => { (value.metadata as ObjectValue).title = title; })));
        device.applyUpdate(servers[0].difference(device.vector()));
        accept(servers, sent(device, () => edit(device, (value) => setText(value, "p_old", text))));
        offer(servers, device);
        other.applyUpdate(servers[0].difference(other.vector()));
      }
      return { servers, device, other };
    };
    const { filler, servers: referenceServers } = fillerFor((size, writer) => rounds(size, writer).servers, 61);
    const reference = referenceServers[0];
    referenceServers[1].destroy();
    const { servers, device, other } = rounds(filler, SharedDocument);
    // The edits cost what they did without a repair, and leave the shape where it was.
    expect(servers[0].snapshot().byteLength).toBe(reference.snapshot().byteLength);
    expect(jsonBytes(servers[0])).toBe(jsonBytes(reference));
    expect(shapeIds(device)).toEqual(["kept"]);
    // Another device takes out the quotes: this device's next edit after it puts the shape back.
    accept(servers, sent(other, () => edit(other, (value) => setText(value, "p_new", ""))));
    device.applyUpdate(servers[0].difference(device.vector()));
    accept(servers, sent(device, () => edit(device, (value) => setText(value, "p_old", "空いた後の編集"))));
    expect(offer(servers, device)).toBe(true);
    device.applyUpdate(servers[0].difference(device.vector()));
    expect(shapeIds(device)).toEqual(["kept", "lost"]);
    for (const server of servers) expect(shapeIds(server)).toEqual(["kept", "lost"]);
  }, 180_000);
});

describe("a range comment shared by an older and this version", () => {
  const LINES = "一行目\n二行目\n三行目";
  function open() {
    const seed = new SharedDocument();
    seed.initialize(initialDocument(), { sharedDocumentId: "shared-mixed", epoch: 1 });
    edit(seed, (value) => setText(value, "p_old", LINES));
    const state = seed.snapshot();
    return { relay: new Relay(state), older: new SharedDocument0547(state) as Replica, newer: new SharedDocument(state) as Replica };
  }
  const addComment = (doc: Replica) => edit(doc, (value) => {
    value.comments = [{
      id: "comment", anchor: { type: "textRange", start: { blockId: "p_old", offset: 6 }, end: { blockId: "p_old", offset: 9 }, quote: "三行目" }, messages: [],
    }];
  });
  const offsets = (doc: Replica) => {
    const anchor = (doc.project().comments as ObjectValue[])[0].anchor as { start: { offset: number }; end: { offset: number } };
    return [anchor.start.offset, anchor.end.offset];
  };

  it("is read where it was put by both, whichever wrote it", () => {
    for (const writer of ["older", "newer"] as const) {
      const devices = open();
      addComment(devices[writer]);
      devices.relay.sync(devices.older, devices.newer, devices.older);
      expect(offsets(devices.older), writer).toEqual([6, 9]);
      expect(offsets(devices.newer), writer).toEqual([6, 9]);
    }
  });

  it("stays on its characters in this version when the older one adds a line before it", () => {
    const { relay, older, newer } = open();
    addComment(newer);
    relay.sync(newer, older);
    edit(older, (value) => setText(value, "p_old", `追加\n${LINES}`));
    relay.sync(older, newer);
    expect(offsets(newer)).toEqual([8, 11]);
  });
});
