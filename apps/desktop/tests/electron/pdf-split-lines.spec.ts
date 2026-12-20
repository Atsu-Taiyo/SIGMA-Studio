import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { inspectPdf, waitForEditorSettled, type PageImage } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * 書体を付けた問題の中のリスト・段落がページをまたいでも、保存した PDF に行が途中で切れて描かれない。
 *
 * 続きのページは、元のブロックの複製を切れ目の下から見せて描く。複製が問題の書体を受け取らないと
 * 行の高さが元と変わり、切れ目が行の途中に当たって、1 行が上下に分かれて 2 ページに描かれる。
 * DOM の位置ではなく、保存した PDF の画素で行を数える。
 */
test.use({ trace: "off", screenshot: "off" });

const FONT = '"Times New Roman", Times, "Hiragino Mincho ProN", "Noto Serif JP", serif';
/** どの行も同じ高さに描かれるように、漢字だけで組む。 */
const SENTENCE = "字下幅違折返位置変長項目文比較用本文行末切替";
const run = (text: string) => ({ type: "text" as const, text, fontFamily: FONT, fontSize: 10.5 });

function material(): SigmaDocument {
  return {
    version: "2.0", docId: "split_lines", metadata: { title: "split-lines" },
    content: [{
      type: "problem", id: "problem", tags: [], lead: [], hints: [],
      fontFamily: FONT,
      numbering: { enabled: false },
      areaLayout: { lead: { hidden: true } },
      prompt: [{
        type: "list", id: "split_list", listType: "ordered",
        items: Array.from({ length: 12 }, (_, index) => ({ type: "listItem", id: `item_${index}`, children: [run(SENTENCE.repeat(5))] })),
      }, { type: "paragraph", id: "split_text", children: [run(SENTENCE.repeat(50))] }],
      solution: [],
    } as SigmaBlock],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      preset: "custom", orientation: "portrait", pageSize: { widthMm: 180, heightMm: 110 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

/** 墨のある画素の行を、上下に続くかたまり (= 文字の 1 行) にまとめた高さ。 */
function inkRowHeights({ width, height, rgba }: PageImage): number[] {
  const heights: number[] = [];
  let current = 0;
  for (let y = 0; y <= height; y += 1) {
    let ink = false;
    for (let x = 0; y < height && x < width && !ink; x += 1) ink = rgba[(y * width + x) * 4] < 160;
    if (ink) current += 1;
    else if (current > 0) {
      heights.push(current);
      current = 0;
    }
  }
  return heights;
}

test("keeps every line whole where a list or a paragraph of a problem with its own font crosses pages", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const session = await openForParity(material(), "split_list");
  try {
    await waitForEditorSettled(session.page);
    const split = await session.page.evaluate(() => Array.from(
      document.querySelectorAll<HTMLElement>(".editor-canvas .editor-box-fragment-viewport"),
      (viewport) => viewport.dataset.boxSourceId,
    ));
    expect(new Set(split)).toEqual(new Set(["split_list", "split_text"]));
    const lineCount = await session.page.evaluate(() => {
      const tops = new Set<number>();
      for (const paragraph of document.querySelectorAll('.editor-canvas .page-flow [data-sigma-doc-id="split_list"] p, .editor-canvas .page-flow p[data-sigma-doc-id="split_text"]')) {
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        // 行末の見えない要素ではなく、文字の行だけを数える。
        for (const rect of range.getClientRects()) if (rect.width > 20) tops.add(Math.round(rect.top));
      }
      return tops.size;
    });

    const output = testInfo.outputPath("split-lines.pdf");
    await openPreviewAndExportTwice(session.app, session.page, output, testInfo.outputPath("split-lines-again.pdf"));
    const { pages } = await inspectPdf(readFileSync(output));
    const rows = pages.map((page, index) => {
      const image = page.image!;
      writeFileSync(testInfo.outputPath(`pdf-page-${index + 1}.png`), image.png);
      return inkRowHeights(image);
    });
    const all = rows.flat();
    const whole = all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)];
    expect(all.filter((height) => height < whole * 0.75), JSON.stringify(rows)).toEqual([]);
    expect(all).toHaveLength(lineCount);
  } finally {
    await session.close();
  }
});
