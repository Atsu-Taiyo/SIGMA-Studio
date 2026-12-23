import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { InkStroke, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { sectionsOf } from "@/features/document/model/page-section";
import { decodeInkData, type InkPoint } from "@/features/drawing/ink-data";
import { createBlankDocument } from "@/lib/blank-document";
import {
  addInkStrokes, allInkStrokes, createInkStroke, eraseInk, eraseInkLine, inkShapes, mapInkStrokes, rehomeRefusedStrokes, withBodyShapes, withInkShapes,
} from "@/lib/notebook-ink";
import type { InkLine } from "@/features/drawing/ink";
import { moveSheet, removeSheet, settleMergedNotebook as settleInk, settleNotebookEdit, splitSheet } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import {
  INK_CHUNK_SWITCH_BYTES, InkChunkSizes, inkSetOf, joinInkFromSharing, placedChunkIds, planInkWrites, sharedInkChoice, sharedTextPositions, splitInkForSharing, withOverlayContainer, type SharedInkChunk } from "./ink-units";
import { MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES } from "./protocol";
import { SharedNotebookHistory } from "./notebook-history";
import { SharedDocument } from "./shared-document";
import { afterUpgrade, confirmUpgraded, openUpgraded, prepareUpgrade, type UpgradeRequest } from "./upgrade";
import { assertJsonValue, type ObjectValue } from "./value";

/**
 * 共有教材の 2.1 (docs/sigma-doc-schema.md「同時編集での決まり」「消しゴム」「共有」)。二つの端末の合流、
 * 両方の入力、保存と読み直しまで固定する。手書きは本文と別の同期の単位 (まとまりごと) で合流する。
 */
const p = (id: string, text = id): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const S = (id: string) => ({ type: "pageSection", id });
const note = (content: unknown[], extra: Partial<SigmaDocument> = {}): SigmaDocument =>
  parseSigmaDocument({ ...createBlankDocument("共有"), docId: "doc_shared", version: "2.1", content, ...extra });
const reload = (document: SigmaDocument) => parseSigmaDocument(JSON.parse(JSON.stringify(document)));
const hashed = (input: string) => `page_section_${createHash("sha256").update(input).digest("hex").slice(0, 16)}`;

/** 本文と手書きのまとまりを、それぞれ別の共有の文書にする (端末とサーバーと同じ分け方)。 */
interface Device { body: SharedDocument; units: Map<string, SharedDocument> }
/** 端末が共有に渡すのは JSON にした値 (読み込みの結果の undefined の欄は落ちる)。 */
const json = <T>(value: T): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
function unitRoom(unit: SharedInkChunk): SharedDocument {
  const shared = new SharedDocument();
  shared.initialize(json(unit), { sharedDocumentId: `shared:${unit.id}`, epoch: 1 });
  return shared;
}
function share(document: SigmaDocument): Device {
  const { document: body } = splitInkForSharing(document);
  const room = new SharedDocument();
  room.initialize(json(body), { sharedDocumentId: "shared", epoch: 1 });
  // 文字に固定した線の相対位置は、共有の本文ができてから付ける。
  const { units } = splitInkForSharing(document, sharedTextPositions(room));
  return { body: room, units: new Map(units.map((unit) => [unit.id, unitRoom(unit)])) };
}
const copy = (device: Device): Device => ({
  body: new SharedDocument(device.body.snapshot()),
  units: new Map([...device.units].map(([id, unit]) => [id, new SharedDocument(unit.snapshot())])),
});
const unitsOf = (device: Device) => [...device.units.values()].map((unit) => unit.project() as unknown as SharedInkChunk);
/** 端末の読み方: 本文とまとまりを合わせ、合流の後の整え (区間・書き足しの記録・手書き) を通してから教材にする。 */
const read = (device: Device): SigmaDocument => parseSigmaDocument(settleInk(
  joinInkFromSharing(device.body.project() as never, unitsOf(device), undefined, sharedTextPositions(device.body)),
  device.body.placedIn(),
));
/**
 * 端末の書き込みと同じ: 読み、編集し、整え、本文と各まとまりの差分だけを書く。新しいまとまりは空の共有の文書を作り、
 * その取り消しを用意してから線を書く。`history` があれば、書いた文書をまとめて 1 歩にする。
 */
function write(device: Device, edit: (document: SigmaDocument) => SigmaDocument, history?: SharedNotebookHistory): SigmaDocument {
  const current = read(device);
  const next = settleNotebookEdit(edit(current), current);
  const run = () => {
    const plan = planInkWrites(current, next, device.body.project() as never);
    // 手元では本文を先に当て、その本文で文字の相対位置を作る (サーバーへは、新しいまとまりを本文より先に送る)。
    device.body.change(device.body.project(), json(plan.body));
    const { units } = splitInkForSharing(next, sharedTextPositions(device.body), unitsOf(device));
    for (const unit of units.filter((each) => plan.chunks.includes(each.id))) {
      let shared = device.units.get(unit.id);
      if (!shared) {
        device.units.set(unit.id, shared = unitRoom({ id: unit.id, strokes: [] }));
        history?.track(shared);
      }
      shared.change(shared.project(), json(unit));
    }
    for (const id of plan.emptied) {
      const shared = device.units.get(id)!;
      shared.change(shared.project(), json({ id, strokes: [] }));
    }
    return [device.body, ...device.units.values()];
  };
  if (history) history.step(run);
  else run();
  return next;
}
/** 二つの端末の本文とまとまりを同期する (片方にしかないまとまりは、もう片方が取り寄せる)。 */
function sync(left: Device, right: Device) {
  exchange(left.body, right.body);
  for (const [from, to] of [[left, right], [right, left]] as const)
    for (const [id, unit] of from.units) if (!to.units.has(id)) to.units.set(id, new SharedDocument(unit.snapshot()));
  for (const [id, unit] of left.units) exchange(unit, right.units.get(id)!);
}
function exchange(left: SharedDocument, right: SharedDocument) {
  const [lv, rv] = [left.vector(), right.vector()];
  const toLeft = right.difference(lv), toRight = left.difference(rv);
  left.applyUpdate(toLeft);
  right.applyUpdate(toRight);
}
/** 二つの端末が同じ状態から同時に書き、互いの更新を受け取る。両方の入力を確かめ、合流した結果は両端末で同じ。 */
function concurrently(
  start: SigmaDocument,
  a: (d: SigmaDocument) => SigmaDocument,
  b: (d: SigmaDocument) => SigmaDocument,
  inputs?: (left: SigmaDocument, right: SigmaDocument) => void,
): SigmaDocument {
  const origin = share(start);
  const left = copy(origin), right = copy(origin);
  const [wroteLeft, wroteRight] = [write(left, a), write(right, b)];
  inputs?.(reload(wroteLeft), reload(wroteRight));
  sync(left, right);
  const [l, r] = [settleInk(read(left)), settleInk(read(right))];
  expect(r).toEqual(l);
  return reload(l);
}
const contents = (document: SigmaDocument) => sectionsOf(document.content).map(({ blocks }) => blocks.map((b) => b.id).join(","));
const strokes = (document: SigmaDocument): InkStroke[] => document.ink?.chunks.flatMap((chunk) => chunk.strokes) ?? [];
const points = (stroke: InkStroke): InkPoint[] => {
  const decoded = decodeInkData(stroke.data);
  if (!decoded.ok) throw new Error(decoded.reason);
  return decoded.points;
};
const typeAtStart = (blockId: string, text: string) => (document: SigmaDocument): SigmaDocument => ({
  ...document,
  content: document.content.map((block) => block.id === blockId && block.type === "paragraph"
    ? { ...block, children: [{ type: "text", text: text + (block.children[0] as { text: string }).text }] } : block),
});
const insertAfter = (afterId: string, block: SigmaBlock) => (document: SigmaDocument): SigmaDocument => {
  const at = document.content.findIndex((b) => b.id === afterId) + 1;
  return { ...document, content: [...document.content.slice(0, at), block, ...document.content.slice(at)] };
};

describe("sections in a shared material: the merge table of the spec", () => {
  it("1. the same split on two devices keeps both starts as a blank paper, never one block starting two sections", () => {
    const merged = concurrently(note([S("s0"), p("a"), p("b"), p("c")]), (d) => splitSheet(d, "c"), (d) => splitSheet(d, "c"),
      (left, right) => { expect(contents(left)).toEqual(["a,b", "c"]); expect(contents(right)).toEqual(["a,b", "c"]); });
    expect(contents(merged)).toEqual(["a,b", "", "c"]);
  });

  it("2. a split and a deletion of the same block keep the new section as a blank paper", () => {
    const merged = concurrently(note([S("s0"), p("a"), p("b"), p("c")]),
      (d) => splitSheet(d, "c"), (d) => ({ ...d, content: d.content.filter((block) => block.id !== "c") }));
    expect(contents(merged)).toEqual(["a,b", ""]);
  });

  it("3. removing a section while the other device writes into it keeps the writing under a repaired first start", () => {
    const merged = concurrently(note([S("A"), p("a"), S("B"), p("b")]), (d) => removeSheet(d, "A"), insertAfter("a", p("x")),
      (left, right) => { expect(contents(left)).toEqual(["b"]); expect(contents(right)).toEqual(["a,x", "b"]); });
    expect(contents(merged)).toEqual(["x", "b"]);
    expect(merged.content[0]).toEqual({ type: "pageSection", id: hashed("lead\0x") });
  });

  it("4. removing the two sections on two devices leaves one blank paper (the last paper never disappears)", () => {
    const merged = concurrently(note([S("A"), p("a"), S("B"), p("b")]), (d) => removeSheet(d, "A"), (d) => removeSheet(d, "B"));
    expect(contents(merged)).toEqual([""]);
    expect(merged.content[0]).toMatchObject({ type: "pageSection" });
  });

  it("5. removing a section while the other device rewrites its paragraph: the removal wins, as for any shared entity", () => {
    const merged = concurrently(note([S("A"), p("a"), S("B"), p("b")]), (d) => removeSheet(d, "A"), typeAtStart("a", "X"));
    expect(contents(merged)).toEqual(["b"]);
  });

  it("6. moving a section while the other device writes into it brings the writing along with the section", () => {
    const merged = concurrently(note([S("A"), p("a"), S("B"), p("b")]), (d) => moveSheet(d, "A", 1), insertAfter("b", p("x")),
      (left, right) => { expect(contents(left)).toEqual(["b", "a"]); expect(contents(right)).toEqual(["a", "b,x"]); });
    expect(contents(merged)).toEqual(["b,x", "a"]);
  });
});

describe("ink in a shared material", () => {
  /** x = 0, 10, …, 240 の 25 点。筆圧と時刻つき。 */
  const line = (pin: InkStroke["pin"]) => createInkStroke(
    Array.from({ length: 25 }, (_, i) => ({ x: i * 10, y: 20, pressure: 0.5, time: i * 8 })), "pen", "#222222", 2, pin);
  const sheet = { type: "sheet", sectionId: "s0", leaf: 0, dx: 0, dy: 0 } as const;
  const inkNote = (...strokes: InkStroke[]) => note([S("s0"), p("a", "ABC")], { ink: { chunks: [{ id: "chunk", strokes }] } });
  const erase = (x: number) => (document: SigmaDocument): SigmaDocument => ({
    ...document,
    ink: { chunks: document.ink!.chunks.map((chunk) => ({
      ...chunk, strokes: chunk.strokes.flatMap((stroke) => eraseInk(stroke, { x, y: 20 }, 4)),
    })) },
  });
  /** 線ごとの [最初の x, 最後の x]。 */
  const spans = (document: SigmaDocument) => strokes(document)
    .map((stroke) => { const xs = points(stroke).map((point) => point.x); return [xs[0], xs[xs.length - 1]]; })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  it("keeps a mark on its character when two devices type before it at once", () => {
    const merged = concurrently(inkNote(line({ type: "text", blockId: "a", offset: 1, dx: 0, dy: -4 })),
      typeAtStart("a", "X"), typeAtStart("a", "Y"));
    const text = (merged.content[1] as { children: { text: string }[] }).children[0].text;
    expect(text[(strokes(merged)[0].pin as { offset: number }).offset]).toBe("B");
  });

  it("cuts a long two-point line on the segment, not at its points", () => {
    const long = createInkStroke([{ x: 0, y: 0, pressure: 0, time: 0 }, { x: 100, y: 0, pressure: 1, time: 100 }], "pen", "#222222", 2, sheet);
    const pieces = eraseInk(long, { x: 50, y: 0 }, 4);
    expect(pieces.map((piece) => points(piece).map((point) => point.x))).toEqual([[0, 45], [55, 100]]);
    expect(pieces.map((piece) => piece.id)).not.toContain(long.id);
    expect(points(pieces[1])[0]).toMatchObject({ pressure: expect.closeTo(0.55, 2), time: 0 });
    expect(pieces[1].pin).toEqual({ ...sheet, dx: expect.closeTo(55, 9) });
  });

  it("erases again from what a previous erase left, without wiping the intact pieces", () => {
    const after = erase(80)(erase(50)(inkNote(line(sheet))));
    expect(spans(after)).toEqual([[0, 45], [55, 75], [85, 240]]);
  });

  it("keeps both results when two devices erase different parts of the same stroke (lose nothing)", () => {
    const merged = concurrently(inkNote(line(sheet)), erase(50), erase(190), (left, right) => {
      expect(spans(left)).toEqual([[0, 45], [55, 240]]);
      expect(spans(right)).toEqual([[0, 185], [195, 240]]);
    });
    expect(spans(merged)).toEqual([[0, 45], [0, 185], [55, 240], [195, 240]]);
    for (const stroke of strokes(merged)) {
      for (const point of points(stroke)) expect(point.pressure).toBeCloseTo(0.5, 2);
      expect(points(stroke)[0].time).toBe(0);
    }
    expect(strokes(reload(merged))).toEqual(strokes(merged));
  });

  it("keeps the partial result when one device erases a stroke whole and the other erases part of it", () => {
    const whole = line(sheet);
    const merged = concurrently(inkNote(whole),
      (d) => ({ ...d, ink: { chunks: d.ink!.chunks.map((chunk) => ({ ...chunk, strokes: [] })) } }), erase(50));
    expect(spans(merged)).toEqual([[0, 45], [55, 240]]);
  });

  it("treats a duplicate as a new stroke: erasing it leaves the original whole", () => {
    const original = line(sheet);
    const duplicate = { ...original, id: "duplicate" };
    const after = inkNote(original, ...eraseInk(duplicate, { x: 50, y: 20 }, 4));
    expect(strokes(after)[0]).toEqual(original);
    expect(spans(after)).toEqual([[0, 45], [0, 240], [55, 240]]);
  });

  it("does not write the first stroke into a shared 2.0 material, and asks for the upgrade", () => {
    const material = parseSigmaDocument({ ...createBlankDocument("共有の2.0"), docId: "doc_shared_20", content: [p("a")] });
    const room = new SharedDocument();
    room.initialize(json(material), { sharedDocumentId: "shared", epoch: 1 });
    const before = room.project();
    const state = room.snapshot();
    const inked = { ...before, ink: { chunks: [{ id: "chunk_body", strokes: [line({ type: "text", blockId: "a", offset: 0, dx: 0, dy: 0 })] }] } };
    expect(() => room.change(before, json(inked))).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(room.snapshot()).toEqual(state);
  });
});

// 25 MB の教材を作り、まとまりごとに hash を取るので、既定の 5 秒より長く待つ。
describe("a 100-page notebook in a shared material", { timeout: 60_000 }, () => {
  const pages = 100;
  let built: SigmaDocument | undefined;
  const build = () => built ??= make();
  const make = () => {
    const content: unknown[] = [];
    const chunks = [];
    for (let page = 0; page < pages; page++) {
      const sectionId = `s${page}`;
      content.push({ type: "pageSection", id: sectionId, background: "lines" }, p(`p${page}`, `${page + 1} 枚目`));
      chunks.push({ id: `chunk_${sectionId}`, strokes: Array.from({ length: 500 }, (_, i) => createInkStroke(
        Array.from({ length: 32 }, (__, k) => ({ x: 40 + k * 0.75, y: 60 + i + Math.sin(k / 5) * 40, pressure: 0.5 + Math.sin(k / 3) / 2, altitude: 1.2, azimuth: 0.7, time: k * 8.333 })),
        "pen", "#222c40", 3, { type: "sheet", sectionId, leaf: 0, dx: 40, dy: 60 + i },
      )) });
    }
    return note(content, { ink: { chunks } });
  };

  it("syncs each ink chunk on its own within the shared limits, and comes back whole in any arrival order", () => {
    const notebook = build();
    const { document, units } = splitInkForSharing(notebook);
    expect(units).toHaveLength(pages);
    // 共有の文書 1 つの値の数の上限 (50 万) に収まる。
    assertJsonValue(json(document));
    // 実際の共有の状態の大きさで測る。
    const body = new SharedDocument();
    body.initialize(json(document), { sharedDocumentId: "shared", epoch: 1 });
    expect(body.snapshot().byteLength).toBeLessThan(MAX_UPDATE_BYTES);
    const unit = new SharedDocument();
    unit.initialize(json(units[0]), { sharedDocumentId: "shared:0", epoch: 1 });
    expect(unit.snapshot().byteLength).toBeLessThan(MAX_DOCUMENT_BYTES / 8);
    const before = unit.vector();
    const grown = { ...units[0], strokes: [...units[0].strokes, { ...units[0].strokes[0], id: "one_more" }] };
    unit.change(unit.project(), json(grown));
    expect(unit.difference(before).byteLength).toBeLessThan(4096);
    for (const each of units) assertJsonValue(json(each));

    const set = inkSetOf(notebook.ink!.chunks);
    expect(joinInkFromSharing(document, units, set)).toEqual(notebook);
    expect(joinInkFromSharing(document, [...units].reverse(), set)).toEqual(notebook);
  });

  it("refuses a set with a missing or stale chunk, so the device keeps its last complete set", () => {
    const notebook = build();
    const { document, units } = splitInkForSharing(notebook);
    const set = inkSetOf(notebook.ink!.chunks);
    expect(() => joinInkFromSharing(document, units.slice(1), set)).toThrow("INK_CHUNK_MISSING");
    // 同じ ID の古い状態 (1 本少ない) は、組の線の数と合わないので使わない。
    const stale = { ...units[3], strokes: units[3].strokes.slice(1) };
    expect(() => joinInkFromSharing(document, [...units.slice(0, 3), stale, ...units.slice(4)], set)).toThrow("INK_CHUNK_MISSING");
    // 線の数が同じ古い状態 (1 本だけ前の色) も、hash で見分ける。
    const recolored = { ...units[5], strokes: [{ ...units[5].strokes[0], color: "#ff0000" }, ...units[5].strokes.slice(1)] };
    expect(() => joinInkFromSharing(document, [...units.slice(0, 5), recolored, ...units.slice(6)], set)).toThrow("INK_CHUNK_MISSING");
    // 組がまだ載せていない新しいまとまりは、組が追いつくまで使わない。
    const extra = { id: "chunk_new", strokes: [units[0].strokes[0]] };
    expect(joinInkFromSharing(document, [...units, extra], set)).toEqual(notebook);
  });
});

describe("undo, reconnection and repair in a shared notebook", () => {
  const sheet = (dx: number) => ({ type: "sheet", sectionId: "s0", leaf: 0, dx, dy: 20 }) as const;
  const stroke = (id: string, dx: number): InkStroke => ({
    ...createInkStroke([{ x: 0, y: 0, pressure: 0.5, time: 0 }, { x: 30, y: 0, pressure: 0.5, time: 8 }], "pen", "#222222", 2, sheet(dx)), id,
  });
  const ids = (document: SigmaDocument) => strokes(document).map((each) => each.id).sort();
  const figure = (id: string, x: number) => ({
    id, type: "geo", x, y: 100, rotation: 0,
    props: { geo: "rectangle", w: 100, h: 50, fill: "none", color: "#000000", labelColor: "#000000", dash: "solid", size: "m" },
  });
  const figures = (document: SigmaDocument) => (document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).filter((shape) => shape.type !== "inkLayer");
  const layerIds = (document: SigmaDocument) => (document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
    .filter((shape) => shape.type === "inkLayer").map((shape) => (shape.props as { chunkId: string }).chunkId);
  const start = () => reload(addInkStrokes(
    withBodyShapes(note([S("s0"), p("a", "ABC")]), [figure("g", 300) as OverlayShape]), [stroke("first", 0)]));
  const add = (id: string, dx: number) => (document: SigmaDocument) => addInkStrokes(document, [stroke(id, dx)]);
  const typeIn = (text: string) => typeAtStart("a", text);

  it("undoes one operation across the body and its chunk, and keeps what the other device drew", () => {
    const origin = share(start());
    const left = copy(origin), right = copy(origin);
    const history = new SharedNotebookHistory();
    for (const document of [left.body, ...left.units.values()]) history.track(document);
    // 一つの操作で本文 (文字) とまとまり (線) の両方を書く。
    write(left, (d) => add("mine", 40)(typeIn("X")(d)), history);
    write(right, add("theirs", 80));
    sync(left, right);
    expect(ids(read(left))).toEqual(["first", "mine", "theirs"]);

    history.undo();
    const undone = read(left);
    expect(ids(undone)).toEqual(["first", "theirs"]);
    expect((undone.content[1] as { children: { text: string }[] }).children[0].text).toBe("ABC");
    sync(left, right);
    expect(read(right)).toEqual(read(left));

    history.redo();
    sync(left, right);
    expect(ids(read(right))).toEqual(["first", "mine", "theirs"]);
    expect(read(right)).toEqual(read(left));
  });

  it("undoes a stroke that opened a new chunk, together with its layer", () => {
    const origin = share(note([S("s0"), p("a")]));
    const left = copy(origin);
    const history = new SharedNotebookHistory();
    history.track(left.body);
    write(left, add("alone", 10), history);
    expect(ids(read(left))).toEqual(["alone"]);
    expect(layerIds(read(left))).toHaveLength(1);
    history.undo();
    expect(read(left).ink).toBeUndefined();
    expect(layerIds(read(left))).toEqual([]);
  });

  it("merges what both devices wrote while one was offline, and undo after reconnecting takes back only its own step", () => {
    const origin = share(start());
    const left = copy(origin), right = copy(origin);
    const history = new SharedNotebookHistory();
    for (const document of [left.body, ...left.units.values()]) history.track(document);
    // 切れている間に二つ書く。
    write(left, add("offline_1", 40), history);
    write(left, typeIn("L"), history);
    write(right, add("online", 80));
    write(right, typeIn("R"));
    sync(left, right);
    const merged = read(left);
    expect(read(right)).toEqual(merged);
    expect(ids(merged)).toEqual(["first", "offline_1", "online"]);
    expect((merged.content[1] as { children: { text: string }[] }).children[0].text).toMatch(/^(LR|RL)ABC$/);

    history.undo();
    sync(left, right);
    expect((read(right).content[1] as { children: { text: string }[] }).children[0].text).toBe("RABC");
    expect(ids(read(right))).toEqual(["first", "offline_1", "online"]);
  });

  it("keeps what the other device drew when one device erases a whole chunk, and keeps the figures the same", () => {
    const deleteChunk = (document: SigmaDocument) => settleInk({ ...document, ink: { chunks: [] } });
    const moveFigure = (document: SigmaDocument): SigmaDocument => {
      const overlay = document.pageLayout!.overlay!;
      const shapes = overlay.overlaySnapshot!.shapes.map((shape) => shape.id === "g" ? { ...shape, x: 340 } : shape);
      return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...overlay, overlaySnapshot: { ...overlay.overlaySnapshot!, shapes } } } };
    };
    const merged = concurrently(start(), deleteChunk, (d) => moveFigure(add("drawn", 80)(d)), (left, right) => {
      expect(strokes(left)).toEqual([]);
      expect(layerIds(left)).toEqual([]);
      expect(ids(right)).toEqual(["drawn", "first"]);
    });
    // 消した線は消え、もう一方が描いた線は残る (まとまりを空にした書き込みは層を残すので、描いた線が見える)。
    expect(ids(merged)).toEqual(["drawn"]);
    expect(layerIds(merged)).toEqual(merged.ink!.chunks.map((chunk) => chunk.id));
    expect(figures(merged)).toEqual([expect.objectContaining({ id: "g", x: 340 })]);
    expect(figures(reload(merged))).toEqual(figures(merged));
  });

  it("keeps the layer of an emptied chunk in the shared body, hides it when read, and draws into that chunk again", () => {
    const device = copy(share(start()));
    const [chunkId] = device.units.keys();
    write(device, (d) => settleInk({ ...d, ink: { chunks: [] } }));
    // 層を外すとサーバーはまとまりを終わりにするので、共有の本文の層は残す。読むときは見えない。
    expect(placedChunkIds(device.body.project() as never)).toEqual([chunkId]);
    expect(layerIds(read(device))).toEqual([]);
    write(device, typeAtStart("a", "X"));
    expect(placedChunkIds(device.body.project() as never)).toEqual([chunkId]);
    const units = new Map([...device.units].map(([id, unit]) => [id, unit.project() as unknown as SharedInkChunk]));
    write(device, (d) => addInkStrokes(d, [stroke("again", 10)], { choice: sharedInkChoice(device.body.project() as never, units, new InkChunkSizes()) }));
    expect(read(device).ink!.chunks.map((chunk) => chunk.id)).toEqual([chunkId]);
    expect(ids(read(device))).toEqual(["again"]);
  });

  it("neither shows nor empties a chunk that another device sent before its layer", () => {
    const origin = share(start());
    const device = copy(origin);
    // ほかの端末がまとまりを送り、層を置く本文はまだ届いていない。
    const unplaced = { id: "ink_chunk_unplaced", strokes: [json(stroke("pending", 120))] } as unknown as SharedInkChunk;
    device.units.set(unplaced.id, unitRoom(unplaced));
    expect(ids(read(device))).toEqual(["first"]);
    write(device, add("mine", 40));
    write(device, (d) => settleInk({ ...d, ink: { chunks: [] } }));
    expect(ids(read(device))).toEqual([]);
    expect((device.units.get(unplaced.id)!.project() as unknown as SharedInkChunk).strokes.map((each) => each.id)).toEqual(["pending"]);
  });

  it("drops the layer of a chunk that was emptied before the body that removes its layer arrived", () => {
    const origin = share(start());
    const device = copy(origin);
    const [chunkId, unit] = [...device.units][0];
    unit.change(unit.project(), json({ id: chunkId, strokes: [] }));
    const shown = read(device);
    expect(strokes(shown)).toEqual([]);
    expect(layerIds(shown)).toEqual([]);
    expect(figures(shown)).toEqual([expect.objectContaining({ id: "g", x: 300 })]);
  });

  it("plans the writes: changed chunks with strokes, the body keeping every shared layer, and the chunks it emptied", () => {
    const device = copy(share(start()));
    const before = read(device);
    const [chunkId] = device.units.keys();
    const growing = planInkWrites(before, add("mine", 40)(before));
    expect(growing).toMatchObject({ chunks: [chunkId], emptied: [] });
    const removed = planInkWrites(before, settleInk({ ...before, ink: { chunks: [] } }));
    expect(removed.chunks).toEqual([]);
    expect(removed.emptied).toEqual([chunkId]);
    expect(placedChunkIds(removed.body)).toEqual([chunkId]);
    expect(figures(removed.body)).toEqual(figures(before));
    // 変わらないまとまりは送らない。
    expect(planInkWrites(before, typeAtStart("a", "X")(before)).chunks).toEqual([]);
  });

  it("derives the repaired starts from the material, so two materials never share one, while two devices of one material do", () => {
    const removeA = (d: SigmaDocument) => removeSheet(d, "A"), removeB = (d: SigmaDocument) => removeSheet(d, "B");
    const one = concurrently(note([S("A"), p("a"), S("B"), p("b")]), removeA, removeB);
    const other = concurrently(note([S("A"), p("a"), S("B"), p("b")], { docId: "doc_other" }), removeA, removeB);
    expect(one.content).toHaveLength(1);
    expect(other.content).toHaveLength(1);
    expect(one.content[0].id).not.toBe(other.content[0].id);
  });
});

describe("switching chunks by the size of the shared state", () => {
  const at = (id: string, dx: number): InkStroke => ({
    ...createInkStroke(Array.from({ length: 24 }, (_, k) => ({ x: k * 2, y: Math.sin(k / 4) * 6, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
      { type: "sheet", sectionId: "s0", leaf: 0, dx, dy: 40 }), id,
  });
  const base = () => addInkStrokes(note([S("s0"), p("a")]), [at("k1", 0), at("k2", 20), at("k3", 40)]);
  /** 重なりの順 (下から) の線の形 (ID を除く)。 */
  const drawn = (document: SigmaDocument) => {
    const chunks = new Map(document.ink!.chunks.map((chunk) => [chunk.id, chunk]));
    return placedChunkIds(document).flatMap((id) => chunks.get(id)?.strokes.map((stroke) => stroke.data) ?? []);
  };
  /** 重なりの順 (下から) の線の ID。 */
  const order = (document: SigmaDocument) => {
    const chunks = new Map(document.ink!.chunks.map((chunk) => [chunk.id, chunk]));
    return placedChunkIds(document).flatMap((id) => chunks.get(id)?.strokes.map((stroke) => stroke.id) ?? []);
  };

  it("puts new strokes and the pieces an eraser leaves into a new chunk right above a full one, keeping the order", () => {
    const document = base();
    const [chunk] = document.ink!.chunks;
    const full = { full: new Set([chunk.id]) };
    const added = addInkStrokes(document, [at("new", 60)], { choice: full });
    expect(added.ink!.chunks.map((each) => each.strokes.map((stroke) => stroke.id))).toEqual([["k1", "k2", "k3"], ["new"]]);
    expect(order(added)).toEqual(["k1", "k2", "k3", "new"]);
    // 編集面から: 真ん中の線を消しゴムで分けた残りは新しいまとまりへ、その上の線も一緒に移って順は同じ。
    const lines = inkShapes(document);
    const middle = lines[1] as InkLine;
    const pieces = eraseInkLine(middle, { x: middle.x + middle.props.points[12].x, y: middle.y + middle.props.points[12].y }, 3, false);
    expect(pieces.length).toBeGreaterThan(1);
    const erased = withInkShapes(document, [lines[0], ...pieces, lines[2]], undefined, { ...full, renewMoved: true });
    const plain = withInkShapes(document, [lines[0], ...pieces, lines[2]]);
    expect(drawn(erased)).toEqual(drawn(plain));
    // 元の ID を保つ残り (k2 の短くなった方) はそのまま、新しい ID の残りから上が新しいまとまりへ移る。
    expect(erased.ink!.chunks.find((each) => each.id === chunk.id)!.strokes.map((stroke) => stroke.id)).toEqual(["k1", "k2"]);
    expect(erased.ink!.chunks).toHaveLength(2);
    // 上へ移った k3 は新しい ID になり、元の ID はどこにも残らない (線の ID は作られたまとまりから動かない)。
    const [, above] = erased.ink!.chunks;
    expect(above.strokes.map((stroke) => stroke.id)).not.toContain("k3");
    expect(allInkStrokes(erased).map((stroke) => stroke.id)).not.toContain("k3");
    // 消すだけなら、状態の大きいまとまりにも書く。
    const removed = withInkShapes(document, [lines[0], lines[2]], undefined, full);
    expect(removed.ink!.chunks.map((each) => each.id)).toEqual([chunk.id]);
    expect(order(removed)).toEqual(["k1", "k3"]);
  });

  it("uses an empty chunk again instead of making a new one", () => {
    const document = base();
    const added = addInkStrokes(document, [at("new", 60)], { choice: { full: new Set([document.ink!.chunks[0].id]), reuse: ["ink_chunk_spare"] } });
    expect(added.ink!.chunks.map((each) => each.id)).toEqual([document.ink!.chunks[0].id, "ink_chunk_spare"]);
  });

  it("moves the strokes of a write refused with INK_CHUNK_LIMIT into a new chunk, without losing any", () => {
    const document = base();
    const [chunk] = document.ink!.chunks;
    const written = addInkStrokes(document, [at("new1", 60), at("new2", 80)]);
    expect(written.ink!.chunks).toHaveLength(1);
    const rehomed = rehomeRefusedStrokes(document, written, chunk.id);
    expect(rehomed.ink!.chunks.map((each) => each.strokes.map((stroke) => stroke.id))).toEqual([["k1", "k2", "k3"], ["new1", "new2"]]);
    expect(order(rehomed)).toEqual(order(written));
    expect(rehomed.ink!.chunks[0]).toEqual(document.ink!.chunks[0]);
  });

  it("can still erase every stroke of a chunk whose state passed the switch size, within the server's limit", () => {
    const room = unitRoom({ id: "big", strokes: [] });
    const strokesIn = Array.from({ length: 900 }, (_, i) => json(at(`s${i}`, i % 100)));
    room.change(room.project(), json({ id: "big", strokes: strokesIn }));
    const filled = room.snapshot().byteLength;
    expect(filled).toBeGreaterThan(INK_CHUNK_SWITCH_BYTES / 4);
    room.change(room.project(), json({ id: "big", strokes: [] }));
    expect(room.snapshot().byteLength - filled).toBeLessThan(64 * 1024);
  });

  /**
   * 同じ場所で書いて消すを `cycles` 回くり返す。サーバー役は、まとまりの状態が `limit` を超える書き込みを INK_CHUNK_LIMIT で断る。
   * 切り替えの大きさ `switchBytes` と `limit` の比は本物 (1 MiB と 4 MiB) と同じにする。
   */
  const writeAndErase = (cycles: number, switchBytes: number) => {
    const limit = switchBytes * 4;
    let document = base();
    const kept = document.ink!.chunks[0].strokes;
    const body = new SharedDocument();
    body.initialize(json(splitInkForSharing(document).document), { sharedDocumentId: "shared", epoch: 1 });
    const units = new Map<string, SharedDocument>();
    const sizes = new InkChunkSizes(switchBytes);
    const reused: string[] = [];
    const room = (id: string) => {
      let shared = units.get(id);
      if (!shared) { units.set(id, shared = unitRoom({ id, strokes: [] })); sizes.watch(id, shared); }
      return shared;
    };
    for (const chunk of document.ink!.chunks) room(chunk.id).change(room(chunk.id).project(), json(chunk));
    const send = (before: SigmaDocument, next: SigmaDocument) => {
      const plan = planInkWrites(before, next, body.project() as never);
      for (const id of plan.chunks) {
        const chunk = next.ink!.chunks.find((each) => each.id === id)!;
        if (sizes.size(id) > limit) throw new Error("INK_CHUNK_LIMIT");
        room(id).change(room(id).project(), json(chunk));
      }
      if (placedChunkIds(plan.body).join() !== placedChunkIds(body.project() as never).join()) body.change(body.project(), json(plan.body));
      for (const id of plan.emptied) room(id).change(room(id).project(), json({ id, strokes: [] }));
    };
    for (let i = 0; i < cycles; i++) {
      const choice = sharedInkChoice(body.project() as never,
        new Map([...units].map(([id, unit]) => [id, unit.project() as unknown as SharedInkChunk])), sizes);
      // 使い回す候補に、切り替えの大きさを超えたまとまりは入らない。
      for (const id of choice.reuse ?? []) expect(choice.full!.has(id)).toBe(false);
      const written = addInkStrokes(document, [at(`w${i}`, 70)], { choice });
      const target = written.ink!.chunks.find((chunk) => chunk.strokes.some((stroke) => stroke.id === `w${i}`))!.id;
      if (units.has(target)) reused.push(target);
      send(document, written);
      const erased = settleInk(mapInkStrokes(written, (stroke) => (stroke.id === `w${i}` ? null : stroke)));
      send(written, erased);
      document = erased;
    }
    sizes.destroy();
    return { document, kept, units, sizes, reused, limit };
  };

  it("keeps writing and loses no stroke when a stroke is written and erased many times at one place", { timeout: 60_000 }, () => {
    const switchBytes = 64 * 1024;
    const { document, kept, units, sizes, reused, limit } = writeAndErase(1_000, switchBytes);
    // 元の線はそのまま。どの状態もサーバー役の上限より小さい。
    expect(allInkStrokes(document)).toEqual(kept);
    for (const shared of units.values()) expect(shared.snapshot().byteLength).toBeLessThan(limit);
    // まとまりは切り替わったが、最後のもの以外はどれも切り替えの大きさまで使い切ってから離れた (小さいまま空のまとまりが増えない)。
    const ids = [...units.keys()];
    expect(ids.length).toBeGreaterThan(2);
    for (const id of ids.slice(0, -1)) expect(sizes.size(id)).toBeGreaterThan(switchBytes);
    // 消した後の空のまとまりは、次の線で使い回している。
    expect(reused.length).toBeGreaterThan(900);
  });

  it("does not use again an empty chunk whose state passed the switch size", () => {
    const sizes = new InkChunkSizes(1024);
    const big = unitRoom({ id: "big", strokes: [] });
    sizes.watch("big", big);
    big.change(big.project(), json({ id: "big", strokes: Array.from({ length: 20 }, (_, i) => json(at(`s${i}`, i))) }));
    big.change(big.project(), json({ id: "big", strokes: [] }));
    const small = unitRoom({ id: "small", strokes: [] });
    sizes.watch("small", small);
    expect(sizes.choice(["big", "small"])).toEqual({ full: new Set(["big"]), reuse: ["small"] });
    const added = addInkStrokes(base(), [at("new", 60)], { choice: { ...sizes.choice(["big"]) } });
    expect(added.ink!.chunks.map((chunk) => chunk.id)).not.toContain("big");
    sizes.destroy();
  });

  /** 本物の大きさでの測定。重いので手で動かす: SIGMA_INK_MEASURE=1 pnpm exec vitest run shared-notebook -t "20,000" */
  it.runIf(process.env.SIGMA_INK_MEASURE)("measures 20,000 writes and erasures at one place with the real switch size", { timeout: 600_000 }, () => {
    const { document, kept, units, sizes, limit } = writeAndErase(20_000, INK_CHUNK_SWITCH_BYTES);
    expect(allInkStrokes(document)).toEqual(kept);
    const ids = [...units.keys()];
    expect(ids.length).toBeGreaterThan(1);
    for (const id of ids.slice(0, -1)) expect(sizes.size(id)).toBeGreaterThan(INK_CHUNK_SWITCH_BYTES);
    for (const shared of units.values()) expect(shared.snapshot().byteLength).toBeLessThan(limit);
  });
});

describe("fixed lines in a shared material", () => {
  const fixed = (id: string, text: string, starts: number[]): SigmaBlock => ({
    ...p(id, text),
    fixedLine: { length: [...text].length, lines: starts.map((start, i) => ({ start, page: 0, baselinePx: 20 + i * 24 })) },
  } as SigmaBlock);
  const paragraph = (document: SigmaDocument, id: string) =>
    document.content.find((block) => block.id === id) as SigmaBlock & { children: { text: string }[]; fixedLine?: { length: number } };
  const retext = (id: string, text: string, keep?: number[]) => (document: SigmaDocument): SigmaDocument => ({
    ...document,
    content: document.content.map((block) => block.id !== id ? block : keep ? fixed(id, text, keep) : p(id, text)),
  });

  it("does not write a fixed line into a shared 2.0 material, and asks for the upgrade", () => {
    const material = parseSigmaDocument({ ...createBlankDocument("共有の2.0"), docId: "doc_fixed_20", content: [p("a", "ABCD")] });
    const room = new SharedDocument();
    room.initialize(json(material), { sharedDocumentId: "shared", epoch: 1 });
    const before = room.project();
    const state = room.snapshot();
    const after = { ...before, content: [json(fixed("a", "ABCD", [0, 2]))] };
    expect(() => room.change(before, after)).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(room.snapshot()).toEqual(state);
  });

  /** 合流した教材のどの固定行も、その段落の中身の長さと合う (合わない固定は残らない)。 */
  const expectFixedLinesMatch = (document: SigmaDocument) => {
    for (const block of document.content) {
      const fixedLine = (block as { fixedLine?: { length: number } }).fixedLine;
      if (fixedLine) expect(fixedLine.length).toBe([...(block as { children: { text: string }[] }).children.map((c) => c.text).join("")].length);
    }
  };

  it.each([
    ["both type into it and keep the fixed line", retext("a", "ABXCD", [0, 2]), retext("a", "ABCYD", [0, 3])],
    ["one releases it by typing, the other fixes it again", retext("a", "ABXCD"), retext("a", "ABCD", [0, 1])],
    ["one fixes it again while the other types and keeps another fixed line", retext("a", "AB", [0, 1]), retext("a", "ABCDEF", [0, 3])],
  ])("leaves no fixed line that does not match the paragraph when two devices %s", (_name, left, right) => {
    const merged = concurrently(note([S("s0"), fixed("a", "ABCD", [0, 2]), p("b")]), left, right);
    expectFixedLinesMatch(merged);
    expectFixedLinesMatch(reload(merged));
  });

  it("keeps the fixed line when the other device edits another paragraph", () => {
    const merged = concurrently(note([S("s0"), fixed("a", "ABCD", [0, 2]), p("b")]), retext("b", "bb"), retext("b", "bbb"));
    expect(paragraph(merged, "a").fixedLine).toEqual({ length: 4, lines: [{ start: 0, page: 0, baselinePx: 20 }, { start: 2, page: 0, baselinePx: 44 }] });
  });
});

describe("upgrading a shared 2.0 material to 2.1", () => {
  const material = () => parseSigmaDocument({ ...createBlankDocument("移行"), docId: "doc_upgrade", content: [p("a", "本文"), p("b", "次")] });
  const ready = { sigmaDocVersions: ["2.0", "2.1"], pending: 0, sharedDocumentId: "shared" };

  /**
   * 共有サーバーの役 (docs/sigmadoc-21-server-changes.md 5 節)。送られた状態をそのまま新しい epoch にし、
   * 受け付けた operationId の再送には同じ応答を返す。
   */
  class Server {
    epoch = 1;
    revision = 7;
    upgrades = 0;
    room: Device;
    private readonly accepted = new Map<string, { epoch: number }>();
    constructor(document: SigmaDocument) {
      const body = new SharedDocument();
      body.initialize(json(document), { sharedDocumentId: "shared", epoch: this.epoch });
      this.room = { body, units: new Map() };
    }
    /** 同じ operationId の再送に、世代が先へ進んでいても同じ成功を返した古いサーバーの振る舞い。 */
    answersStaleResends = false;
    upgrade(sent: UpgradeRequest): { status: "ok"; epoch: number; resent?: boolean } | { status: "refused"; error: string } {
      const request = JSON.parse(JSON.stringify(sent)) as UpgradeRequest;
      const done = this.accepted.get(request.operationId);
      if (done && done.epoch !== this.epoch && !this.answersStaleResends) return { status: "refused", error: "EPOCH_CHANGED" };
      if (done) return { status: "ok", ...done, resent: true };
      if (request.epoch !== this.epoch + 1) return { status: "refused", error: "EPOCH_CHANGED" };
      if (request.fromRevision !== this.revision) return { status: "refused", error: "REVISION_MISMATCH" };
      const opened = openUpgraded(request);
      expect(opened.body.identity()).toMatchObject({ sharedDocumentId: "shared", epoch: request.epoch });
      this.room = opened;
      this.epoch = request.epoch;
      this.revision = 0;
      this.upgrades++;
      this.accepted.set(request.operationId, { epoch: this.epoch });
      return { status: "ok", epoch: this.epoch };
    }
    /** ほかの端末の版の復元: 世代を進める。 */
    restore(): void {
      const body = new SharedDocument();
      body.initialize(json(read(this.room)), { sharedDocumentId: "shared", epoch: this.epoch + 1 });
      this.room = { body, units: new Map() };
      this.epoch++;
    }
    /** `GET /documents/{id}/snapshot` と同じ: 今の epoch の状態。 */
    snapshot(): Device { return copy(this.room); }
  }
  const textOf = (document: SigmaDocument) => document.content.flatMap((block) =>
    block.type === "paragraph" ? [(block.children as { text: string }[]).map((child) => child.text).join("")] : []);
  const pinned = (offset: number) => createInkStroke(
    [{ x: 0, y: 0, pressure: 0.5, time: 0 }, { x: 10, y: 0, pressure: 0.5, time: 8 }], "pen", "#222222", 2,
    { type: "text", blockId: "a", offset, dx: 0, dy: -4 });

  it("waits for the pending edits and for a server that accepts 2.1", () => {
    const base = { revision: 12, epoch: 2, sharedDocumentId: "shared", document: material() };
    expect(() => prepareUpgrade({ ...base, pending: 1, sigmaDocVersions: ["2.0", "2.1"] })).toThrow("PENDING_EDITS");
    expect(() => prepareUpgrade({ ...base, pending: 0 })).toThrow("SERVER_UPGRADE_REQUIRED");
    expect(() => prepareUpgrade({ ...base, pending: 0, sigmaDocVersions: ["2.0"] })).toThrow("SERVER_UPGRADE_REQUIRED");
    expect(() => prepareUpgrade({ ...base, document: { ...material(), version: "2.1" }, pending: 0, sigmaDocVersions: ["2.1"] })).toThrow("ALREADY_UPGRADED");
  });

  it.each(["2.0", "2.1"] as const)("moves %s directly to 2.2 only with server support, preserving text pins", version => {
    const document = version === "2.0" ? material() : addInkStrokes(material(), [pinned(1)]);
    const input = { ...ready, revision: 17, epoch: 4, document, targetVersion: "2.2" as const };
    expect(() => prepareUpgrade(input)).toThrow("SERVER_UPGRADE_REQUIRED");
    const request = prepareUpgrade({ ...input, sigmaDocVersions: ["2.0", "2.1", "2.2"] });
    expect(request).toMatchObject({ epoch: 5, fromRevision: 17, protocol: 1 });
    if (version === "2.1") {
      expect(request).toEqual({ protocol: 1, operationId: expect.any(String), epoch: 5, fromRevision: 17, version: "2.2" });
      expect(afterUpgrade(request, { status: "ok", epoch: 5 })).toBe("reload");
      return;
    }
    const next = read(openUpgraded(request));
    expect(next).toEqual(reload(withOverlayContainer({ ...document, version: "2.2" })));
    expect(addInkStrokes(next, [pinned(2)]).version).toBe("2.2");
  });

  it("sends the Yjs state it built once, in the server's form, and keeps the material and its ID", () => {
    const before = material();
    const request = prepareUpgrade({ ...ready, revision: 7, epoch: 1, document: before, operationId: "op_1" });
    expect(request).toMatchObject({ protocol: 1, operationId: "op_1", fromRevision: 7, epoch: 2, chunks: [] });
    if (!("state" in request)) throw new Error("expected a 2.0 upgrade");
    expect(request.state).toMatch(/^[A-Za-z0-9+/]+=*$/);
    // 同じ要求から開けば、何度でもバイト列まで同じ状態 (作り直さない)。
    expect(openUpgraded(request).body.snapshot()).toEqual(openUpgraded(request).body.snapshot());
    const upgraded = read(openUpgraded(request));
    // 2.1 の共有の教材には、図形の入れ物を必ず入れる (withOverlayContainer)。中身は変わらない。
    expect(upgraded).toEqual(reload(withOverlayContainer({ ...before, version: "2.1" })));
    expect(openUpgraded(request).body.hasOverlayContainer()).toBe(true);
    expect(upgraded.docId).toBe("doc_upgrade");
  });

  it("merges edits on the device and on the server without losing or doubling them, and the text pins resolve on both", () => {
    // 今までの形 (サーバーと端末が同じ JSON から別々に initialize する) では、合流で片方の書き込みが消え、at も解けない。
    const separately = (document: SigmaDocument) => { const room = new SharedDocument(); room.initialize(json(document), { sharedDocumentId: "shared", epoch: 2 }); return room; };
    const upgraded = { ...material(), version: "2.1" as const };
    const [mine, theirs] = [separately(upgraded), separately(upgraded)];
    const rewrite = (room: SharedDocument, text: string) => {
      const before = room.project();
      const after = structuredClone(before);
      (after.content as ObjectValue[])[0] = json(p("a", text));
      room.change(before, after);
    };
    rewrite(mine, "本文X");
    rewrite(theirs, "Y本文");
    exchange(mine, theirs);
    // どちらの client ID が勝つかで残る側は変わるが、両方の書き込みが残ることはない (負けた側の本文を指す at も解けない)。
    expect(textOf(read({ body: mine, units: new Map() }))[0]).not.toBe("Y本文X");
    expect(textOf(read({ body: theirs, units: new Map() }))).toEqual(textOf(read({ body: mine, units: new Map() })));

    const server = new Server(material());
    const request = prepareUpgrade({ ...ready, revision: server.revision, epoch: server.epoch, document: read(server.snapshot()) });
    expect(server.upgrade(request)).toEqual({ status: "ok", epoch: 2 });
    const device = openUpgraded(request);
    const other = server.snapshot();
    write(device, (d) => addInkStrokes(typeAtStart("a", "X")(d), [pinned(2)]));
    write(other, (d) => insertAfter("b", p("c", "三"))(typeAtStart("a", "Y")(d)));
    sync(device, other);
    const merged = read(device);
    expect(read(other)).toEqual(merged);
    expect(textOf(merged)).toEqual([expect.stringMatching(/^(XY|YX)本文$/), "次", "三"]);
    expect(merged.content.map((block) => block.id)).toEqual(["a", "b", "c"]);
    // 線は「文」に付いたまま。端末の本文で作った at がサーバー側の端末でも解ける。
    const stroke = strokes(merged)[0];
    const text = textOf(merged)[0];
    expect(text[(stroke.pin as { offset: number }).offset]).toBe("文");
    const unit = [...other.units.values()][0].project() as unknown as SharedInkChunk;
    const sharedPin = unit.strokes[0].pin as { at: string };
    expect(sharedTextPositions(other.body).resolve(sharedPin.at)).toEqual({ blockId: "a", offset: 3 });
  });

  it("resends the saved request when the answer is lost, also after a restart, and upgrades only once", () => {
    const server = new Server(material());
    const request = prepareUpgrade({ ...ready, revision: server.revision, epoch: server.epoch, document: read(server.snapshot()) });
    const saved = JSON.stringify(request);
    expect(afterUpgrade(request, server.upgrade(request))).toBe("use-sent");
    expect(afterUpgrade(request, { status: "lost" })).toBe("resend");
    // 再起動: 保存した同じ要求を送り直す。受け付け済みなので同じ成功。今の世代を確かめてから使う。
    const restored = JSON.parse(saved) as UpgradeRequest;
    const answer = server.upgrade(restored);
    expect(answer).toEqual({ status: "ok", epoch: 2, resent: true });
    expect(afterUpgrade(restored, answer)).toBe("confirm");
    expect(confirmUpgraded(restored, { epoch: server.epoch })).toBe("use-sent");
    expect(server.upgrades).toBe(1);
    expect(openUpgraded(restored).body.snapshot()).toEqual(server.snapshot().body.snapshot());
  });

  it("does not use a resent upgrade when another restore moved the epoch while the answer was lost", () => {
    const server = new Server(material());
    const request = prepareUpgrade({ ...ready, revision: server.revision, epoch: server.epoch, document: read(server.snapshot()) });
    server.upgrade(request);
    // 応答が消えている間に、ほかの端末が版を復元した。
    server.restore();
    const refused = server.upgrade(request);
    expect(refused).toEqual({ status: "refused", error: "EPOCH_CHANGED" });
    expect(afterUpgrade(request, refused)).toBe("reload");
    // 同じ成功を返すサーバーでも、今の世代を確かめて送った状態を使わない。
    server.answersStaleResends = true;
    const stale = server.upgrade(request);
    expect(afterUpgrade(request, stale)).toBe("confirm");
    expect(confirmUpgraded(request, { epoch: server.epoch })).toBe("reload");
    expect(server.snapshot().body.identity().epoch).toBe(3);
  });

  it("lets only one of two devices that start at once upgrade; the other takes the new epoch from the server", () => {
    const server = new Server(material());
    const start = read(server.snapshot());
    const first = prepareUpgrade({ ...ready, revision: server.revision, epoch: server.epoch, document: start });
    const second = prepareUpgrade({ ...ready, revision: server.revision, epoch: server.epoch, document: start });
    expect(server.upgrade(first)).toEqual({ status: "ok", epoch: 2 });
    const refused = server.upgrade(second);
    expect(refused).toEqual({ status: "refused", error: "EPOCH_CHANGED" });
    expect(afterUpgrade(second, refused)).toBe("reload");
    expect(server.upgrades).toBe(1);

    const winner = openUpgraded(first), loser = server.snapshot();
    write(winner, typeAtStart("a", "1"));
    write(loser, typeAtStart("b", "2"));
    sync(winner, loser);
    expect(textOf(read(winner))).toEqual(["1本文", "2次"]);
    expect(read(loser)).toEqual(read(winner));
  });
});
