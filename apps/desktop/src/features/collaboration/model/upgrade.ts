import type { SigmaDocument } from "@/features/document";
import { sharedTextPositions, splitInkForSharing, type SharedInkChunk } from "./ink-units";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * 共有の 2.0 の教材を 2.1 にする移行 (docs/sigma-doc-schema.md「共有」、
 * docs/sigmadoc-21-server-changes.md「2.1 への移行 (新しい epoch)」)。端末側の手順だけで、送る先はサーバーの
 * `POST /documents/{id}/upgrade`。教材の ID (`docId`・共有の ID) は変えない。
 */

/** `POST /documents/{id}/upgrade` の本文。 */
export interface UpgradeRequest {
  /** 移行の元にした本文の確定版。サーバーの最新の確定版と違えば `REVISION_MISMATCH` で断られる。 */
  fromRevision: number;
  epoch: number;
  body: ObjectValue;
  chunks: SharedInkChunk[];
}

/** 移行を始めてよいかを確かめ、送る本文を作る。`document` は今の内容に 2.1 の操作を当てる前の教材。 */
export function prepareUpgrade(input: {
  /** サーバーの `GET /contract` の `sigmaDocVersions`。無い (古いサーバー) なら 2.0 だけ。 */
  sigmaDocVersions?: readonly string[];
  /** 送信待ちの編集の数。すべて送り終えてから移す。 */
  pending: number;
  revision: number;
  epoch: number;
  document: SigmaDocument;
}): UpgradeRequest {
  if (input.document.version !== "2.0") throw new Error("ALREADY_UPGRADED");
  if (input.pending > 0) throw new Error("PENDING_EDITS");
  if (!input.sigmaDocVersions?.includes("2.1")) throw new Error("SERVER_UPGRADE_REQUIRED");
  const upgraded: SigmaDocument = { ...input.document, version: "2.1" };
  const { document: body, units } = splitInkForSharing(upgraded);
  return { fromRevision: input.revision, epoch: input.epoch + 1, body: json(body), chunks: units.map((unit) => json(unit) as unknown as SharedInkChunk) };
}

/** サーバーが受け付けた移行から、新しい epoch の本文とまとまりの共有の文書を作る (サーバーと端末で同じ初めの状態)。 */
export function openUpgraded(request: UpgradeRequest, sharedDocumentId: string): { body: SharedDocument; units: Map<string, SharedDocument> } {
  const body = new SharedDocument();
  body.initialize(request.body, { sharedDocumentId, epoch: request.epoch });
  const positions = sharedTextPositions(body);
  const units = new Map<string, SharedDocument>();
  for (const chunk of request.chunks) {
    // 文字に固定した線の相対位置は、新しい epoch の本文で付け直す。
    const { units: [unit] } = splitInkForSharing({ ink: { chunks: [chunk] } } as unknown as SigmaDocument, positions);
    const room = new SharedDocument();
    room.initialize(json(unit), { sharedDocumentId: `${sharedDocumentId}:${chunk.id}`, epoch: request.epoch });
    units.set(chunk.id, room);
  }
  return { body, units };
}

/** 断られた移行のうち、取り直してやり直せばよいもの。 */
export function retriesUpgrade(error: string): boolean {
  return error === "REVISION_MISMATCH" || error === "PENDING_EDITS";
}

const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
