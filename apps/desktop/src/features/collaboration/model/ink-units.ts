import * as Y from "yjs";
import type { InkChunk, InkPin, InkStroke, SigmaDocument } from "@/features/document";
import type { InkChunkChoice } from "@/lib/notebook-ink";
import { sha256Hex } from "@/features/document/model/sha256";
import { fromBase64, toBase64 } from "./protocol";
import { richText } from "./rich-text";
import type { SharedDocument } from "./shared-document";
import { isObject, type Value } from "./value";

/**
 * 手書きのまとまりを、本文と別の同期の単位にする (docs/sigma-doc-schema.md「共有」、
 * docs/sigmadoc-21-server-changes.md「手書きのまとまりを別の同期の単位にする」「確定した組を公開する」)。
 *
 * 共有の本文は `ink` を持たず、まとまり (`ink.chunks[]` の 1 つ) はそれぞれ別の共有の文書になる。
 * 端末は本文とまとまりの中身だけを書き、どのまとまりのどの状態が揃いかの組 (`InkSet`) はサーバーが作る。
 * 端末は組に並ぶ状態がすべて揃ったときだけ、それを教材にする (`joinInkFromSharing`)。
 */

/** 共有の文書の中の `text` の置き場所。`at` は本文の段落の Yjs の相対位置で、他の人の入力で文字が動いても付いていく。 */
export type SharedInkPin = InkPin | (Extract<InkPin, { type: "text" }> & { at?: string });
export interface SharedInkStroke extends Omit<InkStroke, "pin"> { pin: SharedInkPin }
export interface SharedInkChunk { id: string; strokes: SharedInkStroke[] }

/** まとまりの共有の文書の ID (素性の `sharedDocumentId`)。 */
export const inkChunkSharedId = (sharedDocumentId: string, chunkId: string) => `${sharedDocumentId}:${chunkId}`;

/** 共有のまとまりの状態がこの大きさを超えたら、新しい線は新しいまとまりに入れる (サーバーの上限 4 MiB の手前)。 */
export const INK_CHUNK_SWITCH_BYTES = 1024 * 1024;

/**
 * 共有のまとまりの状態の大きさ。書いた・受け取った更新の大きさを足していく (毎回状態を符号化しない)。共有の状態は
 * 消した線も残すので、線の数と JSON の大きさが小さくても大きくなる。`choice` を `addInkStrokes`・`withInkShapes` に渡す。
 */
export class InkChunkSizes {
  private readonly sizes = new Map<string, number>();
  private readonly stops = new Map<string, () => void>();

  /** `switchBytes` は試験で小さくするためだけのもの。 */
  constructor(private readonly switchBytes = INK_CHUNK_SWITCH_BYTES) {}

  watch(id: string, document: SharedDocument): void {
    this.stops.get(id)?.();
    this.sizes.set(id, document.snapshot().byteLength);
    const grow = (update: Uint8Array) => this.sizes.set(id, (this.sizes.get(id) ?? 0) + update.byteLength);
    document.doc.on("update", grow);
    this.stops.set(id, () => document.doc.off("update", grow));
  }

  size(id: string): number { return this.sizes.get(id) ?? 0; }

  /** `empty` は線の無いまとまり (共有の文書はあるもの)。消した線の跡で切り替えの大きさを超えたものは使い回さない。 */
  choice(empty: Iterable<string> = []): { full: ReadonlySet<string>; reuse: string[] } {
    const full = new Set([...this.sizes].filter(([, size]) => size > this.switchBytes).map(([id]) => id));
    return { full, reuse: [...empty].filter((id) => !full.has(id)) };
  }

  destroy(): void {
    for (const stop of this.stops.values()) stop();
    this.stops.clear();
  }
}

/** サーバーが公開する確定した組。`hash` は `inkChunkHash` (置き場所を本文の版で `offset` に直した後)。 */
export interface InkSet {
  chunks: { id: string; strokes: number; hash: string }[];
}

/** 本文の段落の中の文字の位置 (`lib/text-positions.ts` と同じ数え方: 数式と改行を数えない)。 */
export interface InkTextPositions {
  /** 段落 `blockId` の `offset` の文字を指す相対位置。段落が共有に無ければ undefined。 */
  at(blockId: string, offset: number): string | undefined;
  /** 相対位置が今指す段落と位置。文字の相手が解けなければ undefined。 */
  resolve(at: string): { blockId: string; offset: number } | undefined;
}

/** まとまりが組に並ぶ状態と同じかを比べる値。キーを並べた JSON の sha256 (サーバーも同じ作り方)。 */
export function inkChunkHash(chunk: InkChunk): string {
  return sha256Hex(canonicalJson(chunk));
}
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

/** サーバーが作る組と同じもの。端末は自分では公開せず、試験と、組の検証の手本に使う。 */
export function inkSetOf(chunks: readonly InkChunk[]): InkSet {
  return { chunks: chunks.filter((chunk) => chunk.strokes.length > 0).map((chunk) => ({ id: chunk.id, strokes: chunk.strokes.length, hash: inkChunkHash(chunk) })) };
}

/**
 * 手元に作った教材の線が、組と揃っているか (まとまりごとに ID・線の数・hash、線のあるまとまりの数)。組が無ければ、
 * 線が無いこと。共有教材を手元に移したことにして、サーバーの削除を求めてよいかの判定に使う。
 */
export function matchesInkSet(document: Pick<SigmaDocument, "ink">, set: InkSet | null | undefined): boolean {
  const chunks = (document.ink?.chunks ?? []).filter((chunk) => chunk.strokes.length > 0);
  const expected = set?.chunks ?? [];
  if (chunks.length !== expected.length) return false;
  const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  return expected.every((entry) => {
    const chunk = byId.get(entry.id);
    return chunk !== undefined && chunk.strokes.length === entry.strokes && inkChunkHash(chunk) === entry.hash;
  });
}

/**
 * 本文の図形の入れ物 (`pageLayout.overlay.overlaySnapshot.shapes`) を必ず持つ教材。2.1 の共有の教材には、最初の状態
 * (共有の開始・2.1 への移行。どちらも端末が作る) から入れ物がある。サーバーは、入れ物の無い 2.1 の最初の状態と、
 * 入れ物を作る・置き換える・消す更新を断る (`SharedDocument.changesOverlayContainer`)。2 台が同時に最初の図形を足しても
 * 入れ物の取り合い (MISS.md R34) にならず、手書きの層の並ぶ一覧が失われない。
 */
export function withOverlayContainer<T extends Pick<SigmaDocument, "pageLayout">>(document: T): T {
  const overlay = document.pageLayout?.overlay;
  if (Array.isArray(overlay?.overlaySnapshot?.shapes)) return document;
  return {
    ...document,
    pageLayout: { ...document.pageLayout!, overlay: { ...overlay, overlaySnapshot: { version: 1, assets: {}, ...overlay?.overlaySnapshot, shapes: [] } } },
  };
}

/**
 * 教材を、共有の本文 (`ink` 無し、図形の入れ物あり: `withOverlayContainer`) とまとまりに分ける。`positions` を渡すと、`text` の置き場所に本文の
 * 相対位置 (`at`) を付ける。`previous` (前に共有に書いたまとまり) の `at` が今も同じ文字を指すなら、それを使い直す
 * (同じ文字を指す相対位置を書き直さないので、同時に文字の前へ入力した二人の書き込みが食い違わない)。
 */
export function splitInkForSharing(
  document: SigmaDocument,
  positions?: InkTextPositions,
  previous: readonly SharedInkChunk[] = [],
): { document: SigmaDocument; units: SharedInkChunk[] } {
  const { ink, ...rest } = document;
  const body = withOverlayContainer(rest);
  const before = new Map(previous.flatMap((chunk) => chunk.strokes.map((stroke) => [stroke.id, stroke.pin] as const)));
  const units = (ink?.chunks ?? []).map((chunk) => ({
    id: chunk.id,
    strokes: chunk.strokes.map((stroke): SharedInkStroke => {
      const pin = stroke.pin;
      if (pin.type !== "text" || !positions) return stroke;
      const old = before.get(stroke.id);
      const kept = old?.type === "text" && "at" in old && old.at ? old.at : undefined;
      if (kept) {
        const now = positions.resolve(kept);
        if (now && now.blockId === pin.blockId && now.offset === pin.offset) return { ...stroke, pin: { ...pin, at: kept } };
      }
      const at = positions.at(pin.blockId, pin.offset);
      return at ? { ...stroke, pin: { ...pin, at } } : stroke;
    }),
  }));
  return { document: body, units };
}

/**
 * 共有の本文とまとまりを教材に戻す。置かれたまとまり (本文に層があるもの) だけを、層の順に結ぶ。
 * - 層の無いまとまりは「まだ置かれていない」(送る順で、まとまりは層より先に届く)。表示も、空にもしない。
 * - 層があってもまとまりが空なら、消したまとまり (層を外す本文より先に届いた)。結ばず、層は整えで外れる。
 * - `set` (サーバーの確定した組。層の順) を渡すと、組に並ぶまとまりが同じ線の数・同じ hash ですべて揃ったときだけ
 *   戻し、揃わなければ `INK_CHUNK_MISSING` で止める (端末は直前に揃った組を使い続け、足りないまとまりを取り直す)。
 *   組が無ければ、層のあるまとまりがまだ届いていないときに同じく止める。到着の順は問わない。
 */
export function joinInkFromSharing(
  body: SigmaDocument,
  units: readonly SharedInkChunk[],
  set?: InkSet,
  positions?: Pick<InkTextPositions, "resolve">,
): SigmaDocument {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const placed = placedChunkIds(body);
  if (!set) for (const id of placed) if (!byId.has(id)) throw new Error("INK_CHUNK_MISSING");
  const order = set ? set.chunks.map((entry) => entry.id) : placed.filter((id) => byId.get(id)!.strokes.length > 0);
  const chunks: InkChunk[] = [];
  for (const [index, id] of order.entries()) {
    const unit = byId.get(id);
    if (!unit) throw new Error("INK_CHUNK_MISSING");
    const chunk: InkChunk = { id: unit.id, strokes: unit.strokes.map((stroke) => ({ ...stroke, pin: plainPin(stroke.pin, positions) })) };
    const entry = set?.chunks[index];
    if (entry && (entry.strokes !== chunk.strokes.length || entry.hash !== inkChunkHash(chunk))) throw new Error("INK_CHUNK_MISSING");
    chunks.push(chunk);
  }
  const { ink: _ink, ...rest } = body;
  void _ink;
  return chunks.length ? { ...rest, ink: { chunks } } : rest;
}

/** 本文に層のあるまとまりの ID (層の順)。 */
export function placedChunkIds(body: Pick<SigmaDocument, "pageLayout">): string[] {
  return (body.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).flatMap((shape) =>
    shape.type === "inkLayer" ? [(shape.props as { chunkId: string }).chunkId] : []);
}

/**
 * 1 つの書き込みを、共有に送るものに分ける (docs/sigmadoc-21-server-changes.md)。
 * - `chunks`: 線の変わったまとまり (線のあるもの)。
 * - `body`: 本文。共有の本文にある層は外さない (層を外すとサーバーはそのまとまりを終わりにする)。線の無くなった
 *   まとまりの層も残す。読むときは見えず、次に線を入れるまとまりとして使い直す (`sharedInkChoice`)。同じ線を同時に
 *   部分消去した人の結果がまとまりに入っても、層が残っているので見える (「消しゴム」)。
 * - `emptied`: この書き込みで線が無くなったまとまり。空にして送る。
 * 文字の相対位置は、本文を当てた後で `splitInkForSharing(next, positions, previous)` で付ける。
 * `read` は書く前に読んだ教材 (置かれた、線のあるまとまりだけを持つ)、`shared` は共有の本文 (層をすべて持つ)。
 */
export function planInkWrites(
  read: SigmaDocument, next: SigmaDocument, shared: Pick<SigmaDocument, "pageLayout"> = read,
): { chunks: string[]; body: SigmaDocument; emptied: string[] } {
  const { document: body } = splitInkForSharing(next);
  const before = new Map((read.ink?.chunks ?? []).map((chunk) => [chunk.id, canonicalJson(chunk)]));
  const after = next.ink?.chunks ?? [];
  const chunks = after.filter((chunk) => chunk.strokes.length > 0 && canonicalJson(chunk) !== before.get(chunk.id)).map((chunk) => chunk.id);
  const kept = new Set(after.filter((chunk) => chunk.strokes.length > 0).map((chunk) => chunk.id));
  const emptied = [...before.keys()].filter((id) => !kept.has(id));
  return { chunks, body: keepLayers(body, shared, [...new Set([...placedChunkIds(shared), ...placedChunkIds(read)])]), emptied };
}

/** 共有でのまとまりの選び方: 状態の大きいまとまりと、使い直せる (層のある、線の無い) まとまり。 */
export function sharedInkChoice(shared: Pick<SigmaDocument, "pageLayout">, units: ReadonlyMap<string, { strokes: readonly unknown[] }>, sizes: InkChunkSizes): InkChunkChoice {
  const empty = placedChunkIds(shared).filter((id) => units.get(id)?.strokes.length === 0);
  return { ...sizes.choice(empty), renewMoved: true };
}

/** `read` にあった `ids` の層を、`body` の同じ並びの位置に戻す。 */
function keepLayers(body: SigmaDocument, read: Pick<SigmaDocument, "pageLayout">, ids: readonly string[]): SigmaDocument {
  const overlay = body.pageLayout?.overlay;
  const shapes = overlay?.overlaySnapshot?.shapes ?? [];
  const wanted = new Set(ids.filter((id) => !placedChunkIds(body).includes(id)));
  if (!wanted.size) return body;
  const result = [...shapes];
  const old = read.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  old.forEach((shape, index) => {
    if (shape.type !== "inkLayer" || !wanted.has((shape.props as { chunkId: string }).chunkId)) return;
    const before = old.slice(0, index).reverse().find((each) => result.some((kept) => kept.id === each.id));
    result.splice(before ? result.findIndex((kept) => kept.id === before.id) + 1 : 0, 0, shape);
  });
  return {
    ...body,
    pageLayout: { ...body.pageLayout!, overlay: { ...overlay, overlaySnapshot: { version: 1, assets: {}, ...overlay?.overlaySnapshot, shapes: result } } },
  };
}

function plainPin(pin: SharedInkPin, positions?: Pick<InkTextPositions, "resolve">): InkPin {
  if (pin.type !== "text" || !("at" in pin)) return pin;
  const { at, ...plain } = pin;
  const now = at && positions?.resolve(at);
  return now ? { ...plain, blockId: now.blockId, offset: now.offset } : plain;
}

/** 共有の本文 (`SharedDocument`) の段落の文字の相対位置。 */
export function sharedTextPositions(shared: SharedDocument): InkTextPositions {
  return {
    at(blockId, offset) {
      const fragment = shared.getRichFragment(blockId, "children");
      if (!fragment) return;
      let text: Y.XmlText;
      try { text = richText(fragment); } catch { return; }
      // 数えない文字 (数式・改行) を飛ばして、offset 番目の文字の Yjs の位置を探す。
      let seen = 0, index = 0, last = -1;
      for (const part of text.toDelta() as { insert: unknown }[]) {
        if (typeof part.insert !== "string") { index++; continue; }
        for (const char of part.insert) {
          if (char !== "\n") {
            if (seen === offset) return encode(text, index, 0);
            seen++;
            last = index;
          }
          index += char.length;
        }
      }
      // 段落の終わり: 最後の文字の後ろに付ける。文字が無ければ段落の始まり。
      return seen === offset ? encode(text, last < 0 ? 0 : last + 1, -1) : undefined;
    },
    resolve(at) {
      let position: Y.AbsolutePosition | null;
      try { position = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromBase64(at, 4096)), shared.doc); }
      catch { return; }
      const text = position?.type;
      if (!position || !(text instanceof Y.XmlText)) return;
      const fragment = text.parent;
      const entity = fragment?.parent;
      const blockId = entity?._item?.parentSub;
      if (!(fragment instanceof Y.XmlFragment) || fragment._item?.parentSub !== "children" || typeof blockId !== "string") return;
      let index = 0, offset = 0;
      for (const part of text.toDelta() as { insert: unknown }[]) {
        if (index >= position.index) break;
        if (typeof part.insert !== "string") { index++; continue; }
        const piece = part.insert.slice(0, position.index - index);
        offset += piece.replaceAll("\n", "").length;
        index += piece.length;
      }
      return { blockId, offset };
    },
  };
}
function encode(text: Y.XmlText, index: number, assoc: number): string {
  return toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index, assoc)));
}

/** 共有のまとまりの文書の中身として読めるか (配列の線を持つ、ID のあるもの)。 */
export function isSharedInkChunk(value: Value): value is SharedInkChunk & Value {
  return isObject(value) && typeof value.id === "string" && Array.isArray(value.strokes);
}
