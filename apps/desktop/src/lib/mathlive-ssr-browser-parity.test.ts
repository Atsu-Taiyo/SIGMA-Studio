// @vitest-environment happy-dom

import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import * as ssr from "mathlive/ssr";

import { DEFAULT_MATH_MACRO_SET } from "@/lib/math-macros";
import { toMathLivePreviewTex } from "@/lib/math-tex";
import { withMathLiveDefaultMacros } from "@/lib/mathlive-default-macros";

import { DRAWABLE_TEX, UNDRAWABLE_TEX } from "../../tests/helpers/math-tex-drawability";

type MathLive = Pick<typeof ssr, "convertLatexToMarkup" | "validateLatex">;

/**
 * 画面はブラウザ版の MathLive で描き、数式の検査は DOM の無い SSR 版を使う (vitest、Electron の main、
 * MCP サーバー。どれも `import` から `mathlive` を読むと package.json の exports の `node` 条件で SSR 版になる)。
 * 同じパッケージの2つの版が同じ判定をすることを確かめ、検査が画面と食い違わないことの前提を固定する。
 */
let browser: MathLive;

beforeAll(async () => {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve(), status: "loaded", add() {}, check: () => true, load: async () => [], addEventListener() {}, removeEventListener() {} },
  });
  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: class { state = "running"; async resume() {} },
  });
  const ssrEntry = import.meta.resolve("mathlive/ssr");
  const browserEntry = pathToFileURL(join(dirname(new URL(ssrEntry).pathname), "mathlive.mjs")).href;
  const browserBuild = await import(/* @vite-ignore */ browserEntry) as typeof import("mathlive");
  // 変換のたびにフォントと音を読みに行かせない (happy-dom に FontFace は無い)。
  browserBuild.MathfieldElement.fontsDirectory = null;
  browserBuild.MathfieldElement.soundsDirectory = null;
  browser = browserBuild;
});

const MATHLIVE_ERROR_CLASS_PATTERN = /class="[^"]*\bML__error\b/;

function judge(mathLive: MathLive, tex: string) {
  // 画面 (lib/math-tex.ts の renderMathMarkup) と同じ前処理とマクロで変換する。
  const markup = mathLive.convertLatexToMarkup(toMathLivePreviewTex(tex) || "\\square", {
    defaultMode: "math",
    macros: withMathLiveDefaultMacros(DEFAULT_MATH_MACRO_SET.mathLiveMacros),
  });
  return { issues: mathLive.validateLatex(tex), drawsWithoutError: !MATHLIVE_ERROR_CLASS_PATTERN.test(markup) };
}

describe("MathLive's SSR build judges TeX like the browser build the screen uses", () => {
  it.each([...Object.values(UNDRAWABLE_TEX), ...DRAWABLE_TEX])("%s", (tex) => {
    expect(judge(ssr, tex)).toEqual(judge(browser, tex));
  });

  it.each([
    String.raw`={}_{2n}\mathrm{C}_n`, String.raw`=_{n}\mathrm{P}_{r}`, String.raw`\frac{1}{2}{}_{5}\mathrm{C}_{2}`, String.raw`1+{}^{14}_{6}\mathrm{C}`,
  ])("and draws left scripts the same: %s", (tex) => {
    // どちらの版にも `scripts/patch-mathlive.mjs` の直しが入っている。
    const options = { defaultMode: "math" } as const;
    expect(ssr.convertLatexToMarkup(tex, options)).toBe(browser.convertLatexToMarkup(tex, options));
  });

  it("is not comparing a build with itself", () => {
    expect(browser.validateLatex).not.toBe(ssr.validateLatex);
  });
});
