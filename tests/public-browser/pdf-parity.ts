import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { openViewerHost } from "./viewer-page";

const STORAGE_KEY = "sigma-sdk-answer-share-document-v2";
export const PDF_PAGE_SELECTOR = ".preview-drawer .paged-surface-page";
export const PAPER_PAGE_SELECTOR = "#paper .print-a4-page";

/**
 * 見本のエディタで教材を開き、書き出しプレビューのページが確定するまで待つ。プレビューは、PDF に書き出すのと同じ
 * 紙面 (`PagedRenderSurface`) を描く。
 */
export async function openExportPreview(page: Page, material: SigmaDocument) {
  // ビューアは出力の設定を読まず、解答もヒントも出す。PDF も同じものを出す設定にする。
  const everything = { showSolutions: true, includeAnswers: true, showHints: true };
  const stored = JSON.stringify({ ...material, outputProfiles: { ...material.outputProfiles, teacher: everything } });
  await page.goto("/#/");
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, stored] as const);
  await page.goto("/#/editor/calculus-proof");
  await page.reload();
  await expect(page.locator(".page-flow [data-sigma-doc-id]").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート", exact: true }).hover();
  await page.getByRole("menuitem", { name: "PDFを書き出し", exact: true }).click();
  await expect(page.locator('.preview-drawer .paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 30_000 });
}

/**
 * ビューアのページを、PDF と同じ書体で開く。書体はビューアに入っていない (使う側が `.print-a4-page` に指定する) ので、
 * そのままではかなと英数字の幅が違い、折り返しから変わる。
 */
export async function openViewerHostWithPdfFont(page: Page, body: string, fontFamily: string) {
  const editorDist = dirname(createRequire(resolve(__dirname, "../../examples/editor-react19/package.json")).resolve("@sigma-studio/editor/styles.css"));
  const fontFaces = readFileSync(join(editorDist, "styles.css"), "utf8").match(/@font-face\s*\{[^}]*"M PLUS 1p"[^}]*\}/g) ?? [];
  expect(fontFaces.length).toBeGreaterThan(0);
  await openViewerHost(page, body);
  await page.route("http://viewer.test/assets/m-plus-*", (route) => (
    route.fulfill({ path: join(editorDist, "assets", new URL(route.request().url()).pathname.split("/").at(-1)!) })
  ));
  await page.addStyleTag({ content: `${fontFaces.join("\n")}\n.sigma-viewer :is(.print-a4-page, .print-measure-layer) { font-family: ${fontFamily} !important; }` });
}

/** 1 つの字が描かれた場所。`x`・`y` はページの左上からの紙面の px。 */
interface Glyph {
  char: string;
  page: number;
  x: number;
  y: number;
}

/** ブロックの ID と、その中の何文字目かから、見えている字を引く。 */
export interface PaperGlyphs {
  pageCount: number;
  fontFamily: string;
  blocks: Record<string, Record<number, Glyph[]>>;
  /** 図として置いた画像の左上と大きさ (ページごとに、上から)。 */
  images: string[];
}

/** 読み取りが 2 回続けて同じになるまで待つ (書体の読み込みとページ割りの後)。 */
export async function readSettledGlyphs(page: Page, pageSelector: string): Promise<PaperGlyphs> {
  await page.evaluate(() => document.fonts.ready);
  let previous = "";
  let glyphs: PaperGlyphs = { pageCount: 0, fontFamily: "", blocks: {}, images: [] };
  await expect.poll(async () => {
    glyphs = await readGlyphs(page, pageSelector);
    const current = JSON.stringify(glyphs);
    const settled = current === previous && glyphs.pageCount > 0;
    previous = current;
    return settled;
  }, { intervals: [200], timeout: 20_000 }).toBe(true);
  return glyphs;
}

/**
 * 見えている字を、ページごとに読む。分かれたブロックは、丸ごと描いたものを帯で切ってあるので、同じ字が何度も DOM に
 * 出る。帯の外の字は数えない。数式は KaTeX の見える側だけを読む。
 */
function readGlyphs(page: Page, pageSelector: string): Promise<PaperGlyphs> {
  return page.evaluate((selector) => {
    const papers = Array.from(document.querySelectorAll<HTMLElement>(selector));
    const blocks: PaperGlyphs["blocks"] = {};
    const images: string[] = [];
    papers.forEach((paper, pageIndex) => {
      const paperRect = paper.getBoundingClientRect();
      // `offsetWidth` は整数に丸まり、下へ行くほど位置がずれて見える。
      const scale = paperRect.width / Number.parseFloat(getComputedStyle(paper).width);
      images.push(...Array.from(paper.querySelectorAll(".overlay-shape img, .overlay-shape image, .print-page-overlay-layer image"), (image) => {
        const { left, top, width, height } = image.getBoundingClientRect();
        return { x: (left - paperRect.left) / scale, y: (top - paperRect.top) / scale, width: width / scale, height: height / scale };
      })
        .filter(({ y, height }) => y + height > 0 && y * scale < paperRect.height)
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .map(({ x, y, width, height }) => `${pageIndex + 1} ページ (${Math.round(x)}, ${Math.round(y)}) ${Math.round(width)}×${Math.round(height)}`));
      const offsets = new Map<Element, number>();
      const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement!;
        // 番号と、コードの続き (PDF の複製は ID を外す) は、ID の代わりに部品の名前で見分ける。
        const owner = parent.closest<HTMLElement>(".problem-number-marker, .print-problem-number, [data-box-source-id] .print-code, [data-sigma-doc-id]");
        if (!owner || parent.closest(".katex-mathml, style, svg, button") || !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
          continue;
        }
        // 1 つのブロックを描いた複製ごとに、頭から数える。
        let index = offsets.get(owner) ?? 0;
        const value = node.textContent!;
        for (let offset = 0; offset < value.length; offset += 1) {
          if (/[\s\u200b\ufeff\u2060]/u.test(value[offset])) {
            continue;
          }
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
          const rect = range.getBoundingClientRect();
          // 幅の無い字 (編集面だけにある印) は数えない。数えると、後ろの字の番号がずれる。
          if (rect.width === 0) {
            continue;
          }
          const own = index;
          index += 1;
          if (!isPainted(parent, (rect.top + rect.bottom) / 2, paper, scale)) {
            continue;
          }
          ((blocks[nameOf(owner)] ??= {})[own] ??= []).push({
            char: value[offset],
            page: pageIndex + 1,
            x: Math.round((rect.left - paperRect.left) / scale * 100) / 100,
            y: Math.round((rect.top - paperRect.top) / scale * 100) / 100,
          });
        }
        offsets.set(owner, index);
      }
    });
    const body = papers[0]?.querySelector("[data-sigma-doc-id]");
    return { pageCount: papers.length, fontFamily: body ? getComputedStyle(body).fontFamily : "", blocks, images };

    function nameOf(owner: HTMLElement): string {
      return owner.dataset.sigmaDocId
        ?? owner.closest<HTMLElement>("[data-box-source-id]")?.dataset.boxSourceId
        ?? `番号 ${owner.textContent!.trim()}`;
    }

    function isPainted(start: Element, y: number, paper: Element, scale: number): boolean {
      for (let element: Element | null = start; element && paper.contains(element); element = element.parentElement) {
        const style = getComputedStyle(element);
        const { top, bottom } = element.getBoundingClientRect();
        if ((element === paper || style.overflowY !== "visible") && (y < top || y > bottom)) {
          return false;
        }
        // 編集面の断片は、箱の高さではなく `clip-path` で下を切る。
        if (element.matches(".text-flow-box-fragment-source")) {
          const visibleHeight = Number.parseFloat(style.getPropertyValue("--text-flow-box-fragment-visible-height"));
          if (y > top + visibleHeight * scale) {
            return false;
          }
        }
        // ビューアの片は、見せる帯そのものが箱になっている。
        if (element.matches(".print-flow-piece.is-split") && (y < top || y > bottom)) {
          return false;
        }
      }
      return true;
    }
  }, pageSelector);
}

/**
 * 2 つの紙面で、ページか位置が違う字。ブロックごとに最初の 1 字だけを文にする。空なら一致。
 * `tolerancePx` が `Infinity` なら場所は見ず、同じ字が同じ数だけ出ていることだけを見る。
 */
export function diffGlyphs(pdf: PaperGlyphs, paper: PaperGlyphs, tolerancePx = 1): string[] {
  const differences: string[] = [];
  if (pdf.pageCount !== paper.pageCount) {
    differences.push(`ページ数: PDF ${pdf.pageCount} / ビューア ${paper.pageCount}`);
  }
  if (pdf.images.join() !== paper.images.join()) {
    differences.push(`図: PDF ${pdf.images.join("、") || "無し"} / ビューア ${paper.images.join("、") || "無し"}`);
  }
  for (const id of new Set([...Object.keys(pdf.blocks), ...Object.keys(paper.blocks)])) {
    const expected = pdf.blocks[id] ?? {};
    const actual = paper.blocks[id] ?? {};
    for (const index of new Set([...Object.keys(expected), ...Object.keys(actual)].map(Number))) {
      const from = expected[index] ?? [];
      const to = actual[index] ?? [];
      const same = from.length === to.length && from.every((glyph, position) => (
        glyph.char === to[position].char
        && (glyph.page === to[position].page || tolerancePx === Infinity)
        && Math.abs(glyph.x - to[position].x) <= tolerancePx
        && Math.abs(glyph.y - to[position].y) <= tolerancePx
      ));
      if (!same) {
        differences.push(`${id} の ${index} 字目: PDF ${describe(from)} / ビューア ${describe(to)}`);
        break;
      }
    }
  }
  return differences;
}

function describe(glyphs: readonly Glyph[]): string {
  return glyphs.map(({ char, page, x, y }) => `「${char}」${page} ページ (${x}, ${y})`).join(" と ") || "無し";
}

/** アプリの中の教材 (受入の教材・公式テンプレート) を、アプリの import の書き方のまま束ねて読む。 */
export async function loadAppModule<T>(entry: string): Promise<T> {
  const appRoot = resolve(__dirname, "../../apps/desktop");
  const result = await build({
    entryPoints: [resolve(appRoot, entry)],
    tsconfig: resolve(appRoot, "tsconfig.json"),
    bundle: true,
    format: "cjs",
    logLevel: "error",
    platform: "node",
    write: false,
  });
  const loaded = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0]!.text)(loaded, loaded.exports, createRequire(resolve(appRoot, "package.json")));
  return loaded.exports as T;
}
