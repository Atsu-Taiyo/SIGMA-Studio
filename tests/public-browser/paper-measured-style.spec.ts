import { expect, test } from "@playwright/test";
import { box, createDocument, heading, list, paragraph, problem, section, type Block } from "./paper-materials.js";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page.js";

/**
 * 紙面は、見えない層で測った行の切れ目で、別の場所に描いた同じブロックを切る。測る側だけ、または描く側だけに効く
 * 書体・大きさ・行の高さなどがあると、行の途中で切れる。ブロックの中の要素を 1 つずつ、計算後の値で突き合わせる。
 * 使う値を並べて選ぶと漏れるので、全部の値を比べ、描くときに変える値だけを除く。
 */
const DRAWN_DIFFERENTLY = [
  // 片は位置と外の余白を自分で持つ。
  /^margin-(top|bottom|block-start|block-end)$/,
  // 測る層は見えない (継がれる)。
  /^(visibility|pointer-events)$/,
  // 変数そのものは見えない。変数を使う値は、それぞれ比べている。
  /^--/,
  // 分かれた箱は影を描かない。
  /^box-shadow$/,
];
const SERIF = '"Noto Serif JP", "Hiragino Mincho ProN", serif';
const inline = (id: string): Block => ({
  type: "paragraph",
  id,
  children: [
    { type: "text", text: "太字", bold: true },
    { type: "text", text: "大きい字", fontSize: 14 },
    { type: "text", text: "と式" },
    { type: "mathInline", id: `${id}_math`, tex: "\\frac{1}{2}", display: "inline" },
    { type: "text", text: "を含む、折り返すほど長い段落の文章。".repeat(6) },
  ],
});
const everyBlock = (name: string): Block[] => [
  paragraph(`${name}_p`, "書体を付けた段落。".repeat(20)),
  heading(`${name}_h1`, "見出し", 1),
  heading(`${name}_h3`, "小さい見出し", 3),
  inline(`${name}_inline`),
  list(`${name}_list`, Array.from({ length: 8 }, (_, index) => `項目 ${index} は折り返すほど長い文にしておく。`.repeat(3))),
  { type: "quote", id: `${name}_quote`, blocks: [paragraph(`${name}_quoted`, "引用の段落。".repeat(16))] },
  { type: "codeBlock", id: `${name}_code`, language: "python", children: [{ type: "text", text: "a = 1\nb = 2\nc = 3" }] },
  box(`${name}_box`, "囲みの見出し", [paragraph(`${name}_boxed`, "囲みの中の段落。".repeat(16))]),
];
const styledProblem = (rest: Block) => problem({ fontFamily: SERIF, numbering: { enabled: true, value: 3, fontSize: 20 }, ...rest });

const MATERIALS: Record<string, Block[]> = {
  "a problem with its own font": [styledProblem({
    lead: everyBlock("lead"), prompt: everyBlock("prompt"), hints: everyBlock("hints"), solution: everyBlock("solution"),
  })],
  "a framed problem with its own font": [styledProblem({
    prompt: everyBlock("prompt"), solution: everyBlock("solution"), frame: { enabled: true, styleId: "doublebox" },
  })],
  "a problem with its own font, insets and columns": [styledProblem({
    prompt: [paragraph("before", "段組みの前"), section([everyBlock("left"), everyBlock("right")])],
    solution: everyBlock("solution"),
    areaLayout: { solution: { paddingPx: { top: 12, right: 12, bottom: 12, left: 12 } } },
  })],
  "body text": everyBlock("body"),
};

let viewerScript = "";
test.beforeAll(async () => {
  viewerScript = await bundleViewer();
});

for (const [name, content] of Object.entries(MATERIALS)) {
  for (const columnCount of [1, 2]) {
    test(`blocks are drawn with the style they were measured with: ${name}, ${columnCount} column(s)`, async ({ page }) => {
      await page.setViewportSize({ width: 1400, height: 900 });
      await openViewerHost(page, '<div id="paper"></div>');
      await page.addScriptTag({ content: viewerScript });
      const material = createDocument(content, { heightMm: 118, columnCount });
      // 見出しの番号も、測るときと描くときに同じものが付く (番号が付くのは問題の外の見出しだけ)。
      await mountViewer(page, "paper", { ...material, metadata: { ...material.metadata, headingNumbering: { enabled: true } } } as typeof material);
      expect(await page.locator("#paper .print-flow-piece .heading-number-prefix").count() > 0).toBe(name === "body text");

      const { compared, split, differences } = await page.evaluate((ignored) => {
        const skip = ignored.map((source) => new RegExp(source));
        const found = new Set<string>();
        let elements = 0;
        const pieces = Array.from(document.querySelectorAll<HTMLElement>("#paper .print-flow-piece > .print-flow-body"));
        for (const body of pieces) {
          const block = body.querySelector<HTMLElement>(":scope > [data-sigma-doc-id]")!;
          const id = block.dataset.sigmaDocId!;
          const source = document.querySelector<HTMLElement>(`#paper .print-measure-layer .print-flow-body > [data-sigma-doc-id="${id}"]`);
          if (!source) {
            found.add(`${id}: 測る層に無い`);
            continue;
          }
          const drawn = [block, ...block.querySelectorAll("*")];
          const measured = [source, ...source.querySelectorAll("*")];
          if (drawn.length !== measured.length) found.add(`${id}: 要素の数 ${measured.length} / ${drawn.length}`);
          drawn.forEach((element, index) => {
            const from = measured[index];
            if (!from) return;
            elements += 1;
            for (const pseudo of [null, "::before", "::after", "::marker"]) {
              const left = getComputedStyle(from, pseudo);
              const right = getComputedStyle(element, pseudo);
              for (const property of Array.from(right)) {
                if (skip.some((pattern) => pattern.test(property)) || left.getPropertyValue(property) === right.getPropertyValue(property)) continue;
                found.add(`${id} ${element.tagName}.${element.getAttribute("class") ?? ""}${pseudo ?? ""} ${property}: ${left.getPropertyValue(property)} / ${right.getPropertyValue(property)}`);
              }
            }
          });
        }
        return { compared: elements, split: document.querySelectorAll("#paper .print-flow-piece.is-split").length, differences: Array.from(found) };
      }, DRAWN_DIFFERENTLY.map(({ source }) => source));

      expect(compared).toBeGreaterThan(30);
      expect(split).toBeGreaterThan(1);
      expect(differences).toEqual([]);
    });
  }
}
