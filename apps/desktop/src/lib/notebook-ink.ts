import type {
  InkBrush, InkChunk, InkPin, InkStroke, OverlayShape, PageOverlay, SigmaDocument, SigmaInk,
} from "@/features/document";
import { getDefaultPageLayout } from "@/features/document/application/page-layout";
import {
  INK_CHUNK_MAX_BYTES, INK_CHUNK_MAX_STROKES, inkChunkBytes, inkLayerIdFor, repairInkLayers,
} from "@/features/document/model/notebook-validation";
import { isPageSection } from "@/features/document/model/page-section";
import { decodeInkData, encodeInkData, inkDataPoints, type InkPoint } from "@/features/drawing/ink-data";
import { clipInk, lerpAngle, type InkLine } from "@/features/drawing/ink";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { createId } from "@/lib/id";

export type { InkPoint } from "@/features/drawing/ink-data";

/** 筆の透明度。線ごとには持たない (docs/sigma-doc-schema.md「手書き」)。 */
export function inkOpacity(brush: InkBrush): number {
  return brush === "highlighter" ? 0.37 : brush === "pencil" ? 0.76 : 1;
}

/** 1 本の線を作る。置き場所が無ければ文書の座標のまま (`free`)。 */
export function createInkStroke(
  points: readonly InkPoint[], brush: InkBrush, color: string, width: number, pin: InkPin = { type: "free" },
): InkStroke {
  if (!points.length || !points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    || !Number.isFinite(width) || width <= 0 || width > 256) throw new RangeError("Invalid ink geometry");
  return {
    id: createId(brush === "highlighter" ? "highlight" : brush === "tape" ? "tape" : "stroke"),
    brush, color, width, pin, data: encodeInkData(points),
  };
}

export function inkStrokePoints(stroke: Pick<InkStroke, "data">): InkPoint[] {
  return inkDataPoints(stroke.data);
}

/** 置き場所の相手の枠 (`formula`・`figure` の rx・ry を px に直すのに使う)。 */
export interface InkFrame { w: number; h: number }

/** 線の最初の点を (dx, dy) 動かしたときの置き場所。 */
export function shiftInkPin(pin: InkPin, dx: number, dy: number, frame?: InkFrame): InkPin {
  if (dx === 0 && dy === 0) return pin;
  switch (pin.type) {
    case "text":
    case "sheet":
      return { ...pin, dx: pin.dx + dx, dy: pin.dy + dy };
    case "formula":
    case "figure": {
      if (!frame || !(frame.w > 0) || !(frame.h > 0)) throw new RangeError("INK_FRAME_REQUIRED");
      return { ...pin, rx: pin.rx + dx / frame.w, ry: pin.ry + dy / frame.h };
    }
    case "free":
      return pin;
  }
}

function lerp(a: number | undefined, b: number | undefined, t: number): number | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return a + (b - a) * t;
}

function lerpTurn(a: number | undefined, b: number | undefined, t: number): number | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return lerpAngle(a, b, t);
}

function pointAt(a: InkPoint, b: InkPoint, t: number): InkPoint {
  const point: InkPoint = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  const pressure = lerp(a.pressure, b.pressure, t), altitude = lerp(a.altitude, b.altitude, t);
  const azimuth = lerpTurn(a.azimuth, b.azimuth, t), time = lerp(a.time, b.time, t), roll = lerpTurn(a.roll, b.roll, t);
  if (pressure !== undefined) point.pressure = pressure;
  if (altitude !== undefined) point.altitude = altitude;
  if (azimuth !== undefined) point.azimuth = azimuth;
  if (roll !== undefined) point.roll = roll;
  if (time !== undefined) point.time = time;
  return point;
}

/**
 * 消しゴム (docs/sigma-doc-schema.md「消しゴム (部分消去)」)。`point` は筆跡のデータと同じ座標。
 * 中心線のうち「半径 + 線幅 / 2」以内を線分の上で切り、残った部分ごとに新しい ID の線にする。元の線は消える。
 * 当たらなければ元の線をそのまま返す。`formula`・`figure` に固定した線は、相手の枠 `frame` が要る。
 */
export function eraseInk(stroke: InkStroke, point: { x: number; y: number }, radius: number, frame?: InkFrame): InkStroke[] {
  const points = inkStrokePoints(stroke);
  const r = radius + stroke.width / 2;
  const inside = (p: InkPoint) => Math.hypot(p.x - point.x, p.y - point.y) < r;
  if (points.length === 1) return inside(points[0]) ? [] : [stroke];
  const runs: InkPoint[][] = [];
  let run: InkPoint[] = [];
  let hit = false;
  const end = () => {
    if (run.length > 0) runs.push(run);
    run = [];
  };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    let cuts = [0, 1];
    if (length2 > 0) {
      const t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2;
      const half2 = (r * r - (a.x + t * dx - point.x) ** 2 - (a.y + t * dy - point.y) ** 2) / length2;
      if (half2 > 0) cuts = [0, t - Math.sqrt(half2), t + Math.sqrt(half2), 1].filter((v) => v >= 0 && v <= 1).sort((x, y) => x - y);
    }
    for (let j = 1; j < cuts.length; j++) {
      const left = cuts[j - 1], right = cuts[j];
      if (left === right) continue;
      const middle = pointAt(a, b, (left + right) / 2);
      if (inside(middle)) {
        hit = true;
        end();
        continue;
      }
      if (run.length === 0) run.push(pointAt(a, b, left));
      run.push(pointAt(a, b, right));
    }
  }
  end();
  if (!hit) return [stroke];
  const origin = points[0];
  return runs.map((piece) => {
    const start = piece[0];
    const first = piece.find((p) => p.time !== undefined)?.time;
    const rebased = first === undefined ? piece : piece.map((p) => (p.time === undefined ? p : { ...p, time: p.time - first }));
    return {
      ...stroke,
      id: createId(stroke.brush === "highlighter" ? "highlight" : stroke.brush === "tape" ? "tape" : "stroke"),
      pin: shiftInkPin(stroke.pin, start.x - origin.x, start.y - origin.y, frame),
      data: encodeInkData(rebased),
    };
  });
}

/** 線を (dx, dy) 動かす。`free` は筆跡のデータの点を動かし、ほかは置き場所をずらす。 */
export function moveInkStroke(stroke: InkStroke, dx: number, dy: number, frame?: InkFrame): InkStroke {
  if (dx === 0 && dy === 0) return stroke;
  if (stroke.pin.type === "free") {
    return { ...stroke, data: encodeInkData(inkStrokePoints(stroke).map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }))) };
  }
  return { ...stroke, pin: shiftInkPin(stroke.pin, dx, dy, frame) };
}

function bodyShapes(document: SigmaDocument): OverlayShape[] {
  return document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
}

/** 本文の図形の並びを置き換える。 */
export function withBodyShapes(document: SigmaDocument, shapes: OverlayShape[]): SigmaDocument {
  const layout = document.pageLayout ?? getDefaultPageLayout();
  const overlay = layout.overlay;
  return {
    ...document,
    pageLayout: { ...layout, overlay: { ...overlay, overlaySnapshot: { version: 1, assets: {}, ...overlay?.overlaySnapshot, shapes } } },
  };
}

export function allInkStrokes(document: Pick<SigmaDocument, "ink">): InkStroke[] {
  return document.ink?.chunks.flatMap((chunk) => chunk.strokes) ?? [];
}

/** 線を 1 本ずつ書き換える (null で消す)。まとまりと層はそのまま。 */
export function mapInkStrokes(document: SigmaDocument, change: (stroke: InkStroke, chunk: InkChunk) => InkStroke | InkStroke[] | null): SigmaDocument {
  if (!document.ink) return document;
  let changed = false;
  const chunks = document.ink.chunks.map((chunk) => {
    const strokes = chunk.strokes.flatMap((stroke) => {
      const next = change(stroke, chunk);
      if (next !== stroke) changed = true;
      return next === null ? [] : Array.isArray(next) ? next : [next];
    });
    return strokes.length === chunk.strokes.length && strokes.every((s, i) => s === chunk.strokes[i]) ? chunk : { ...chunk, strokes };
  });
  return changed ? { ...document, ink: { ...document.ink, chunks } } : document;
}

/**
 * 共有のまとまりの選び方 (docs/sigmadoc-21-server-changes.md「まとまりの切り替え」)。共有の状態は消した線も残して
 * 大きくなるので、線の数と JSON の大きさだけでなく状態の大きさでもまとまりを切り替える。
 * - `full`: 共有の状態が大きくなったまとまり。新しい線 (消しゴムで分けた残りも) を入れず、直上の新しいまとまりに入れる。
 *   消すだけなら今までどおり書く。
 * - `reuse`: 本文に層が残っている (終わっていない) 線の無いまとまりで、状態のまだ小さいもの。新しいまとまりを作る
 *   代わりに使う (書いて消すを繰り返しても、まとまりの数が増え続けない)。
 * - `renewMoved`: 別のまとまりへ移る線 (状態の大きいまとまりの上へ入れた線より上の線など) に新しい ID を付ける。
 */
export interface InkChunkChoice {
  full?: ReadonlySet<string>;
  reuse?: readonly string[];
  /** 別のまとまりへ移る線に新しい ID を付ける (共有: 線の ID は作られたまとまりから動かない)。 */
  renewMoved?: boolean;
}

/** 新しいまとまりの ID。使い直せるまとまりがあればそれ、無ければ新しい ID。 */
function chunkIds(choice: InkChunkChoice | undefined, used: () => ReadonlySet<string>): () => string {
  const reusable = [...(choice?.reuse ?? [])];
  return () => {
    while (reusable.length) {
      const id = reusable.shift()!;
      if (!used().has(id) && !choice?.full?.has(id)) return id;
    }
    return createId("ink_chunk");
  };
}

/**
 * 線を足す。`chunkId` のまとまりの最後、無ければ一番上の層のまとまりの最後に足し、満ちていれば直上に新しい層を作る。
 * `choice` は共有でのまとまりの選び方 (`InkChunkChoice`)。返り値の文書は 2.1 以上。
 */
export function addInkStrokes(document: SigmaDocument, strokes: readonly InkStroke[], options: { chunkId?: string; layer?: Partial<OverlayShape>; choice?: InkChunkChoice } = {}): SigmaDocument {
  if (strokes.length === 0) return document;
  let next = repairInkLayers({ ...document, version: document.version === "2.0" ? "2.1" : document.version, ink: document.ink ?? { chunks: [] } });
  const shapes = bodyShapes(next);
  const layers = shapes.filter((shape) => shape.type === "inkLayer");
  const targetId = options.chunkId ?? (options.layer ? undefined : (layers.at(-1)?.props as { chunkId?: string } | undefined)?.chunkId);
  let chunks = next.ink!.chunks.slice();
  let index = targetId ? chunks.findIndex((chunk) => chunk.id === targetId) : -1;
  const shapeList = shapes.slice();
  const nextId = chunkIds(options.choice, () => new Set(chunks.map((chunk) => chunk.id)));
  // 最初の線は、開くときに入れる。開いてから `chunks[index]` へ入れると、縮めたコードでは 1 文にまとめられ、開く前の
  // 配列に書き込まれて線が消えた (MISS.md R42)。
  const openChunk = (strokes: InkStroke[], after?: string) => {
    const chunk: InkChunk = { id: nextId(), strokes };
    const layer = {
      ...(after ? copyLayerAttributes(shapeList.find((s) => s.type === "inkLayer" && s.props.chunkId === after)) : {}),
      ...options.layer,
      id: inkLayerIdFor(chunk.id), type: "inkLayer" as const, x: 0, y: 0, props: { chunkId: chunk.id },
    } as OverlayShape;
    const at = after ? shapeList.findIndex((s) => s.type === "inkLayer" && s.props.chunkId === after) + 1 : shapeList.length;
    shapeList.splice(at, 0, layer);
    chunks = [...chunks, chunk];
    return chunks.length - 1;
  };
  if (index < 0) index = openChunk([]);
  for (const stroke of strokes) {
    const current = chunks[index];
    const grown = { ...current, strokes: [...current.strokes, stroke] };
    if (options.choice?.full?.has(current.id)
      || (current.strokes.length > 0 && (grown.strokes.length > INK_CHUNK_MAX_STROKES || inkChunkBytes(grown) > INK_CHUNK_MAX_BYTES))) {
      index = openChunk([stroke], current.id);
    } else {
      chunks[index] = grown;
    }
  }
  next = { ...next, ink: { chunks } };
  return withBodyShapes(next, shapeList);
}

function copyLayerAttributes(shape: OverlayShape | undefined): Partial<OverlayShape> {
  if (!shape) return {};
  const { stackLayer, parentId, locked, hidden, opacity } = shape;
  return {
    ...(stackLayer !== undefined && { stackLayer }), ...(parentId !== undefined && { parentId }),
    ...(locked !== undefined && { locked }), ...(hidden !== undefined && { hidden }), ...(opacity !== undefined && { opacity }),
  };
}

/**
 * 手書きを整える: 線の無くなったまとまりを層ごと消し、まとまりと層を 1 対 1 にし、上限を超えたまとまりを
 * 直上の新しい層へ分ける。何も直さなければ同じ文書を返す。読み込み・保存・合流の後に通す。
 * 線を全部消したまとまりは、どの経路でも層と一緒に消える (編集面の `withInkShapes` と同じ)。共有では、共有の本文の
 * 層は残し、利用者がページや層を消したときだけ外す (`planInkWrites`・`prepareInkCommit`、docs/sigmadoc-21-server-changes.md)。
 */
export function settleInk(document: SigmaDocument): SigmaDocument {
  const chunks = document.ink?.chunks;
  const emptied = chunks?.some((chunk) => chunk.strokes.length === 0)
    ? { ...document, ink: chunks.some((chunk) => chunk.strokes.length > 0) ? { chunks: chunks.filter((chunk) => chunk.strokes.length > 0) } : undefined }
    : document;
  let next = repairInkLayers(emptied);
  if (!next.ink) return next;
  const over = next.ink.chunks.filter((chunk) => chunk.strokes.length > INK_CHUNK_MAX_STROKES
    || (chunk.strokes.length > 1 && inkChunkBytes(chunk) > INK_CHUNK_MAX_BYTES));
  for (const chunk of over) {
    const keep: InkStroke[] = [];
    const rest: InkStroke[] = [];
    for (const stroke of chunk.strokes) {
      const trial = { ...chunk, strokes: [...keep, stroke] };
      if (rest.length === 0 && (keep.length === 0 || (trial.strokes.length <= INK_CHUNK_MAX_STROKES && inkChunkBytes(trial) <= INK_CHUNK_MAX_BYTES))) keep.push(stroke);
      else rest.push(stroke);
    }
    next = { ...next, ink: { chunks: next.ink!.chunks.map((c) => (c.id === chunk.id ? { ...c, strokes: keep } : c)) } };
    next = addInkStrokes(next, rest, { layer: copyLayerAttributes(bodyShapes(next).find((s) => s.type === "inkLayer" && s.props.chunkId === chunk.id)) });
  }
  return next;
}

/** 本文の入れ子のノード (段落・数式) から区間への索引。線の所属を何本も調べるときに 1 回だけ作る。 */
export interface InkOwners {
  sectionOfNode: Map<string, string>;
}

export function inkOwners(document: Pick<SigmaDocument, "content">): InkOwners {
  const sectionOfNode = new Map<string, string>();
  let section: string | undefined;
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const record = node as Record<string, unknown>;
    if (typeof record.id === "string" && section) sectionOfNode.set(record.id, section);
    for (const [key, value] of Object.entries(record)) {
      if (key !== "reference" && key !== "extensions" && value && typeof value === "object") visit(value);
    }
  };
  for (const block of document.content) {
    if (isPageSection(block)) {
      section = block.id;
      continue;
    }
    visit(block);
  }
  return { sectionOfNode };
}

/** 線の所属 (区間の ID)。置き場所だけから導く (docs/sigma-doc-schema.md「所属」)。区間なしは undefined。 */
export function inkSectionOf(stroke: InkStroke, document: SigmaDocument, owners: InkOwners = inkOwners(document)): string | undefined {
  const pin = stroke.pin;
  switch (pin.type) {
    case "sheet":
      return document.content.some((block) => isPageSection(block) && block.id === pin.sectionId) ? pin.sectionId : undefined;
    case "text":
      return owners.sectionOfNode.get(pin.blockId);
    case "formula":
      return owners.sectionOfNode.get(pin.mathInlineId);
    case "figure":
      return figureSection(document, pin.shapeId, owners, new Set());
    case "free":
      return undefined;
  }
}

/** 図形の所属。本文に固定した図形はその段落の区間、図形に固定した図形はその先、ページ固定は区間なし。 */
export function figureSection(document: SigmaDocument, shapeId: string, owners: InkOwners = inkOwners(document), seen = new Set<string>()): string | undefined {
  if (seen.has(shapeId)) return undefined;
  seen.add(shapeId);
  const shape = bodyShapes(document).find((s) => s.id === shapeId);
  const anchor = shape?.anchor;
  if (anchor?.type === "block") return owners.sectionOfNode.get(anchor.blockId);
  if (anchor?.type === "shape") return figureSection(document, anchor.shapeId, owners, seen);
  if (shape?.parentId) return figureSection(document, shape.parentId, owners, seen);
  return undefined;
}

/** 線を消すもの・図形の選択を (dx, dy) 動かす。グループの中の線は 1 回だけ動く (図形に固定した線は書き換えない)。 */
export function moveOverlaySelection(document: SigmaDocument, shapeIds: readonly string[], dx: number, dy: number, frames: (pin: InkPin) => InkFrame | undefined = () => undefined): SigmaDocument {
  const shapes = bodyShapes(document);
  const moving = new Set(shapeIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const shape of shapes) {
      if (!moving.has(shape.id) && shape.parentId && moving.has(shape.parentId)) {
        moving.add(shape.id);
        grew = true;
      }
    }
  }
  const nextShapes = shapes.map((shape) => {
    if (!moving.has(shape.id) || shape.type === "inkLayer" || shape.type === "group") return shape.type === "group" && moving.has(shape.id) ? { ...shape, x: shape.x + dx, y: shape.y + dy } : shape;
    if (shape.anchor?.type === "shape" && moving.has(shape.anchor.shapeId)) return { ...shape, x: shape.x + dx, y: shape.y + dy };
    return translateShape(shape, dx, dy);
  });
  const movingChunks = new Set(shapes.flatMap((shape) => (shape.type === "inkLayer" && moving.has(shape.id) ? [shape.props.chunkId] : [])));
  const frameOf = (pin: InkPin): InkFrame | undefined => {
    if (pin.type !== "figure") return frames(pin);
    const target = shapes.find((s) => s.id === pin.shapeId);
    const props = target?.props as { w?: number; h?: number } | undefined;
    return props?.w && props?.h ? { w: props.w, h: props.h } : frames(pin);
  };
  const moved = mapInkStrokes(withBodyShapes(document, nextShapes), (stroke, chunk) => {
    if (!movingChunks.has(chunk.id)) return stroke;
    if (stroke.pin.type === "figure" && moving.has(stroke.pin.shapeId)) return stroke;
    return moveInkStroke(stroke, dx, dy, frameOf(stroke.pin));
  });
  return moved;
}

function translateShape(shape: OverlayShape, dx: number, dy: number): OverlayShape {
  const moved = { ...shape, x: shape.x + dx, y: shape.y + dy } as OverlayShape;
  const anchor = shape.anchor;
  if (anchor?.type === "shape") return { ...moved, anchor: { ...anchor, dx: anchor.dx + dx, dy: anchor.dy + dy } } as OverlayShape;
  if (anchor?.type === "block") {
    return {
      ...moved,
      anchor: {
        ...anchor,
        ...(typeof anchor.dx === "number" ? { dx: anchor.dx + dx } : {}),
        dy: anchor.dy + dy,
        ...(anchor.line ? { line: { ...anchor.line, dy: anchor.line.dy + dy } } : {}),
      },
    } as OverlayShape;
  }
  return moved;
}

/** 生徒に配るときのテープ。「隠す」は描いたまま、「省く」は線を除く。開閉は保存しない。 */
export function forTapeExport(document: SigmaDocument, mode: "cover" | "omit"): SigmaDocument {
  if (mode === "cover") return document;
  return mapInkStrokes(document, (stroke) => (stroke.brush === "tape" ? null : stroke));
}

/*
 * 編集面の線 (InkLine) との行き来。保存される形は `ink` のまとまりと `inkLayer` 図形で、編集面はそれを
 * `freehand` の線に広げて描き、書くときに畳み直す。広げた線は層の重なり・グループ・ロック・非表示・不透明度を持ち、
 * `props.ink.chunkId`・`layerId` で元の層を覚える。
 */

interface ExpandedStroke { line: InkLine; points: InkPoint[] }
const expanded = new WeakMap<InkStroke, ExpandedStroke>();

function expandStroke(stroke: InkStroke): ExpandedStroke {
  const cached = expanded.get(stroke);
  if (cached) return cached;
  const decoded = decodeInkData(stroke.data);
  const points = decoded.ok ? decoded.points : [{ x: 0, y: 0 }];
  const first = points[0];
  const samples = decoded.ok && decoded.samples
    ? points.flatMap((p) => [p.pressure ?? 0.5, p.altitude ?? Math.PI / 2, p.azimuth ?? 0, p.time ?? 0])
    : undefined;
  const roll = decoded.ok && decoded.roll ? points.map((p) => p.roll ?? 0) : undefined;
  const line: InkLine = {
    type: "line", id: stroke.id, x: first.x, y: first.y,
    props: {
      kind: "freehand", closed: false, color: stroke.color, dash: "solid", size: "xl",
      strokeScale: stroke.width / 5, strokeOpacity: inkOpacity(stroke.brush),
      points: points.map((p) => ({ x: p.x - first.x, y: p.y - first.y })),
      ink: { brush: stroke.brush, width: stroke.width, ...(stroke.pin.type !== "free" && { pin: stroke.pin }), ...(samples && { samples }), ...(roll && { roll }) },
    },
  } as InkLine;
  const result = { line, points };
  expanded.set(stroke, result);
  return result;
}

/** 層の属性を線へ写す。 */
function onLayer(line: InkLine, layer: OverlayShape, chunkId: string): InkLine {
  return {
    ...line, ...copyLayerAttributes(layer),
    props: { ...line.props, ink: { ...line.props.ink, chunkId, layerId: layer.id } },
  } as InkLine;
}

/** 本文の図形の並び。`inkLayer` はその線を並べた `freehand` の線に広がる。 */
export function inkShapes(document: Pick<SigmaDocument, "pageLayout" | "ink">): OverlayShape[] {
  return expandInkShapes(document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], document.ink);
}

/** 本文の図形の層 (編集面に渡すもの)。手書きの層を線に広げる。層が無ければ同じものを返す。 */
export function expandInkOverlay(overlay: PageOverlay, ink: SigmaInk | undefined): PageOverlay {
  const snapshot = overlay.overlaySnapshot;
  if (!snapshot?.shapes.some((shape) => shape.type === "inkLayer")) return overlay;
  return { ...overlay, overlaySnapshot: { ...snapshot, shapes: expandInkShapes(snapshot.shapes, ink) } };
}

/** 編集面から戻った文書の手書きの線を、`ink` と層に畳む。手書きが無ければ同じ文書を返す。 */
export function foldInkOverlay(document: SigmaDocument, frames?: (pin: InkPin) => InkFrame | undefined): SigmaDocument {
  const shapes = bodyShapes(document);
  if (!document.ink && !shapes.some(isInkLine)) return document;
  // 編集面は線を広げた並びを返す。そこに無い線は消されたもの。層が残っていれば、その層のまだ並びに無い線を広げる。
  const present = new Set(shapes.filter(isInkLine).map((shape) => shape.id));
  return withInkShapes(document, expandInkShapes(shapes, document.ink, present), frames);
}

function expandInkShapes(shapes: OverlayShape[], ink: SigmaInk | undefined, present?: ReadonlySet<string>): OverlayShape[] {
  if (!shapes.some((shape) => shape.type === "inkLayer")) return shapes;
  const chunks = new Map(ink?.chunks.map((chunk) => [chunk.id, chunk]));
  return shapes.flatMap((shape) => {
    if (shape.type !== "inkLayer") return [shape];
    const chunk = chunks.get(shape.props.chunkId);
    if (!chunk) return [];
    return chunk.strokes.filter((stroke) => !present?.has(stroke.id)).map((stroke) => onLayer(expandStroke(stroke).line, shape, chunk.id));
  });
}

/** 新しい線。置き場所が無ければ文書の座標のまま (`free`)。 */
export function createInkLine(points: readonly InkPoint[], brush: InkBrush, color: string, width: number, pin?: InkPin): InkLine {
  const stroke = createInkStroke(points, brush, color, width, pin ?? { type: "free" });
  return expandStroke(stroke).line;
}

function isInkLine(shape: OverlayShape): shape is InkLine {
  return shape.type === "line" && shape.props.kind === "freehand" && !!shape.props.ink;
}

/** Whether two lines may share a layer. A layer that names no stack layer is drawn in the foreground, as one that names it. */
function sameLayer(a: Partial<OverlayShape>, b: Partial<OverlayShape>): boolean {
  return (a.stackLayer ?? "foreground") === (b.stackLayer ?? "foreground") && a.parentId === b.parentId && a.locked === b.locked && a.hidden === b.hidden && a.opacity === b.opacity;
}

function samePin(a: InkPin, b: InkPin): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 編集面の線を保存される線に戻す。点が変わらなければ筆跡のデータはそのまま使う。 */
function foldLine(line: InkLine, old: InkStroke | undefined, frames: (pin: InkPin) => InkFrame | undefined): InkStroke {
  const { ink } = line.props;
  let pin: InkPin = ink.pin ?? { type: "free" };
  const before = old && expanded.get(old);
  let data: string | undefined;
  if (old && before && before.line.props.points === line.props.points
    && (ink.samples === undefined || ink.samples === before.line.props.ink.samples)
    && (ink.roll === undefined || ink.roll === before.line.props.ink.roll)) {
    // 置き場所のある線の x,y は置き場所から決まる表示の値なので、点が同じならデータは変わらない。
    if (pin.type !== "free" || (line.x === before.line.x && line.y === before.line.y)) data = old.data;
  }
  if (data === undefined) {
    const origin = line.props.points[0] ?? { x: 0, y: 0 };
    const points: InkPoint[] = line.props.points.map((p, i) => {
      const point: InkPoint = { x: line.x + p.x, y: line.y + p.y };
      const samples = ink.samples;
      if (samples && samples.length >= (i + 1) * 4) {
        point.pressure = samples[i * 4];
        point.altitude = samples[i * 4 + 1];
        point.azimuth = samples[i * 4 + 2];
        point.time = samples[i * 4 + 3];
      }
      if (ink.roll && i < ink.roll.length) point.roll = ink.roll[i];
      return point;
    });
    data = encodeInkData(points.length ? points : [{ x: line.x, y: line.y }]);
    // 置き場所は最初の点を決める。最初の点が線の原点からずれていれば (消しゴムの切れ端)、その分ずらす。
    if (origin.x !== 0 || origin.y !== 0) {
      try {
        pin = shiftInkPin(pin, origin.x, origin.y, frames(pin));
      } catch {
        // 相手の枠が分からない固定は、文書の座標のままにする (位置を失わない)。
        pin = { type: "free" };
      }
    }
  }
  const color = (line.props as { color?: string }).color ?? old?.color ?? "#000000";
  const stroke: InkStroke = { id: line.id, brush: ink.brush, color, width: ink.width, pin, data };
  if (old && old.brush === stroke.brush && old.color === stroke.color && old.width === stroke.width && old.data === stroke.data && samePin(old.pin, stroke.pin)) return old;
  return stroke;
}

/**
 * 編集面の図形の並び (`inkShapes` の形) を文書に戻す。続いて並ぶ同じ層の線は同じまとまりに、層の属性
 * (重なり・グループ・ロック・非表示・不透明度) の違う線や新しい線は、その位置に新しい層とまとまりを作る。
 * 線の無くなったまとまりは層ごと消える。`frames` は formula・figure に固定した線を切ったときの相手の枠。
 */
export function withInkShapes(
  document: SigmaDocument, shapes: readonly OverlayShape[], frames?: (pin: InkPin) => InkFrame | undefined, choice?: InkChunkChoice,
): SigmaDocument {
  const hadInk = !!document.ink || bodyShapes(document).some((shape) => shape.type === "inkLayer");
  if (!hadInk && !shapes.some(isInkLine)) return withBodyShapes(document, shapes.slice());
  const oldStrokes = new Map(allInkStrokes(document).map((stroke) => [stroke.id, stroke]));
  const oldLayers = new Map(bodyShapes(document).flatMap((shape) => (shape.type === "inkLayer" ? [[shape.props.chunkId, shape] as const] : [])));
  const figureFrame = (pin: InkPin): InkFrame | undefined => {
    const fromCaller = frames?.(pin);
    if (fromCaller || pin.type !== "figure") return fromCaller;
    const target = shapes.find((shape) => shape.id === pin.shapeId);
    const props = target?.props as { w?: number; h?: number } | undefined;
    return props?.w && props.h ? { w: props.w, h: props.h } : undefined;
  };
  const chunks = new Map<string, InkChunk>();
  const order: string[] = [];
  const out: OverlayShape[] = [];
  let run: { chunkId: string; attributes: Partial<OverlayShape> } | undefined;
  const nextId = chunkIds(choice, () => new Set([...chunks.keys(), ...oldLayers.keys()]));
  const open = (chunkId: string, attributes: Partial<OverlayShape>) => {
    const id = oldLayers.get(chunkId)?.id ?? inkLayerIdFor(chunkId);
    out.push({ id, type: "inkLayer", x: 0, y: 0, ...attributes, props: { chunkId } } as OverlayShape);
    chunks.set(chunkId, { id: chunkId, strokes: [] });
    order.push(chunkId);
    run = { chunkId, attributes };
  };
  for (const shape of shapes) {
    if (!isInkLine(shape)) {
      out.push(shape);
      run = undefined;
      continue;
    }
    const attributes = copyLayerAttributes(shape);
    const known = shape.props.ink.chunkId;
    // 消しゴムで分けた残り (新しい ID) は、状態の大きいまとまりの線とは見なさない。
    const own = known && oldLayers.has(known) && (oldStrokes.has(shape.id) || !choice?.full?.has(known)) ? known : undefined;
    const fits = !!run && sameLayer(run.attributes, attributes);
    // 状態の大きくなったまとまりには新しい線を入れない。直上の新しいまとまりに入れ、その後に続く線も一緒に移る (重なりの順は同じ)。
    const full = !own && !!run && !!choice?.full?.has(run.chunkId);
    if (fits && !full && (!own || own === run!.chunkId)) {
      // 今の層の続き、または新しい線。
    } else if (own && !chunks.has(own)) {
      open(own, attributes);
    } else if (!fits || full) {
      open(nextId(), attributes);
    }
    const stroke = foldLine(shape, oldStrokes.get(shape.id), figureFrame);
    // 共有では線の ID は作られたまとまりから動かさない。別のまとまりへ移る線は新しい ID で足す (元は消える)。
    const moved = choice?.renewMoved && known !== undefined && oldLayers.has(known) && known !== run!.chunkId;
    chunks.get(run!.chunkId)!.strokes.push(moved ? { ...stroke, id: createId(stroke.id.startsWith("highlight") ? "highlight" : stroke.id.startsWith("tape") ? "tape" : "stroke") } : stroke);
  }
  const kept = order.map((id) => chunks.get(id)!).filter((chunk) => chunk.strokes.length > 0);
  const keptIds = new Set(kept.map((chunk) => chunk.id));
  const body = out.filter((shape) => shape.type !== "inkLayer" || keptIds.has(shape.props.chunkId));
  const previous = new Map(document.ink?.chunks.map((chunk) => [chunk.id, chunk]));
  const finalChunks = kept.map((chunk) => {
    const old = previous.get(chunk.id);
    return old && old.strokes.length === chunk.strokes.length && old.strokes.every((stroke, i) => stroke === chunk.strokes[i]) ? old : chunk;
  });
  const next = withBodyShapes({ ...document, ink: { chunks: finalChunks } }, body);
  const settled = settleInk(finalChunks.length ? next : { ...next, ink: undefined });
  return { ...settled, version: requiredSigmaDocVersion(settled) };
}

/**
 * 共有で `chunkId` への書き込みが `INK_CHUNK_LIMIT` で断られたとき: その書き込みで足した線を捨てずに、直上の新しい
 * まとまりへ移す (後に続く線も一緒に移り、重なりの順は変わらない)。`before` は書く前の教材。送り直すのはこの結果。
 */
export function rehomeRefusedStrokes(before: SigmaDocument, next: SigmaDocument, chunkId: string, choice: InkChunkChoice = {}): SigmaDocument {
  const old = new Set(before.ink?.chunks.find((chunk) => chunk.id === chunkId)?.strokes.map((stroke) => stroke.id) ?? []);
  const shapes = inkShapes(next).map((shape) => {
    if (!isInkLine(shape) || shape.props.ink.chunkId !== chunkId || old.has(shape.id)) return shape;
    const { chunkId: _chunk, layerId: _layer, ...ink } = shape.props.ink;
    void _chunk; void _layer;
    return { ...shape, props: { ...shape.props, ink } } as OverlayShape;
  });
  return withInkShapes(next, shapes, undefined, { ...choice, full: new Set([...(choice.full ?? []), chunkId]) });
}

/** 線を消しゴムで切る (編集面の線)。`whole` なら当たった線ごと消す。 */
export function eraseInkLine(line: InkLine, point: { x: number; y: number }, radius: number, whole: boolean): InkLine[] {
  return clipInk(line, point, radius, whole, () => createId(line.props.ink.brush === "highlighter" ? "highlight" : line.props.ink.brush === "tape" ? "tape" : "stroke"));
}
