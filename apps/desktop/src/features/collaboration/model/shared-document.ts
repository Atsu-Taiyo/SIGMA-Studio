import * as Y from "yjs";
import {
  createRichFragment,
  isInlineContent,
  patchRichFragment,
  readRichFragment,
} from "./rich-text";
import {
  assertJsonValue,
  isObject,
  sameValue,
  type ObjectValue,
  type Value,
} from "./value";
import { placedInChanges, type PlacedIn } from "@/features/document/model/page-section";
import type { SigmaDocument } from "@/features/document/model/document";
import { isNotebookVersion, isSigmaDocVersion, isVersionUpgrade, requiredSigmaDocVersion } from "@/features/document/model/version";
import { separateInsertedIds } from "./inserted-ids";
import { MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES } from "./protocol";
import {
  recordCommentPositions,
  resolveCommentPositions,
  type CommentPositions,
} from "./comment-positions";

const REF = "$sigma:ref";
const TRANSFORM = "$sigma:transform";
const TRANSFORM_FIELDS = ["x", "y", "rotation"] as const;
const DIMENSION_FIELDS = ["w", "h", "r", "rx", "ry"];
const OVERLAY_REGIONS = ["body", "header", "footer"] as const;
const SHAPE_LISTS = OVERLAY_REGIONS.map(region =>
  `document/pageLayout/${region === "body" ? "" : region + "/"}overlay/overlaySnapshot/shapes`);
const OVERLAY_CONTAINER_PATH = ["pageLayout", "overlay", "overlaySnapshot", "shapes"] as const;
type Entry = { id: string; token: string };
type Placement = Entry & { list: string };
type StackItem = Y.UndoManager["undoStack"][number];
type LostEntry = { id: string; list: string; target: Y.Array<Stored> };
/** One undo or redo: the stack it pops from, and what its filter has worked out so far. */
interface UndoPass {
  steps: StackItem[];
  overlayItems?: ReadonlySet<Y.Item>;
  others: Map<Y.AbstractType<unknown>, boolean>;
  /** The lists that entities lost with their container go back to (`lostEntries`). */
  lostLists: ReadonlySet<object>;
  /** Ends the undo or redo with this step. Yjs goes on to the next one when a step changes nothing. */
  stop(): void;
}
type Stored = Value | Y.Map<Stored> | Y.Array<Stored> | Y.XmlFragment;
export const INITIALIZE_ORIGIN = Symbol("collaboration.initialize");
export const REMOTE_ORIGIN = Symbol("collaboration.remote");
export const LOCAL_ORIGIN = Symbol("collaboration.local");
/**
 * The room a repair of lost entities (`offerRepair`, MISS.md R34) leaves under the server's document
 * limit, measured as the server measures it (`prepareUpdate`: the stored state and the JSON). Edits
 * typed while the repair is on its way reach the server after it, so they must still fit once it is
 * taken. One wait is at most the 20 s request timeout; 200 characters typed in separate writes add
 * about 600 bytes to the stored state and to the JSON (1,200 to the JSON when each character is
 * escaped), so 64 KiB is many times what a user types in one wait, and holds a paste of about 21,000
 * characters too. A repair that would leave less is not sent, and is tried again later.
 */
export const REPAIR_RESERVE_BYTES = 64 * 1024;

/**
 * Whether taking back a step's value of a key would leave the key with none. The value it replaced is put back before
 * this is asked, except when another writer set the key at the same time and lost: that value lies between the two, and
 * Yjs puts nothing back over it. Without a title, say, the document could no longer be read or saved.
 */
function replacedValueIsLost(item: Y.Item, steps: readonly StackItem[]): boolean {
  if (item.deleted || item.parentSub === null) return false;
  // An earlier undo or redo put the value back as a new item, and the step knows only the one it wrote itself.
  const written = [item.id];
  for (let earlier = item.left; earlier; earlier = earlier.left) {
    const { id, redone } = earlier;
    if (redone && written.some((later) => Y.compareIDs(later, redone))) written.push(id);
  }
  const step = steps.findLast(({ insertions }) => written.some((id) => Y.isDeleted(insertions, id)));
  for (let earlier = item.left; step && earlier; earlier = earlier.left)
    if (Y.isDeleted(step.deletions, earlier.id) && !Y.isDeleted(step.insertions, earlier.id)) return true;
  return false;
}

/** One CRDT history. JSON is only an adapter projection, never a second editable store. */
export class SharedDocument {
  readonly doc: Y.Doc;
  private readonly root: Y.Map<Stored>;
  private readonly entities: Y.Map<Y.Map<Stored>>;
  private readonly placements: Y.Map<Placement>;
  private readonly deleted: Y.Map<boolean>;
  private readonly header: Y.Map<Value>;
  private readonly commentPositions: Y.Map<CommentPositions>;
  /**
   * The Yjs clients of versions that repair lost entries, whose undo also takes out a repaired
   * entry (MISS.md R34). Only an entity whose item one of them wrote is listed again: an older
   * version's undo deletes an entity it inserted wherever it is listed, and a repaired entry would
   * be left naming nothing, a document neither device nor the server can read. A client is
   * recorded only when it lists an entity in a container it made where another writer may make one
   * at once (the only way to lose entries; `listsInOwnContainerSince`), so the record grows with such
   * containers, not with each opening of the document (a client id lasts one opening). Outside the
   * undo scope; older versions do not read it.
   */
  private readonly repairingClients: Y.Map<number>;
  /**
   * 書き足しの時点の区間の記録 (`PlacedIn`)。取り消しの対象の外に置き、合流の後の整えだけが読む
   * (`settleMergedNotebook`)。古い版は読まない。
   */
  private readonly placedInSections: Y.Map<PlacedIn>;
  private projectingPlacements?: Map<string, Placement>;
  /** Only merging others' updates can lose a list entry; check again after one arrives. */
  private repairPending = true;
  /** An undo or redo listed an entity in a container it put back: `offerRepair` records this client. */
  private recordPending = false;

  constructor(state?: Uint8Array) {
    this.doc = new Y.Doc({ gc: true });
    this.root = this.doc.getMap("document");
    this.entities = this.doc.getMap("entities");
    this.placements = this.doc.getMap("placements");
    this.deleted = this.doc.getMap("deleted");
    this.header = this.doc.getMap("header");
    this.commentPositions = this.doc.getMap("commentPositions");
    this.repairingClients = this.doc.getMap("repairingClients");
    this.placedInSections = this.doc.getMap("placedIn");
    this.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin !== LOCAL_ORIGIN) this.repairPending = true;
    });
    if (state) Y.applyUpdate(this.doc, state, INITIALIZE_ORIGIN);
  }

  initialize(
    document: Value,
    identity: { sharedDocumentId: string; epoch: number },
  ): void {
    if (this.header.size || this.root.size)
      throw new Error("ALREADY_INITIALIZED");
    assertJsonValue(document);
    if (!isObject(document)) throw new Error("INVALID_DOCUMENT");
    assertUniqueIds(document);
    this.doc.transact(() => {
      this.header.set("protocol", 1);
      this.header.set("sharedDocumentId", identity.sharedDocumentId);
      this.header.set("epoch", identity.epoch);
      this.patchObject(this.root, {}, document, "document");
      recordCommentPositions(this.commentPositions, {}, document, (id) =>
        this.getRichFragment(id, "children"),
      );
    }, INITIALIZE_ORIGIN);
  }

  identity(): { sharedDocumentId: string; epoch: number; protocol: number } {
    const sharedDocumentId = this.header.get("sharedDocumentId");
    const epoch = this.header.get("epoch");
    const protocol = this.header.get("protocol");
    if (
      typeof sharedDocumentId !== "string" ||
      typeof epoch !== "number" ||
      protocol !== 1
    )
      throw new Error("PROTOCOL_ERROR");
    return { sharedDocumentId, epoch, protocol };
  }

  /**
   * 本文の図形の入れ物 (`pageLayout.overlay.overlaySnapshot.shapes` の一覧) があるか。2.1 の共有の教材には必ずある
   * (`withOverlayContainer`)。サーバーは、無い 2.1 の最初の状態 (initialize・upgrade) を断る。
   */
  hasOverlayContainer(): boolean {
    return this.listAt(SHAPE_LISTS[0]) !== undefined;
  }

  /**
   * `transaction` (この文書に更新を当てたもの) が、本文の図形の入れ物への道 (`pageLayout` → `overlay` →
   * `overlaySnapshot` → `shapes`) のどれかの値を作った・置き換えた・消したか。同時の書き込みで負けた値 (当てるとすぐ
   * 消える) も含む。2.1 の教材では、サーバーはこれを断る (`OVERLAY_CONTAINER_CHANGED`)。ほかの鍵 (用紙の大きさ、
   * 一覧の中の図形など) の変更は含まない。当てた transaction の中か、その `afterTransaction` で呼ぶ。
   */
  changesOverlayContainerIn(transaction: Y.Transaction): boolean {
    let parent: Y.Map<Stored> = this.root;
    for (const [index, key] of OVERLAY_CONTAINER_PATH.entries()) {
      if (transaction.changed.get(parent as unknown as Y.AbstractType<Y.YEvent<Y.Map<Stored>>>)?.has(key)) return true;
      const next = parent.get(key);
      if (index === OVERLAY_CONTAINER_PATH.length - 1 || !(next instanceof Y.Map)) return false;
      parent = next;
    }
    return false;
  }

  /** `update` を当てると `changesOverlayContainerIn` になるか。この文書は変えない (写しに当てる)。 */
  changesOverlayContainer(update: Uint8Array): boolean {
    const copy = new SharedDocument(this.snapshot());
    let changed = false;
    const check = (transaction: Y.Transaction) => { changed ||= copy.changesOverlayContainerIn(transaction); };
    copy.doc.on("afterTransaction", check);
    try {
      copy.applyUpdate(update);
      return changed;
    } finally {
      copy.destroy();
    }
  }

  snapshot(): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc);
  }
  vector(): Uint8Array {
    return Y.encodeStateVector(this.doc);
  }
  difference(vector: Uint8Array): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc, vector);
  }
  destroy(): void {
    this.doc.destroy();
  }

  /** `metadata.title`, without projecting the document. */
  title(): string {
    const metadata = this.root.get("metadata");
    const title = metadata instanceof Y.Map ? metadata.get("title") : undefined;
    return typeof title === "string" ? title : "";
  }

  /** `limit`: the JSON's largest size, the server's document limit unless a room is kept under it. */
  project(limit = MAX_DOCUMENT_BYTES): ObjectValue {
    this.identity();
    this.projectingPlacements = this.effectivePlacements();
    let value: ObjectValue;
    try {
      value = this.readObject(this.root, "document", new Set());
    } finally {
      this.projectingPlacements = undefined;
    }
    resolveCommentPositions(this.commentPositions, value, this.doc);
    assertJsonValue(value);
    assertUniqueIds(value);
    if (
      new TextEncoder().encode(JSON.stringify(value)).byteLength >
      limit
    )
      throw new Error("DOCUMENT_LIMIT");
    return value;
  }

  /** Compare to the caller's observed projection, so unobserved remote attributes survive. */
  change(
    before: ObjectValue,
    written: ObjectValue,
    origin: unknown = LOCAL_ORIGIN,
  ): void {
    assertJsonValue(written);
    const oldIds = collectIds(before);
    const after = separateInsertedIds(before, written, (id) => this.deleted.get(id) === true, oldIds);
    assertUniqueIds(after);
    // 版を据え置いたまま新しい内容を書くことも、epoch 内では許さない。
    if (after.docId === before.docId && isSigmaDocVersion(before.version) && isSigmaDocVersion(after.version)
      && isVersionUpgrade(before.version, requiredSigmaDocVersion(after as unknown as SigmaDocument)))
      throw new Error("VERSION_UPGRADE_REQUIRED");
    if (after.docId !== before.docId || after.version !== before.version)
      throw new Error("DOCUMENT_IDENTITY_CHANGED");
    const nextIds = collectIds(after);
    const clock = Y.getState(this.doc.store, this.doc.clientID);
    this.doc.transact(() => {
      for (const id of oldIds.keys())
        if (!nextIds.has(id)) this.deleted.set(id, true);
      this.patchObject(this.root, before, after, "document");
      recordCommentPositions(this.commentPositions, before, after, (id) =>
        this.getRichFragment(id, "children"),
      );
      this.recordPlacedIn(before, after);
      if (this.listsInOwnContainerSince(clock)) this.registerRepairing();
    }, origin);
  }

  /** Records this client in `repairingClients`, once per client id. */
  private recordPlacedIn(before: ObjectValue, after: ObjectValue): void {
    const blocks = (value: ObjectValue) => (Array.isArray(value.content) ? value.content : [])
      .filter((block): block is ObjectValue & { id: string; type: string } =>
        isObject(block) && typeof block.id === "string" && typeof block.type === "string");
    const { set, remove } = placedInChanges(blocks(before), blocks(after), (id) => this.placedInSections.has(id));
    for (const id of remove) this.placedInSections.delete(id);
    for (const [id, place] of set) this.placedInSections.set(id, place);
  }

  /** 書き足しの時点の区間の記録。合流の後の整え (`settleMergedNotebook`) に渡す。 */
  placedIn(): ReadonlyMap<string, PlacedIn> {
    const records = new Map<string, PlacedIn>();
    for (const [id, place] of this.placedInSections)
      if (isObject(place) && typeof place.section === "string")
        records.set(id, typeof place.after === "string" ? { section: place.section, after: place.after } : { section: place.section });
    return records;
  }

  private registerRepairing(): void {
    const key = String(this.doc.clientID);
    if (!this.repairingClients.has(key)) this.repairingClients.set(key, 1);
  }

  /**
   * Whether this client's items from `clock` on list an entity in a container this client made under
   * a key of a map it did not make (the figure layer of a first shape). Another writer may make its
   * own under the same key at once, and only one of the two stays: the entries in the other lose
   * their place (MISS.md R34). A container made inside a new entity cannot be taken that way, and
   * one that lists no entity (a shape's anchor) loses nothing that can be put back.
   */
  private listsInOwnContainerSince(clock: number): boolean {
    const client = this.doc.clientID;
    if (this.repairingClients.has(String(client))) return false;
    const structs = this.doc.store.clients.get(client) ?? [];
    let low = 0;
    let high = structs.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (structs[middle].id.clock + structs[middle].length <= clock) low = middle + 1;
      else high = middle;
    }
    const checked = new Set<object>();
    for (const struct of structs.slice(low)) {
      if (
        !(struct instanceof Y.Item) || struct.deleted || !(struct.parent instanceof Y.Array) ||
        checked.has(struct.parent) || !(struct.content instanceof Y.ContentAny) ||
        !struct.content.getContent().some((value) => isObject(value) && typeof value.id === "string" && typeof value.token === "string")
      )
        continue;
      checked.add(struct.parent);
      for (let type = struct.parent as Y.AbstractType<unknown>; type._item && type._item.parent !== this.entities; ) {
        const item: Y.Item = type._item;
        const parent = item.parent as Y.AbstractType<unknown>;
        if (item.parentSub !== null && item.id.client === client && parent._item?.id.client !== client) return true;
        type = parent;
      }
    }
    return false;
  }

  /**
   * The update that shows again the entities whose list entry was lost with its container
   * (MISS.md R34), or undefined when there is none.
   *
   * Two replicas that create the same missing map at once (the first shape on a blank page creates
   * `pageLayout.overlay`) keep one of the two maps; the entries listed in the other are gone, while
   * those entities and their placements stay. Each such entity gets a new entry at the end of the
   * list its placement names, and its placement moves to that entry. A placement whose entry is in
   * its list is left alone, so a loss is repaired once. Replicas that repair the same loss at once
   * each add an entry; the placement they converge on shows exactly one of them, as for concurrent
   * moves, so no entity is shown twice (also by a server that does not repair). Only entities a
   * repairing client wrote are listed again (`repairingClients`); an older version's stay lost, as
   * they did before. Tried after another writer's update, the only kind that can lose an entry, and
   * after opening, an undo or a redo; with this client's record when an undo or redo listed an
   * entity in a container it put back (`recordPending`).
   *
   * Made on a copy of this replica under a client id of its own, and not applied here: this
   * replica's writes never build on it, so they go through whether or not the server takes it. A
   * device sends it alone after its writes, and applies it only once the server has taken it (it
   * comes back as the server's update). Made only when it passes, here, the check the server makes
   * of an update (`prepareUpdate`) and still leaves `REPAIR_RESERVE_BYTES` of room: the writes made
   * while it is on its way reach the server after it, and must not be refused for the room it took.
   * The server may still refuse it (it may hold another writer's update this replica has not
   * received): it is then dropped, and the entities stay lost until the next try.
   */
  offerRepair(): Uint8Array | undefined {
    const client = String(this.doc.clientID);
    const records = this.recordPending && !this.repairingClients.has(client);
    const tried = this.repairPending;
    this.recordPending = false;
    this.repairPending = false;
    // Nothing here may throw into the write before it: the repair is only an extra.
    let replica: SharedDocument | undefined;
    try {
      const lost = tried ? this.lostEntries() : [];
      if (!records && !lost.length) return undefined;
      const copy = (replica = new SharedDocument(this.snapshot()));
      // A client id no writer of this document has used: Yjs takes each writer's items in clock order.
      while (copy.doc.clientID === this.doc.clientID || this.doc.store.clients.has(copy.doc.clientID))
        copy.doc.clientID = crypto.getRandomValues(new Uint32Array(1))[0];
      copy.doc.transact(() => {
        if (records) copy.repairingClients.set(client, 1);
        copy.listAgain(lost.map(({ id, list }) => ({ id, token: crypto.randomUUID(), list })));
      });
      const update = copy.difference(this.vector());
      this.prepareUpdate(update, () => {}, REPAIR_RESERVE_BYTES).destroy();
      return update;
    } catch {
      return undefined;
    } finally {
      replica?.destroy();
    }
  }

  /**
   * Check a candidate before committing it. Skip this check for proven body-text-only writes.
   * For in-place updates the caller can retain the last accepted lostOverlayShapeIds() instead
   * of a second document, reusing that baseline through text edits.
   *
   * A legacy undo can arrive first: the other writer's entity and placement then arrive
   * without a destination list. Compare losses by id, regardless of the order of arrival.
   */
  hasNewlyLostOverlayShapes(before: SharedDocument | ReadonlySet<string>): boolean {
    const lost = this.lostOverlayShapeIds();
    if (!lost.size) return false;
    const previous = before instanceof SharedDocument ? before.lostOverlayShapeIds() : before;
    for (const id of lost) if (!previous.has(id)) return true;
    return false;
  }

  /**
   * Only a missing list blocks a write. When two writers create the first layer at once,
   * one list survives and offerRepair needs both writes accepted first (MISS.md R34).
   * A replacement layer at the same path also counts as present, even when a late
   * insertion into the previous layer is ineligible for repair.
   */
  lostOverlayShapeIds(): ReadonlySet<string> {
    const missing = new Set(SHAPE_LISTS.filter(path => !this.listAt(path)));
    const lost = new Set<string>();
    if (!missing.size) return lost;
    // Rooted overlay paths cannot participate in a reparenting cycle, and a missing
    // list cannot supply a fallback entry. No need to resolve or sort all placements.
    for (const [id, placement] of this.placements) {
      if (
        missing.has(placement.list) && typeof placement.token === "string" &&
        this.entities.has(id) && !this.deleted.get(id)
      ) lost.add(id);
    }
    return lost;
  }

  /** The entities lost with their container that are listed again, with the list each goes to. */
  private lostEntries(skip?: ReadonlySet<string>): LostEntry[] {
    const tokens = new Map<Y.Array<Stored>, Set<string>>();
    const lost: LostEntry[] = [];
    for (const [id, placement] of [...this.effectivePlacements()].sort(([a], [b]) => a.localeCompare(b))) {
      const entity = this.entities._map.get(id);
      if (
        this.deleted.get(id) || !entity || entity.deleted || skip?.has(id) ||
        !this.repairingClients.has(String(entity.id.client))
      )
        continue;
      const target = this.listAt(placement.list);
      if (!target) continue;
      let listed = tokens.get(target);
      if (!listed) {
        listed = new Set(target.toArray().flatMap((item) => (isObject(item) && typeof item.token === "string" ? [item.token] : [])));
        tokens.set(target, listed);
      }
      if (!listed.has(placement.token)) lost.push({ id, list: placement.list, target });
    }
    return lost;
  }

  /** Lists each entity again at the end of the list its placement names, under the placement's token. */
  private listAgain(entries: readonly Placement[]): void {
    for (const { id, token, list } of entries) {
      const target = this.listAt(list);
      if (!target) continue;
      target.push([{ id, token }]);
      this.placements.set(id, { id, token, list });
    }
  }

  /**
   * The list a placement names, reached through maps only. A path through an anonymous array names
   * an index, which later inserts can shift onto another list; such placements are not repaired.
   */
  private listAt(path: string): Y.Array<Stored> | undefined {
    const [head, ...keys] = path.split("/");
    let current: Stored | undefined;
    if (head === "document") current = this.root;
    else if (head.startsWith("entity:")) {
      const id = decodeURIComponent(head.slice("entity:".length));
      if (this.deleted.get(id)) return undefined;
      current = this.entities.get(id);
    }
    for (const key of keys) {
      if (!(current instanceof Y.Map)) return undefined;
      current = current.get(decodeURIComponent(key));
    }
    return current instanceof Y.Array ? current : undefined;
  }

  /**
   * Validate in isolation: a Yjs transaction cannot roll back a rejected binary update. `reserve`:
   * the room the document must still have under its limit after the update, in both measures.
   */
  prepareUpdate(
    update: Uint8Array,
    validate: (document: ObjectValue) => void,
    reserve = 0,
  ): SharedDocument {
    if (update.byteLength > MAX_UPDATE_BYTES) throw new Error("PAYLOAD_LIMIT");
    const candidate = new SharedDocument(this.snapshot());
    try {
      Y.applyUpdate(candidate.doc, update, REMOTE_ORIGIN);
      if (!sameValue(this.identity(), candidate.identity()))
        throw new Error("DOCUMENT_IDENTITY_CHANGED");
      if (candidate.snapshot().byteLength > MAX_DOCUMENT_BYTES - reserve)
        throw new Error("DOCUMENT_LIMIT");
      const next = candidate.project(MAX_DOCUMENT_BYTES - reserve);
      const current = this.project();
      if (next.docId !== current.docId || next.version !== current.version)
        throw new Error("DOCUMENT_IDENTITY_CHANGED");
      // Older writers can keep the version field unchanged while adding a paper that the epoch cannot represent.
      if (isNotebookVersion(next.version) && isVersionUpgrade(next.version, requiredSigmaDocVersion(next as unknown as SigmaDocument)))
        throw new Error("VERSION_UPGRADE_REQUIRED");
      validate(next);
      return candidate;
    } catch (error) {
      candidate.destroy();
      throw error;
    }
  }

  applyUpdate(update: Uint8Array, origin: unknown = REMOTE_ORIGIN): void {
    Y.applyUpdate(this.doc, update, origin);
  }

  createUndoManager(
    origins: Set<unknown> = new Set([LOCAL_ORIGIN]),
  ): Y.UndoManager {
    const idle = (): UndoPass => ({ steps: [], others: new Map(), lostLists: new Set(), stop: () => {} });
    let pass = idle();
    const manager = new Y.UndoManager(
      [
        this.root,
        this.entities,
        this.placements,
        this.deleted,
        this.commentPositions,
      ],
      {
        trackedOrigins: origins,
        captureTimeout: 500,
        deleteFilter: (item) => this.undoMayDelete(item, pass),
      },
    );
    // The filter needs the step being taken back, which `popStackItem` has already popped by then.
    for (const direction of ["undo", "redo"] as const) {
      const run = manager[direction].bind(manager);
      manager[direction] = () => {
        const stack = direction === "undo" ? manager.undoStack : manager.redoStack;
        // A list this step created stays while another writer's entity that lost its place goes back
        // to it. The step's own entities are left out: it takes them away (MISS.md R34).
        const lost = this.lostEntries(this.insertedBy(stack[stack.length - 1]));
        const rest: StackItem[] = [];
        pass = {
          steps: [...stack], others: new Map(), lostLists: new Set(lost.map(({ target }) => target)),
          overlayItems: direction === "undo" ? this.overlayItemsToKeep() : undefined,
          stop: () => { rest.unshift(...stack.splice(0)); },
        };
        const clock = Y.getState(this.doc.store, this.doc.clientID);
        let result: ReturnType<typeof run>;
        try {
          result = run();
        } finally {
          pass = idle();
          stack.unshift(...rest);
        }
        // After the step, `offerRepair` shows again those entities, and what the step brought back if
        // it lost its list in the meantime (a first shape whose figure layer did not stay). A step that
        // lists an entity in a container it puts back (a first shape's figure layer) is recorded with
        // it: the record is outside the undo scope, so the step cannot hold it.
        if (this.listsInOwnContainerSince(clock)) this.recordPending = true;
        return result;
      };
    }
    return manager;
  }

  /**
   * A peer may already be inserting into the first shape's list and assets map, even if we
   * haven't seen its update yet. Retain the original Yjs items, including their parents.
   * Collect them before Yjs takes out the list entries. Only protect layers that have held
   * figures, and only on undo: redoing an explicit deletion must still remove the layer.
   */
  private overlayItemsToKeep(): Set<Y.Item> {
    const keep = new Set<Y.Item>();
    const layout = this.root.get("pageLayout");
    if (!(layout instanceof Y.Map)) return keep;
    for (const region of OVERLAY_REGIONS) {
      const parent = region === "body" ? layout : layout.get(region);
      if (!(parent instanceof Y.Map)) continue;
      const overlay = parent.get("overlay");
      if (!(overlay instanceof Y.Map)) continue;
      const snapshot = overlay.get("overlaySnapshot");
      if (!(snapshot instanceof Y.Map)) continue;
      const shapes = snapshot.get("shapes");
      if (!(shapes instanceof Y.Array) || !shapes._start) continue;
      for (const type of [layout, parent, overlay, snapshot, shapes])
        if (type._item) keep.add(type._item);
      for (const key of ["version", "assets"]) {
        const item = snapshot._map.get(key);
        if (item) keep.add(item);
      }
    }
    return keep;
  }

  /** The entities `step` inserted that are still there: taking the step back takes them away. */
  private insertedBy(step: StackItem | undefined): Set<string> {
    const ids = new Set<string>();
    if (step)
      for (const [id, item] of this.entities._map)
        if (!item.deleted && Y.isDeleted(step.insertions, item.id)) ids.add(id);
    return ids;
  }

  /**
   * Undo and redo take back only their own step's content (MISS.md R34). A map or list the step
   * created (the figure layer of a first shape) stays, with what it holds, while it lists another
   * writer's entity (a repair may have put one there) or holds the list such an entity that lost
   * its place goes back to. The step's own entries, references, placements and entities go; an
   * entity also leaves the list that shows it now (`unplace`).
   */
  private undoMayDelete(item: Y.Item, pass: UndoPass): boolean {
    if (pass.overlayItems?.has(item)) return false;
    if (
      item.content instanceof Y.ContentAny &&
      item.content
        .getContent()
        .some(
          (value) =>
            isObject(value) &&
            (typeof value.token === "string" || typeof value[REF] === "string"),
        )
    )
      return true;
    if (replacedValueIsLost(item, pass.steps)) {
      // Kept, this may have been all the step did: the one before it is for the next undo.
      pass.stop();
      return false;
    }
    const insertions = pass.steps.findLast((step) => Y.isDeleted(step.insertions, item.id))?.insertions;
    if (!insertions) return true;
    let type: unknown =
      item.content instanceof Y.ContentType ? item.content.type : item.parent;
    while (
      type instanceof Y.AbstractType &&
      type._item &&
      Y.isDeleted(insertions, type._item.id)
    ) {
      if (this.listsOthers(type, insertions, pass)) return false;
      type = type._item.parent;
    }
    if (item.parent === this.entities && typeof item.parentSub === "string")
      this.unplace(item.parentSub, insertions);
    return true;
  }

  /**
   * Takes an entity whose inserting step is taken back out of the list that shows it now. The step's
   * own entry and placement go with the step, but the entry may have been lost with its container
   * since, or a repair may have listed the entity again elsewhere (by this replica or another one),
   * so the step alone would leave it shown, or an entry naming nothing. That entry and placement go
   * too, and the entity is marked deleted: another replica that lists it again at the same time
   * (repairing the same loss) shows nothing either. Redo takes the mark back with the step.
   */
  private unplace(id: string, insertions: StackItem["insertions"]): void {
    if (this.deleted.get(id)) return;
    // The step's own placement may already be gone: the step's items go newest first.
    const item = this.placements._map.get(id);
    const placement = item?.content.getContent()[0] as Placement | undefined;
    if (!item || !isObject(placement) || typeof placement.token !== "string" || typeof placement.list !== "string") return;
    const list = this.listAt(placement.list);
    if (Y.isDeleted(insertions, item.id)) {
      // Listed by the step's own entry (deleted with it, perhaps already): nothing else to take out.
      if (!list || this.holdsToken(list, placement.token, insertions)) return;
    } else {
      if (item.deleted) return;
      const index = list
        ? list.toArray().findIndex((value) => isObject(value) && value.token === placement.token)
        : -1;
      if (list && index >= 0) list.delete(index, 1);
      this.placements.delete(id);
    }
    this.deleted.set(id, true);
  }

  /** Whether `list` has an entry with `token`, counting the step's own entries already taken out. */
  private holdsToken(
    list: Y.Array<Stored>,
    token: string,
    insertions: StackItem["insertions"],
  ): boolean {
    for (let entry = list._start; entry; entry = entry.right) {
      if (entry.deleted && !Y.isDeleted(insertions, entry.id)) continue;
      if (
        entry.content instanceof Y.ContentAny &&
        entry.content.getContent().some((value) => isObject(value) && value.token === token)
      )
        return true;
    }
    return false;
  }

  /**
   * Whether `type` lists (or refers to) a shown entity at any depth through an entry this step did
   * not add, or is the list an entity that lost its place goes back to (`UndoPass.lostLists`).
   */
  private listsOthers(
    type: Y.AbstractType<unknown>,
    insertions: StackItem["insertions"],
    pass: UndoPass,
  ): boolean {
    if (pass.lostLists.has(type)) return true;
    const known = pass.others.get(type);
    if (known !== undefined) return known;
    const items: Y.Item[] = type instanceof Y.Map ? [...type._map.values()] : [];
    if (type instanceof Y.Array)
      for (let item = type._start; item; item = item.right) items.push(item);
    const result = items.some((item) => {
      if (item.deleted) return false;
      if (item.content instanceof Y.ContentType)
        return this.listsOthers(item.content.type, insertions, pass);
      if (!(item.content instanceof Y.ContentAny)) return false;
      return item.content.getContent().some((value, offset) => {
        if (
          !isObject(value) ||
          Y.isDeleted(insertions, Y.createID(item.id.client, item.id.clock + offset))
        )
          return false;
        const id =
          typeof value.token === "string" && typeof value.id === "string"
            ? value.id
            : typeof value[REF] === "string"
              ? value[REF]
              : undefined;
        if (!id || this.deleted.get(id) || !this.entities.has(id)) return false;
        return (
          typeof value.token !== "string" ||
          this.placements.get(id)?.token === value.token
        );
      });
    });
    pass.others.set(type, result);
    return result;
  }

  getRichFragment(entityId: string, field: string): Y.XmlFragment | undefined {
    const value = this.entities.get(entityId)?.get(field);
    return value instanceof Y.XmlFragment ? value : undefined;
  }

  private patchObject(
    target: Y.Map<Stored>,
    before: ObjectValue,
    after: ObjectValue,
    path: string,
  ): void {
    const isShape =
      typeof after.type === "string" &&
      typeof after.x === "number" &&
      typeof after.y === "number" &&
      isObject(after.props);
    if (isShape) {
      const previous = Object.fromEntries(
        TRANSFORM_FIELDS.filter((key) => key in before).map((key) => [
          key,
          before[key],
        ]),
      );
      const next = Object.fromEntries(
        TRANSFORM_FIELDS.filter((key) => key in after).map((key) => [
          key,
          after[key],
        ]),
      );
      previous.dimensions = Object.fromEntries(
        DIMENSION_FIELDS.filter(
          (key) => isObject(before.props) && key in before.props,
        ).map((key) => [key, (before.props as ObjectValue)[key]]),
      );
      next.dimensions = Object.fromEntries(
        DIMENSION_FIELDS.filter(
          (key) => key in (after.props as ObjectValue),
        ).map((key) => [key, (after.props as ObjectValue)[key]]),
      );
      if (!sameValue(previous, next)) target.set(TRANSFORM, next);
    }
    for (const key of Object.keys(before))
      if (!(key in after)) target.delete(key);
    for (const [key, value] of Object.entries(after)) {
      if (isShape && (TRANSFORM_FIELDS as readonly string[]).includes(key))
        continue;
      // Keep initial timestamps for interchange; persistence never churns content timestamps.
      if (path === "document" && key === "updatedAt" && target.has(key))
        continue;
      if (sameValue(before[key], value) && target.has(key)) continue;
      const childPath = `${path}/${encodeURIComponent(key)}`;
      const previous = before[key];
      const current = target.get(key);
      if (
        (isObject(value) &&
          typeof value.x === "number" &&
          typeof value.y === "number" &&
          !value.id) ||
        // A list item's `nestedAfter` is one placement, not a list of entries: two writers' numbers
        // never merge into a third order.
        (["points", "controlPoints", "nestedAfter"].includes(key) && Array.isArray(value))
      ) {
        target.set(key, structuredClone(value));
      } else if (
        isInlineContent(value) ||
        (Array.isArray(value) &&
          (current instanceof Y.XmlFragment ||
            (key === "children" &&
              value.length === 0 &&
              ["paragraph", "heading", "listItem"].includes(
                String(after.type),
              ))))
      ) {
        if (current instanceof Y.XmlFragment)
          patchRichFragment(current, value as ObjectValue[]);
        else target.set(key, createRichFragment(value as ObjectValue[]));
      } else if (Array.isArray(value)) {
        const array =
          current instanceof Y.Array ? current : new Y.Array<Stored>();
        if (array !== current) target.set(key, array);
        this.patchArray(
          array,
          Array.isArray(previous) ? previous : [],
          value,
          childPath,
        );
      } else if (isObject(value)) {
        if (typeof value.id === "string") {
          target.set(key, { [REF]: value.id });
          this.patchEntity(value, isObject(previous) ? previous : {});
        } else {
          const map = current instanceof Y.Map ? current : new Y.Map<Stored>();
          if (map !== current) target.set(key, map);
          const withoutDimensions = (object: ObjectValue) =>
            Object.fromEntries(
              Object.entries(object).filter(
                ([field]) => !DIMENSION_FIELDS.includes(field),
              ),
            );
          this.patchObject(
            map,
            isShape && key === "props"
              ? withoutDimensions(isObject(previous) ? previous : {})
              : isObject(previous)
                ? previous
                : {},
            isShape && key === "props" ? withoutDimensions(value) : value,
            childPath,
          );
        }
      } else target.set(key, value);
    }
  }

  private patchEntity(value: ObjectValue, previous: ObjectValue): void {
    const id = String(value.id);
    if (this.deleted.get(id)) return; // Delayed edits cannot resurrect a deleted entity.
    let entity = this.entities.get(id);
    if (!entity) {
      entity = new Y.Map<Stored>();
      this.entities.set(id, entity);
    }
    this.patchObject(
      entity,
      previous,
      value,
      `entity:${encodeURIComponent(id)}`,
    );
  }

  private activeEntries(array: Y.Array<Stored>, path: string): Entry[] {
    const placements = this.projectingPlacements ?? this.effectivePlacements();
    return array.toArray().filter((value): value is Entry => {
      if (
        !isObject(value) ||
        typeof value.id !== "string" ||
        typeof value.token !== "string"
      )
        return false;
      const chosen = placements.get(value.id);
      return (
        !this.deleted.get(value.id) &&
        chosen?.list === path &&
        chosen.token === value.token
      );
    });
  }

  /** Concurrent reparenting can form A→B→A. Resolve the same edge on every
   * replica to its retained earlier placement; never create ids during repair.
   */
  private effectivePlacements(): Map<string, Placement> {
    const selected = new Map(this.placements.entries());
    const parent = (placement: Placement | undefined): string | undefined => {
      const match = placement && /^entity:([^/]+)\//.exec(placement.list);
      return match ? decodeURIComponent(match[1]) : undefined;
    };
    let candidates: Placement[] | undefined;
    const history = (): Placement[] => {
      if (candidates) return candidates;
      candidates = [];
      const visit = (value: Stored, path: string): void => {
        if (value instanceof Y.Map)
          for (const [key, child] of value.entries())
            visit(child, `${path}/${encodeURIComponent(key)}`);
        else if (value instanceof Y.Array)
          value.toArray().forEach((item, index) => {
            if (
              isObject(item) &&
              typeof item.id === "string" &&
              typeof item.token === "string"
            )
              candidates!.push({ id: item.id, token: item.token, list: path });
            else visit(item, `${path}/${index}`);
          });
      };
      visit(this.root, "document");
      for (const [id, entity] of this.entities)
        visit(entity, `entity:${encodeURIComponent(id)}`);
      return candidates;
    };
    for (const id of [...selected.keys()].sort()) {
      const chain: string[] = [];
      let current: string | undefined = id;
      while (current && selected.has(current)) {
        const index = chain.indexOf(current);
        if (index >= 0) {
          const cycle = chain.slice(index);
          const repaired = [...cycle].sort()[0];
          const alternatives = history()
            .filter(
              (entry) =>
                entry.id === repaired && !cycle.includes(parent(entry) ?? ""),
            )
            .sort(
              (a, b) =>
                a.list.localeCompare(b.list) || a.token.localeCompare(b.token),
            );
          if (alternatives[0]) selected.set(repaired, alternatives[0]);
          else selected.delete(repaired);
          break;
        }
        chain.push(current);
        current = parent(selected.get(current));
      }
    }
    return selected;
  }

  private patchArray(
    target: Y.Array<Stored>,
    before: Value[],
    after: Value[],
    path: string,
  ): void {
    if (
      (after.length > 0 &&
        after.every((item) => isObject(item) && typeof item.id === "string")) ||
      (before.length > 0 &&
        before.every((item) => isObject(item) && typeof item.id === "string"))
    ) {
      const old = new Map(
        before.filter(isObject).map((item) => [item.id, item]),
      );
      after.forEach((item, index) => {
        if (!isObject(item) || typeof item.id !== "string")
          throw new Error("INVALID_ENTITY_LIST");
        if (sameValue(before[index], item)) return;
        if (this.deleted.get(item.id)) return;
        this.patchEntity(item, old.get(item.id) ?? {});
        const active = this.activeEntries(target, path);
        if (active[index]?.id === item.id) return;
        const entry = { id: item.id, token: crypto.randomUUID() };
        const next = active[index];
        const offset = next
          ? target
              .toArray()
              .findIndex(
                (value) => isObject(value) && value.token === next.token,
              )
          : target.length;
        target.insert(offset, [entry]);
        this.placements.set(item.id, { ...entry, list: path });
      });
      return;
    }
    // Anonymous arrays (table rows/cells, coordinate vectors) retain individual shared values.
    let start = 0;
    while (
      start < before.length &&
      start < after.length &&
      sameValue(before[start], after[start])
    )
      start++;
    if (before.length === after.length) {
      for (let index = start; index < after.length; index++) {
        if (sameValue(before[index], after[index])) continue;
        const current = target.get(index);
        if (current instanceof Y.XmlFragment && Array.isArray(after[index])) {
          patchRichFragment(current, after[index] as ObjectValue[]);
        } else if (
          current instanceof Y.Map &&
          isObject(after[index]) &&
          isObject(before[index])
        ) {
          this.patchObject(
            current,
            before[index] as ObjectValue,
            after[index] as ObjectValue,
            `${path}/${index}`,
          );
        } else if (
          current instanceof Y.Array &&
          Array.isArray(after[index]) &&
          Array.isArray(before[index])
        ) {
          this.patchArray(
            current,
            before[index] as Value[],
            after[index] as Value[],
            `${path}/${index}`,
          );
        } else {
          if (index < target.length) target.delete(index, 1);
          target.insert(Math.min(index, target.length), [
            this.createStored(after[index], `${path}/${index}`),
          ]);
        }
      }
      return;
    }
    let suffix = 0;
    while (
      suffix < before.length - start &&
      suffix < after.length - start &&
      sameValue(
        before[before.length - 1 - suffix],
        after[after.length - 1 - suffix],
      )
    )
      suffix++;
    const removed = Math.min(
      before.length - start - suffix,
      Math.max(0, target.length - start),
    );
    if (removed) target.delete(start, removed);
    const inserted = after
      .slice(start, after.length - suffix)
      .map((item, i) => this.createStored(item, `${path}/${start + i}`));
    if (inserted.length)
      target.insert(Math.min(start, target.length), inserted);
  }

  private createStored(value: Value, path: string): Stored {
    if (isInlineContent(value)) return createRichFragment(value);
    // Preliminary shared types may be populated before insertion, but never read before integration.
    if (isObject(value)) {
      if (typeof value.id === "string") {
        this.patchEntity(value, {});
        return { [REF]: value.id };
      }
      const map = new Y.Map<Stored>();
      for (const [key, child] of Object.entries(value))
        map.set(
          key,
          this.createStored(child, `${path}/${encodeURIComponent(key)}`),
        );
      return map;
    }
    if (Array.isArray(value)) {
      const array = new Y.Array<Stored>();
      array.insert(
        0,
        value.map((child, index) =>
          this.createStored(child, `${path}/${index}`),
        ),
      );
      return array;
    }
    return value;
  }

  private readObject(
    map: Y.Map<Stored>,
    path: string,
    ancestors: Set<string>,
  ): ObjectValue {
    const result: ObjectValue = {};
    let dimensions: ObjectValue | undefined;
    for (const [key, value] of map.entries()) {
      if (key === TRANSFORM && isObject(value)) {
        const { dimensions: storedDimensions, ...position } = value;
        Object.assign(result, position);
        dimensions = isObject(storedDimensions) ? storedDimensions : undefined;
        continue;
      }
      const projected = this.readValue(
        value,
        `${path}/${encodeURIComponent(key)}`,
        ancestors,
      );
      if (projected !== undefined) result[key] = projected;
    }
    if (dimensions)
      result.props = {
        ...(isObject(result.props) ? result.props : {}),
        ...dimensions,
      };
    return result;
  }

  private readEntity(
    id: string,
    ancestors: Set<string>,
  ): ObjectValue | undefined {
    if (this.deleted.get(id)) return undefined;
    if (ancestors.has(id)) throw new Error("CYCLIC_DOCUMENT");
    const entity = this.entities.get(id);
    if (!entity) throw new Error("MISSING_ENTITY");
    return this.readObject(
      entity,
      `entity:${encodeURIComponent(id)}`,
      new Set([...ancestors, id]),
    );
  }

  private readValue(
    value: Stored,
    path: string,
    ancestors: Set<string>,
  ): Value | undefined {
    if (value instanceof Y.XmlFragment) return readRichFragment(value);
    if (value instanceof Y.Map) return this.readObject(value, path, ancestors);
    if (value instanceof Y.Array) {
      const items = value.toArray();
      if (
        items.some(
          (item) =>
            isObject(item) &&
            typeof item.token === "string" &&
            typeof item.id === "string",
        )
      ) {
        return this.activeEntries(value, path).flatMap((entry) => {
          const entity = this.readEntity(entry.id, ancestors);
          return entity ? [entity] : [];
        });
      }
      return items.flatMap((item, index) => {
        const child = this.readValue(item, `${path}/${index}`, ancestors);
        return child === undefined ? [] : [child];
      });
    }
    if (isObject(value) && typeof value[REF] === "string")
      return this.readEntity(value[REF], ancestors);
    return value;
  }
}

export function collectIds(
  value: Value,
  result = new Map<string, ObjectValue>(),
): Map<string, ObjectValue> {
  if (Array.isArray(value)) value.forEach((child) => collectIds(child, result));
  else if (isObject(value)) {
    if (typeof value.id === "string") result.set(value.id, value);
    Object.values(value).forEach((child) => collectIds(child, result));
  }
  return result;
}

function assertUniqueIds(value: Value): void {
  const seen = new Set<string>();
  const visit = (child: Value): void => {
    if (Array.isArray(child)) child.forEach(visit);
    else if (isObject(child)) {
      if (typeof child.id === "string") {
        if (seen.has(child.id)) throw new Error("DUPLICATE_ID");
        seen.add(child.id);
      }
      Object.values(child).forEach(visit);
    }
  };
  visit(value);
}
