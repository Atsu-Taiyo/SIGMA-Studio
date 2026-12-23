import type { SharedNotebook } from "../model/ink-commit";
import { inkChunkSharedId } from "../model/ink-units";
import { fromBase64, MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES, toBase64 } from "../model/protocol";
import { SharedDocument } from "../model/shared-document";

/**
 * 共有の 2.1 の教材の本文と手書きのまとまりを、共有サーバーから読む (docs/sigmadoc-21-server-changes.md「3」「4」)。
 * - 初めて開くとき・断られて取り直すとき: `POST /documents/{id}/chunks` の組の形 ({ set: "latest", body: true }) を
 *   `next` が無くなるまでページごとに読む。本文の状態は最初のページに付き、組の本文の版と揃っている。
 * - その後は socket の `inkUpdate` を順に当てる (`applyInkUpdate`)。`seq` がそのまとまりの revision になる。
 * - つなぎ直したとき、全部を読み直さない端末は、持っているまとまりとの差だけを読む (`readInkChanges`)。
 */

/** `POST chunks` の組の形の応答 (1 ページ)。 */
export interface InkChunksPage {
  epoch: number;
  body?: string;
  chunks: { id: string; revision: number; strokes: number; state: string }[];
  next?: string;
}

/** `POST chunks` を呼ぶ (prefix 付きの経路への要求)。 */
export type InkChunksRequest = (body: { protocol: 1; epoch: number; set: "latest"; body?: true; after?: string }) => Promise<InkChunksPage>;

/** 本文と置かれたまとまりを、組の最新の版で読む。 */
export async function readLatestNotebook(sharedDocumentId: string, epoch: number, request: InkChunksRequest): Promise<SharedNotebook> {
  const units = new Map<string, SharedDocument>();
  const revisions = new Map<string, number>();
  let body: SharedDocument | undefined;
  let after: string | undefined;
  try {
    for (let page = 0; ; page++) {
      const answer = await request({ protocol: 1, epoch, set: "latest", ...(after ? { after } : { body: true }) });
      if (answer.epoch !== epoch) throw new Error("EPOCH_CHANGED");
      if (page === 0) {
        if (!answer.body) throw new Error("PROTOCOL_ERROR");
        body = new SharedDocument(fromBase64(answer.body, MAX_DOCUMENT_BYTES));
        if (body.identity().sharedDocumentId !== sharedDocumentId) throw new Error("DOCUMENT_IDENTITY_CHANGED");
      }
      for (const chunk of answer.chunks) {
        const unit = new SharedDocument(fromBase64(chunk.state, MAX_DOCUMENT_BYTES));
        if (unit.identity().sharedDocumentId !== inkChunkSharedId(sharedDocumentId, chunk.id)) {
          unit.destroy();
          throw new Error("DOCUMENT_IDENTITY_CHANGED");
        }
        units.get(chunk.id)?.destroy();
        units.set(chunk.id, unit);
        revisions.set(chunk.id, chunk.revision);
      }
      if (!answer.next) break;
      if (answer.next === after) throw new Error("PROTOCOL_ERROR");
      after = answer.next;
    }
  } catch (error) {
    body?.destroy();
    for (const unit of units.values()) unit.destroy();
    throw error;
  }
  return { sharedDocumentId, epoch, body: body!, units, revisions };
}

/** 端末が持つ写し。届いた更新をその場で当てる。 */
export type HeldNotebook = SharedNotebook & { units: Map<string, SharedDocument>; revisions: Map<string, number> };

/** `POST chunks` の、持っているまとまりとの差の応答 (1 ページ)。知らないまとまりは状態全体 (`state`) で来る。 */
export interface InkChangesPage {
  epoch: number;
  chunks: { id: string; revision: number; state?: string; update?: string }[];
  next?: string;
}
export type InkChangesRequest = (body: { protocol: 1; epoch: number; have: { id: string; vector: string }[]; after?: string }) => Promise<InkChangesPage>;

/**
 * 持っているまとまりとの差を当てる。答えは層の無いまとまりも含む、今のすべてのまとまり。本文は含まないので、先に `/sync` で
 * 新しくしておく (その本文に層のあるまとまりは、後の答えに必ずある)。
 */
export async function readInkChanges({ sharedDocumentId, epoch, units, revisions }: HeldNotebook, request: InkChangesRequest): Promise<void> {
  for (let after = ""; ;) {
    const have = [...units].filter(([id]) => id > after).map(([id, unit]) => ({ id, vector: toBase64(unit.vector()) }));
    const page = await request({ protocol: 1, epoch, have, ...(after ? { after } : {}) });
    if (page.epoch !== epoch) throw new Error("EPOCH_CHANGED");
    for (const { id, revision, state, update } of page.chunks) {
      const unit = units.get(id) ?? new SharedDocument();
      if (state ?? update) unit.applyUpdate(fromBase64((state ?? update)!, MAX_DOCUMENT_BYTES));
      if (unit.identity().sharedDocumentId !== inkChunkSharedId(sharedDocumentId, id)) throw new Error("DOCUMENT_IDENTITY_CHANGED");
      units.set(id, unit);
      revisions.set(id, Math.max(revisions.get(id) ?? 0, revision));
    }
    if (!page.next) return;
    if (page.next <= after) throw new Error("PROTOCOL_ERROR");
    after = page.next;
  }
}

/**
 * socket の `{ type: "inkUpdate", chunkId, update, seq }` を当てる。知らないまとまりは、更新だけでは作れないので
 * `false` を返す (呼び出し側が `POST chunks` で取る)。
 */
export function applyInkUpdate(
  notebook: Pick<HeldNotebook, "units" | "revisions">,
  message: { chunkId: string; update: string; seq: number },
): boolean {
  const unit = notebook.units.get(message.chunkId);
  if (!unit) return false;
  unit.applyUpdate(fromBase64(message.update, MAX_UPDATE_BYTES));
  notebook.revisions.set(message.chunkId, Math.max(notebook.revisions.get(message.chunkId) ?? 0, message.seq));
  return true;
}
