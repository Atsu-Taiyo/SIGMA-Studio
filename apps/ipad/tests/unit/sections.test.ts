import { appendSheet, convertToSections, notebookSections, setSheetBackground } from "@/lib/notebook";
import { createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { moveSheets } from "@/lib/notebook-pages";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { getDefaultPageLayout, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { PAPERS_OF_2_0, anchoredOnly, for20, opened } from "../../sections";
import { newDocument, storedChoices } from "../../new-note";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config vitest.config.ts tests/unit
const text = (id: string, value: string, more: object = {}): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text: value }], ...more });
const broken = { pagination: { break: true } };
const figure = (id: string, more: object = {}) => ({ id, type: "text", x: 100, y: 200, props: { w: 80, h: 24, color: "#111111", size: "m", blocks: [text(id + "_text", "図")] }, ...more });
/** A material of the desktop app: its own paper, a header, breaks and figures of every kind of anchor. */
function material(columns = 1, content: SigmaBlock[] = [text("a", "はじめ"), text("b", "続き"), text("c", "二枚目", broken), text("d", "三枚目", broken)]): SigmaDocument {
  const { pageLayout, ...base } = newDocument("教材", { ...storedChoices(), kind: "note", paper: "grid", size: "B5", orientation: "landscape" });
  return parseSigmaDocument({ ...base, version: "2.0", docId: "doc_material", content, pageLayout: { ...pageLayout, marginsMm: { top: 30, right: 21, bottom: 26, left: 24 },
    flow: { type: "columns", columnCount: columns, columnGapMm: 9 },
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure("free"), figure("paper", { anchor: { type: "page" } }), figure("tied", { anchor: { type: "block", blockId: "c", dy: 5 } })] } } } });
}
const file = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
/** The same note as version 2.1. */
const note = (doc: SigmaDocument): SigmaDocument => opened({ ...doc, version: "2.1" });
const starts = (doc: SigmaDocument) => notebookSections(doc).map(s => s.firstBlockId);
const pen = (sectionId: string) => createInkLine([{ x: 10, y: 10 }, { x: 90, y: 20 }], "pen", "#111111", 2, { type: "sheet", sectionId, leaf: 0, dx: 10, dy: 10 });

describe("開いたノートの紙の区切り", () => {
  it("2.0 の教材は、ページを触るまで 2.0 のまま何も変えない", () => {
    for (const doc of [material(), material(2), material(1, [])]) expect(opened(doc)).toBe(doc);
  });

  it("2.1 のノートは、手で入れた改ページごとに紙を分け、本文・用紙・余白・図形と錨は変えない", () => {
    for (const [before, sheets] of [[material(), ["a", "c", "d"]], [material(2), ["a"]]] as const) {
      const doc = note(before);
      expect(starts(doc)).toEqual(sheets);
      expect(notebookSections(doc).every(s => !s.background)).toBe(true);
      expect({ ...doc, version: "2.0", content: doc.content.filter(b => b.type !== "pageSection") }).toEqual(before);
    }
  });

  it("枠の中の改ページでは分けず、先頭の改ページで白い紙を増やさない", () => {
    const box = { type: "boxBlock", id: "box", styleId: "plain", blocks: [text("x", "枠の中"), text("y", "次の紙", broken)] } as SigmaBlock;
    expect(starts(note(material(1, [text("a", "前"), box, text("c", "後", broken)])))).toEqual(["a", "c"]);
    expect(starts(note(material(1, [text("a", "先頭", broken), text("b", "次", broken)])))).toEqual(["a", "b"]);
  });

  it("もう一度開いても、保存して開き直しても同じになる", () => {
    for (const before of [material(), material(2), material(1, [])]) {
      const once = note(before);
      expect(opened(once)).toEqual(once);
      expect(note(before)).toEqual(once);
      expect(opened(file(once))).toEqual(once);
    }
  });

  it("空のノートには書き始める段落を1つ置く。足した空の紙はそのまま", () => {
    const doc = note(material(1, []));
    expect(doc.content.map(b => b.type)).toEqual(["pageSection", "paragraph"]);
    expect(starts(opened(file(appendSheet(doc))))).toEqual([doc.content[1].id, undefined]);
  });

  it("ホワイトボードは紙の区切りを持たない", () => {
    const { docId: _, ...board } = material();
    const doc = note(parseSigmaDocument({ ...board, docId: "board", content: [], pageLayout: getDefaultPageLayout("whiteboard") }));
    expect(doc).toMatchObject({ version: "2.1", content: [] });
    expect(newDocument("板", { ...storedChoices(), kind: "board" }).content).toEqual([]);
  });

  it("新しいノートも、同じ規則で紙を1枚持つ", () => {
    const doc = newDocument("新しい", { ...storedChoices(), kind: "note" });
    expect(notebookSections(doc)).toHaveLength(1);
    expect(opened(file(doc))).toEqual(doc);
  });

  it.each(["cornell", "halves", "checklist", "staff"] as const)("%s の紙のノートは 2.2 で持つ。前の版の iPad が 2.1 で書いたものも、開くと 2.2 になる", paper => {
    const doc = newDocument("ノート", { ...storedChoices(), kind: "note", paper });
    expect(doc).toMatchObject({ version: "2.2", pageLayout: { background: paper } });
    expect(notebookSections(doc)).toHaveLength(1);
    expect(opened(file(doc))).toEqual(doc);
    expect(opened(file({ ...doc, version: "2.1" }))).toEqual(doc);
    expect(setSheetBackground(note(material()), notebookSections(note(material()))[0].id, paper).version).toBe("2.2");
    // Taking the paper away does not make it readable for an earlier version again.
    expect(opened(file({ ...doc, pageLayout: { ...doc.pageLayout!, background: "lines" } })).version).toBe("2.2");
  });

  it("2.2 のノートも、開くと紙の始まりを持つ", () => {
    const doc = opened({ ...material(), version: "2.2" });
    expect(doc.version).toBe("2.2");
    expect(starts(doc)).toEqual(["a", "c", "d"]);
  });
});

describe("2.0 の元のファイルへの保存", () => {
  it("手を加えていない教材は、そのまま 2.0 で保存できる", () => {
    const doc = material();
    expect(for20(doc)).toEqual(doc);
  });

  it("紙に分けただけなら、元の 2.0 と同じ中身に戻る", () => {
    for (const before of [material(), material(2)]) expect(for20(convertToSections(before))).toEqual(before);
  });

  it("文字の編集・ページの追加・並べ替えは 2.0 のまま保存でき、開き直しても同じ区切りになる", () => {
    const doc = convertToSections(material()), [, second, third] = notebookSections(doc);
    const added = moveSheets(appendSheet(doc), new Set([third.id]), second.id);
    expect(starts(added)).toEqual(["a", "d", "c", undefined]);
    const saved = file(for20(added));
    expect(saved.version).toBe("2.0");
    expect(saved.content.map(b => b.type)).not.toContain("pageSection");
    // The blank page is a paragraph to write in, named after its sheet: saved again, it is the same one.
    const blank = "p_" + notebookSections(added)[3].id;
    expect(starts(convertToSections(saved))).toEqual(["a", "d", "c", blank]);
    expect(for20(added)).toEqual(for20(added));
  });

  it("ペンの書き込み・2.0 に無い用紙は 2.0 にできないと答える", () => {
    const doc = convertToSections(material()), [first] = notebookSections(doc);
    expect(for20(withInkShapes(doc, [...inkShapes(doc), pen(first.id)]))).toBeUndefined();
    expect(for20(withInkShapes(material(), [pen("none")]))).toBeUndefined();
    for (const background of ["lines", "cornell", "halves", "checklist", "staff"] as const) expect(for20({ ...doc, pageLayout: { ...doc.pageLayout!, background } })).toBeUndefined();
    expect(for20(setSheetBackground(doc, first.id, "dots"))).toBeUndefined();
    expect(PAPERS_OF_2_0).toEqual(["none", "grid", "dots"]);
  });

  it("段組みの教材に足した紙は 2.0 では改段になるので、2.0 にしない", () => {
    expect(for20(appendSheet(convertToSections(material(2))))).toBeUndefined();
  });

  it("開いたときに図形を本文へ繋ぐだけの変化を、人の編集と区別する", () => {
    const doc = note(material());
    const shapes = (change: (shape: object) => object) => ({ ...doc, pageLayout: { ...doc.pageLayout!, overlay: { ...doc.pageLayout!.overlay, updatedAt: "2026-12-22T00:00:00.000Z",
      overlaySnapshot: { ...doc.pageLayout!.overlay!.overlaySnapshot!, shapes: doc.pageLayout!.overlay!.overlaySnapshot!.shapes.map(change) } } } }) as SigmaDocument;
    expect(anchoredOnly(shapes(s => ({ ...s, anchor: { type: "block", blockId: "a", dy: 1 } })), doc)).toBe(true);
    expect(anchoredOnly(shapes(s => ({ ...s, x: 4 })), doc)).toBe(false);
    expect(anchoredOnly({ ...doc, content: [...doc.content] }, doc)).toBe(false);
    expect(anchoredOnly({ ...doc, metadata: { ...doc.metadata, title: "別" } }, doc)).toBe(false);
    const written = withInkShapes(doc, [...inkShapes(doc), pen(notebookSections(doc)[0].id)]), [chunk] = written.ink!.chunks;
    expect(anchoredOnly({ ...written, ink: { chunks: [chunk] } }, written)).toBe(true);
    expect(anchoredOnly({ ...written, ink: { chunks: [{ ...chunk, strokes: [] }] } }, written)).toBe(false);
  });
});
