import type { SigmaDocument } from "@/features/document";
import { isVersionUpgrade, requiredSigmaDocVersion } from "@/features/document/model/version";
import { inkChunkSharedId, sharedTextPositions, splitInkForSharing } from "./ink-units";
import { fromBase64, MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES, toBase64 } from "./protocol";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * 共有教材を 2.1 または 2.2 にする移行 (docs/sigma-doc-schema.md「共有」、
 * docs/sigmadoc-21-server-changes.md「2.1 への移行 (新しい epoch)」)。
 *
 * 2.1 → 2.2 はサーバーが本文とまとまりを写す。端末は版だけを指定し、確定後に状態を取り直す。
 * 2.0 からは移行を始める端末が、新しい epoch の本文とまとまりの Yjs の状態を 1 度だけ作って送る (共有の開始と同じ考え方)。
 * サーバーと端末が同じ JSON から別々に作ると、Yjs の client ID が違う別の履歴になり、合流で片方の書き込みが消え、
 * 文字の相対位置 (`at`) も相手の側で解けない。受け付けられたら送ったその状態を使い、作り直さない。
 * 応答が届かなければ、保存しておいた同じ要求 (同じ `operationId`) を送り直す。断られた端末とほかの端末は、
 * サーバーから新しい epoch の状態を取る。
 */

/** `POST /documents/{共有の ID}/upgrade` の本文。JSON のまま保存して、再起動の後も同じものを送り直す。 */
interface UpgradeBase {
  protocol: 1;
  /** 再送では同じもの。サーバーは受け付け済みの再送に同じ応答を返す (二重に移行しない)。 */
  operationId: string;
  /** 移行の元にした本文の最新の確定版。違えば `REVISION_MISMATCH`。 */
  fromRevision: number;
  /** 今の epoch + 1。 */
  epoch: number;
}

/** 2.1 からはサーバーにある手書きをそのまま移す。本文や線を送り直さない。 */
export type UpgradeRequest = UpgradeBase & ({ version: "2.2" } | {
  /** 新しい本文の `SharedDocument.snapshot()` の base64。素性は { 共有の ID, epoch }。 */
  state: string;
  /** まとまりごとの状態。素性は { `<共有の ID>:<chunkId>`, epoch }。線の無いまとまりは送らない。 */
  chunks: { id: string; state: string }[];
});

/** 移行を始めてよいかを確かめ、送る状態を 1 度だけ作る。`document` は移行前の内容（新しい用紙は移行後に選ぶ）。 */
export function prepareUpgrade(input: {
  /** サーバーの `GET /contract` の `sigmaDocVersions`。無い (古いサーバー) なら 2.0 だけ。 */
  sigmaDocVersions?: readonly string[];
  /** 送信待ちの編集の数。すべて送り終えてから移す。 */
  pending: number;
  /** 既存の 2.0 → 2.1 に加え、2.0 と 2.1 のどちらからでも 2.2 を選べる。 */
  targetVersion?: "2.1" | "2.2";
  revision: number;
  epoch: number;
  sharedDocumentId: string;
  document: SigmaDocument;
  operationId?: string;
}): UpgradeRequest {
  const target = input.targetVersion ?? "2.1";
  if (!isVersionUpgrade(input.document.version, target)) throw new Error("ALREADY_UPGRADED");
  if (input.pending > 0) throw new Error("PENDING_EDITS");
  if (!Array.isArray(input.sigmaDocVersions) || !input.sigmaDocVersions.includes(target)) throw new Error("SERVER_UPGRADE_REQUIRED");
  const epoch = input.epoch + 1;
  const base: UpgradeBase = {
    protocol: 1, operationId: input.operationId ?? crypto.randomUUID(), fromRevision: input.revision, epoch,
  };
  if (input.document.version === "2.1" && target === "2.2") return { ...base, version: target };
  const upgraded: SigmaDocument = { ...input.document, version: target };
  if (requiredSigmaDocVersion(upgraded) !== target) throw new Error("VERSION_UPGRADE_REQUIRED");
  const { document: content } = splitInkForSharing(upgraded);
  const body = new SharedDocument();
  const rooms: SharedDocument[] = [body];
  try {
    body.initialize(json(content), { sharedDocumentId: input.sharedDocumentId, epoch });
    // 文字に固定した線の相対位置は、送るこの本文で付ける (サーバーと端末で同じ項目を指す)。
    const { units } = splitInkForSharing(upgraded, sharedTextPositions(body));
    const chunks = units.filter((unit) => unit.strokes.length > 0).map((unit) => {
      const room = new SharedDocument();
      rooms.push(room);
      room.initialize(json(unit), { sharedDocumentId: inkChunkSharedId(input.sharedDocumentId, unit.id), epoch });
      return { id: unit.id, state: toBase64(room.snapshot()) };
    });
    return {
      ...base,
      state: toBase64(body.snapshot()), chunks,
    };
  } finally {
    for (const room of rooms) room.destroy();
  }
}

/** 本文とまとまりの共有の文書を、状態から開く (自分では initialize しない)。 */
export function openSharedNotebook(state: string, chunks: readonly { id: string; state: string }[]): { body: SharedDocument; units: Map<string, SharedDocument> } {
  const body = new SharedDocument(fromBase64(state, MAX_DOCUMENT_BYTES));
  body.identity();
  return { body, units: new Map(chunks.map((chunk) => [chunk.id, new SharedDocument(fromBase64(chunk.state, MAX_UPDATE_BYTES))])) };
}

/** 受け付けられた移行: 送ったその状態を使う。 */
export function openUpgraded(request: UpgradeRequest): { body: SharedDocument; units: Map<string, SharedDocument> } {
  if (!("state" in request)) throw new Error("RELOAD_REQUIRED");
  return openSharedNotebook(request.state, request.chunks);
}

/**
 * 移行の応答から次にすること。
 * - `use-sent`: 送った状態を使う。
 * - `confirm`: 送り直した要求が受け付けられた。応答が消えている間に、ほかの復元などで世代が先へ進んだかもしれないので、
 *   今の世代を取り直して `confirmUpgraded` で確かめてから使う。
 * - `reload`: サーバーから新しい世代の状態を取る (別の端末の移行が先に通った)。
 * - `retry`: 取り直して `prepareUpgrade` からやり直す。
 * - `resend`: 保存した同じ要求を送り直す。
 * - `stop`: 止めて理由を出す。
 */
export function afterUpgrade(
  request: Pick<UpgradeRequest, "epoch"> & { version?: "2.2" },
  response: { status: "ok"; epoch: number; resent?: boolean } | { status: "lost" } | { status: "refused"; error: string },
): "use-sent" | "confirm" | "reload" | "retry" | "resend" | "stop" {
  if (response.status === "lost") return "resend";
  if (response.status === "ok") return request.version === "2.2" || response.epoch !== request.epoch ? "reload" : response.resent ? "confirm" : "use-sent";
  if (response.error === "EPOCH_CHANGED" || response.error === "ALREADY_UPGRADED") return "reload";
  if (response.error === "REVISION_MISMATCH") return "retry";
  return "stop";
}

/** 送り直して受け付けられた移行を使ってよいか。今の世代が移行した世代のままのときだけ、送った状態を使う。 */
export function confirmUpgraded(request: Pick<UpgradeRequest, "epoch">, current: { epoch: number }): "use-sent" | "reload" {
  return current.epoch === request.epoch ? "use-sent" : "reload";
}

const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
