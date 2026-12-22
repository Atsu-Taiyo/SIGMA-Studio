import { appendSheet, moveSheet, notebookSections } from "@/lib/notebook";
import { createInkStroke, withInkShapes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { getDefaultPageLayout, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { CONVERTS, PAPERS_OF_2_0, anchoredOnly, for20, opened, withSections } from "../../sections";
import { newDocument, storedChoices } from "../../new-note";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config vitest.config.ts tests/unit
const text = (id: string, value: string, more: object = {}): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text: value }], ...more });
const broken = { pagination: { break: true } };
const figure = (id: string, more: object = {}) => ({ id, type: "text", x: 100, y: 200, props: { w: 80, h: 24, color: "#111111", size: "m", blocks: [text(id + "_text", "図")] }, ...more });
/** A material of the desktop app: its own paper, a header, breaks and figures of every kind of anchor. */
function material(columns = 1, content: SigmaBlock[] = [text("a", "はじめ"), text("b", "続き"), text("c", "二枚目", broken), text("d", "三枚目", broken)]): SigmaDocument {
  const base = newDocument("教材", { ...storedChoices(), kind: "note", paper: "grid", size: "B5", orientation: "landscape" });
  const { sections: _, ...layout } = base.pageLayout!;
  return parseSigmaDocument({ ...base, version: "2.0", docId: "doc_material", content, pageLayout: { ...layout, marginsMm: { top: 30, right: 21, bottom: 26, left: 24 },
    flow: { type: "columns", columnCount: columns, columnGapMm: 9 },
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure("free"), figure("paper", { anchor: { type: "page" } }), figure("tied", { anchor: { type: "block", blockId: "c", dy: 5 } })] } } } });
}
const file = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
const starts = (doc: SigmaDocument) => doc.pageLayout!.sections!.map(s => s.startBlockId);
const pen = (doc: SigmaDocument) => createInkStroke([{ x: 10, y: 10 }, { x: 90, y: 20 }], "pen", "#111111", 2, { type: "sheet", sectionId: notebookSections(doc)[0].id, leaf: 0, dx: 10, dy: 10 });

describe("2.1の区間への変換", () => {
  it("段組みでない教材は、手で入れた改ページごとに1つの区間にする", () => {
    const doc = withSections(material());
    expect(doc.version).toBe("2.1");
    expect(starts(doc)).toEqual(["a", "c", "d"]);
  });

  it("本文・用紙・余白・図形と錨は、ひとつも変えない", () => {
    for (const before of [material(), material(2)]) {
      const { version, pageLayout, ...rest } = withSections(before);
      const { sections, ...layout } = pageLayout!;
      expect({ ...rest, version: "2.0", pageLayout: layout }).toEqual(before);
      expect(version).toBe("2.1");
      expect(sections!.every(s => !s.background)).toBe(true);
    }
  });

  it("段組みの改段は用紙の区切りではないので、1つの区間のままにする", () => {
    expect(starts(withSections(material(2)))).toEqual(["a"]);
  });

  it("枠の中の改ページでは区切らない", () => {
    const box = { type: "boxBlock", id: "box", styleId: "plain", blocks: [text("x", "枠の中"), text("y", "次の紙", broken)] } as SigmaBlock;
    expect(starts(withSections(material(1, [text("a", "前"), box, text("c", "後", broken)])))).toEqual(["a", "c"]);
  });

  it("先頭の改ページは今と同じく何も起こさず、白い紙を増やさない", () => {
    const doc = withSections(material(1, [text("a", "先頭", broken), text("b", "次", broken)]));
    expect(starts(doc)).toEqual(["a", "b"]);
  });

  it("2回変換しても、保存して開き直しても同じになる", () => {
    for (const before of [material(), material(2), material(1, [])]) {
      const once = withSections(before);
      expect(withSections(once)).toEqual(once);
      expect(withSections(before)).toEqual(once);
      expect(withSections(file(once))).toEqual(file(once));
      expect(file(once)).toEqual(once);
    }
  });

  it("空の教材には書き始める段落を1つ置く", () => {
    const doc = withSections(material(1, []));
    expect(doc.content).toHaveLength(1);
    expect(starts(doc)).toEqual([doc.content[0].id]);
  });

  it("もう区間を持つノートには触らない", () => {
    const doc = appendSheet(withSections(material()));
    expect(withSections(doc)).toBe(doc);
  });

  it("区間の無い 2.1 のノートは、紙に固定した書き込みの行き先を変えない", () => {
    const before = withInkShapes(material(), [pen(material())]);
    const doc = withSections(before);
    expect(starts(doc)).toEqual(["a"]);
    expect(doc.pageLayout!.sections![0].id).toBe("page_section_doc_material");
  });

  it("ホワイトボードは紙の区間を持たない", () => {
    const { docId: _, ...board } = material();
    const doc = withSections(parseSigmaDocument({ ...board, docId: "board", content: [], pageLayout: getDefaultPageLayout("whiteboard") }));
    expect(doc).toMatchObject({ version: "2.1", content: [] });
    expect(doc.pageLayout!.sections).toBeUndefined();
    expect(withSections(doc)).toBe(doc);
  });

  it("新しいノートも、同じ規則で区間を持つ", () => {
    const doc = withSections(newDocument("新しい", { ...storedChoices(), kind: "note" }));
    expect(doc.pageLayout!.sections).toHaveLength(1);
    expect(file(doc)).toEqual(doc);
    expect(newDocument("板", { ...storedChoices(), kind: "board" }).pageLayout!.sections).toBeUndefined();
  });
});

describe("配信する版", () => {
  it("区間への変換をまだ入れない", () => {
    expect(CONVERTS).toBe(false);
    const doc = material();
    expect(opened(doc)).toBe(doc);
  });
});

describe("2.0 の元のファイルへの保存", () => {
  it("区間が無くても、2.0 のまま保存できるかを同じ規則で決める", () => {
    const doc = material();
    expect(for20(doc)).toEqual(doc);
    expect(for20(withInkShapes(doc, [pen(doc)]))).toBeUndefined();
  });

  it("変換しただけなら、元の 2.0 と同じ中身に戻る", () => {
    for (const before of [material(), material(2)]) expect(for20(withSections(before))).toEqual(before);
  });

  it("文字の編集・ページの追加・並べ替えは 2.0 のまま保存でき、開き直しても同じ区切りになる", () => {
    const doc = withSections(material());
    const added = moveSheet(appendSheet(doc), doc.pageLayout!.sections![2].id, -1);
    const saved = file(for20(added));
    expect(saved.version).toBe("2.0");
    expect(saved.pageLayout).not.toHaveProperty("sections");
    expect(starts(withSections(saved))).toEqual(starts(added));
  });

  it("ペンの書き込み・2.0 に無い用紙は 2.0 にできないと答える", () => {
    const doc = withSections(material());
    expect(for20(withInkShapes(doc, [pen(doc)]))).toBeUndefined();
    expect(for20({ ...doc, pageLayout: { ...doc.pageLayout!, background: "lines" } })).toBeUndefined();
    const [first, ...rest] = doc.pageLayout!.sections!;
    expect(for20({ ...doc, pageLayout: { ...doc.pageLayout!, sections: [{ ...first, background: "dots" }, ...rest] } })).toBeUndefined();
    expect(PAPERS_OF_2_0).toEqual(["none", "grid", "dots"]);
  });

  it("段組みの教材に足した紙は 2.0 では改段になるので、2.0 にしない", () => {
    expect(for20(appendSheet(withSections(material(2))))).toBeUndefined();
  });

  it("開いたときに図形を本文へ繋ぐだけの変化を、人の編集と区別する", () => {
    const doc = withSections(material());
    const shapes = (change: (shape: object) => object) => ({ ...doc, pageLayout: { ...doc.pageLayout!, overlay: { ...doc.pageLayout!.overlay, updatedAt: "2026-12-22T00:00:00.000Z",
      overlaySnapshot: { ...doc.pageLayout!.overlay!.overlaySnapshot!, shapes: doc.pageLayout!.overlay!.overlaySnapshot!.shapes.map(change) } } } }) as SigmaDocument;
    expect(anchoredOnly(shapes(s => ({ ...s, anchor: { type: "block", blockId: "a", dy: 1 } })), doc)).toBe(true);
    expect(anchoredOnly(shapes(s => ({ ...s, x: 4 })), doc)).toBe(false);
    expect(anchoredOnly({ ...doc, content: [...doc.content] }, doc)).toBe(false);
    expect(anchoredOnly({ ...doc, metadata: { ...doc.metadata, title: "別" } }, doc)).toBe(false);
  });
});
