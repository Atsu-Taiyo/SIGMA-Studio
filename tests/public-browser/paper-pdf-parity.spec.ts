import { chromium, expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { createDocument, fillText, MATERIALS, paragraph, readMaterial, type Block } from "./paper-materials.js";
import {
  diffGlyphs,
  loadAppModule,
  openExportPreview,
  openViewerHostWithPdfFont,
  PAPER_PAGE_SELECTOR,
  PDF_PAGE_SELECTOR,
  readSettledGlyphs,
  type PaperGlyphs,
} from "./pdf-parity.js";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page.js";

/**
 * 公開ビューアの紙面が、アプリの PDF と同じページ割りになること。
 *
 * どちらも同じ計算 (`buildFlowModel` → `placeFlow` → `planFlowRender`) を使うが、計測する DOM は別に描く
 * (PDF は編集画面の DOM、ビューアは静的な DOM)。静的な側の余白や折り返しが 1px 違うだけで境目の行が隣のページへ移る
 * ので、見えている字を 1 つずつ、ページと位置で比べる。
 *
 * 教材は、編集画面の改ページの受入 (`apps/desktop/tests/e2e/pagination-corpus.spec.ts`) と同じもの、紙面の検査の教材、
 * 公式テンプレート。CI は組み合わせを間引いて流す。全部は `SIGMA_PAPER_PARITY=full` で流す (手元で約 6 分)。
 *
 * 比べない違いが 1 つある。
 * - 段より長い数式で始まる段落。編集画面は先頭にカーソル用の幅 0 の字を置くので、PDF では数式の前に空の行が 1 つ入る。
 */
const FULL = process.env.SIGMA_PAPER_PARITY === "full";
const SCENARIO_NAMES = ["problem", "framed", "quote", "box", "fullspan", "fullspanAfterFrame", "local", "nested", "breaks"] as const;
/** 公式テンプレートと、その中の図の数。 */
const TEMPLATE_IMAGE_COUNTS: Record<string, number> = {
  guided_examples: 0,
  stepped_examples: 0,
  keypoint_examples: 0,
  kyotsu_test: 1,
  todai: 0,
  kyodai: 0,
  english_reading: 0,
  english_grammar: 0,
  english_writing: 0,
};

interface Corpus {
  SCENARIOS: Record<string, (filler: number) => SigmaDocument["content"]>;
  FILLERS: number[];
  PAGE_HEIGHTS_MM: number[];
  corpusDocument(content: SigmaDocument["content"], heightMm: number, columnCount: number): SigmaDocument;
}
interface OfficialTemplates {
  listOfficialTemplates(): { id: string; document: SigmaDocument }[];
}

let viewerScript = "";

test.beforeAll(async () => {
  viewerScript = await bundleViewer();
});

for (const [index, name] of SCENARIO_NAMES.entries()) {
  for (const columnCount of FULL ? [1, 2] : [1 + (index % 2)]) {
    test(`the paper breaks pages like the exported PDF: ${name}, ${columnCount} column(s)`, async ({ page }) => {
      test.setTimeout(300_000);
      const corpus = await loadAppModule<Corpus>("tests/e2e/pagination-corpus-scenarios.ts");
      const differences: string[] = [];
      for (const heightMm of FULL ? corpus.PAGE_HEIGHTS_MM : [110]) {
        for (const filler of FULL ? corpus.FILLERS : [12]) {
          const material = corpus.corpusDocument(corpus.SCENARIOS[name]!(filler), heightMm, columnCount);
          const found = await comparePaperToPdf(page, material);
          differences.push(...found.map((difference) => `h=${heightMm} filler=${filler}: ${difference}`));
        }
      }
      expect(differences).toEqual([]);
    });
  }
}

// PDF の写し方だけで行がずれたことのある教材は、CI でも 1 つずつ流す。
const IN_CI = ["a problem with its own font", "a list whose items mix text sizes", "boxes with columns inside"];
for (const [name, blocks] of Object.entries(MATERIALS)) {
  if (FULL || IN_CI.includes(name)) {
    for (const columnCount of FULL ? [1, 2] : [2]) {
      test(`the paper breaks pages like the exported PDF: ${name}, ${columnCount} column(s)`, async ({ page }) => {
        test.setTimeout(120_000);
        const content = [
          ...Array.from({ length: 5 }, (_, filler) => paragraph(`filler_${filler}`, `前置きの行 ${filler}`)),
          ...blocks,
          paragraph("last", "最後の行"),
        ];
        expect(await comparePaperToPdf(page, createDocument(content, { heightMm: 118, columnCount }))).toEqual([]);
      });
    }
  }
}

if (FULL) {
  for (const name of ["split-list-1", "split-list-2", "numbered-columns-1", "numbered-columns-2"]) {
    test(`the paper breaks pages like the exported PDF: ${name}.sigma`, async ({ page }) => {
      test.setTimeout(120_000);
      expect(await comparePaperToPdf(page, readMaterial(name))).toEqual([]);
    });
  }
}

test("every official template is compared with the exported PDF", async () => {
  const { listOfficialTemplates } = await loadAppModule<OfficialTemplates>("src/lib/official-templates/index.ts");
  expect(listOfficialTemplates().map(({ id }) => id.replace("official_template_", "")).sort()).toEqual(Object.keys(TEMPLATE_IMAGE_COUNTS).sort());
});

for (const [name, imageCount] of Object.entries(TEMPLATE_IMAGE_COUNTS)) {
  test(`the paper breaks pages like the exported PDF: official template ${name}`, async ({ page, browserName }) => {
    test.setTimeout(120_000);
    // 約物の詰めと数式の高さはブラウザごとに違い、折り返しも変わる。ほかのブラウザでは、字が欠けないことを見る。
    const tolerancePx = browserName === "chromium" ? 1 : Infinity;
    const { listOfficialTemplates } = await loadAppModule<OfficialTemplates>("src/lib/official-templates/index.ts");
    const template = listOfficialTemplates().find(({ id }) => id === `official_template_${name}`);
    expect(template, name).toBeDefined();
    expect(await comparePaperToPdf(page, template!.document, { imageCount, tolerancePx })).toEqual([]);
  });
}

test("figures stay on their paragraphs like in the exported PDF", async ({ page }) => {
  test.setTimeout(120_000);
  expect(await comparePaperToPdf(page, createFigureDocument(), { imageCount: FIGURE_COUNT })).toEqual([]);
});

/**
 * 教材の書体が無いと、字の幅が変わって折り返しが増える。図は固定した段落と一緒に動き、ページをまたいでも、空けておいた
 * 場所に収まる (元の位置に残ると、下がってきた本文に重なる)。
 */
test("figures follow their paragraphs when another font wraps the text differently", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openViewerHost(page, '<div id="paper"></div>');
  await page.addScriptTag({ content: viewerScript });
  await mountViewer(page, "paper", createFigureDocument());
  const before = await readFigures(page);
  await page.addStyleTag({ content: ".print-flow-body { letter-spacing: 0.2em; }" });
  await expect.poll(async () => (await readFigures(page)).map(({ anchor }) => anchor)).not.toEqual(before.map(({ anchor }) => anchor));
  await expect.poll(async () => {
    const after = await readFigures(page);
    return after.map(({ offset, covered }) => ({ offset, covered }));
  }).toEqual(before.map(({ offset }) => ({ offset, covered: [] })));
  expect(before).toHaveLength(FIGURE_COUNT);
  expect(before.flatMap(({ covered }) => covered)).toEqual([]);
});

/** 教材の PDF とビューアの紙面を開き、ページか位置の違う字を返す。 */
async function comparePaperToPdf(
  page: Page,
  material: SigmaDocument,
  { imageCount = 0, tolerancePx = 1 }: { imageCount?: number; tolerancePx?: number } = {},
): Promise<string[]> {
  const pdf = await readPdfGlyphs(page, material);
  // 何も比べていないことが無いように。
  expect(Object.keys(pdf.blocks).length).toBeGreaterThan(2);
  expect(pdf.images).toHaveLength(imageCount);

  // どの教材も縮めずに入る幅。
  await openViewerHostWithPdfFont(page, '<div id="paper" style="width: 1400px"></div>', pdf.fontFamily);
  await page.addScriptTag({ content: viewerScript });
  await mountViewer(page, "paper", material);
  return diffGlyphs(pdf, await readSettledGlyphs(page, PAPER_PAGE_SELECTOR), tolerancePx);
}

/** アプリが PDF を作るのは Electron (Chromium) だけなので、WebKit・Firefox の紙面も Chromium の PDF と比べる。 */
async function readPdfGlyphs(page: Page, material: SigmaDocument): Promise<PaperGlyphs> {
  const read = async (pdfPage: Page) => {
    await openExportPreview(pdfPage, material);
    return readSettledGlyphs(pdfPage, PDF_PAGE_SELECTOR);
  };
  if (page.context().browser()?.browserType().name() === "chromium") return read(page);
  const browser = await chromium.launch();
  try {
    return await read(await browser.newPage({ baseURL: test.info().project.use.baseURL, locale: "ja-JP" }));
  } finally {
    await browser.close();
  }
}

const FIGURE_COUNT = 4;

/** 長い文のあとの段落に図を固定し、図の高さだけ空の行を置いた教材。 */
function createFigureDocument(): SigmaDocument {
  const groups = Array.from({ length: FIGURE_COUNT }, (_, index): Block[] => [
    paragraph(`text_${index}`, fillText(150 + index * 40, index)),
    paragraph(`host_${index}`, "図を固定した段落。"),
    ...Array.from({ length: 4 }, (_, line) => paragraph(`space_${index}_${line}`, "")),
  ]);
  const material = createDocument([...groups.flat(), paragraph("last", "最後の行")], { heightMm: 150, columnCount: 1 });
  const image = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" width="120" height="80"><rect width="120" height="80" fill="#c2410c"/></svg>').toString("base64")}`;
  return {
    ...material,
    pageLayout: {
      ...material.pageLayout,
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {
            image: { id: "image", type: "image", props: { w: 120, h: 80, name: "image.svg", isAnimated: false, mimeType: "image/svg+xml", src: image, fileSize: 1 } },
          },
          shapes: groups.map((_, index) => ({
            id: `figure_${index}`,
            type: "image",
            x: 0,
            y: 0,
            rotation: 0,
            anchor: { type: "block", blockId: `host_${index}`, dx: 60, dy: 36 },
            props: { w: 120, h: 80, assetId: "image" },
          })),
        },
      },
    },
  } as unknown as SigmaDocument;
}

/** 紙面の図ごとに、同じページの固定先の段落からのずれと、図に重なる字を読む。 */
function readFigures(page: Page) {
  return page.evaluate((selector) => Array.from(document.querySelectorAll(selector)).flatMap((paper) => {
    const hosts = Array.from(paper.querySelectorAll<HTMLElement>('.print-flow-piece [data-sigma-doc-id^="host_"]'));
    return Array.from(paper.querySelectorAll(".print-page-overlay-layer image"))
      .map((image) => image.getBoundingClientRect())
      .filter(({ top, bottom }) => bottom > paper.getBoundingClientRect().top && top < paper.getBoundingClientRect().bottom)
      .map((figure) => {
        const host = hosts.map((element) => ({ id: element.dataset.sigmaDocId!, rect: element.getBoundingClientRect() }))
          .filter(({ rect }) => rect.top < figure.top).at(-1);
        const covered = Array.from(paper.querySelectorAll<HTMLElement>(".print-flow-piece .print-paragraph")).filter((block) => {
          const range = document.createRange();
          range.selectNodeContents(block);
          return block.textContent!.trim() !== "" && Array.from(range.getClientRects()).some((rect) => (
            rect.left < figure.right - 1 && rect.right > figure.left + 1 && rect.top < figure.bottom - 1 && rect.bottom > figure.top + 1
          ));
        }).map((block) => block.dataset.sigmaDocId!);
        return {
          anchor: `${host?.id} ${Math.round(host?.rect.top ?? 0)}`,
          offset: host ? `${Math.round(figure.left - host.rect.left)}, ${Math.round(figure.top - host.rect.top)}` : "固定先が無い",
          covered,
        };
      });
  }), PAPER_PAGE_SELECTOR);
}
