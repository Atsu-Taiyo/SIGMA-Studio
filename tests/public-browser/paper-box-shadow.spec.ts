import { expect, test } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page.js";

/**
 * 影付きの箱は、どの段にあっても右と下の影が切れない。数式のある段は、長い数式が隣の段に重ならないように段の右端の
 * 近くで切るので、そこで箱の右の影まで切れていた (右の段や、段が 1 つで紙の幅いっぱいの箱)。影の帯を撮り、影を
 * 消した箱と比べて、影が描かれていることを確かめる。ページや段をまたぐ箱は、PDF と同じく影を描かないので数えない。
 */
const SHADOW = { offsetPx: 4, color: "#c2410c" };

type Block = Record<string, unknown>;
const mathParagraph = (id: string): Block => ({
  type: "paragraph",
  id,
  children: [{ type: "text", text: "式 " }, { type: "mathInline", id: `${id}_m`, tex: String.raw`\dfrac{a+b}{c}`, display: "inline" }],
});
const shadowBox = (id: string): Block => ({
  type: "boxBlock",
  id,
  styleId: "fancybox",
  title: [{ type: "text", text: "鉄則" }],
  frame: {
    borderWidthPx: 1.4,
    borderColor: "#111111",
    borderStyle: "solid",
    backgroundColor: "#ffffff",
    cornerStyle: "sharp",
    paddingPx: { top: 10, right: 12, bottom: 10, left: 12 },
    decorations: [{ type: "shadow", offsetXPx: SHADOW.offsetPx, offsetYPx: SHADOW.offsetPx, blurPx: 0, spreadPx: 0, color: SHADOW.color }],
  },
  blocks: [mathParagraph(`${id}_p`)],
});

let viewerScript = "";

test.beforeAll(async () => {
  viewerScript = await bundleViewer();
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await openViewerHost(page, '<div id="paper"></div>');
  await page.addScriptTag({ content: viewerScript });
});

for (const columnCount of [1, 2]) {
  test(`the shadow of a box is drawn whole in every column, with ${columnCount} column${columnCount > 1 ? "s" : ""}`, async ({ page }) => {
    const content = Array.from({ length: 6 }, (_, index) => [mathParagraph(`p_${index}`), shadowBox(`box_${index}`)]).flat();
    await mountViewer(page, "paper", createDocument(content, columnCount));

    const boxes = page.locator(".print-flow-piece:not(.is-split) .print-box-block");
    const count = await boxes.count();
    expect(count).toBeGreaterThanOrEqual(4);
    const columns = new Set<number>();
    const clipped: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const box = boxes.nth(index);
      await box.scrollIntoViewIfNeeded();
      const column = await box.evaluate((element) => {
        const piece = element.closest<HTMLElement>(".print-flow-piece")!;
        const page = element.closest<HTMLElement>(".print-a4-page")!;
        return piece.offsetLeft < page.offsetWidth / 2 ? 0 : 1;
      });
      columns.add(column);
      const rect = (await box.boundingBox())!;
      // 箱の右の影と下の影の帯 (角を避ける)。
      const strips = {
        right: { x: rect.x + rect.width + 1, y: rect.y + SHADOW.offsetPx + 2, width: SHADOW.offsetPx - 2, height: rect.height - SHADOW.offsetPx - 4 },
        bottom: { x: rect.x + SHADOW.offsetPx + 2, y: rect.y + rect.height + 1, width: rect.width - SHADOW.offsetPx - 4, height: SHADOW.offsetPx - 2 },
      };
      const capture = async () => Object.fromEntries(await Promise.all(Object.entries(strips).map(async ([side, clip]) => [side, await page.screenshot({ clip })] as const)));
      const withShadow = await capture();
      await box.evaluate((element) => (element as HTMLElement).style.setProperty("--sigma-doc-box-shadow", "none"));
      const withoutShadow = await capture();
      await box.evaluate((element) => (element as HTMLElement).style.removeProperty("--sigma-doc-box-shadow"));
      for (const side of Object.keys(strips)) {
        if (withShadow[side]!.equals(withoutShadow[side]!)) clipped.push(`box ${index} (column ${column + 1}): ${side}`);
      }
    }
    // 段が 2 つなら、どちらの段にも箱がある。
    expect(columns.size).toBe(columnCount);
    expect(clipped).toEqual([]);
  });
}

function createDocument(content: Block[], columnCount: number): SigmaDocument {
  return {
    version: "2.0",
    docId: `doc_paper_box_shadow_${columnCount}`,
    metadata: { title: "Paper box shadow" },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "custom",
      orientation: "portrait",
      pageSize: { widthMm: 180, heightMm: 120 },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
      flow: { type: "columns", columnCount, columnGapMm: 8 },
    },
  } as unknown as SigmaDocument;
}
