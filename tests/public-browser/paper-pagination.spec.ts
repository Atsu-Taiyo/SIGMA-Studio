import { expect, test, type Page } from "@playwright/test";
import { box, createDocument, fillText, heading, list, MATERIALS, paragraph, problem, readMaterial, section, type Block } from "./paper-materials.js";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page.js";

/**
 * 紙面の本文が、どのページでも 1 字も欠けず、2 度も出ないこと。ページ割りは測った高さと余白から段に入る量を決め、
 * 段からあふれた行は見えなくなる。数え方が描き方と 1px でも食い違うと、段の下端ちょうどに来た行が切れる
 * ので、紙の高さと前置きの行数を少しずつ変えて、境目のいろいろな場所に行を置く。長いブロックは測った行の切れ目で
 * 切り、同じ中身をずらして描くので、描いたときの折り返しが測ったときと違うと、切れ目の前後の字が消えるか 2 度出る。
 */
const COLUMN_COUNTS = [1, 2];
const PAGE_HEIGHTS_MM = [90, 96, 102, 106, 110, 118];
const FILLERS = [0, 1, 2, 5];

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

// split-list: 枠付きの問題の段組の箇条書きが、段とページをまたぐ。WebKit で、切れ目の項目が消えるか 2 度出ていた。
// numbered-columns: 番号付きの問題の段組が、短い英数字の語より狭い。語の右端が段の端で切れていた。
for (const name of ["split-list-1", "split-list-2", "numbered-columns-1", "numbered-columns-2"]) {
  test(`every character is on paper once: ${name}.sigma`, async ({ page }) => {
    await mountViewer(page, "paper", readMaterial(name));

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

/** 段に入りきらない語。途中で折り返し、1 字も入らないほど狭い段では、切らずに段の横へ出す。 */
const LONG_WORDS = ["SM-1", "Electroencephalographically", "ABCDEFGHIJ0123456789", "https://example.com/long/path?q=1234567890"];
const wordsFrom = (start: number) => [0, 1, 2].map((index) => `${LONG_WORDS[(start + index) % LONG_WORDS.length]}は長い語`).join(" ");
const LONG_WORD_BLOCKS: Record<string, (id: string) => Block[]> = {
  "paragraphs and headings": (id) => LONG_WORDS.flatMap((word, index) => [
    heading(`${id}_h${index}`, `${id} ${word}`, (index % 3) + 1),
    paragraph(`${id}_p${index}`, `${id} ${wordsFrom(index)}`),
  ]),
  "a list": (id) => [list(id, LONG_WORDS.map((_, index) => `${id}-${index}:${wordsFrom(index)}`))],
  "a quote": (id) => [{ type: "quote", id, blocks: [0, 1].map((index) => paragraph(`${id}_${index}`, `${id} ${wordsFrom(index)}`)) }],
  code: (id) => [{ type: "codeBlock", id, language: "text", children: [{ type: "text", text: `${id}=${LONG_WORDS.join("")}` }] }],
  "a box": (id) => [box(id, `${id} ${LONG_WORDS[1]} ${LONG_WORDS[2]}`, [
    paragraph(`${id}_text`, `${id} ${wordsFrom(0)}`),
    list(`${id}_list`, LONG_WORDS.map((_, index) => `${id}-${index}:${wordsFrom(index)}`)),
  ])],
};

for (const [placeName, place] of Object.entries(FITTED_PLACES)) {
  test(`every character is on paper once when words do not fit a column: ${placeName}`, async ({ page }) => {
    const problems: string[] = [];
    for (const [pageColumns, sectionColumns] of [[1, 3], [3, 1], [3, 2], [3, 3]] as const) {
      for (const [blocksName, createBlocks] of Object.entries(LONG_WORD_BLOCKS)) {
        const columns = Array.from({ length: sectionColumns }, (_, column) => createBlocks("abc"[column]!));
        await mountViewer(page, "paper", createDocument(
          place(sectionColumns === 1 ? columns[0]! : [section(columns)]),
          { heightMm: 130, columnCount: pageColumns },
        ));
        const result = await inspectPaper(page);
        problems.push(...result.problems.map((found) => `${pageColumns} columns, ${sectionColumns} in the section, ${blocksName}: ${found}`));
      }
    }
    expect(problems).toEqual([]);
  });
}

// 見出しの札が枠の上の縁にまたがる囲み枠。枠を切って描くと、札の上が切れていた。
test("the title plate on a box's top edge is whole when the box is split", async ({ page }) => {
  const problems: string[] = [];
  let splitCount = 0;
  for (const [place, fillers] of [["in the body", 0], ["in the body", 5], ["inside a frame", 0], ["inside a frame", 5]] as const) {
    for (const blocks of [[paragraph("tall", fillText(1_600, 0))], Array.from({ length: 9 }, (_, index) => paragraph(`part_${index}`, fillText(150 + index, index)))]) {
      const content = [
        ...Array.from({ length: fillers }, (_, index) => paragraph(`filler_${index}`, `前置きの行 ${index}`)),
        { ...box("plate", "定理", blocks), styleId: "itembox" },
      ];
      await mountViewer(page, "paper", createDocument(FITTED_PLACES[place]!(content), { heightMm: 130, columnCount: 1 }));
      const result = await inspectPaper(page);
      splitCount += result.pageCount > 1 ? 1 : 0;
      problems.push(...result.problems.map((found) => `${place}, ${fillers} fillers, ${blocks.length} blocks: ${found}`));
    }
  }
  expect(splitCount).toBe(8);
  expect(problems).toEqual([]);
});

// 途中で折り返せない長い数式は、段の間の中ほどで切れて、隣の段の字に重ならない。数式を隠しても、段の間の中ほどから先の画素が
// 変わらないことで確かめる (中ほどまでは、箱の右の影が切れないように切らない)。
test("a formula wider than its column does not cover the next column", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await mountViewer(page, "paper", readMaterial("long-formula"));
  const formula = page.locator(".print-flow-piece .inline-math-node");
  const formulaBox = (await formula.boundingBox())!;
  const columnBox = (await page.locator(".print-flow-piece", { has: page.locator(".inline-math-node") }).boundingBox())!;
  const neighborBox = (await page.locator(".print-flow-piece:not(.before-column) .print-paragraph").first().boundingBox())!;
  // 切らなければ、右の段の先頭の文に届く長さと高さ。
  expect(formulaBox.x + formulaBox.width).toBeGreaterThan(neighborBox.x + 16);
  expect(formulaBox.y).toBeLessThan(neighborBox.y + neighborBox.height);

  const columnEnd = Math.ceil((columnBox.x + columnBox.width + neighborBox.x) / 2) + 1;
  const capture = (left: number, right: number) => page.screenshot({
    clip: { x: left, y: formulaBox.y - 8, width: right - left, height: formulaBox.height + 16 },
  });
  const captureBoth = async () => [await capture(columnBox.x, columnEnd), await capture(columnEnd, neighborBox.x + neighborBox.width)] as const;
  const [columnWithFormula, neighborWithFormula] = await captureBoth();
  await formula.evaluate((element) => {
    element.style.visibility = "hidden";
  });
  const [columnWithout, neighborWithout] = await captureBoth();
  expect(columnWithFormula.equals(columnWithout)).toBe(false);
  expect(neighborWithFormula.equals(neighborWithout)).toBe(true);
});

// 測った後に中身の高さが変わったら (遅れて届いた書体や数式)、測り直してページを割り直す。
test("pages are laid out again when the content grows after the first measurement", async ({ page }) => {
  const content = [paragraph("first", "最初の行"), paragraph("grown", "伸びる行"), paragraph("last", "最後の行")];
  await mountViewer(page, "paper", createDocument(content, { heightMm: 130, columnCount: 1 }));
  await expect(page.locator(".print-a4-page")).toHaveCount(1);
  await page.addStyleTag({ content: '[data-sigma-doc-id="grown"] { padding-top: 330px !important; }' });
  await expect(page.locator(".print-a4-page")).toHaveCount(2);
  await expect(page.locator(".print-a4-page").nth(1).locator(`[data-sigma-doc-id="last"]`)).toBeVisible();
  expect((await inspectPaper(page)).problems).toEqual([]);
});

/**
 * 描いた紙面の文章を、測る層の文章と突き合わせる。返す問題は、切れずに見える回数が測る層にある回数と違う字、
 * 縦か横の一部だけが見える字、測ったときと違う幅で折り返している文章。
 */
async function inspectPaper(page: Page) {
  return page.evaluate(() => {
    const texts = new Map<string, { count: number; measuredWidths: Set<number>; drawnWidths: Set<number>; whole: number[]; cut: number[] }>();
    const readTexts = (root: Element, read: (node: Text, wrapWidth: number) => void) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (node.data.trim()) {
          const block = node.parentElement!.closest("[data-sigma-doc-list-item-text], .print-paragraph, .print-heading, .print-code, .print-box-title");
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
        let right = Infinity;
        let bottom = Infinity;
        let left = -Infinity;
        // 紙の外に出た字も見えない。縦だけを切る箱 (`overflow: visible clip`) があるので、向きごとに見る。
        for (let element = node.parentElement!; element.parentElement; element = element.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(element);
          const clip = element.getBoundingClientRect();
          if (overflowY !== "visible") {
            top = Math.max(top, clip.top);
            bottom = Math.min(bottom, clip.bottom);
          }
          if (overflowX !== "visible") {
            left = Math.max(left, clip.left);
            right = Math.min(right, clip.right);
          }
          // 分かれたブロックは、片の箱の高さに切って見せる (最初の片の上は切らない)。
          if (element.matches(".print-flow-piece.is-split")) {
            bottom = Math.min(bottom, clip.bottom);
            top = element.matches('[data-print-piece="0"]') ? top : Math.max(top, clip.top);
          }
          if (element.matches(".print-a4-page")) {
            break;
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
          const visibleWidth = Math.min(rect.right, right) - Math.max(rect.left, left);
          // 縦の 1.5px までは、行の箱の上下の、字の無いところ。
          if (visibleHeight >= rect.height - 1.5 && visibleWidth >= rect.width - 0.5) {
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
