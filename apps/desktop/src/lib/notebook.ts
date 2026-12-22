import { createId } from "./id";
import type { InkStroke, OverlayShape, PageSectionBlock, SigmaBlock, SigmaBodyBlock, SigmaDocument } from "@/features/document";
import { followIdReferences, settleAnchorHolders } from "@/features/document/model/id-references";
import {
  derivedSectionId, isPageSection, keepPlacedBlocks, sectionsOf, settleSections, type PlacedIn, type SectionRun,
} from "@/features/document/model/page-section";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import {
  addInkStrokes, allInkStrokes, figureSection, inkOwners, inkSectionOf, inkShapes, mapInkStrokes, settleInk, withBodyShapes, withInkShapes,
} from "@/lib/notebook-ink";
import { isInk, scaleInk, strokeBounds, type InkLine } from "@/features/drawing/ink";
import { followText } from "@/lib/text-positions";

/**
 * 区間 (docs/sigma-doc-schema.md「区間」「区間の操作」)。区間は本文の並びの中の開始 (`pageSection`) で、
 * 所属は並びだけで決まる。ここの操作は組版を使わない (「分ける」「つなぐ」の紙の数は画面が渡す)。
 */

export interface NotebookSection {
  id: string;
  background?: PageSectionBlock["background"];
  /** 区間の最初の本文ブロック。空の紙なら無い。 */
  firstBlockId?: string;
}

function isWhiteboard(document: SigmaDocument): boolean {
  return document.pageLayout?.preset === "whiteboard";
}

/** 区間の一覧。区間を持たない教材は空 (画面は全体を 1 枚の続きの紙として扱う)。 */
export function notebookSections(document: SigmaDocument): NotebookSection[] {
  return sectionsOf(document.content).map(({ section, blocks }) => ({
    id: section.id,
    ...(section.background && { background: section.background }),
    ...(blocks[0] && { firstBlockId: blocks[0].id }),
  }));
}

function sectionStart(id: string, background?: PageSectionBlock["background"]): PageSectionBlock {
  return { type: "pageSection", id, ...(background && { background }) };
}

function withContent(document: SigmaDocument, content: SigmaBlock[]): SigmaDocument {
  const next = { ...document, content };
  return { ...next, version: requiredSigmaDocVersion(next) };
}

function joinRuns(runs: readonly SectionRun[]): SigmaBlock[] {
  return runs.flatMap((run) => [run.section, ...run.blocks]);
}

/**
 * 2.0 からの変換 (docs/sigma-doc-schema.md「2.0 からの変換」)。区間を持つ教材とホワイトボードはそのまま。
 * 1 段組は最上位の手動改ページごとに区間を分け、2 段組以上は 1 つの区間。改ページは外さない。ID は決まった作り方。
 */
export function convertToSections(document: SigmaDocument): SigmaDocument {
  if (isWhiteboard(document) || document.content.some(isPageSection)) return document;
  const columns = document.pageLayout?.flow?.columnCount ?? 1;
  const content: SigmaBlock[] = [sectionStart(derivedSectionId("first", document.docId))];
  document.content.forEach((block, index) => {
    if (columns <= 1 && index > 0 && !isPageSection(block) && block.pagination?.break) content.push(sectionStart(derivedSectionId("break", document.docId, block.id)));
    content.push(block);
  });
  return { ...withContent(document, content), version: "2.1" };
}

/** 区間を持たなければ変換してから区間を返す。 */
function ensureSections(document: SigmaDocument): SigmaDocument {
  return document.content.some(isPageSection) ? document : convertToSections(document);
}

/** 紙を足す。`after` の区間の最後 (次の開始の前) に開始を入れる。段落は足さない。用紙は前の区間を引き継ぐ。 */
export function appendSheet(document: SigmaDocument, after?: string): SigmaDocument {
  if (isWhiteboard(document)) return document;
  const base = ensureSections(document);
  const runs = sectionsOf(base.content);
  const index = after ? runs.findIndex((run) => run.section.id === after) : runs.length - 1;
  if (index < 0) return document;
  const fresh: SectionRun = { section: sectionStart(createId("page_section"), runs[index].section.background), blocks: [] };
  return withContent(base, joinRuns([...runs.slice(0, index + 1), fresh, ...runs.slice(index + 1)]));
}

/**
 * 置き場所が無くなって教材に戻せなかった線 (共有で、ページごと消えた後に届いた自分の線) を、最後に足した新しい紙に入れる。
 * 線はその紙に固定し、元の置き場所からのずれ (`dx`・`dy`) を保つ。比で持つ置き場所 (図形・数式) は紙の左上に寄せる。
 */
export function placeStrokesOnNewSheet(document: SigmaDocument, strokes: readonly InkStroke[], options: Parameters<typeof addInkStrokes>[2] = {}): SigmaDocument {
  if (!strokes.length || isWhiteboard(document)) return document;
  const next = appendSheet(document);
  const runs = sectionsOf(next.content);
  const sectionId = runs[runs.length - 1].section.id;
  const placed = strokes.map((stroke): InkStroke => {
    const pin = stroke.pin;
    const offset = "dx" in pin ? { dx: pin.dx, dy: pin.dy } : { dx: 0, dy: 0 };
    return { ...stroke, pin: { type: "sheet", sectionId, leaf: 0, ...offset } };
  });
  return addInkStrokes(next, placed, options);
}

/**
 * 分ける。最上位のブロック `blockId` の前に開始を入れる。既に区間の先頭なら何もしない。
 * `splitLeaf` (画面が組版から数えた、そのブロックのある紙の番号) があれば、それより後の紙に固定した線を新しい区間へ移す。
 */
export function splitSheet(document: SigmaDocument, blockId: string, splitLeaf?: number): SigmaDocument {
  if (isWhiteboard(document)) return document;
  const base = ensureSections(document);
  const at = base.content.findIndex((block) => block.id === blockId);
  if (at <= 0 || isPageSection(base.content[at]) || isPageSection(base.content[at - 1])) return document;
  const owner = [...base.content.slice(0, at)].reverse().find(isPageSection)!;
  const fresh = sectionStart(createId("page_section"), owner.background);
  const next = withContent(base, [...base.content.slice(0, at), fresh, ...base.content.slice(at)]);
  if (splitLeaf === undefined) return next;
  return mapInkStrokes(next, (stroke) => {
    const pin = stroke.pin;
    if (pin.type !== "sheet" || pin.sectionId !== owner.id || pin.leaf <= splitLeaf) return stroke;
    return { ...stroke, pin: { ...pin, sectionId: fresh.id, leaf: pin.leaf - splitLeaf } };
  });
}

/** つなぐ。開始を 1 つ消し、中身と紙に固定した線を前の区間へ移す (`previousLeafCount` は前の区間の紙の数)。 */
export function mergeSheet(document: SigmaDocument, sectionId: string, previousLeafCount: number): SigmaDocument {
  const runs = sectionsOf(document.content);
  const index = runs.findIndex((run) => run.section.id === sectionId);
  if (index < 1) return document;
  const previous = runs[index - 1].section.id;
  const next = withContent(document, document.content.filter((block) => block !== runs[index].section));
  return mapInkStrokes(next, (stroke) => {
    const pin = stroke.pin;
    if (pin.type !== "sheet" || pin.sectionId !== sectionId) return stroke;
    return { ...stroke, pin: { ...pin, sectionId: previous, leaf: pin.leaf + Math.max(0, previousLeafCount) } };
  });
}

/** 並べ替え。開始と中身を 1 つのまとまりとして動かす。 */
export function moveSheet(document: SigmaDocument, sectionId: string, delta: -1 | 1): SigmaDocument {
  const runs = sectionsOf(document.content);
  const from = runs.findIndex((run) => run.section.id === sectionId);
  if (from < 0 || !runs[from + delta]) return document;
  const moved = runs.slice();
  const [run] = moved.splice(from, 1);
  moved.splice(from + delta, 0, run);
  return withContent(document, joinRuns(moved));
}

function collectIds(node: unknown, into: Set<string>) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((child) => collectIds(child, into));
    return;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.id === "string") into.add(record.id);
  for (const [key, value] of Object.entries(record)) if (key !== "reference" && key !== "extensions") collectIds(value, into);
}

/** 図形のうち、`blockIds` のブロックや消える図形に (連鎖して) 固定されたもの。 */
function shapesOwnedBy(shapes: readonly OverlayShape[], owners: Set<string>): Set<string> {
  const owned = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const shape of shapes) {
      if (owned.has(shape.id) || shape.type === "inkLayer") continue;
      const holder = shape.anchor?.type === "block" ? shape.anchor.blockId : shape.anchor?.type === "shape" ? shape.anchor.shapeId : shape.parentId;
      if (holder && (owners.has(holder) || owned.has(holder))) {
        owned.add(shape.id);
        grew = true;
      }
    }
  }
  return owned;
}

/** 消す。開始・中身・そこに固定した図形・所属する線を消す。最後の 1 つを消すと新しい ID の空の区間を残す。 */
export function removeSheet(document: SigmaDocument, sectionId: string): SigmaDocument {
  const runs = sectionsOf(document.content);
  const index = runs.findIndex((run) => run.section.id === sectionId);
  if (index < 0) return document;
  const removed = runs[index];
  const owners = inkOwners(document);
  const goneStrokes = new Set(allInkStrokes(document).filter((stroke) => inkSectionOf(stroke, document, owners) === sectionId).map((s) => s.id));
  const blockIds = new Set<string>();
  collectIds(removed.blocks, blockIds);
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const goneShapes = shapesOwnedBy(shapes, blockIds);
  const rest = runs.filter((_, i) => i !== index);
  if (rest.length === 0) rest.push({ section: sectionStart(createId("page_section"), removed.section.background), blocks: [] });
  let next = withContent(document, joinRuns(rest));
  if (goneShapes.size) next = withBodyShapes(next, shapes.filter((shape) => !goneShapes.has(shape.id)));
  return mapInkStrokes(next, (stroke) => (goneStrokes.has(stroke.id) ? null : stroke));
}

/** 複製。開始・中身・そこに固定した図形・所属する線を新しい ID で写し、写した中の参照だけ張り直す。 */
export function duplicateSheet(document: SigmaDocument, sectionId: string): SigmaDocument {
  const runs = sectionsOf(document.content);
  const index = runs.findIndex((run) => run.section.id === sectionId);
  if (index < 0) return document;
  const ids = new Map<string, string>();
  const mint = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(mint);
      return;
    }
    const record = node as Record<string, unknown>;
    if (typeof record.id === "string") {
      const type = record.type;
      const prefix = type === "paragraph" ? "p" : type === "pageSection" ? "page_section" : typeof type === "string" ? type : "node";
      const fresh = createId(prefix);
      ids.set(record.id, fresh);
      record.id = fresh;
    }
    for (const [key, value] of Object.entries(record)) if (key !== "reference" && key !== "extensions") mint(value);
  };
  const copy = structuredClone(runs[index]);
  mint(copy.section);
  mint(copy.blocks);
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const originalBlockIds = new Set<string>();
  collectIds(runs[index].blocks, originalBlockIds);
  const owned = shapesOwnedBy(shapes, originalBlockIds);
  const copiedShapes = shapes.filter((shape) => owned.has(shape.id)).map((shape) => {
    const next = structuredClone(shape);
    mint(next);
    return next;
  });
  const owners = inkOwners(document);
  const strokes = allInkStrokes(document).filter((stroke) => inkSectionOf(stroke, document, owners) === sectionId);
  const remap = (id: string) => ids.get(id) ?? id;
  const chunkOf = new Map(document.ink?.chunks.flatMap((chunk) => chunk.strokes.map((stroke) => [stroke.id, chunk.id] as const)) ?? []);
  const copiedRun = followIdReferences(copy, remap) as SectionRun;
  let next = withContent(document, joinRuns([...runs.slice(0, index + 1), copiedRun, ...runs.slice(index + 1)]));
  if (copiedShapes.length) next = withBodyShapes(next, [...shapes, ...copiedShapes.map((shape) => followIdReferences(shape, remap))]);
  // 写した線は、元の線と同じまとまりの最後に足す (重なりの順を保つ)。
  for (const stroke of strokes) {
    const copied: InkStroke = {
      ...stroke,
      id: createId(stroke.brush === "highlighter" ? "highlight" : stroke.brush === "tape" ? "tape" : "stroke"),
      pin: remapPin(stroke.pin, remap),
    };
    next = addInkStrokes(next, [copied], { chunkId: chunkOf.get(stroke.id) });
  }
  return next;
}

function remapPin(pin: InkStroke["pin"], remap: (id: string) => string): InkStroke["pin"] {
  switch (pin.type) {
    case "text": return { ...pin, blockId: remap(pin.blockId) };
    case "formula": return { ...pin, mathInlineId: remap(pin.mathInlineId) };
    case "figure": return { ...pin, shapeId: remap(pin.shapeId) };
    case "sheet": return { ...pin, sectionId: remap(pin.sectionId) };
    case "free": return pin;
  }
}

/** 区間の整った形を直す (先頭の開始・最後の紙)。直さなければ同じ文書。 */
export function settleNotebookSections(document: SigmaDocument): SigmaDocument {
  const { content, repairs } = settleSections(document.content, {
    docId: document.docId, version: document.version, whiteboard: isWhiteboard(document),
  });
  return repairs.length ? { ...document, content } : document;
}

/**
 * 合流の後の整え (共有の合流・CLI の三者合流)。区間の整った形と、手書きのまとまりと層を直す。何度通しても同じ。
 * `placedIn` (共有の文書の書き足しの時点の区間の記録) を渡すと、区間と一緒に動くはずだったブロックを戻す。
 */
export function settleMergedNotebook(document: SigmaDocument, placedIn?: ReadonlyMap<string, PlacedIn>): SigmaDocument {
  const content = placedIn ? keepPlacedBlocks(document.content, placedIn) : document.content;
  return settleInk(settleNotebookSections(content === document.content ? document : { ...document, content: [...content] }));
}

/**
 * 編集の後の整え。区間の整った形と手書きを直し、本文の編集に線の文字の置き場所を付いていかせ、
 * 消えた相手への参照を張り直す (id-references)。
 */
export function settleNotebookEdit(next: SigmaDocument, before: SigmaDocument): SigmaDocument {
  if (next === before) return next;
  let settled = settleMergedNotebook(next);
  if (before.content === settled.content && before.pageLayout?.overlay === settled.pageLayout?.overlay && before.ink === settled.ink) return settled;
  settled = moveTextPins(settled, before);
  if (!settled.comments?.length && settled.version !== "2.1") return settled;
  return settleAnchorHolders(settled, before);
}

/** 本文の編集・分割・結合に、文字に固定した線を付いていかせる (`followText`)。 */
export function moveTextPins(
  next: SigmaDocument, before: SigmaDocument,
  /** 文字が無くなった線の、紙の左端からの位置 (画面が組版から渡す)。無ければ近くの文字に付いていく。 */
  edgeX?: (stroke: InkStroke) => number | undefined,
): SigmaDocument {
  if (before.content === next.content || !allInkStrokes(next).some((s) => s.pin.type === "text")) return next;
  const existing = new Map(allInkStrokes(before).map((s) => [s.id, s.pin]));
  let follow: ReturnType<typeof followText> | undefined;
  return mapInkStrokes(next, (stroke) => {
    const pin = stroke.pin, original = existing.get(stroke.id);
    // 変更そのものが書いた置き場所 (取り消し・手で動かした線) は、もう新しい本文を指している。
    if (pin.type !== "text" || original?.type !== "text" || original.offset !== pin.offset || original.blockId !== pin.blockId) return stroke;
    const place = (follow ??= followText(before.content as SigmaBodyBlock[], next.content as SigmaBodyBlock[]))(pin);
    if (!place) return stroke;
    // 段落ごと消えた: 組版の無い所では付け替えず、参照の切れた置き場所を残す (画面は edgeX を渡して付け替える)。
    if (place.removed && place.blockId !== pin.blockId && !edgeX) return stroke;
    if (place.offset === pin.offset && place.blockId === pin.blockId && !place.removed) return stroke;
    // 文字が無くなった線は、行の上下にだけ付いていく (edge)。dx は紙の左端からの位置。
    const edge = place.removed && !pin.edge ? edgeX?.(stroke) : undefined;
    return { ...stroke, pin: { ...pin, blockId: place.blockId, offset: place.offset, ...(edge !== undefined ? { edge: true as const, dx: edge } : {}) } };
  });
}

/** 図形の所属 (区間)。画面の一覧が使う。 */
export { figureSection };

/** 区間 `sectionId` の紙の模様を変える。 */
export function setSheetBackground(document: SigmaDocument, sectionId: string, background: PageSectionBlock["background"]): SigmaDocument {
  let changed = false;
  const content = document.content.map((block) => {
    if (!isPageSection(block) || block.id !== sectionId || block.background === background) return block;
    changed = true;
    const next: PageSectionBlock = { type: "pageSection", id: block.id };
    if (background) next.background = background;
    return next;
  });
  return changed ? withContent(document, content) : document;
}

/**
 * 選んだ手書きを、`after` の後に足す段落に固定した図形として本文に差し込む。線は手書きではなく普通の線になり、
 * 本文の幅 `width` に収まるように縮める。
 */
export function insertInk(document: SigmaDocument, ids: ReadonlySet<string>, after: string, width: number): SigmaDocument {
  const at = document.content.findIndex((block) => block.id === after);
  const shapes = inkShapes(document);
  const items = shapes.filter(isInk).filter((shape) => ids.has(shape.id));
  if (at < 0 || !items.length) return document;
  const { left, top, width: w, height: h } = strokeBounds(items);
  const factor = Math.min(1, (width - 8) / Math.max(1, w), 380 / Math.max(h, 1));
  if (factor <= 0) return document;
  const content = document.content.slice();
  const blockId = createId("p");
  content.splice(at + 1, 0, { id: blockId, type: "paragraph", children: [], spaceAfterPx: Math.ceil(h * factor + 10) } as SigmaBlock);
  const next = shapes.map((shape): OverlayShape => {
    if (!isInk(shape) || !ids.has(shape.id)) return shape;
    const scaled = scaleInk(shape, factor, { x: left, y: top });
    const props = { ...scaled.props } as Partial<InkLine["props"]>;
    delete props.ink;
    const { stackLayer, parentId, locked, hidden, opacity } = scaled;
    return {
      id: scaled.id, type: "line", x: scaled.x, y: scaled.y,
      ...(stackLayer !== undefined && { stackLayer }), ...(parentId !== undefined && { parentId }),
      ...(locked !== undefined && { locked }), ...(hidden !== undefined && { hidden }), ...(opacity !== undefined && { opacity }),
      anchor: { type: "block", blockId, dx: scaled.x - left + 4, dy: scaled.y - top + 5, reserveSpace: false },
      props,
    } as OverlayShape;
  });
  return withInkShapes(withContent(document, content), next);
}
