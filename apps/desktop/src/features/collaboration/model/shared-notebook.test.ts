import { describe, expect, it } from "vitest";

import type { InkStroke, SigmaBlock, SigmaDocument } from "@/features/document";
import { sectionsOf } from "@/features/document/model/page-section";
import { decodeInkData } from "@/features/drawing/ink-data";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkStroke, eraseInk, settleInk } from "@/lib/notebook-ink";
import { settleNotebookEdit, splitSheet } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { joinInkFromSharing, splitInkForSharing } from "./ink-units";
import { MAX_DOCUMENT_BYTES, MAX_UPDATE_BYTES } from "./protocol";
import { SharedDocument } from "./shared-document";
import { assertJsonValue, type ObjectValue } from "./value";

/**
 * 共有教材の 2.1 (docs/sigma-doc-schema.md「同時編集での決まり」「共有」)。review-sigmadoc-21 §2〜§4 の
 * 再現を、二つの端末の合流と読み直しまで固定する。
 */
const p = (id: string, text = id): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const note = (content: unknown[], extra: Partial<SigmaDocument> = {}): SigmaDocument =>
  parseSigmaDocument({ ...createBlankDocument("共有"), version: "2.1", content, ...extra });
function share(document: SigmaDocument) {
  const shared = new SharedDocument();
  shared.initialize(document as unknown as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  return shared;
}
/** 端末の書き込みと同じ: 投影を読み、編集し、整えてから書く。 */
function write(device: SharedDocument, edit: (document: SigmaDocument) => SigmaDocument) {
  const before = device.project();
  const current = parseSigmaDocument(before);
  device.change(before, settleNotebookEdit(edit(current), current) as unknown as ObjectValue);
}
/** 二つの端末が同じ状態から同時に書き、互いの更新を受け取る。両方の結果は同じで、正しい教材として読める。 */
function concurrently(start: SigmaDocument, a: (d: SigmaDocument) => SigmaDocument, b: (d: SigmaDocument) => SigmaDocument): SigmaDocument {
  const origin = share(start);
  const left = new SharedDocument(origin.snapshot());
  const right = new SharedDocument(origin.snapshot());
  write(left, a);
  write(right, b);
  const [lv, rv] = [left.vector(), right.vector()];
  const toLeft = right.difference(lv), toRight = left.difference(rv);
  left.prepareUpdate(toLeft, (document) => { parseSigmaDocument(document); }).destroy();
  left.applyUpdate(toLeft);
  right.applyUpdate(toRight);
  expect(right.project()).toEqual(left.project());
  return settleInk(parseSigmaDocument(left.project()));
}
const contents = (document: SigmaDocument) => sectionsOf(document.content).map(({ blocks }) => blocks.map((b) => b.id).join(","));
const strokes = (document: SigmaDocument): InkStroke[] => document.ink?.chunks.flatMap((chunk) => chunk.strokes) ?? [];
const typeAtStart = (blockId: string, text: string) => (document: SigmaDocument): SigmaDocument => ({
  ...document,
  content: document.content.map((block) => block.id === blockId && block.type === "paragraph"
    ? { ...block, children: [{ type: "text", text: text + (block.children[0] as { text: string }).text }] } : block),
});

describe("sections in a shared material", () => {
  it("turns the same split on two devices into a blank paper, never one block starting two sections (§2A)", () => {
    const merged = concurrently(note([{ type: "pageSection", id: "s0" }, p("a"), p("b"), p("c")]),
      (d) => splitSheet(d, "c"), (d) => splitSheet(d, "c"));
    expect(contents(merged)).toEqual(["a,b", "", "c"]);
  });

  it("turns a split and a deletion of the same block into a blank paper (§2A)", () => {
    const merged = concurrently(note([{ type: "pageSection", id: "s0" }, p("a"), p("b"), p("c")]),
      (d) => splitSheet(d, "c"), (d) => ({ ...d, content: d.content.filter((block) => block.id !== "c") }));
    expect(contents(merged)).toEqual(["a,b", ""]);
  });
});

describe("ink in a shared material", () => {
  const line = (pin: InkStroke["pin"]) => createInkStroke(
    Array.from({ length: 25 }, (_, i) => ({ x: i * 10, y: 20, pressure: 0.5, time: i * 8 })), "pen", "#222222", 2, pin);

  it("keeps a mark on its character when two devices type before it at once (§2B)", () => {
    const mark = line({ type: "text", blockId: "a", offset: 1, dx: 0, dy: -4 });
    const start = note([{ type: "pageSection", id: "s0" }, p("a", "ABC")], { ink: { chunks: [{ id: "chunk_s0", sectionId: "s0", strokes: [mark] }] } });
    const merged = concurrently(start, typeAtStart("a", "X"), typeAtStart("a", "Y"));
    const text = (merged.content[1] as { children: { text: string }[] }).children[0].text;
    const pin = strokes(merged)[0].pin as { offset: number };
    expect(text[pin.offset]).toBe("B");
  });

  it("applies both partial erasures of the same stroke, and every stroke stays readable (§4)", () => {
    const whole = line({ type: "sheet", sectionId: "s0", leaf: 0, dx: 0, dy: 0 });
    const start = note([{ type: "pageSection", id: "s0" }, p("a")], { ink: { chunks: [{ id: "chunk_s0", sectionId: "s0", strokes: [whole] }] } });
    const erase = (x: number) => (document: SigmaDocument): SigmaDocument => ({
      ...document,
      ink: { chunks: document.ink!.chunks.map((chunk) => ({
        ...chunk, strokes: chunk.strokes.flatMap((stroke) => eraseInk(stroke, { x, y: 20 }, 4, `cut_${x}`)),
      })) },
    });
    const merged = concurrently(start, erase(50), erase(190));
    const kept = strokes(merged).map((stroke) => {
      const decoded = decodeInkData(stroke.data);
      if (!decoded.ok) throw new Error(decoded.reason);
      return decoded.points.map((point) => Math.round(point.x));
    });
    const xs = kept.flat();
    expect(xs).not.toContain(50);
    expect(xs).not.toContain(190);
    expect(xs).toContain(0);
    expect(xs).toContain(120);
    expect(xs).toContain(240);
    expect(kept).toHaveLength(3);
  });

  it("does not write the first stroke into a shared 2.0 material, and asks for the upgrade (§3)", () => {
    const material = parseSigmaDocument({ ...createBlankDocument("共有の2.0"), content: [p("a")] });
    const room = share(material);
    const before = room.project();
    const state = room.snapshot();
    const inked = { ...material, ink: { chunks: [{ id: "chunk_body", strokes: [line({ type: "text", blockId: "a", offset: 0, dx: 0, dy: 0 })] }] } };
    expect(() => room.change(before, inked as unknown as ObjectValue)).toThrow("VERSION_UPGRADE_REQUIRED");
    expect(room.snapshot()).toEqual(state);
  });
});

describe("a 100-page notebook in a shared material (§4)", () => {
  it("fits the shared limits by syncing each ink chunk on its own, and comes back whole", () => {
    const pages = 100;
    const content: unknown[] = [];
    const chunks = [];
    for (let page = 0; page < pages; page++) {
      const sectionId = `s${page}`;
      content.push({ type: "pageSection", id: sectionId, background: "lines" }, p(`p${page}`, `${page + 1} 枚目`));
      chunks.push({ id: `chunk_${sectionId}`, sectionId, strokes: Array.from({ length: 500 }, (_, i) => createInkStroke(
        Array.from({ length: 32 }, (__, k) => ({ x: 40 + k * 0.75, y: 60 + i + Math.sin(k / 5) * 40, pressure: 0.5 + Math.sin(k / 3) / 2, altitude: 1.2, azimuth: 0.7, time: k * 8.333 })),
        "pen", "#222c40", 3, { type: "sheet", sectionId, leaf: 0, dx: 40, dy: 60 + i },
      )) });
    }
    const notebook = note(content, { ink: { chunks } });
    const { document, units } = splitInkForSharing(notebook);
    expect(units).toHaveLength(pages);
    assertJsonValue(document as unknown as ObjectValue);
    expect(JSON.stringify(document).length).toBeLessThan(MAX_UPDATE_BYTES);
    for (const unit of units) {
      assertJsonValue(unit as unknown as ObjectValue);
      expect(JSON.stringify(unit).length).toBeLessThan(MAX_DOCUMENT_BYTES / 8);
    }
    expect(joinInkFromSharing(document, units)).toEqual(notebook);
    expect(() => joinInkFromSharing(document, units.slice(1))).toThrow("INK_CHUNK_MISSING");
  });
});
