import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page.js";

/**
 * 紙面の本文が、どのページでも 1 字も欠けず、2 度も出ないこと。ページ割りは測った高さと余白から段に入る量を決め、
 * 段からあふれた行は紙の下で切れて見えなくなる。数え方が描き方と 1px でも食い違うと、段の下端ちょうどに来た行が切れる
 * ので、紙の高さと前置きの行数を少しずつ変えて、境目のいろいろな場所に行を置く。長いブロックは測った行の切れ目で
 * 切り、同じ中身をずらして描くので、描いたときの折り返しが測ったときと違うと、切れ目の前後の字が消えるか 2 度出る。
 */
const COLUMN_COUNTS = [1, 2];
const PAGE_HEIGHTS_MM = [90, 96, 102, 106, 110, 118];
const FILLERS = [0, 1, 2, 5];

type Block = Record<string, unknown>;
const paragraph = (id: string, text: string): Block => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const heading = (id: string, text: string, level = 2): Block => ({ type: "heading", id, level, children: [{ type: "text", text }] });
const list = (id: string, texts: string[]): Block => ({
  type: "list",
  id,
  listType: "ordered",
  items: texts.map((text, index) => ({ type: "listItem", id: `${id}_${index}`, children: [{ type: "text", text }] })),
});
const box = (id: string, title: string, blocks: Block[]): Block => ({
  type: "boxBlock",
  id,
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
  blocks,
});
const section = (columns: Block[][]): Block => ({
  type: "layoutSection",
  id: "section",
  layout: { columnCount: columns.length, columnStartIds: columns.map((column) => column[0]!.id) },
  children: columns.flat(),
});
const problem = (rest: Block): Block => ({ type: "problem", id: "problem", tags: [], lead: [], prompt: [], hints: [], solution: [], ...rest });

const mixedLines = (name: string, count: number) => Array.from({ length: count }, (_, index) => (
  index % 3 === 1 ? heading(`${name}_h${index}`, `${name} の見出し ${index}`, (index % 3) + 1) : paragraph(`${name}_p${index}`, `${name} の行 ${index}`)
));
const shortItems = (count: number) => Array.from({ length: count }, (_, index) => `項目 ${index}`);
/** 見出しで始まる解答。 */
const solution = Array.from({ length: 14 }, (_, index) => (
  index % 2 === 0 ? heading(`solution_h${index}`, `解答の見出し ${index}`) : paragraph(`solution_p${index}`, `解答の行 ${index}`)
));

const MATERIALS: Record<string, Block[]> = {
  ...Object.fromEntries(["doublebox", "cornerbox"].map((styleId) => [
    `a framed problem (${styleId}) before a solution that starts with a heading`,
    [problem({ prompt: mixedLines("枠の中", 12), solution, frame: { enabled: true, styleId } })],
  ])),
  "a problem with a box and a list inside its frame": [
    problem({
      prompt: [
        paragraph("prompt", "枠の中の行"),
        box("box", "折り返して二行になる、とても長い囲み枠の見出しの文章を続けて書いておく", mixedLines("囲みの中", 8)),
        list("list", shortItems(6)),
      ],
      solution,
      frame: { enabled: true, styleId: "doublebox" },
    }),
  ],
  "a numbered problem whose lead runs onto the next pages": [
    problem({
      lead: [
        paragraph("lead", "ページをまたぐほど長い導入文をここに書いておく".repeat(24)),
        list("list", Array.from({ length: 12 }, (_, index) => `導入文の項目 ${index} はこのように折り返すほど長い文にしておく。`.repeat(3))),
      ],
      prompt: mixedLines("問題文", 4),
      numbering: { enabled: true, value: 12, fontSize: 20 },
    }),
  ],
  "a box and a list in a section with columns": [
    section([
      [paragraph("left", "左の列"), box("box", "折り返す囲み枠の見出し", mixedLines("囲みの中", 5))],
      [paragraph("right", "右の列"), heading("right_heading", "右の見出し"), list("list", shortItems(18))],
    ]),
    ...solution,
  ],
};

let viewerScript: string;

test.beforeAll(async () => {
  viewerScript = await bundleViewer();
});

test.beforeEach(async ({ page }) => {
  // どの教材も縮めずに入る幅。縮めた紙面では、読み取った幅に端数が付く。
  await page.setViewportSize({ width: 1400, height: 900 });
  await openViewerHost(page, '<div id="paper"></div>');
  await page.addScriptTag({ content: viewerScript });
});

for (const [name, blocks] of Object.entries(MATERIALS)) {
  for (const columnCount of COLUMN_COUNTS) {
    test(`every character is on paper once: ${name}, ${columnCount} column${columnCount > 1 ? "s" : ""}`, async ({ page }) => {
      const problems: string[] = [];
      let pageCount = 0;
      for (const pageHeightMm of PAGE_HEIGHTS_MM) {
        for (const fillers of FILLERS) {
          const content = [
            ...Array.from({ length: fillers }, (_, index) => paragraph(`filler_${index}`, `前置きの行 ${index}`)),
            ...blocks,
            paragraph("last", "最後の行"),
          ];
          await mountViewer(page, "paper", createDocument(content, { heightMm: pageHeightMm, columnCount }));
          const result = await inspectPaper(page);
          pageCount += result.pageCount;
          problems.push(...result.problems.map((found) => `${pageHeightMm}mm, ${fillers} fillers: ${found}`));
        }
      }

      // 1 枚に収まる教材では何も確かめられない。
      expect(pageCount).toBeGreaterThan(2 * PAGE_HEIGHTS_MM.length * FILLERS.length);
      expect(problems).toEqual([]);
    });
  }
}

// 枠付きの問題の段組の箇条書きが、段とページをまたぐ教材。WebKit で、切れ目の項目が消えるか 2 度出ていた。
for (const name of ["split-list-1", "split-list-2"]) {
  test(`every character is on paper once: ${name}.sigma`, async ({ page }) => {
    const material = JSON.parse(readFileSync(join(__dirname, "materials", `${name}.sigma`), "utf8")) as SigmaDocument;
    await mountViewer(page, "paper", material);

    const result = await inspectPaper(page);
    expect(result.pageCount).toBeGreaterThan(4);
    expect(result.problems).toEqual([]);
  });
}

/**
 * 行をちょうど埋める文は、折り返す幅が 1/64px 違うだけで行が増える。枠の有無・段の数・部品ごとに、折り返す幅が
 * 全角の字の幅のちょうど倍数になるように紙の幅を決めて、そういう文を並べる。
 */
const CHARACTER_PX = 16;
type CreateLines = (lineCount: number) => string;
const FITTED_BLOCKS: Record<string, (id: string, lines: CreateLines) => Block[]> = {
  paragraphs: (id, lines) => [2, 26, 3].map((count, index) => paragraph(`${id}_${index}`, lines(count))),
  "a list": (id, lines) => [list(id, Array.from({ length: 14 }, (_, index) => lines(1 + (index % 3))))],
  "a quote": (id, lines) => [{ type: "quote", id, blocks: [2, 18, 3].map((count, index) => paragraph(`${id}_${index}`, lines(count))) }],
  "a box": (id, lines) => [box(id, "題", [2, 9, 8].map((count, index) => paragraph(`${id}_${index}`, lines(count))))],
};
const FITTED_PLACES: Record<string, (blocks: Block[]) => Block[]> = {
  "in the body": (blocks) => blocks,
  "inside a frame": (blocks) => [problem({ prompt: blocks, frame: { enabled: true, styleId: "doublebox" } })],
  "beside a problem number": (blocks) => [problem({ lead: blocks, numbering: { enabled: true } })],
};
const FITTED_COLUMNS = [[1, 1], [2, 1], [3, 1], [1, 2], [1, 3], [2, 2]] as const;

for (const [placeName, place] of Object.entries(FITTED_PLACES)) {
  test(`every character is on paper once when lines fit exactly: ${placeName}`, async ({ page }) => {
    const problems: string[] = [];
    for (const [pageColumns, sectionColumns] of FITTED_COLUMNS) {
      for (const [blocksName, createBlocks] of Object.entries(FITTED_BLOCKS)) {
        const textColumns = pageColumns * sectionColumns;
        const create = (widthMm: number, charactersPerLine: number) => {
          const columns = Array.from({ length: sectionColumns }, (_, column) => (
            createBlocks(`fitted_${column}`, (lineCount) => fillText(lineCount * charactersPerLine, column))
          ));
          return createDocument(
            place(sectionColumns === 1 ? columns[0]! : [section(columns)]),
            { widthMm, heightMm: 110, columnCount: pageColumns },
          );
        };

        const roughWidthMm = 24 + 8 * (textColumns - 1) + 54 * textColumns;
        await mountViewer(page, "paper", create(roughWidthMm, 8));
        const roughWidthPx = await readWrapWidth(page);
        const charactersPerLine = Math.floor(roughWidthPx / CHARACTER_PX);
        for (const slackPx of [0, -1 / 64]) {
          const wrapWidthPx = charactersPerLine * CHARACTER_PX + slackPx;
          const name = `${pageColumns} columns, ${sectionColumns} in the section, ${blocksName}, ${wrapWidthPx}px`;
          await mountViewer(page, "paper", create(
            roughWidthMm + ((wrapWidthPx - roughWidthPx) * textColumns * 25.4) / 96,
            charactersPerLine,
          ));
          expect(Math.abs(await readWrapWidth(page) - wrapWidthPx), name).toBeLessThan(0.02);

          const result = await inspectPaper(page);
          expect(result.pageCount * pageColumns, name).toBeGreaterThan(1);
          problems.push(...result.problems.map((found) => `${name}: ${found}`));
        }
      }
    }
    expect(problems).toEqual([]);
  });
}

/**
 * 描いた紙面の文章を、測る層の文章と突き合わせる。返す問題は、切れずに見える回数が測る層にある回数と違う字、
 * 一部だけが見える字、測ったときと違う幅で折り返している文章。
 */
async function inspectPaper(page: Page) {
  return page.evaluate(() => {
    const texts = new Map<string, { count: number; measuredWidths: Set<number>; drawnWidths: Set<number>; whole: number[]; cut: number[] }>();
    const readTexts = (root: Element, read: (node: Text, wrapWidth: number) => void) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        // 続きの断片の、見せない問題番号は数えない。
        if (node.data.trim() && !node.parentElement!.closest(".is-continued")) {
          const block = node.parentElement!.closest("[data-sigma-doc-list-item-text], .print-paragraph, .print-heading, .print-box-title");
          read(node, (block ?? node.parentElement!).getBoundingClientRect().width);
        }
      }
    };

    readTexts(document.querySelector(".print-measure-layer")!, (node, wrapWidth) => {
      const zeros = () => Array.from({ length: node.data.length }, () => 0);
      const text = texts.get(node.data) ?? { count: 0, measuredWidths: new Set(), drawnWidths: new Set(), whole: zeros(), cut: zeros() };
      text.count += 1;
      text.measuredWidths.add(wrapWidth);
      texts.set(node.data, text);
    });

    const range = document.createRange();
    for (const layer of document.querySelectorAll(".print-page-content-layer")) {
      readTexts(layer, (node, wrapWidth) => {
        const text = texts.get(node.data)!;
        text.drawnWidths.add(wrapWidth);
        let top = -Infinity;
        let bottom = Infinity;
        for (let element = node.parentElement; element && !element.matches(".print-a4-page"); element = element.parentElement) {
          if (getComputedStyle(element).overflowY !== "visible") {
            const clip = element.getBoundingClientRect();
            top = Math.max(top, clip.top);
            bottom = Math.min(bottom, clip.bottom);
          }
        }
        for (let index = 0; index < node.data.length; index += 1) {
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          // 行の折り返しの字は、前の行の終わりにも幅 0 の矩形を持つ。
          const rect = Array.from(range.getClientRects()).at(-1);
          if (!rect) {
            continue;
          }
          const visibleHeight = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
          // 1.5px までは、行の箱の上下の、字の無いところ。
          if (visibleHeight >= rect.height - 1.5) {
            text.whole[index]! += 1;
          } else if (visibleHeight > 1.5) {
            text.cut[index]! += 1;
          }
        }
      });
    }

    const problems = [...texts].flatMap(([data, text]) => {
      const name = data.slice(0, 16);
      const missing = text.whole.filter((count) => count < text.count).length;
      const repeated = text.whole.filter((count) => count > text.count).length;
      const cut = text.cut.filter((count) => count > 0).length;
      const measured = [...text.measuredWidths];
      const widths = [...text.drawnWidths].filter((width) => !measured.some((candidate) => Math.abs(width - candidate) < 0.001));
      return [
        ...(missing + repeated + cut > 0 ? [`"${name}" missing ${missing}, repeated ${repeated}, cut ${cut}`] : []),
        ...(widths.length > 0 ? [`"${name}" measured at ${measured.join(", ")}px, drawn at ${widths.join(", ")}px`] : []),
      ];
    });
    return { pageCount: document.querySelectorAll(".print-a4-page").length, problems };
  });
}

/** 測る層で、`FITTED_BLOCKS` の最初の文章が折り返す幅。 */
async function readWrapWidth(page: Page) {
  return page.locator(".print-measure-layer").evaluate((layer) => {
    const block = layer.querySelector('[data-sigma-doc-id^="fitted_"]')!;
    const text = block.matches(".print-paragraph") ? block : block.querySelector("[data-sigma-doc-list-item-text], .print-paragraph")!;
    return text.getBoundingClientRect().width;
  });
}

/** 句読点の無い全角の文。行頭や行末に置けない字で折り返しが動かない。 */
function fillText(length: number, offset: number) {
  const characters = "漢字仮名交文章組版折返確認用例行幅段紙面測定描画同一値検査";
  return Array.from({ length }, (_, index) => characters[(index * 7 + length + offset) % characters.length]).join("");
}

function createDocument(
  content: Block[],
  { widthMm = 180, heightMm, columnCount }: { widthMm?: number; heightMm: number; columnCount: number },
): SigmaDocument {
  return {
    version: "2.0",
    docId: `doc_paper_pagination_${widthMm}_${heightMm}_${content.length}`,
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
      pageSize: { widthMm, heightMm },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
      flow: { type: "columns", columnCount, columnGapMm: 8 },
    },
  } as unknown as SigmaDocument;
}
