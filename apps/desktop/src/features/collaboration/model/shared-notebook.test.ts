import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { InkStroke, SigmaBlock, SigmaDocument } from "@/features/document";
import { sectionsOf } from "@/features/document/model/page-section";
import { decodeInkData, type InkPoint } from "@/features/drawing/ink-data";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkStroke, eraseInk, settleInk } from "@/lib/notebook-ink";
import { moveSheet, removeSheet, settleNotebookEdit, splitSheet } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { joinInkFromSharing, splitInkForSharing } from "./ink-units";
import { MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES } from "./protocol";
import { SharedDocument } from "./shared-document";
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
function share(document: SigmaDocument): Device {
  const { document: body, units } = splitInkForSharing(document);
  const room = new SharedDocument();
  room.initialize(body as unknown as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  return {
    body: room,
    units: new Map(units.map((unit) => {
      const shared = new SharedDocument();
      shared.initialize(unit as unknown as ObjectValue, { sharedDocumentId: `shared:${unit.id}`, epoch: 1 });
      return [unit.id, shared];
    })),
  };
}
const copy = (device: Device): Device => ({
  body: new SharedDocument(device.body.snapshot()),
  units: new Map([...device.units].map(([id, unit]) => [id, new SharedDocument(unit.snapshot())])),
});
const read = (device: Device): SigmaDocument =>
  parseSigmaDocument(joinInkFromSharing(device.body.project() as never, [...device.units.values()].map((unit) => unit.project() as never)));
/** 端末の書き込みと同じ: 読み、編集し、整え、本文と各まとまりの差分だけを書く。 */
function write(device: Device, edit: (document: SigmaDocument) => SigmaDocument): SigmaDocument {
  const current = read(device);
  const next = settleNotebookEdit(edit(current), current);
  const { document: body, units } = splitInkForSharing(next);
  device.body.change(device.body.project(), body as unknown as ObjectValue);
  for (const unit of units) {
    const shared = device.units.get(unit.id);
    if (!shared) throw new Error(`unit ${unit.id} needs a new shared document`);
    shared.change(shared.project(), unit as unknown as ObjectValue);
  }
  return next;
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
  exchange(left.body, right.body);
  for (const [id, unit] of left.units) exchange(unit, right.units.get(id)!);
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
    expect(pieces[1].pin).toEqual({ ...sheet, dx: 55 });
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
    room.initialize(material as unknown as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    const before = room.project();
    const state = room.snapshot();
    const inked = { ...material, ink: { chunks: [{ id: "chunk_body", strokes: [line({ type: "text", blockId: "a", offset: 0, dx: 0, dy: 0 })] }] } };
    expect(() => room.change(before, inked as unknown as ObjectValue)).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(room.snapshot()).toEqual(state);
  });
});

describe("a 100-page notebook in a shared material", () => {
  const pages = 100;
  const build = () => {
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
    assertJsonValue(document as unknown as ObjectValue);
    // 実際の共有の状態の大きさで測る。
    const body = new SharedDocument();
    body.initialize(document as unknown as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    expect(body.snapshot().byteLength).toBeLessThan(MAX_UPDATE_BYTES);
    const unit = new SharedDocument();
    unit.initialize(units[0] as unknown as ObjectValue, { sharedDocumentId: "shared:0", epoch: 1 });
    expect(unit.snapshot().byteLength).toBeLessThan(MAX_DOCUMENT_BYTES / 8);
    const before = unit.vector();
    const grown = { ...units[0], strokes: [...units[0].strokes, { ...units[0].strokes[0], id: "one_more" }] };
    unit.change(unit.project(), grown as unknown as ObjectValue);
    expect(unit.difference(before).byteLength).toBeLessThan(4096);
    for (const each of units) assertJsonValue(each as unknown as ObjectValue);

    expect(joinInkFromSharing(document, units)).toEqual(notebook);
    expect(joinInkFromSharing(document, [...units].reverse())).toEqual(notebook);
  });

  it("refuses a set with a missing or stale chunk, so the device keeps its last complete set", () => {
    const { document, units } = splitInkForSharing(build());
    expect(() => joinInkFromSharing(document, units.slice(1))).toThrow("INK_CHUNK_MISSING");
    // 同じ ID の古い状態 (1 本少ない) は、組の hash と合わないので使わない。
    const stale = { ...units[3], strokes: units[3].strokes.slice(1) };
    expect(() => joinInkFromSharing(document, [...units.slice(0, 3), stale, ...units.slice(4)])).toThrow("INK_CHUNK_MISSING");
  });
});
