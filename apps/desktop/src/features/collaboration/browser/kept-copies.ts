import type { SigmaDocument } from "@/features/document";
import { resolveDocumentTitle } from "@/lib/document-title";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { createId } from "@/lib/id";
import { createIndexedDbStoreBackend } from "@/lib/runtime/browser/idb-backend";
import type { BrowserStoreBackend } from "@/lib/runtime/browser/store-backend";
import { contentHash, sameValue, type Value } from "../model/value";

/** A shared material as it was in this browser, with the edits that it could not send (`SharedBrowserStore.keepCopy`). */
export interface KeptCopy {
  id: string;
  actorId: string;
  keptAt: string;
  /** A document of the person's own: it has an id and a title of its own, and its images are inside. */
  document: SigmaDocument;
}

/** The copy is not in this browser. `cause` tells why, and `document` is what it would have held. */
export class CopyNotKept extends Error {
  constructor(readonly document: SigmaDocument, cause: unknown) { super("COPY_NOT_KEPT", { cause }); }
}

const t = createCurrentLocaleTranslator("workspace");
const STORE = "copies";

/**
 * What an account has in this browser only. It has a database of its own: the journals (`createSharedBrowserStore`) stay as they are,
 * so an earlier version of this page still opens them. A write here has reached the disk when it resolves.
 */
export class KeptCopies {
  constructor(private readonly actorId: string, private readonly backend: BrowserStoreBackend<typeof STORE> = createIndexedDbStoreBackend({
    name: "sigma-studio-shared-copies", version: 1, stores: [STORE], durability: "strict",
  })) {}
  private key(id: string) { return `${this.actorId}/${id}`; }
  /** The newest first. */
  async list(): Promise<KeptCopy[]> {
    const copies = await this.backend.read([STORE], tx => tx.getAll<KeptCopy>(STORE));
    return copies.filter(copy => copy.actorId === this.actorId).sort((a, b) => b.keptAt.localeCompare(a.keptAt));
  }
  /** Resolves once the copy can be read from this browser again. What is kept twice, as after a failure further on, is one copy. */
  async keep(source: SigmaDocument): Promise<KeptCopy> {
    const document = { ...source, docId: createId("doc"), metadata: { ...source.metadata, title: t("duplicatedTitle", { title: resolveDocumentTitle(source) }) } };
    try {
      const copy: KeptCopy = { id: await contentHash(source as unknown as Value), actorId: this.actorId, keptAt: new Date().toISOString(), document };
      await this.backend.write([STORE], tx => tx.put(STORE, this.key(copy.id), copy));
      const kept = await this.backend.read([STORE], tx => tx.get<KeptCopy>(STORE, this.key(copy.id)));
      if (!sameValue(kept, copy)) throw new Error("COPY_DIFFERS");
      return copy;
    } catch (error) { throw new CopyNotKept(document, error); }
  }
  async remove(id: string): Promise<void> {
    await this.backend.write([STORE], tx => tx.delete(STORE, this.key(id)));
  }
}
