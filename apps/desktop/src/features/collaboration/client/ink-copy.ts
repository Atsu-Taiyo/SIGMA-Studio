import type { SigmaDocument } from "@/features/document";
import type { SharedNotebook } from "../model/ink-commit";
import { placedChunkIds } from "../model/ink-units";
import { toBase64 } from "../model/protocol";
import { untilChanged } from "../model/read-cache";
import { readLatestNotebook, type InkChunksPage } from "./ink-sync";
import type { InkStore } from "./ink-store";

/** A chunk's or a body's state as text. Encoded once for the screen and for the copy. */
export const encodedState = untilChanged(document => toBase64(document.snapshot()));

const BODY = "accepted-body.json";
const CHUNK = /^accepted-chunk-(.+)\.json$/;
const chunkName = (id: string) => `accepted-chunk-${id}.json`;

/**
 * What the server has taken of a 2.1 material, as a device keeps it to open the material without a connection. The body and each
 * chunk are texts of their own, so that one stroke does not write the whole notebook again. The body goes after the chunks: when
 * the app stops in between, every chunk that the body places is there.
 */
export class InkCopy {
  private body?: string;
  private readonly chunks = new Map<string, { state: string; revision: number }>();
  constructor(private readonly store: InkStore) {}

  /** Undefined when a part is missing or is not of this material and epoch: the material then waits for a connection. */
  async read(sharedDocumentId: string, epoch: number): Promise<SharedNotebook | undefined> {
    try {
      const body = await this.store.read(BODY);
      if (body === undefined) return;
      const names = (await this.store.names()).filter(name => CHUNK.test(name));
      const chunks = await Promise.all(names.map(async name => JSON.parse(await this.store.read(name) ?? "") as InkChunksPage["chunks"][number]));
      const kept = JSON.parse(body) as { epoch: number; body: string };
      const copy = await readLatestNotebook(sharedDocumentId, epoch, async () => ({ ...kept, chunks }));
      if (placedIn(copy).some(id => !copy.units.has(id))) return;
      this.body = kept.body;
      for (const { id, state, revision } of chunks) this.chunks.set(id, { state, revision });
      return copy;
    } catch { /* Cut short or damaged: what was not sent is kept elsewhere (`InkOutbox`). */ }
  }

  async write(accepted: SharedNotebook): Promise<void> {
    const { epoch, units, revisions } = accepted;
    const placed = placedIn(accepted);
    // A layer whose chunk has not come yet: the last complete copy stays.
    if (placed.some(id => !units.has(id))) return;
    // Read whole before anything is written: more may arrive while the texts are on their way.
    const body = encodedState(accepted.body);
    const chunks = placed.map(id => ({ id, state: encodedState(units.get(id)!), revision: revisions.get(id) ?? 0 }));
    for (const { id, state, revision } of chunks) {
      const written = this.chunks.get(id);
      if (written?.state === state && written.revision === revision) continue;
      await this.store.write(chunkName(id), JSON.stringify({ id, state, revision }));
      this.chunks.set(id, { state, revision });
    }
    if (body !== this.body) await this.store.write(BODY, JSON.stringify({ epoch, body }));
    this.body = body;
    for (const id of this.chunks.keys()) if (!placed.includes(id)) {
      await this.store.remove(chunkName(id));
      this.chunks.delete(id);
    }
  }
}

const placedIn = ({ body }: SharedNotebook) => placedChunkIds(body.project() as unknown as SigmaDocument);
