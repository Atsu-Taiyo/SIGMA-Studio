import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { ListNode, ParagraphNode, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { captureEditorPages, inspectPdf, waitForEditorSettled, type PdfTextItem } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * 項目の中で、入れ子のリストの後にも文を続ける (item 308。東大 2024 第3問の「ある時刻で P が次の
 * いずれかにいる。(箇条書き) ことを示せ。」)。続きの文は入れ子のリストの下に、項目の字下げのまま出る。
 * 編集画面と保存した PDF で同じ位置に来ることを、文字の位置で比べる。
 */

const text = (value: string) => [{ type: "text" as const, text: value }];
const paragraph = (id: string, value: string): ParagraphNode => ({ type: "paragraph", id, children: text(value) });

const LEAD = "ある時刻で P が次のいずれかにいる。";
const CASES = ["頂点 A にいる。", "辺 BC 上にいる。"];
const AFTER = "ことを示せ。";
const NEXT = "次の小問の文。";

function material(): SigmaDocument {
  const list: ListNode = {
    type: "list", id: "questions", listType: "ordered", markerStyle: "paren",
    items: [
      {
        type: "listItem", id: "q1", children: text(LEAD),
        continuations: [paragraph("q1_after", AFTER)],
        nested: [{
          type: "list", id: "q1_cases", listType: "bullet",
          items: CASES.map((value, index) => ({ type: "listItem" as const, id: `q1_case_${index}`, children: text(value) })),
        }],
        nestedAfter: [0],
      },
      { type: "listItem", id: "q2", children: text(NEXT) },
    ],
  };
  return { ...createBlankDocument("入れ子の後の文"), content: [paragraph("first", "第3問"), list] };
}

type Line = { str: string; x: number; top: number };

/** 編集画面の 1 ページ目で、各文の始まりの位置 (ページの左上から px)。 */
async function editorLines(page: Page): Promise<Line[]> {
  const { textRuns } = await captureEditorPages(page, [0], { captureImages: false });
  const runs = textRuns.get(0) ?? [];
  return [LEAD, ...CASES, AFTER, NEXT].map((value) => {
    const run = runs.find((candidate) => candidate.str.includes(value.slice(0, 4)));
    if (!run) throw new Error(`編集画面に「${value}」が無い`);
    return { str: value, x: run.chars?.[0]?.x ?? run.x, top: run.baselineY };
  });
}

/** 保存した PDF の 1 ページ目で、各文の始まりの位置 (px)。 */
function pdfLines(items: readonly PdfTextItem[]): Line[] {
  return [LEAD, ...CASES, AFTER, NEXT].map((value) => {
    const item = items.find((candidate) => candidate.str.includes(value.slice(0, 4)));
    if (!item) throw new Error(`PDF に「${value}」が無い`);
    return { str: value, x: item.x, top: item.baselineY };
  });
}

/** 文の並びと字下げ。続きの文は入れ子の下で、項目の文と同じ左端。入れ子は項目より右。 */
function expectTextAfterNested(lines: Line[], surface: string) {
  const [lead, caseA, caseB, after, next] = lines;
  expect(lines.map((line) => line.top), `${surface}: 上から ${lines.map((line) => line.str).join(" → ")} の順`)
    .toEqual([...lines.map((line) => line.top)].sort((a, b) => a - b));
  expect(caseB.top, `${surface}: 続きの文が入れ子の下`).toBeLessThan(after.top);
  expect(Math.abs(after.x - lead.x), `${surface}: 続きの文が項目の字下げのまま`).toBeLessThanOrEqual(2);
  expect(caseA.x, `${surface}: 入れ子は項目より右`).toBeGreaterThan(lead.x + 4);
  expect(Math.abs(next.x - lead.x), `${surface}: 次の項目の文も同じ字下げ`).toBeLessThanOrEqual(2);
}

test("text after a nested list stays under it, at the item's indent, in the editor and the saved PDF", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const opened = await openForParity(material(), "first");
  try {
    const { page, app } = opened;
    await waitForEditorSettled(page);
    // 写真を先に残す (直す前のビルドでも同じ手順で撮れるように)。
    const { images } = await captureEditorPages(page, [0]);
    writeFileSync(testInfo.outputPath("editor-page-1.png"), images.get(0)!.png);
    const editor = await editorLines(page);
    const order = await page.evaluate(() => {
      const item = document.querySelector('.page-flow [data-sigma-doc-id="q1"]')!.closest("li")!;
      return Array.from(item.children, (child) => (child.matches("ul, ol") ? "list" : child.getAttribute("data-sigma-doc-id")));
    });
    const output = testInfo.outputPath("text-after-nested.pdf");
    await openPreviewAndExportTwice(app, page, output, testInfo.outputPath("text-after-nested-again.pdf"));
    const saved = await inspectPdf(readFileSync(output));
    const first = saved.pages.find((item) => item.pageIndex === 0)!;
    writeFileSync(testInfo.outputPath("pdf-page-1.png"), first.image!.png);
    const pdf = pdfLines(first.textItems);

    // 編集画面の DOM でも、続きの文は入れ子のリストの後にある。
    expect(order).toEqual(["q1", "list", "q1_after"]);
    expectTextAfterNested(editor, "編集画面");
    expectTextAfterNested(pdf, "PDF");
    // 編集画面と PDF で、続きの文の位置が項目の文から同じだけ離れている。
    const offset = (lines: Line[]) => ({ x: lines[3].x - lines[0].x, y: lines[3].top - lines[0].top });
    expect(Math.abs(offset(pdf).x - offset(editor).x)).toBeLessThanOrEqual(2);
    expect(Math.abs(offset(pdf).y - offset(editor).y)).toBeLessThanOrEqual(3);
  } finally {
    await opened.close();
  }
});
