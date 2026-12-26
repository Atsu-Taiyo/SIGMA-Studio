import type { SharedNotebook } from "../../src/features/collaboration/model/ink-commit";
import { fromBase64, MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES } from "../../src/features/collaboration/model/protocol";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";

/**
 * 共有の 2.1 の教材の本文と手書きのまとまりを、共有サーバーから読む (docs/sigmadoc-21-server-changes.md「3」「4」)。
 * - 初めて開くとき・断られて取り直すとき: `POST /documents/{id}/chunks` の組の形 ({ set: "latest", body: true }) を
 *   `next` が無くなるまでページごとに読む。本文の状態は最初のページに付き、組の本文の版と揃っている。
 * - その後は socket の `inkUpdate` を順に当てる (`applyInkUpdate`)。`seq` がそのまとまりの revision になる。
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
        if (unit.identity().sharedDocumentId !== `${sharedDocumentId}:${chunk.id}`) {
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

/**
 * socket の `{ type: "inkUpdate", chunkId, update, seq }` を当てる。知らないまとまりは、更新だけでは作れないので
 * `false` を返す (呼び出し側が `POST chunks` で取る)。
 */
export function applyInkUpdate(
  notebook: Pick<SharedNotebook, "units" | "revisions"> & { units: Map<string, SharedDocument>; revisions: Map<string, number> },
  message: { chunkId: string; update: string; seq: number },
): boolean {
  const unit = notebook.units.get(message.chunkId);
  if (!unit) return false;
  unit.applyUpdate(fromBase64(message.update, MAX_UPDATE_BYTES));
  notebook.revisions.set(message.chunkId, Math.max(notebook.revisions.get(message.chunkId) ?? 0, message.seq));
  return true;
}
