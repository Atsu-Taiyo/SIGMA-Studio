import * as Y from "yjs";
import { SharedDocument } from "../model/shared-document";

type Step = Y.UndoManager["undoStack"][number];
const copyStep = (step: Step): Step => ({ ...step, meta: new Map(step.meta) });

/**
 * Unlike a local write, a received edit cannot be taken back with an inverse edit: it would
 * delete the peer's work and a retry of the original update would be ignored. Undo itself also
 * moves steps in both directions and changes the links used by subsequent redos.
 *
 * A Yjs snapshot records clocks and deletions, without serializing the whole material on each
 * update. Defer collection of newly deleted content until the change passes validation. Only
 * a failed attempt needs another document.
 */
export function sessionCheckpoint({ doc }: SharedDocument, undo: Y.UndoManager) {
  const before = Y.snapshot(doc);
  const { clientID, store, gc } = doc;
  const pending = store.pendingStructs && { ...store.pendingStructs, missing: new Map(store.pendingStructs.missing) };
  const pendingDs = store.pendingDs;
  const history = {
    undoStack: undo.undoStack.map(copyStep),
    redoStack: undo.redoStack.map(copyStep),
    lastChange: undo.lastChange,
  };
  // These local Yjs undo attributes do not travel in a snapshot. Remember the original
  // ranges too: editing text can split them and reading the snapshot can join them.
  const retained: Pick<Y.Item, "id" | "length" | "keep" | "redone">[] = [];
  for (const structs of store.clients.values()) {
    for (const item of structs) {
      if (item instanceof Y.Item && (item.keep || item.redone)) {
        retained.push({ id: item.id, length: item.length, keep: item.keep, redone: item.redone });
      }
    }
  }
  const deleted: Y.Transaction["deleteSet"][] = [];
  const remember = (transaction: Y.Transaction) => {
    if (transaction.deleteSet.clients.size) deleted.push(transaction.deleteSet);
  };
  doc.gc = false;
  doc.on("afterTransaction", remember);
  return {
    commit() {
      doc.off("afterTransaction", remember);
      doc.gc = gc;
      if (gc) for (const changes of deleted) Y.tryGc(changes, store, doc.gcFilter);
    },
    recover() {
      doc.off("afterTransaction", remember);
      const shared = new SharedDocument();
      const restored = shared.doc;
      restored.gc = false;
      Y.createDocFromSnapshot(doc, before, restored);
      restored.clientID = clientID;
      restored.store.pendingStructs = pending;
      restored.store.pendingDs = pendingDs;
      restored.transact(transaction => {
        for (const { id, length, keep, redone } of retained) {
          Y.getItemCleanEnd(transaction, restored.store, Y.createID(id.client, id.clock + length - 1));
          for (let offset = 0; offset < length;) {
            const item = Y.getItemCleanStart(transaction, Y.createID(id.client, id.clock + offset));
            item.keep = keep;
            if (redone) item.redone = Y.createID(redone.client, redone.clock + offset);
            offset += item.length;
          }
        }
      });
      restored.gc = gc;
      return { shared, history };
    },
  };
}
