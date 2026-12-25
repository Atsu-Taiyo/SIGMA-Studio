import { describe, expect, it } from "vitest";

import { documentSearchText, type SigmaBlock, type SigmaDocument } from "@/features/document";

import { findSearchPlace, type SearchPlace } from "./search-place";
import { createMemoryBodyTextStore, toIndexedText, WorkspaceBodySearchSession, WorkspaceBodyTextIndex } from "./workspace-body-search";
import type { WorkspaceBodySearchExcerpt } from "./workspace-body-search-contract";

const text = (value: string, marks?: object) => ({ type: "text", text: value, ...marks });
const formula = (id: string, tex: string) => ({ type: "mathInline", id, tex, display: "inline" });
const paragraph = (id: string, ...children: object[]) => ({ type: "paragraph", id, children });

const note = {
  version: "2.0",
  docId: "doc",
  metadata: { title: "題名" },
  content: [
    paragraph("intro", text("三角"), text("関数の", { marks: ["bold"] }), text("グラフ")),
    paragraph("wave", text("波は "), formula("f1", "y=\\sin x"), text(" と書く。Sine Rule も使う。")),
    { type: "problem", id: "pr", tags: ["微分"], prompt: [paragraph("q", text("㈱東の売上は２倍、ｶﾞﾗｽは半分"))] },
    { type: "boxBlock", id: "box", styleId: "plain", title: [text("枠の題")], blocks: [paragraph("inbox", text("枠の中"))] },
  ] as unknown as SigmaBlock[],
  pageLayout: {
    header: { blocks: [paragraph("h", text("期末考査"))], pageContents: [{ page: 3, blocks: [paragraph("h3", text("解答用紙"))] }] },
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [
      { id: "label", type: "text", x: 0, y: 0, props: { w: 120, h: 16, color: "#111827", size: "m", blocks: [paragraph("label_p", text("図の注記"))] } },
      { id: "table", type: "tableShape", x: 0, y: 0, props: { w: 200, h: 100, table: {
        version: 1,
        kind: "plain",
        columns: [{ id: "col", width: { mode: "auto", min: 48 } }],
        rows: [{ id: "row", height: { mode: "auto", min: 32 } }],
        cells: [{ id: "cell", rowId: "row", columnId: "col", content: [paragraph("cp", text("合計"))] }],
        grid: { borderColor: "#111827", borderWidth: 1 },
        defaultCellStyle: {},
      } } },
    ] } },
  },
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  comments: [],
} as unknown as SigmaDocument;

/** 一覧が同じ教材に付ける抜粋。 */
async function excerptOf(query: string): Promise<WorkspaceBodySearchExcerpt | undefined> {
  const store = createMemoryBodyTextStore();
  await store.save({ fileId: "note", stamp: "1", text: toIndexedText(documentSearchText(note)) });
  let excerpt: WorkspaceBodySearchExcerpt | undefined;
  const session = new WorkspaceBodySearchSession(new WorkspaceBodyTextIndex({ store }), {
    list: async () => [{ fileId: "note", title: "題名", updatedAt: "2026-01-01T00:00:00Z", stamp: "1", shared: false }],
    readText: async () => null,
  }, (update) => { excerpt = update.hits[0]?.excerpt; }, { flushMs: 0 });
  await session.setQuery(1, query);
  session.close();
  return excerpt;
}

describe("findSearchPlace", () => {
  it.each<[string, string, SearchPlace]>([
    ["the words of a paragraph, across its formats", "角関数のグ", { id: "intro", text: "角関数のグ" }],
    ["a formula, by what it is written with", "\\SIN", { id: "wave", formula: { id: "f1", tex: "y=\\sin x" } }],
    ["words in another case", "sine", { id: "wave", text: "Sine" }],
    ["the term that comes first, not the one typed first", "Rule 三角", { id: "intro", text: "三角" }],
    ["words written in another width", "2倍", { id: "q", text: "２倍" }],
    ["a letter that unfolds, as a whole", "株", { id: "q", text: "㈱" }],
    ["letters that fold into one", "ガラス", { id: "q", text: "ｶﾞﾗｽ" }],
    ["a tag, by its problem", "微分", { id: "pr", text: "微分" }],
    ["the title of a box, by the box", "枠の題", { id: "box", text: "枠の題" }],
    ["the header", "考査", { id: "h", region: { kind: "header" }, text: "考査" }],
    ["the header of one page", "解答用紙", { id: "h3", region: { kind: "header", page: 3 }, text: "解答用紙" }],
    ["a text box", "注記", { id: "label", shape: {}, text: "注記" }],
    ["a cell of a table", "合計", { id: "table", shape: { cellId: "cell" }, text: "合計" }],
  ])("finds %s", async (_what, query, place) => {
    expect(findSearchPlace(note, query)).toEqual(place);
    // 一覧の抜粋が見せている所と同じ所。
    const excerpt = await excerptOf(query);
    expect(excerpt && toIndexedText(place.text ?? place.formula!.tex)).toContain(excerpt?.match);
  });

  it("finds nothing once the words are gone, or when nothing was asked", () => {
    expect(findSearchPlace(note, "積分")).toBeNull();
    expect(findSearchPlace(note, "  ")).toBeNull();
  });
});
