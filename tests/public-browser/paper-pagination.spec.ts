import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page.js";

/**
 * 紙面の本文が、どのページでも 1 行も欠けないこと。ページ割りは測った高さと余白から段に入る量を決め、段から
 * あふれた行は紙の下で切れて見えなくなる。数え方が描き方と 1px でも食い違うと、段の下端ちょうどに来た行が切れる
 * ので、紙の高さと前置きの行数を少しずつ変えて、境目のいろいろな場所に行を置く。
 */
const COLUMN_COUNTS = [1, 2];
const PAGE_HEIGHTS_MM = [90, 96, 102, 106, 110, 118];
const FILLERS = [0, 1, 2, 5];

type Block = Record<string, unknown>;
const paragraph = (id: string, text: string): Block => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const heading = (id: string, text: string, level = 2): Block => ({ type: "heading", id, level, children: [{ type: "text", text }] });
const mixedLines = (name: string, count: number) => Array.from({ length: count }, (_, index) => (
  index % 3 === 1 ? heading(`${name}_h${index}`, `${name} の見出し ${index}`, (index % 3) + 1) : paragraph(`${name}_p${index}`, `${name} の行 ${index}`)
));
/** 見出しで始まる解答。 */
const solution = Array.from({ length: 14 }, (_, index) => (
  index % 2 === 0 ? heading(`solution_h${index}`, `解答の見出し ${index}`) : paragraph(`solution_p${index}`, `解答の行 ${index}`)
));
const problem = (rest: Block): Block => ({ type: "problem", id: "problem", tags: [], lead: [], hints: [], solution, ...rest });

const box = (lines: number, title: string): Block => ({
  type: "boxBlock",
  id: "box",
  styleId: "fancybox",
  title: [{ type: "text", text: title }],
  frame: {
    borderWidthPx: 1.4,
    borderColor: "#111111",
    borderStyle: "solid",
    backgroundColor: "#ffffff",
    cornerStyle: "sharp",
    paddingPx: { top: 12, right: 14, bottom: 12, left: 14 },
  },
  blocks: mixedLines("囲みの中", lines),
});
const list = (items: number): Block => ({
  type: "list",
  id: "list",
  listType: "ordered",
  items: Array.from({ length: items }, (_, index) => ({
    type: "listItem",
    id: `item_${index}`,
    children: [{ type: "text", text: `項目 ${index}` }],
  })),
});

const MATERIALS: Record<string, Block[]> = {
  ...Object.fromEntries(["doublebox", "cornerbox"].map((styleId) => [
    `a framed problem (${styleId}) before a solution that starts with a heading`,
    [problem({ prompt: mixedLines("枠の中", 12), frame: { enabled: true, styleId } })],
  ])),
  "a problem with a box and a list inside its frame": [
    problem({ prompt: [paragraph("prompt", "枠の中の行"), box(8, "折り返して二行になる、とても長い囲み枠の見出しの文章を続けて書いておく"), list(6)], frame: { enabled: true, styleId: "doublebox" } }),
  ],
  "a box and a list in a section with columns": [
    {
      type: "layoutSection",
      id: "section",
      layout: { columnCount: 2, columnStartIds: ["left", "right"] },
      children: [paragraph("left", "左の列"), box(5, "折り返す囲み枠の見出し"), paragraph("right", "右の列"), heading("right_heading", "右の見出し"), list(18)],
    },
    ...solution,
  ],
};

let viewerScript: string;

test.beforeAll(async () => {
  viewerScript = await bundleViewer();
});

for (const [name, blocks] of Object.entries(MATERIALS)) {
  for (const columnCount of COLUMN_COUNTS) {
    test(`every line is whole on paper: ${name}, ${columnCount} column${columnCount > 1 ? "s" : ""}`, async ({ page }) => {
      await page.setViewportSize({ width: 1000, height: 900 });
      await openViewerHost(page, '<div id="paper"></div>');
      await page.addScriptTag({ content: viewerScript });

      const broken: string[] = [];
      let pageCount = 0;
      for (const pageHeightMm of PAGE_HEIGHTS_MM) {
        for (const fillers of FILLERS) {
          const content = [
            ...Array.from({ length: fillers }, (_, index) => paragraph(`filler_${index}`, `前置きの行 ${index}`)),
            ...blocks,
            paragraph("last", "最後の行"),
          ];
          await mountViewer(page, "paper", createDocument(content, pageHeightMm, columnCount));
          const result = await readLines(page);
          pageCount += result.pageCount;
          for (const text of collectTexts(content)) {
            const lines = result.lines[text] ?? [];
            if (lines.length === 0 || lines.some(({ whole, cut }) => whole !== 1 || cut > 0)) {
              broken.push(`${pageHeightMm}mm, ${fillers} fillers: "${text}" ${JSON.stringify(lines)}`);
            }
          }
        }
      }

      // 1 枚に収まる教材では何も確かめられない。
      expect(pageCount).toBeGreaterThan(2 * PAGE_HEIGHTS_MM.length * FILLERS.length);
      expect(broken).toEqual([]);
    });
  }
}

/**
 * 紙面にある文字ごとに、折り返した各行が、切れずに見える回数 (`whole`) と一部だけ見える回数 (`cut`) を数える。
 * 長いブロックは、同じ中身を何度も描いて別の行を見せるので、行ごとに数える。
 */
async function readLines(page: Page) {
  return page.evaluate(() => {
    const lines: Record<string, Array<{ whole: number; cut: number }>> = {};
    for (const layer of document.querySelectorAll(".print-page-content-layer")) {
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        let top = -Infinity;
        let bottom = Infinity;
        for (let element = node.parentElement; element && !element.matches(".print-a4-page"); element = element.parentElement) {
          if (getComputedStyle(element).overflowY !== "visible") {
            const clip = element.getBoundingClientRect();
            top = Math.max(top, clip.top);
            bottom = Math.min(bottom, clip.bottom);
          }
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        const counts = (lines[node.data] ??= []);
        for (const [index, rect] of Array.from(range.getClientRects()).entries()) {
          const count = (counts[index] ??= { whole: 0, cut: 0 });
          const visibleHeight = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
          // 1.5px までは、行の箱の上下の、字の無いところ。
          if (visibleHeight >= rect.height - 1.5) {
            count.whole += 1;
          } else if (visibleHeight > 1.5) {
            count.cut += 1;
          }
        }
      }
    }
    return { pageCount: document.querySelectorAll(".print-a4-page").length, lines };
  });
}

function collectTexts(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(collectTexts);
  }
  if (!value || typeof value !== "object") {
    return [];
  }
  const node = value as Block;
  return node.type === "text" ? [node.text as string] : Object.values(node).flatMap(collectTexts);
}

function createDocument(content: Block[], pageHeightMm: number, columnCount: number): SigmaDocument {
  return {
    version: "2.0",
    docId: `doc_paper_pagination_${pageHeightMm}_${content.length}`,
    metadata: { title: "Paper pagination" },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "custom",
      orientation: "portrait",
      pageSize: { widthMm: 180, heightMm: pageHeightMm },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
      flow: { type: "columns", columnCount, columnGapMm: 8 },
    },
  } as unknown as SigmaDocument;
}
