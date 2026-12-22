import type { InkStroke, SigmaDocument } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { addInkStrokes, allInkStrokes, inkSectionOf, mapInkStrokes, type InkChunkChoice } from "@/lib/notebook-ink";
import { createId } from "@/lib/id";
import {
  inkChunkSharedId, joinInkFromSharing, placedChunkIds, planInkWrites, sharedTextPositions, splitInkForSharing, type SharedInkChunk,
} from "./ink-units";
import { COLLABORATION_PROTOCOL, fromBase64, MAX_UPDATE_BYTES, toBase64 } from "./protocol";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * 手書きのまとめた書き込み `POST /documents/{共有の ID}/ink/commit` (docs/sigmadoc-21-server-changes.md「3」)。
 *
 * 本文の更新とまとまりの更新を 1 つの要求で送り、サーバーは両方を 1 度に確定するか、何も書かない。
 * - 新しいまとまりは、それを置く層を足す本文と同じ要求でだけ作れる。更新は空からの状態全体。
 * - 層を外すのは、利用者がページや層を消したとき、またはその追加を取り消したときだけ。外すまとまりごとに、端末が
 *   見たそのまとまりの revision を `unplace` に付ける。空になったまとまりの層を、ほかの編集のついでに外さない。
 * - 線の ID は作られたまとまりから動かない。別のまとまりへ移す線は新しい ID で足し、元を消す。
 * - 要求は JSON のまま保存し、応答が届かなければ同じ `operationId` で送り直す (受け付け済みなら同じ答えが返る)。
 * - 規則で断られたら、最新を取り直し、自分の未受理の変更を当て直して送る (`reapplyInkCommit`)。当て直せない線は
 *   控えに残し、利用者に知らせる。
 */

/** 1 回の要求の上限: まとまりの数、送る更新の合計、まとまり 1 つの状態。 */
export const INK_COMMIT_MAX_CHUNKS = 64;
export const INK_COMMIT_MAX_BYTES = 8 * 1024 * 1024;
export const MAX_INK_CHUNK_STATE_BYTES = 4 * 1024 * 1024;

/** 本文の更新と同じ書き込みの種類。 */
export type InkCommitKind = "manual" | "undo" | "redo";

export interface InkCommitRequest {
  protocol: 1;
  epoch: number;
  /** 再送では同じもの。中身を変えて同じ ID で送ると `OPERATION_REUSED`。 */
  operationId: string;
  kind: InkCommitKind;
  /** 本文の Yjs の更新 (送った所からの差分) の base64。本文が変わらなければ無い。 */
  body?: string;
  /** まとまりの共有の文書の Yjs の更新の base64。新しいまとまりは状態全体。 */
  chunks: { id: string; update: string }[];
  /** この本文で層が外れるまとまりと、端末が見たその revision。外れるまとまりと過不足なく一致させる。 */
  unplace?: { id: string; revision: number }[];
}

/** 端末が持つ共有の手書き: 本文、まとまりの共有の文書、まとまりごとに見た revision。 */
export interface SharedNotebook {
  sharedDocumentId: string;
  epoch: number;
  body: SharedDocument;
  units: ReadonlyMap<string, SharedDocument>;
  revisions: ReadonlyMap<string, number>;
}

export interface PreparedInkCommit {
  request: InkCommitRequest;
  /** 受け付けられたら使う本文 (送った更新を当てたもの)。 */
  body: SharedDocument;
  /** 受け付けられたら使う、触ったまとまり。 */
  units: Map<string, SharedDocument>;
}

/** `read` → `next` で線が無くなったまとまり。利用者がページや層を消した書き込みでは、これを `unplace` に渡す。 */
export function emptiedInkChunks(read: SigmaDocument, next: SigmaDocument): string[] {
  return planInkWrites(read, next).emptied;
}

/** 共有の手書きを教材にする (置かれた、線のあるまとまりだけを層の順に結ぶ)。 */
export function readSharedNotebook(shared: Pick<SharedNotebook, "body" | "units">): SigmaDocument {
  const units = [...shared.units.values()].map((unit) => unit.project() as unknown as SharedInkChunk);
  return joinInkFromSharing(shared.body.project() as unknown as SigmaDocument, units, undefined, sharedTextPositions(shared.body));
}

/**
 * `read` (共有から読んだ教材) を `next` にする書き込みを作る。共有の文書は変えず、受け付けられたら使う写しを返す。
 * - `unplace`: 利用者がはっきり消したページ・層で、層を外すまとまり。ほかの層は、線が無くなっても外さない。
 * - `bodyFrom`: 本文の写しの元 (当て直しでは、最新の本文に自分の未受理の本文の更新を当てたもの)。差分は `shared.body` から取る。
 */
export function prepareInkCommit(shared: SharedNotebook, read: SigmaDocument, next: SigmaDocument, options: {
  kind?: InkCommitKind;
  unplace?: readonly string[];
  operationId?: string;
  bodyFrom?: SharedDocument;
} = {}): PreparedInkCommit {
  const sharedBody = shared.body.project() as unknown as SigmaDocument;
  const placed = new Set(placedChunkIds(sharedBody));
  const unplace = [...new Set(options.unplace ?? [])];
  for (const id of unplace) if (!placed.has(id)) throw new Error("INK_UNPLACE_MISMATCH");
  const plan = planInkWrites(read, next, sharedBody);
  const bodyValue = withoutLayers(plan.body, new Set(unplace));
  const body = new SharedDocument((options.bodyFrom ?? shared.body).snapshot());
  const units = new Map<string, SharedDocument>();
  try {
    body.change(body.project(), json(bodyValue));
    const { units: values } = splitInkForSharing(next, sharedTextPositions(body), [...shared.units.values()].map((unit) => unit.project() as unknown as SharedInkChunk));
    const byId = new Map(values.map((unit) => [unit.id, unit]));
    const after = new Set(placedChunkIds(body.project() as unknown as SigmaDocument));
    const chunks: InkCommitRequest["chunks"] = [];
    const touched = [...plan.chunks, ...plan.emptied.filter((id) => !unplace.includes(id))];
    for (const id of touched) {
      const value = byId.get(id) ?? { id, strokes: [] };
      const old = shared.units.get(id);
      if (old) {
        const unit = new SharedDocument(old.snapshot());
        units.set(id, unit);
        unit.change(unit.project(), json(value));
        if (!sameBytes(unit.vector(), old.vector())) chunks.push({ id, update: toBase64(unit.difference(old.vector())) });
      } else {
        // 新しいまとまりは、その層を足すこの本文と一緒に送る。
        if (!after.has(id)) throw new Error("INK_CHUNK_UNPLACED");
        const unit = new SharedDocument();
        units.set(id, unit);
        unit.initialize(json(value), { sharedDocumentId: inkChunkSharedId(shared.sharedDocumentId, id), epoch: shared.epoch });
        chunks.push({ id, update: toBase64(unit.snapshot()) });
      }
      if (units.get(id)!.snapshot().byteLength > MAX_INK_CHUNK_STATE_BYTES) throw new Error("INK_CHUNK_LIMIT");
    }
    for (const id of after) if (!placed.has(id) && !shared.units.has(id) && !units.has(id)) throw new Error("INK_CHUNK_REQUIRED");
    const request: InkCommitRequest = {
      protocol: COLLABORATION_PROTOCOL as 1, epoch: shared.epoch, operationId: options.operationId ?? crypto.randomUUID(),
      kind: options.kind ?? "manual", chunks,
    };
    if (!sameBytes(body.vector(), shared.body.vector())) request.body = toBase64(body.difference(shared.body.vector()));
    if (unplace.length) request.unplace = unplace.map((id) => ({ id, revision: shared.revisions.get(id) ?? 0 }));
    const bytes = (request.body?.length ?? 0) * 0.75 + chunks.reduce((sum, chunk) => sum + chunk.update.length * 0.75, 0);
    if (chunks.length > INK_COMMIT_MAX_CHUNKS || bytes > INK_COMMIT_MAX_BYTES) throw new Error("INK_COMMIT_LIMIT");
    return { request, body, units };
  } catch (error) {
    body.destroy();
    for (const unit of units.values()) unit.destroy();
    throw error;
  }
}

/**
 * 共有の開始: 層の無い本文で initialize した後、`target` のまとまりを、まとめた書き込みで順に足す。まだ送っていない
 * まとまりを層の順に、上限 (64 個・8 MiB) に収まるだけ 1 つの要求にする。全部送り終えたら undefined。
 * 受け付けられたら `acceptInkCommit` で手元に入れてから次を作る。全部受け付けられるまで、端末の元の教材は残す。
 */
export function nextStartInkCommit(shared: SharedNotebook, target: SigmaDocument): PreparedInkCommit | undefined {
  const read = readSharedNotebook(shared);
  const waiting = (target.ink?.chunks ?? []).filter((chunk) => chunk.strokes.length > 0 && !shared.units.has(chunk.id)).map((chunk) => chunk.id);
  if (!waiting.length) return undefined;
  let count = Math.min(waiting.length, INK_COMMIT_MAX_CHUNKS);
  for (;;) {
    const keep = new Set([...shared.units.keys(), ...waiting.slice(0, count)]);
    try {
      return prepareInkCommit(shared, read, onlyChunks(target, keep));
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "INK_COMMIT_LIMIT" || count === 1) throw error;
      count = Math.ceil(count / 2);
    }
  }
}

/** `keep` のまとまりと、その層だけを残す。 */
function onlyChunks(document: SigmaDocument, keep: ReadonlySet<string>): SigmaDocument {
  const chunks = (document.ink?.chunks ?? []).filter((chunk) => keep.has(chunk.id));
  const gone = new Set((document.ink?.chunks ?? []).filter((chunk) => !keep.has(chunk.id)).map((chunk) => chunk.id));
  const { ink: _ink, ...rest } = withoutLayers(document, gone);
  void _ink;
  return chunks.length ? { ...rest, ink: { chunks } } : rest;
}

/** `POST ink/commit` の 200 の本文。 */
export interface InkCommitAccepted {
  body?: number;
  chunks: { id: string; seq: number; previous: number }[];
  replayed?: boolean;
}

/**
 * 受け付けられた書き込みを手元に入れる。まとまりの「見た revision」は、手元の revision が `previous` と同じ
 * (間にほかの端末の書き込みが無い) ときだけ `seq` に進める。違えば手元の revision のまま (後で取り直す)。
 */
export function acceptInkCommit(shared: SharedNotebook, prepared: PreparedInkCommit, accepted: InkCommitAccepted): SharedNotebook {
  const units = new Map(shared.units);
  for (const [id, unit] of prepared.units) {
    shared.units.get(id)?.destroy();
    units.set(id, unit);
  }
  const revisions = new Map(shared.revisions);
  for (const chunk of accepted.chunks)
    if ((shared.revisions.get(chunk.id) ?? 0) === chunk.previous) revisions.set(chunk.id, chunk.seq);
  shared.body.destroy();
  return { ...shared, body: prepared.body, units, revisions };
}

export type InkCommitResponse =
  | { status: "ok"; accepted: InkCommitAccepted }
  | { status: "lost" }
  | { status: "refused"; error: string; chunkIds?: string[] };

/**
 * 応答から次にすること。
 * - `accepted`: `acceptInkCommit` で手元に入れる。
 * - `resend`: 保存した同じ要求を送り直す (応答が届かない・サーバーの一時的な失敗)。
 * - `reapply`: 最新を取り直し、`reapplyInkCommit` で自分の未受理の変更を当て直して、新しい要求で送る。
 * - `rehome`: まとまり 1 つの状態が上限を超えた。断られたまとまりに足した線を新しいまとまりへ移して送り直す。
 * - `split`: 要求が大きすぎる。分けて送る。
 * - `reload`: 世代が変わった。
 * - `stop`: 止めて理由を出す (読み取り専用など)。
 */
export function afterInkCommit(response: InkCommitResponse): "accepted" | "resend" | "reapply" | "rehome" | "split" | "reload" | "stop" {
  if (response.status === "ok") return "accepted";
  if (response.status === "lost") return "resend";
  switch (response.error) {
    case "INK_CHUNK_CHANGED":
    case "INK_CHUNK_REQUIRED":
    case "INK_CHUNK_UNPLACED":
    case "INK_STROKE_ID_TAKEN":
    case "INK_PIN_INVALID":
    case "INK_UNPLACE_MISMATCH":
    case "INK_LAYER_DUPLICATE":
    case "INVALID_DOCUMENT":
      return "reapply";
    case "INK_CHUNK_LIMIT":
      return response.chunkIds?.length ? "rehome" : "stop";
    case "INK_COMMIT_LIMIT":
    case "PAYLOAD_LIMIT":
      return "split";
    case "EPOCH_CHANGED":
      return "reload";
    default:
      return "stop";
  }
}

/**
 * 1 つの書き込みで、自分が手書きに何をしたか。送る前の要求と一緒に端末に残し (`PendingInkCommit`)、断られたら
 * これを最新に当て直す。教材の全体を残さずに済むよう、変えた線だけを持つ。
 */
export interface InkIntent {
  /** 足した線と、入れたまとまり。別のまとまりへ移した線もここに入る (元の ID のまま。当て直しで新しい ID にする)。 */
  added: { chunkId: string; stroke: InkStroke }[];
  /** 同じまとまりのまま変えた線。 */
  changed: InkStroke[];
  /** 消した線 (移した線の元も)。 */
  removed: string[];
  /** 別のまとまりへ移した線の元の ID。 */
  moved: string[];
  /** 利用者がはっきり消したページ・層で、層を外すまとまり。 */
  unplace: string[];
}

/** `read` → `next` の手書きの変更。 */
export function inkIntentOf(read: SigmaDocument, next: SigmaDocument, unplace: readonly string[] = []): InkIntent {
  const before = new Map(allInkStrokes(read).map((stroke) => [stroke.id, stroke]));
  const chunkOf = new Map((next.ink?.chunks ?? []).flatMap((chunk) => chunk.strokes.map((stroke) => [stroke.id, chunk.id] as const)));
  const readChunkOf = new Map((read.ink?.chunks ?? []).flatMap((chunk) => chunk.strokes.map((stroke) => [stroke.id, chunk.id] as const)));
  const after = allInkStrokes(next);
  const afterIds = new Set(after.map((stroke) => stroke.id));
  // 別のまとまりへ移した線は、元を消して新しい ID で足す (線の ID は作られたまとまりから動かない)。
  const moved = after.filter((stroke) => before.has(stroke.id) && readChunkOf.get(stroke.id) !== chunkOf.get(stroke.id)).map((stroke) => stroke.id);
  return {
    added: after.filter((stroke) => !before.has(stroke.id) || moved.includes(stroke.id)).map((stroke) => ({ chunkId: chunkOf.get(stroke.id)!, stroke })),
    changed: after.filter((stroke) => before.has(stroke.id) && !moved.includes(stroke.id) && JSON.stringify(stroke) !== JSON.stringify(before.get(stroke.id))),
    removed: [...before.keys()].filter((id) => !afterIds.has(id) || moved.includes(id)),
    moved,
    unplace: [...unplace],
  };
}

/** 送る前の要求と、その手書きの変更。JSON のまま端末に残し、アプリを閉じても同じ `operationId` で送り直す。 */
export interface PendingInkCommit {
  version: 1;
  request: InkCommitRequest;
  intent: InkIntent;
}

/** 当て直した結果。`stash` は教材に戻せなかった自分の線 (ページごと消えたなど)。端末に控えとして残し、利用者に知らせる。 */
export interface ReappliedInkCommit {
  read: SigmaDocument;
  next: SigmaDocument;
  unplace: string[];
  bodyFrom: SharedDocument;
  stash: InkStroke[];
}

/**
 * 断られた書き込みを、最新 (`latest`) に当て直す。`pending` は断られた要求と、その手書きの変更。
 * - 本文: 送った本文の更新を最新の本文に当てる (Yjs の更新は、ほかの端末の更新と合流する)。
 * - 線: 自分が足した線・変えた線・消した線を、最新の教材に当て直す。足した線のまとまりが置かれたままなら
 *   そのまとまりへ、ほかの人が層を外したなら新しいまとまりへ入れる。線の置き場所 (ページなど) が無くなっていれば控えに残す。
 *   移した線と、最新でほかのまとまりにある ID の線は、新しい ID で足す。
 * - 層を外す (`unplace`): 利用者がはっきり消したもので、最新でも置かれているものだけ。最新の revision で送り直す
 *   (その間に書かれた線も一緒に消える。取り消しでは、層を戻す本文の更新で、残しておいたまとまりがそのまま戻る)。
 */
export function reapplyInkCommit(latest: SharedNotebook, pending: Pick<PendingInkCommit, "request" | "intent">, choice?: InkChunkChoice): ReappliedInkCommit {
  const { intent } = pending;
  const bodyFrom = new SharedDocument(latest.body.snapshot());
  if (pending.request.body) bodyFrom.applyUpdate(fromBase64(pending.request.body, MAX_UPDATE_BYTES));
  // 最新の本文と自分の本文の更新を合わせた本文で読む。自分の新しいまとまりの層 (まとまりはまだ受理されていない) は外して読む。
  const latestBody = bodyFrom.project() as unknown as SigmaDocument;
  const known = new Set(latest.units.keys());
  const ownNew = placedChunkIds(latestBody).filter((id) => !known.has(id));
  const view = withBody(bodyFrom, withoutLayers(latestBody, new Set(ownNew)));
  const read = readSharedNotebook({ body: view, units: latest.units });
  view.destroy();
  const removed = new Set(intent.removed);
  const moved = new Set(intent.moved);
  const changed = new Map(intent.changed.map((stroke) => [stroke.id, stroke]));
  let next = mapInkStrokes(read, (stroke) => (removed.has(stroke.id) ? null : changed.get(stroke.id) ?? stroke));
  const present = new Map((next.ink?.chunks ?? []).flatMap((chunk) => chunk.strokes.map((stroke) => [stroke.id, chunk.id] as const)));
  const placedNow = new Set(placedChunkIds(latestBody));
  const stash: InkStroke[] = [];
  const groups = new Map<string, InkStroke[]>();
  for (const { chunkId, stroke } of intent.added) {
    if (!lands(stroke, next)) {
      stash.push(stroke);
      continue;
    }
    const taken = present.get(stroke.id);
    const renewed = moved.has(stroke.id) || (taken !== undefined && taken !== chunkId) ? { ...stroke, id: createId(prefixOf(stroke.id)) } : stroke;
    // 置かれたまま (自分の新しいまとまりも含む) ならそのまとまりへ。ほかの人が層を外したまとまりは使わない。
    const target = placedNow.has(chunkId) ? chunkId : "";
    groups.set(target, [...(groups.get(target) ?? []), renewed]);
  }
  for (const [chunkId, strokes] of groups) {
    next = chunkId && ownNew.includes(chunkId)
      ? withOwnChunk(next, latestBody, chunkId, strokes)
      : addInkStrokes(next, strokes, chunkId ? { chunkId, choice } : { choice });
  }
  const placedLatest = placedChunkIds(latest.body.project() as unknown as SigmaDocument);
  return { read, next, unplace: intent.unplace.filter((id) => placedLatest.includes(id)), bodyFrom, stash };
}

/** 自分の新しいまとまり (層は合流した本文にある) に線を戻す。 */
function withOwnChunk(document: SigmaDocument, body: SigmaDocument, chunkId: string, strokes: InkStroke[]): SigmaDocument {
  const layer = body.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.type === "inkLayer" && (shape.props as { chunkId: string }).chunkId === chunkId);
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  if (!layer || shapes.some((shape) => shape.id === layer.id)) return addInkStrokes(document, strokes, { chunkId });
  const order = body.pageLayout!.overlay!.overlaySnapshot!.shapes;
  const index = order.indexOf(layer);
  const below = order.slice(0, index).reverse().find((shape) => shapes.some((each) => each.id === shape.id));
  const at = below ? shapes.findIndex((shape) => shape.id === below.id) + 1 : 0;
  const overlay = document.pageLayout!.overlay!;
  const placed: SigmaDocument = {
    ...document,
    pageLayout: { ...document.pageLayout!, overlay: { ...overlay, overlaySnapshot: { version: 1, assets: {}, ...overlay.overlaySnapshot, shapes: [...shapes.slice(0, at), layer, ...shapes.slice(at)] } } },
    ink: { chunks: [...(document.ink?.chunks ?? []), { id: chunkId, strokes: [] }] },
  };
  return addInkStrokes(placed, strokes, { chunkId });
}

/** 線の置き場所が今の教材にあるか (ページ・段落・図形が消えていないか)。 */
function lands(stroke: InkStroke, document: SigmaDocument): boolean {
  if (stroke.pin.type === "free") return true;
  if (inkSectionOf(stroke, document) !== undefined) return true;
  // 区間の無い教材では、置き場所の相手があるかだけを見る。
  if (document.content.some(isPageSection)) return false;
  return stroke.pin.type === "sheet";
}

function prefixOf(id: string): string {
  return id.startsWith("highlight") ? "highlight" : id.startsWith("tape") ? "tape" : "stroke";
}

function withoutLayers(document: SigmaDocument, ids: ReadonlySet<string>): SigmaDocument {
  const overlay = document.pageLayout?.overlay;
  const shapes = overlay?.overlaySnapshot?.shapes;
  if (!ids.size || !shapes) return document;
  const kept = shapes.filter((shape) => shape.type !== "inkLayer" || !ids.has((shape.props as { chunkId: string }).chunkId));
  return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...overlay, overlaySnapshot: { ...overlay.overlaySnapshot!, shapes: kept } } } };
}

/** 読むためだけの本文の写し。 */
function withBody(from: SharedDocument, value: SigmaDocument): SharedDocument {
  const copy = new SharedDocument(from.snapshot());
  copy.change(copy.project(), json(value));
  return copy;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
