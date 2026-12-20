import { expect, test, type Page } from "@playwright/test";
import { createDocument, paragraph, type Block } from "./paper-materials";
import { loadAppModule } from "./pdf-parity";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page";

/**
 * ページをまたぐ枠の線の太さ。
 *
 * またぐブロックは丸ごと描いて、ページごとに見せる帯だけを残す。帯とブロックの高さは別々に丸まるので、最後の帯を
 * ちょうどの高さで切ると、枠の位置しだいで下の線が細る (2px の線が 1px になる)。レイアウトの値には出ないので、
 * 画面を撮り、同じ場所に切らずに描いた枠と画素で比べる。
 */
const SCREENS = [{ scale: 1, width: 900 }, { scale: 2, width: 900 }, { scale: 3, width: 390 }] as const;
/** 上余白 (mm)。下の線の端数が変わる。どれか 1 つの位置だけなら、細らない枠がある。 */
const TOP_MARGINS_MM = [12, 12.08, 12.18] as const;
const LINE_COUNT = 20;
/** Firefox が 1 枚に撮れる高さ (32767 画素) に収める。 */
const BLOCKS_PER_SHOT = 8;

interface BoxStyle { id: string; frame: unknown }
interface BoxBlocks { BUILTIN_BOX_STYLES: readonly BoxStyle[]; createBoxBlock: (styleId: string, title: string) => Block }

let script = "";
let content: Block[] = [];

test.beforeAll(async () => {
  const [bundle, boxes] = await Promise.all([bundleViewer(), loadAppModule<BoxBlocks>("src/lib/box-blocks.ts")]);
  script = bundle;
  content = [
    // 見出しがグラデーションの枠は、ビューアがまだ受け付けない。
    ...boxes.BUILTIN_BOX_STYLES.filter(({ frame }) => !JSON.stringify(frame).includes("gradient(")).map(({ id }) => ({
      ...boxes.createBoxBlock(id, "見出し"),
      id,
      blocks: Array.from({ length: LINE_COUNT }, (_, index) => paragraph(`${id}_${index}`, `行 ${index}`)),
    })),
    {
      type: "codeBlock",
      id: "code",
      language: "text",
      children: [{ type: "text", text: Array.from({ length: LINE_COUNT * 2 }, (_, index) => `line ${index}`).join("\n") }],
    },
  ];
});

for (const { scale, width } of SCREENS) {
  test(`the bottom line of a split frame keeps its thickness (${width}px wide at ${scale}x)`, async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width, height: 800 } });
    await openViewerHost(page, '<div id="paper"></div>');
    await page.addScriptTag({ content: script });
    await page.addStyleTag({ content: "#paper[data-whole] .print-flow-piece[data-last-band] { clip-path: inset(0 -100vw -100vh -100vw) !important; }" });
    for (const top of TOP_MARGINS_MM) {
      for (let start = 0; start < content.length; start += BLOCKS_PER_SHOT) {
        const blocks = content.slice(start, start + BLOCKS_PER_SHOT);
        const material = createDocument(blocks, { heightMm: 110, columnCount: 1 });
        material.docId = `split-lines-${top}-${start}`;
        material.pageLayout!.marginsMm.top = top;
        await mountViewer(page, "paper", material);

        const bands = await markBands(page);
        const ends = bands.filter(({ last }) => last);
        expect(ends.map(({ id }) => id), "どの枠もページをまたぐ").toEqual(blocks.map(({ id }) => id));
        const drawn = await shoot(page, false);
        const whole = await shoot(page, true);

        const [lines, wholeLines] = await readInk(page, [drawn, whole], scale, ends.map(({ x, width: boxWidth, boxBottom }) => (
          { x: x - 2, y: boxBottom - 5, width: boxWidth + 4, height: 10 }
        )));
        const thinned = ends.flatMap(({ id }, index) => (
          lines[index].some((ink, row) => Math.abs(ink - wholeLines[index][row]) > 1)
            ? [`${id}: ${lines[index].join(" ")} / 切らないと ${wholeLines[index].join(" ")}`]
            : []
        ));
        expect(thinned, `上余白 ${top}mm`).toEqual([]);

        // 途中の帯は広げない。広げると、次のページの行の頭が紙の下に見える。縮小した紙面の端の、1 画素のにじみは数えない。
        const continued = bands.filter(({ last }) => !last);
        const [below] = await readInk(page, [drawn], scale, continued.map(({ x, width: boxWidth, bandBottom }) => (
          { x: x - 2, y: bandBottom + 2 / scale, width: boxWidth + 4, height: 8 }
        )));
        expect(continued.filter((_, index) => below[index].some((ink) => ink > 0)).map(({ id }) => id)).toEqual([]);
      }
    }
    await page.close();
  });
}

interface Band { id: string; last: boolean; x: number; width: number; bandBottom: number; boxBottom: number }

/** またいだブロックの帯を上から順に読み、それぞれの最後の帯に印を付ける。 */
function markBands(page: Page): Promise<Band[]> {
  return page.evaluate(() => {
    const pieces = Array.from(document.querySelectorAll<HTMLElement>("#paper .print-flow-piece.is-split"));
    const idOf = (piece?: HTMLElement) => piece?.querySelector<HTMLElement>("[data-sigma-doc-id]")!.dataset.sigmaDocId;
    return pieces.map((piece, index) => {
      const last = idOf(pieces[index + 1]) !== idOf(piece);
      piece.toggleAttribute("data-last-band", last);
      const box = piece.querySelector("[data-sigma-doc-id]")!.getBoundingClientRect();
      return {
        id: idOf(piece)!,
        last,
        x: box.left + scrollX,
        width: box.width,
        bandBottom: piece.getBoundingClientRect().bottom + scrollY,
        boxBottom: box.bottom + scrollY,
      };
    });
  });
}

async function shoot(page: Page, whole: boolean): Promise<string> {
  await page.locator("#paper").evaluate((paper, on) => paper.toggleAttribute("data-whole", on), whole);
  return (await page.screenshot({ fullPage: true })).toString("base64");
}

/** 画像ごと・範囲ごとに、画素の行の濃さ (白 0 〜 黒 255 の平均) を上から読む。範囲は CSS の px。 */
function readInk(
  page: Page,
  images: string[],
  scale: number,
  areas: { x: number; y: number; width: number; height: number }[],
): Promise<number[][][]> {
  return page.evaluate(([sources, ratio, rects]) => Promise.all(sources.map(async (source) => {
    const image = new Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    return rects.map((rect) => {
      const left = Math.max(0, Math.floor(rect.x * ratio));
      const width = Math.min(Math.ceil(rect.width * ratio), canvas.width - left);
      const height = Math.round(rect.height * ratio);
      const { data } = context.getImageData(left, Math.ceil(rect.y * ratio), width, height);
      return Array.from({ length: height }, (_, row) => {
        let ink = 0;
        for (let offset = row * width * 4; offset < (row + 1) * width * 4; offset += 4) {
          ink += 255 - (data[offset] + data[offset + 1] + data[offset + 2]) / 3;
        }
        return Math.round(ink / width);
      });
    });
  })), [images, scale, areas] as const);
}
