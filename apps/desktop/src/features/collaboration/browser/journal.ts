import type { SigmaDocument } from "@/features/document";
import type { InkStore } from "../client/ink-store";
import type { InkIntent } from "../model/ink-commit";
import type { MemberRole, OperationIdentity } from "../model/protocol";
import type { ShareStarts } from "./start";

export interface BrowserSharedRecord {
  actorId: string;
  sharedDocumentId: string;
  epoch: number;
  state: string;
  role: MemberRole;
  /** `ink`: the handwriting that goes off with this edit (a page removal), until it is queued to go first. */
  outbox: { update: string; identity: OperationIdentity; ink?: InkIntent }[];
  assets: Record<string, { source: string; pending: boolean }>;
}
export interface SharedBrowserStore {
  get(actor: string, id: string): Promise<BrowserSharedRecord | undefined>;
  put(record: BrowserSharedRecord): Promise<void>;
  acquire?(actor: string, id: string): Promise<() => void>;
  /**
   * Where the handwriting of a 2.1 material is kept, apart from the record: what is not sent yet, and what the server has taken.
   * A host without it (the public web site) shows and sends the body only.
   */
  ink?(actor: string, id: string, epoch: number): InkStore;
  /**
   * Keeps this device's version as a document of the person's own, when the server goes on without what it holds. It resolves once
   * the document outlives the app. A host without it does not open a material whose unsent edits belong to an earlier version.
   */
  keepCopy?(document: SigmaDocument): Promise<void>;
  /** A host whose own notes can become shared materials (`start.ts`). The web site has none. */
  starts?(actor: string): ShareStarts;
}

/** A separate, account-scoped Yjs journal. Never reads the browser's local-only SigmaDoc library. */
export function createSharedBrowserStore(): SharedBrowserStore {
  let opened: Promise<IDBDatabase> | undefined;
  const database = () => opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("sigma-studio-shared", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("journals");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opened = undefined; reject(new Error("BROWSER_JOURNAL_UNAVAILABLE")); };
    request.onblocked = () => reject(new Error("BROWSER_JOURNAL_UNAVAILABLE"));
  });
  const key = (actor: string, id: string) => `${actor}/${id}`;
  return {
    async acquire(actor, id) {
      if (!navigator.locks) throw new Error("BROWSER_JOURNAL_UNAVAILABLE");
      return new Promise<() => void>((resolve, reject) => {
        void navigator.locks.request(`sigma-studio-shared/${key(actor, id)}`, { mode: "exclusive", ifAvailable: true }, async lock => {
          if (!lock) { reject(new Error("DOCUMENT_ALREADY_OPEN")); return; }
          await new Promise<void>(release => resolve(release));
        }).catch(() => reject(new Error("BROWSER_JOURNAL_UNAVAILABLE")));
      });
    },
    async get(actor, id) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const request = db.transaction("journals").objectStore("journals").get(key(actor, id));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error("BROWSER_JOURNAL_UNAVAILABLE"));
      });
    },
    async put(record) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("journals", "readwrite");
        transaction.objectStore("journals").put(record, key(record.actorId, record.sharedDocumentId));
        transaction.oncomplete = () => resolve();
        // A write that fails aborts its transaction, which then tells why.
        transaction.onabort = () => reject(new Error("BROWSER_JOURNAL_UNAVAILABLE", { cause: transaction.error }));
      });
    },
  };
}
