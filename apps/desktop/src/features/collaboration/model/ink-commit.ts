import type { InkPin, InkStroke, OverlayShape, SigmaDocument } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { addInkStrokes, allInkStrokes, inkOwners, inkSectionOf, mapInkStrokes, type InkChunkChoice } from "@/lib/notebook-ink";
import { createId } from "@/lib/id";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import {
  inkChunkSharedId, joinInkFromSharing, placedChunkIds, planInkWrites, sharedTextPositions, splitInkForSharing, type SharedInkChunk,
} from "./ink-units";
import { COLLABORATION_PROTOCOL, fromBase64, MAX_UPDATE_BYTES, toBase64 } from "./protocol";
import { untilChanged } from "./read-cache";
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

/** まとまりの中身。1 本書くたびに全部のまとまりを読み直さない。 */
export const sharedChunkOf = untilChanged((unit) => unit.project() as unknown as SharedInkChunk);
/** 本文の文字の位置。同じ文字に固定した線は多いので、本文が変わるまで答えを覚える。 */
const positionsIn = untilChanged((body) => {
  const { at, resolve } = sharedTextPositions(body);
  const known = new Map<string, ReturnType<typeof resolve>>();
  return { at, resolve: (position: string) => {
    if (!known.has(position)) known.set(position, resolve(position));
    return known.get(position);
  } };
});

/** 共有の手書きを教材にする (置かれた、線のあるまとまりだけを層の順に結ぶ)。 */
export function readSharedNotebook(shared: Pick<SharedNotebook, "body" | "units">): SigmaDocument {
  return joinInkFromSharing(shared.body.project() as unknown as SigmaDocument, [...shared.units.values()].map(sharedChunkOf), undefined, positionsIn(shared.body));
}

/** 本文に層があるのに、まだ届いていないまとまりを空で補う。読むためだけで、書いたり送ったりしない。 */
export function withMissingChunks({ body, units }: Pick<SharedNotebook, "body" | "units">): Pick<SharedNotebook, "body" | "units"> {
  const all = new Map(units);
  for (const id of placedChunkIds(body.project() as unknown as SigmaDocument)) if (!all.has(id)) {
    const unit = new SharedDocument();
    unit.initialize({ id, strokes: [] }, { sharedDocumentId: id, epoch: 1 });
    all.set(id, unit);
  }
  return { body, units: all };
}

/** どの線もそのままのまとまりは、両方で 1 本だけにする (変わったまとまりを探すのに、全部の線を比べない)。 */
function withoutSameStrokes(read: SigmaDocument, next: SigmaDocument): [SigmaDocument, SigmaDocument] {
  const before = new Map((read.ink?.chunks ?? []).map((chunk) => [chunk.id, chunk.strokes]));
  const same = new Set((next.ink?.chunks ?? []).filter(({ id, strokes }) => {
    const old = before.get(id);
    return old?.length === strokes.length && strokes.every((stroke, index) => stroke === old[index]);
  }).map(({ id }) => id));
  const brief = (document: SigmaDocument) => document.ink ? { ...document, ink: { chunks: document.ink.chunks.map((chunk) =>
    same.has(chunk.id) ? { ...chunk, strokes: chunk.strokes.slice(0, 1) } : chunk) } } : document;
  return [brief(read), brief(next)];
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
  /** 外す層について、利用者が見ていたまとまりの revision (無ければ手元の revision)。 */
  seen?: ReadonlyMap<string, number>;
} = {}): PreparedInkCommit {
  const sharedBody = shared.body.project() as unknown as SigmaDocument;
  const placed = new Set(placedChunkIds(sharedBody));
  const unplace = [...new Set(options.unplace ?? [])];
  for (const id of unplace) if (!placed.has(id)) throw new Error("INK_UNPLACE_MISMATCH");
  const plan = planInkWrites(...withoutSameStrokes(read, next), sharedBody);
  const bodyValue = withoutLayers(plan.body, new Set(unplace));
  const body = new SharedDocument((options.bodyFrom ?? shared.body).snapshot());
  const units = new Map<string, SharedDocument>();
  try {
    body.change(body.project(), json(bodyValue));
    const touched = [...plan.chunks, ...plan.emptied.filter((id) => !unplace.includes(id))];
    const written = { ...next, ink: { chunks: (next.ink?.chunks ?? []).filter((chunk) => touched.includes(chunk.id)) } };
    const { units: values } = splitInkForSharing(written, sharedTextPositions(body), [...shared.units.values()].map(sharedChunkOf));
    const byId = new Map(values.map((unit) => [unit.id, unit]));
    const after = new Set(placedChunkIds(body.project() as unknown as SigmaDocument));
    const chunks: InkCommitRequest["chunks"] = [];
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
    if (unplace.length) request.unplace = unplace.map((id) => ({ id, revision: options.seen?.get(id) ?? shared.revisions.get(id) ?? 0 }));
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

/** Initial state for /initialize. The layer container exists before the first combined write. */
export function initialNotebookBody(target: SigmaDocument): SigmaDocument {
  return splitInkForSharing(onlyChunks(target, new Set())).document;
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

/**
 * 受け付けられた要求を、受け付けられた状態の写し (`shared`) に当てる。作ったときの文書が無くても (再起動の後でも)、
 * 保存した要求から同じ状態になる。新しいまとまりの更新は状態そのもの。revision は `acceptInkCommit` と同じ決まり。
 */
export function acceptInkRequest(shared: SharedNotebook, request: InkCommitRequest, accepted: InkCommitAccepted): SharedNotebook {
  const body = new SharedDocument(shared.body.snapshot());
  if (request.body) body.applyUpdate(fromBase64(request.body, MAX_UPDATE_BYTES));
  const units = new Map<string, SharedDocument>();
  for (const chunk of request.chunks) {
    const old = shared.units.get(chunk.id);
    const unit = new SharedDocument(old ? old.snapshot() : undefined);
    unit.applyUpdate(fromBase64(chunk.update, MAX_INK_CHUNK_STATE_BYTES));
    units.set(chunk.id, unit);
  }
  return acceptInkCommit(shared, { request, body, units }, accepted);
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

/** 層の置き場所: その層の図形と、編集面で直下にある図形の ID (一番下なら null)。 */
export interface InkLayerPlacement {
  chunkId: string;
  layer: OverlayShape;
  below: string | null;
}

/**
 * 1 つの書き込みで、自分が手書きに何をしたか。送信待ちとして端末に残し、送る直前に受け付けられた状態へ当てて
 * 要求を作る。断られたら最新に当て直す。取り消しは逆の変更 (`inverseInkIntent`) を同じように送る。
 * 教材の全体は残さず、変えた線と層だけを持つ。
 */
export interface InkIntent {
  /** 足した線と、入れたまとまり。別のまとまりへ移した線は、ここで新しい ID になっている。 */
  added: { chunkId: string; stroke: InkStroke }[];
  /** 同じまとまりのまま変えた線 (前と後)。 */
  changed: { before: InkStroke; after: InkStroke }[];
  /** 消した線と、あったまとまり (移した線の元も)。 */
  removed: { chunkId: string; stroke: InkStroke }[];
  /** 新しく置いた層。 */
  placed: InkLayerPlacement[];
  /**
   * 利用者がはっきり消したページ・層で、外す層と、そのとき見ていたまとまりの revision。取り消しで作った変更では
   * -1 (送るときの revision を使う)。
   */
  unplace: (InkLayerPlacement & { revision: number })[];
}

/**
 * `read` → `next` の手書きの変更。`unplace` は利用者がはっきり消したページ・層で層を外すまとまり、`revisions` は
 * そのとき見ていたまとまりの revision。
 */
export function inkIntentOf(read: SigmaDocument, next: SigmaDocument, options: readonly string[] | {
  unplace?: readonly string[];
  revisions?: ReadonlyMap<string, number>;
} = {}): InkIntent {
  const { unplace = [], revisions } = Array.isArray(options) ? { unplace: options as readonly string[] } : options as { unplace?: readonly string[]; revisions?: ReadonlyMap<string, number> };
  const chunkOf = (document: SigmaDocument) => new Map((document.ink?.chunks ?? []).flatMap((chunk) => chunk.strokes.map((stroke) => [stroke.id, chunk.id] as const)));
  const before = new Map(allInkStrokes(read).map((stroke) => [stroke.id, stroke]));
  const [readChunkOf, nextChunkOf] = [chunkOf(read), chunkOf(next)];
  const after = allInkStrokes(next);
  const afterIds = new Set(after.map((stroke) => stroke.id));
  // 別のまとまりへ移した線は、元を消して新しい ID で足す (線の ID は作られたまとまりから動かない)。
  const moved = new Set(after.filter((stroke) => before.has(stroke.id) && readChunkOf.get(stroke.id) !== nextChunkOf.get(stroke.id)).map((stroke) => stroke.id));
  const readLayers = layerPlacements(read);
  const nextLayers = layerPlacements(next);
  return {
    added: after.filter((stroke) => !before.has(stroke.id) || moved.has(stroke.id)).map((stroke) => ({
      chunkId: nextChunkOf.get(stroke.id)!,
      stroke: moved.has(stroke.id) ? { ...stroke, id: createId(prefixOf(stroke.id)) } : stroke,
    })),
    changed: after.filter((stroke) => before.has(stroke.id) && stroke !== before.get(stroke.id) && !moved.has(stroke.id)
      && JSON.stringify(stroke) !== JSON.stringify(before.get(stroke.id)))
      .map((stroke) => ({ before: before.get(stroke.id)!, after: stroke })),
    removed: [...before.values()].filter((stroke) => !afterIds.has(stroke.id) || moved.has(stroke.id)).map((stroke) => ({ chunkId: readChunkOf.get(stroke.id)!, stroke })),
    placed: [...nextLayers.values()].filter((placement) => !readLayers.has(placement.chunkId)),
    unplace: unplace.flatMap((chunkId) => {
      const placement = readLayers.get(chunkId);
      return placement ? [{ ...placement, revision: revisions?.get(chunkId) ?? 0 }] : [];
    }),
  };
}

/**
 * 画面から届いた手書きの変更を確かめる (main の IPC)。形が違う、線が SigmaDoc の線として読めない、層の図形が
 * `inkLayer` でないものは断る (`INVALID_INK_INTENT`)。
 */
export function parseInkIntent(value: unknown): InkIntent {
  const fail = (): never => { throw new Error("INVALID_INK_INTENT"); };
  if (!value || typeof value !== "object") fail();
  const intent = value as Record<string, unknown>;
  const list = (key: string) => (Array.isArray(intent[key]) && (intent[key] as unknown[]).length <= 100_000 ? intent[key] as Record<string, unknown>[] : fail());
  const id = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(v) ? v : fail());
  const strokes: unknown[] = [];
  const stroke = (v: unknown) => {
    if (!v || typeof v !== "object") fail();
    id((v as InkStroke).id);
    strokes.push(v);
    return v as InkStroke;
  };
  const placement = (v: Record<string, unknown>): InkLayerPlacement => {
    const layer = v.layer as OverlayShape;
    if (!layer || layer.type !== "inkLayer" || typeof layer.id !== "string") fail();
    if (v.below !== null && typeof v.below !== "string") fail();
    return { chunkId: id(v.chunkId), layer, below: v.below as string | null };
  };
  const parsed: InkIntent = {
    added: list("added").map((v) => ({ chunkId: id(v.chunkId), stroke: stroke(v.stroke) })),
    changed: list("changed").map((v) => ({ before: stroke(v.before), after: stroke(v.after) })),
    removed: list("removed").map((v) => ({ chunkId: id(v.chunkId), stroke: stroke(v.stroke) })),
    placed: list("placed").map(placement),
    unplace: list("unplace").map((v) => ({ ...placement(v), revision: Number.isInteger(v.revision) && (v.revision as number) >= -1 ? v.revision as number : fail() })),
  };
  // 線は SigmaDoc の読み込みと同じ規則で確かめる (1 つのまとまりに入れて読む)。
  try {
    const checked = parseSigmaDocument({ ...createBlankDocument("ink"), version: "2.1", ink: { chunks: [{ id: "ink_chunk_check", strokes: strokes.map((each, index) => ({ ...(each as object), id: `stroke_check_${index}` })) }] } });
    if ((checked.ink?.chunks[0]?.strokes.length ?? 0) !== strokes.length) fail();
  } catch {
    fail();
  }
  return parsed;
}

/** 取り消し: 足した線を消し、消した線を同じまとまりに戻し、置いた層を外し、外した層を戻す。 */
export function inverseInkIntent(intent: InkIntent): InkIntent {
  return {
    added: intent.removed,
    changed: intent.changed.map(({ before, after }) => ({ before: after, after: before })),
    removed: intent.added,
    placed: intent.unplace.map(({ chunkId, layer, below }) => ({ chunkId, layer, below })),
    unplace: intent.placed.map((placement) => ({ ...placement, revision: -1 })),
  };
}

/** 手書きの変更が何も無いか。 */
export function isEmptyInkIntent(intent: InkIntent): boolean {
  return !intent.added.length && !intent.changed.length && !intent.removed.length && !intent.placed.length && !intent.unplace.length;
}

/** 手書きの変更を当てる元: 共有の状態を読んだ教材と、本文に層があるまとまり、層の無い (外して残した) まとまりの線。 */
export interface InkIntentBase {
  document: SigmaDocument;
  placed: ReadonlySet<string>;
  /** 共有の本文の層の置き場所 (空で読むときに見えない層も)。 */
  layers?: ReadonlyMap<string, InkLayerPlacement>;
  kept?: ReadonlyMap<string, readonly InkStroke[]>;
}

/** 共有の状態から、手書きの変更を当てる元を作る。 */
export function inkIntentBase(shared: Pick<SharedNotebook, "body" | "units">): InkIntentBase {
  const body = shared.body.project() as unknown as SigmaDocument;
  const placed = new Set(placedChunkIds(body));
  const kept = new Map([...shared.units].filter(([id]) => !placed.has(id))
    .map(([id, unit]) => [id, sharedChunkOf(unit).strokes.map(({ pin, ...rest }) => ({ ...rest, pin: plainPinOf(pin) }))] as const));
  return { document: readSharedNotebook(shared), placed, layers: layerPlacements(body), kept };
}

/**
 * 手書きの変更を `base` に当てる。画面に送信待ちを重ねるときも、送る直前に要求を作るときも、断られて当て直すときも同じ。
 * - 消した線は、まだあれば消す。変えた線は、まだあれば変える (ほかの人が消した線は戻さない)。
 * - 足した線は、まとまりが置かれていればそこへ、自分が置いた層ならその位置に層を置いて入れる。ほかの人が層を外した
 *   まとまりの線は、新しいまとまりへ入れる。置き場所 (ページなど) が無くなった線は控え (`stash`) に入れる。
 * - ほかのまとまりにある ID の線は、新しい ID で足す。
 * - 外す層は、今も置かれているものだけ外す (`unplace`)。その間にほかの人が残るページに書いた線がまとまりにあれば、層は
 *   外さず、消したページの線だけを消す。消した人が見ていない線は控えに入れる。
 */
export function applyInkIntent(base: InkIntentBase, intent: InkIntent, choice?: InkChunkChoice): { document: SigmaDocument; unplace: string[]; stash: InkStroke[] } {
  const removed = new Set(intent.removed.map(({ stroke }) => stroke.id));
  const changed = new Map(intent.changed.map(({ after }) => [after.id, after]));
  let next = mapInkStrokes(base.document, (stroke) => (removed.has(stroke.id) ? null : changed.get(stroke.id) ?? stroke));
  // 戻す層 (外して残したまとまり) は、残っている線ごと戻す。
  for (const placement of intent.placed) {
    if (base.placed.has(placement.chunkId) || hasLayer(next, placement.chunkId)) continue;
    const kept = base.kept?.get(placement.chunkId);
    if (kept?.length) next = withLayerAt(next, placement, kept.filter((stroke) => !removed.has(stroke.id)));
  }
  const present = new Map((next.ink?.chunks ?? []).flatMap((chunk) => chunk.strokes.map((stroke) => [stroke.id, chunk.id] as const)));
  const placements = new Map(intent.placed.map((placement) => [placement.chunkId, placement]));
  const stash: InkStroke[] = [];
  const groups = new Map<string, InkStroke[]>();
  let lands: ReturnType<typeof landingIn> | undefined;
  for (const { chunkId, stroke } of intent.added) {
    if (present.get(stroke.id) === chunkId) continue;
    if (!(lands ??= landingIn(next))(stroke.pin)) {
      stash.push(stroke);
      continue;
    }
    const taken = present.has(stroke.id);
    const renewed = taken ? { ...stroke, id: createId(prefixOf(stroke.id)) } : stroke;
    // 置かれたまとまり (空で見えないものも)・自分が置く層ならそこへ。ほかの人が層を外したまとまりは使わない。
    const target = base.placed.has(chunkId) || hasLayer(next, chunkId) || placements.has(chunkId) ? chunkId : "";
    groups.set(target, [...(groups.get(target) ?? []), renewed]);
  }
  for (const [chunkId, strokes] of groups) {
    if (chunkId && !hasLayer(next, chunkId)) {
      const placement = base.layers?.get(chunkId) ?? placements.get(chunkId) ?? { chunkId, layer: { id: `ink_layer_${chunkId}`, type: "inkLayer", x: 0, y: 0, props: { chunkId } } as OverlayShape, below: null };
      next = withLayerAt(next, placement, [...(base.kept?.get(chunkId) ?? []), ...strokes]);
    } else next = addInkStrokes(next, strokes, chunkId ? { chunkId, choice } : { choice });
  }
  const unplace: string[] = [];
  for (const { chunkId } of intent.unplace) {
    if (!base.placed.has(chunkId)) continue;
    const { stay, along } = unseenStrokes(base.document, chunkId, intent);
    if (!stay.length) {
      unplace.push(chunkId);
      continue;
    }
    stash.push(...along);
    next = mapInkStrokes(next, (stroke) => (along.some(({ id }) => id === stroke.id) ? null : stroke));
  }
  if (unplace.length) {
    const gone = new Set(unplace);
    const without = withoutLayers(next, gone);
    const chunks = (without.ink?.chunks ?? []).filter((chunk) => !gone.has(chunk.id));
    next = { ...without, ink: chunks.length ? { chunks } : undefined };
    if (!next.ink) delete next.ink;
  }
  return { document: next, unplace, stash };
}

/** 外すまとまりの線のうち、消した人が見ていないもの: 消したページの線 (`along`) と、ほかの線 (`stay`)。 */
function unseenStrokes(document: SigmaDocument, chunkId: string, intent: InkIntent): { stay: InkStroke[]; along: InkStroke[] } {
  const mine = intent.removed.filter((item) => item.chunkId === chunkId).map(({ stroke }) => stroke);
  const seen = new Set(mine.map(({ id }) => id));
  const unseen = (document.ink?.chunks.find(({ id }) => id === chunkId)?.strokes ?? []).filter(({ id }) => !seen.has(id));
  if (!unseen.length) return { stay: [], along: [] };
  const owners = inkOwners(document);
  // 本文に無いページは、消したページとは限らない。足されたページの本文は、その線より後に届くことがある。
  const pageOf = (stroke: InkStroke) => stroke.pin.type === "sheet" ? stroke.pin.sectionId : inkSectionOf(stroke, document, owners);
  const gone = new Set(mine.map(pageOf));
  const goes = (stroke: InkStroke) => { const page = pageOf(stroke); return page !== undefined && gone.has(page); };
  return { stay: unseen.filter((stroke) => !goes(stroke)), along: unseen.filter(goes) };
}

/**
 * 送信待ちの手書きの変更を、作った順に重ねる。画面はこれを見せ、受け付けられた状態 (`base`) は変えない。
 * 外した層の線は、取り消しで戻せるように残しておく (`kept`)。
 */
export function applyInkIntents(base: InkIntentBase, intents: readonly InkIntent[], choice?: InkChunkChoice): { document: SigmaDocument; stash: InkStroke[] } {
  let current = base;
  const stash: InkStroke[] = [];
  for (const intent of intents) {
    const applied = applyInkIntent(current, intent, choice);
    stash.push(...applied.stash);
    const layers = layerPlacements(applied.document);
    const kept = new Map(current.kept);
    for (const id of applied.unplace) kept.set(id, current.document.ink?.chunks.find((chunk) => chunk.id === id)?.strokes ?? []);
    for (const id of layers.keys()) kept.delete(id);
    current = { document: applied.document, placed: new Set(layers.keys()), layers, kept };
  }
  return { document: current.document, stash };
}

/**
 * 1 つの編集を、手書き (まとめた書き込みで送る) と本文 (/updates で送る) に分ける。本文の側では、層と線は `read` のまま
 * にする (/updates は層を足せず、線のある層を外せない)。ページの削除は、手書き (層を外す) を先に受け付けてもらってから
 * 本文を送る。本文が断られたら、`inverseInkIntent` で層を戻す。
 */
export function splitInkEdit(read: SigmaDocument, next: SigmaDocument, options: Parameters<typeof inkIntentOf>[2] = {}): { intent: InkIntent; body: SigmaDocument } {
  const intent = inkIntentOf(read, next, options);
  let body = withoutLayers(next, new Set(placedChunkIds(next)));
  for (const placement of layerPlacements(read).values()) body = withLayerShape(body, placement);
  body = { ...body, ink: read.ink };
  if (!read.ink) delete body.ink;
  return { intent, body };
}

/** 層を外すときに付ける revision: 利用者が見ていたもの。取り消しで外す層 (-1) は、送るときに手元で見ているもの。 */
export function seenInkRevisions(intent: InkIntent): Map<string, number> {
  return new Map(intent.unplace.filter(({ revision }) => revision >= 0).map(({ chunkId, revision }) => [chunkId, revision]));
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
 * - 本文: 要求に本文の更新があれば最新の本文に当てる (Yjs の更新は、ほかの端末の更新と合流する)。自分が置いた層は
 *   手書きの変更 (`placed`) から置き直すので、読むときは外す。
 * - 線と層: `applyInkIntent`。外す層は、最新の revision で送り直す (消したページにその間に書かれた線も一緒に消える)。
 */
export function reapplyInkCommit(latest: SharedNotebook, pending: Pick<PendingInkCommit, "request" | "intent">, choice?: InkChunkChoice): ReappliedInkCommit {
  const { intent } = pending;
  const bodyFrom = new SharedDocument(latest.body.snapshot());
  if (pending.request.body) bodyFrom.applyUpdate(fromBase64(pending.request.body, MAX_UPDATE_BYTES));
  const merged = bodyFrom.project() as unknown as SigmaDocument;
  const known = new Set(latest.units.keys());
  const ownNew = new Set(placedChunkIds(merged).filter((id) => !known.has(id)));
  const placedLatest = layerPlacements(latest.body.project() as unknown as SigmaDocument);
  // 本文の更新が層を外していても、サーバーではまだ置かれている。外すかどうかは、最新のまとまりを見て決め直す。
  let latestView = withoutLayers(merged, ownNew);
  for (const { chunkId } of intent.unplace) {
    const placement = placedLatest.get(chunkId);
    if (placement && !hasLayer(latestView, chunkId)) latestView = withLayerShape(latestView, placement);
  }
  const view = withBody(bodyFrom, latestView);
  const base = inkIntentBase({ body: view, units: latest.units });
  view.destroy();
  const applied = applyInkIntent({ ...base, placed: new Set([...base.placed].filter((id) => placedLatest.has(id) || !ownNew.has(id))) }, intent, choice);
  return { read: base.document, next: applied.document, unplace: applied.unplace, bodyFrom, stash: applied.stash };
}

/**
 * 線の置き場所が今の教材にあるか (ページ・段落・数式・図形が消えていないか)。区間の無い教材でも、区間に属さない図形
 * (本文に付けていない写真など) でも、相手があればよい。
 */
export function landingIn(document: SigmaDocument): (pin: InkPin) => boolean {
  const { sectionOfNode } = inkOwners({ content: [{ type: "pageSection", id: "whole" }, ...document.content] });
  const sections = new Set(document.content.filter(isPageSection).map(({ id }) => id));
  const shapes = new Set((document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).map(({ id }) => id));
  return (pin) => {
    switch (pin.type) {
      case "free": return true;
      case "sheet": return !sections.size || sections.has(pin.sectionId);
      case "text": return sectionOfNode.has(pin.blockId);
      case "formula": return sectionOfNode.has(pin.mathInlineId);
      case "figure": return shapes.has(pin.shapeId);
    }
  };
}

/** 教材の層の置き場所 (まとまりごと)。 */
function layerPlacements(document: SigmaDocument): Map<string, InkLayerPlacement> {
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  return new Map(shapes.flatMap((shape, index) => shape.type === "inkLayer"
    ? [[(shape.props as { chunkId: string }).chunkId, { chunkId: (shape.props as { chunkId: string }).chunkId, layer: shape, below: index > 0 ? shapes[index - 1].id : null }] as const]
    : []));
}

function hasLayer(document: SigmaDocument, chunkId: string): boolean {
  return layerPlacements(document).has(chunkId);
}

/** 層を `below` の直上 (無ければ一番上、null なら一番下) に置き、まとまりに `strokes` を入れる。 */
function withLayerAt(document: SigmaDocument, placement: InkLayerPlacement, strokes: readonly InkStroke[]): SigmaDocument {
  return { ...withLayerShape(document, placement), ink: { chunks: [...(document.ink?.chunks ?? []), { id: placement.chunkId, strokes: [...strokes] }] } };
}

/** 層の図形だけを `below` の直上 (無ければ一番上、null なら一番下) に置く。 */
function withLayerShape(document: SigmaDocument, placement: InkLayerPlacement): SigmaDocument {
  const overlay = document.pageLayout?.overlay;
  const shapes = overlay?.overlaySnapshot?.shapes ?? [];
  const at = placement.below === null ? 0 : shapes.findIndex((shape) => shape.id === placement.below) + 1 || shapes.length;
  const layer = { ...placement.layer, props: { ...(placement.layer.props as object), chunkId: placement.chunkId } } as OverlayShape;
  return {
    ...document,
    pageLayout: { ...document.pageLayout!, overlay: { ...overlay, overlaySnapshot: { version: 1, assets: {}, ...overlay?.overlaySnapshot, shapes: [...shapes.slice(0, at), layer, ...shapes.slice(at)] } } },
  };
}

function plainPinOf(pin: InkStroke["pin"] & { at?: string }): InkStroke["pin"] {
  if (pin.type !== "text" || !("at" in pin)) return pin;
  const { at: _at, ...plain } = pin;
  void _at;
  return plain;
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
