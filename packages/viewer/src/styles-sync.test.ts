import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import postcss, { type Root, type Rule } from "postcss";
import { describe, expect, it } from "vitest";

/**
 * The viewer used to carry a hand-written copy of every document-surface rule in
 * `apps/desktop/src/app/globals.css`. Nothing kept the two in sync, so the copy rotted
 * (`.print-image` / `.print-graph2d` were missing entirely and 59 of 171 selectors had drifted).
 *
 * The copy is gone: both hosts now `@import` `apps/desktop/src/app/document-surface.css`.
 * These tests keep it that way.
 */

const SHARED_IMPORT_SPECIFIER = "../../../apps/desktop/src/app/document-surface.css";
/** 紙面の値 (`--doc-*`) の定義。共有の文書面が var() で読むので、その前に読む。 */
const VALUES_IMPORT_SPECIFIER = "../../../apps/desktop/src/app/document-surface-values.css";

const sourceRoot = import.meta.dirname;
const viewerCssPath = path.join(sourceRoot, "styles.css");
const sharedCssPath = path.resolve(sourceRoot, SHARED_IMPORT_SPECIFIER);
const distCssPath = path.resolve(sourceRoot, "../dist/styles.css");

const viewerCss = readFileSync(viewerCssPath, "utf8");
const sharedCss = readFileSync(sharedCssPath, "utf8");
const valuesCss = readFileSync(path.resolve(sourceRoot, VALUES_IMPORT_SPECIFIER), "utf8");

/**
 * Selectors the viewer deliberately re-declares after the shared import. Every entry needs a
 * reason: an unexplained duplicate is exactly the drift this file exists to prevent. The
 * `unregistered`/`stale` assertions below keep this list honest in both directions.
 */
const INTENTIONAL_OVERRIDES: Record<string, string> = {
  ".print-a4-page":
    "埋め込みビューアは紙面に影を落とし、背景/文字色を公開変数 --sigma-viewer-paper / --sigma-viewer-ink から取る",
  ".print-page-overlay-layer":
    "読み取り専用ビューアでは図形レイヤの操作を完全に殺す (pointer-events / user-select)",
  ".page-running-overlay-preview": "同上 (ヘッダー/フッターの図形プレビュー)",
  ".print-page-overlay-layer svg": "同上",
  ".page-running-region": "ビューアにはエディタ側の文字色コンテキストが無いので既定色を与える",
};

function parse(css: string): Root {
  return postcss.parse(css);
}

function isInsideKeyframes(rule: Rule): boolean {
  let parent: Rule["parent"] = rule.parent;
  while (parent) {
    if (parent.type === "atrule" && /keyframes$/i.test(parent.name)) {
      return true;
    }
    parent = "parent" in parent ? (parent.parent as Rule["parent"]) : undefined;
  }
  return false;
}

function normalize(selector: string): string {
  return selector.trim().replace(/\s+/g, " ");
}

/** `packages/viewer/scripts/build.mjs` prefixes every selector with `.sigma-viewer `. */
function unscope(selector: string): string {
  return normalize(selector).replace(/^\.sigma-viewer\s+/, "");
}

function selectorsOf(css: string, options: { unscope: boolean }): string[] {
  const found: string[] = [];
  parse(css).walkRules((rule) => {
    if (isInsideKeyframes(rule)) {
      return;
    }
    for (const selector of rule.selectors) {
      found.push(options.unscope ? unscope(selector) : normalize(selector));
    }
  });
  return found;
}

const sharedSelectors = new Set(selectorsOf(sharedCss, { unscope: false }));
const viewerSelectors = selectorsOf(viewerCss, { unscope: true });

describe("viewer styles are derived from the shared document surface", () => {
  it("imports apps/desktop/src/app/document-surface.css", () => {
    expect(viewerCss).toContain(`@import "${SHARED_IMPORT_SPECIFIER}";`);
  });

  it("does not silently redefine a selector the shared file already owns", () => {
    const unregistered = [
      ...new Set(
        viewerSelectors.filter(
          (selector) =>
            sharedSelectors.has(selector) && !(selector in INTENTIONAL_OVERRIDES),
        ),
      ),
    ].sort();
    expect(unregistered).toEqual([]);
  });

  it("keeps the intentional-override list free of stale entries", () => {
    const viewerSelectorSet = new Set(viewerSelectors);
    const stale = Object.keys(INTENTIONAL_OVERRIDES)
      .filter(
        (selector) => !sharedSelectors.has(selector) || !viewerSelectorSet.has(selector),
      )
      .sort();
    expect(stale).toEqual([]);
  });
});

describe("the shared document surface stays compatible with the viewer build", () => {
  // `packages/viewer/scripts/build.mjs` rewrites every selector to live under `.sigma-viewer`.
  // Each construct below survives that rewrite in a way that breaks the embedding host.
  it("declares no CSS variables on :root (the viewer supplies its own)", () => {
    const rootSelectors = selectorsOf(sharedCss, { unscope: false }).filter((selector) =>
      /^(?::root|html|body)(?=$|[\s>+~.#:[])/i.test(selector),
    );
    expect(rootSelectors).toEqual([]);
  });

  it("uses no leading `*` selector (build.mjs turns it into `.sigma-viewer *`)", () => {
    // `.foo > *` is fine — it keeps its ancestor. A selector that *starts* with `*` would be
    // rewritten to `.sigma-viewer *`, which no longer matches `.sigma-viewer` itself.
    const universal = selectorsOf(sharedCss, { unscope: false }).filter((selector) =>
      /^\*(?=$|[\s>+~.#:[])/.test(selector),
    );
    expect(universal).toEqual([]);
  });

  it("contains no @media print / @page / @import", () => {
    const atRules: string[] = [];
    parse(sharedCss).walkAtRules((atRule) => {
      if (/^(?:page|import)$/i.test(atRule.name)) {
        atRules.push(`@${atRule.name} ${atRule.params}`.trim());
      }
      if (/^media$/i.test(atRule.name) && /\bprint\b/.test(atRule.params)) {
        atRules.push(`@media ${atRule.params}`);
      }
    });
    expect(atRules).toEqual([]);
  });

  it("defines the document values only on :root, which build.mjs turns into .sigma-viewer", () => {
    const valueSelectors = selectorsOf(valuesCss, { unscope: false });
    expect(valueSelectors).toEqual([":root"]);
    const declarations: string[] = [];
    parse(valuesCss).walkDecls((declaration) => {
      declarations.push(declaration.prop);
    });
    expect(declarations.length).toBeGreaterThan(0);
    expect(declarations.filter((property) => !/^--(?:shadow-)?doc-/.test(property))).toEqual([]);
  });

  it("scopes every rule under .sigma-viewer once bundled", () => {
    // Mirrors the guard in build.mjs: a selector that cannot be scoped would leak out of the
    // embedded viewer. Attribute-only selectors are fine — they get the descendant prefix.
    const unscopable = selectorsOf(sharedCss, { unscope: false }).filter((selector) =>
      /^:(?:root|host)/i.test(selector),
    );
    expect(unscopable).toEqual([]);
  });
});

describe("the built viewer stylesheet", () => {
  it("keeps every tan(atan2()) inside calc() when it has been built", () => {
    // 流す形の図を縮める比は tan(atan2()) で作る。古い Safari は calc() の外の tan(atan2()) を 0 にする
    // (WebKit Bug 263000) ので、esbuild が関数 1 つだけの calc() を外さないよう `* 1` を付けている。
    let distCss: string;
    try {
      distCss = readFileSync(distCssPath, "utf8");
    } catch {
      return;
    }
    const prefixes = [...distCss.matchAll(/(.{0,5})tan\(atan2\(/g)].map((match) => match[1]);
    expect(prefixes.length).toBeGreaterThan(0);
    expect(prefixes.filter((prefix) => prefix !== "calc(")).toEqual([]);
  });
});

describe("viewer stylesheet size", () => {
  // Guard against the tempting regression of `@import`-ing all of globals.css (~380KB / 18k lines)
  // instead of the document surface: the embedded viewer bundle would grow ~10x.
  // 0.469.2 (2969786): authored CSS is 72,849 bytes. Since 2a6fa62 the shared
  // surface gained 4,904 bytes for nested box scoping, rounded split frames,
  // corner fill geometry and choice-marker parity. These are document styles,
  // not desktop chrome. Keep only 879 bytes of headroom; dist stays at 128 KiB.
  // globals.css (約 380KB) を丸ごと import すると手書き分が一気に 8 倍以上になるので手前で止める。
  // splitbox の 2 欄の見出し (`titleSplit` の grid) で約 1.6KB 増えたので 78KiB へ上げた。
  // 問題の枠線 (角付きの作り直しと、自作SVG枠の9分割描画) で約 3.1KB 増えたので 76KiB へ上げた。
  // 印刷・埋め込み viewer も同じ枠を描くので、共有面に置くほかない。
  // 箱の自作枠 (問題と同じ9分割と、印刷の断片で開いた辺の切り落とし) で約 1.5KB 増えたので 80KiB へ上げた。
  // Native underline variants (wavy/dotted/double, including the math wave stroke), compact text
  // frames and the no-wrap rule for imported rows add about 3.6 KB of shared document styles that the
  // print output and the embedded viewer must also draw, so they cannot live in the app-only CSS.
  // Allow 4 KiB for them (84 KiB) while keeping the generated CSS cap unchanged.
  // 囲み文字に下線を引く規則 (囲みの区間は inline-flex で run の下線が届かないので区間自身が引き、
  // 枠の下に線の分の余白を足す) で約 1.8KB 増えた。印刷・viewer も同じ下線を描くので 86KiB へ上げた。
  // 図中テキストの段落下余白 (`.overlay-text-shape-content` を既存の `spaceAfterPx` 3 規則へ足した)
  // で約 0.3KB 増えた。印刷・viewer も同じ余白を描くので 87KiB へ上げた。
  // 番号の寸法・罫線・文字位置、領域の明示余白、ゼロ幅数式の規則は印刷と viewer も共有する。
  // 約 4 KiB の文書用スタイルを加えたため手書き分を 91 KiB にする。dist の 128 KiB は維持する。
  // リストの (a)/(i) 番号の @counter-style 4つと字下げの既定 (印刷・viewer も同じ番号と字下げを描く) で
  // 約 1.9KB 増えたので 94KiB へ上げた。dist の 128 KiB は維持する。
  // 参考書型のタイトルと問題番号の配置は出力でも共有する。配布CSSの上限は128 KiB。
  // 流す形 (`@sigma-studio/viewer/server` の `.sigma-doc-flow`: 区切りの見出し・図の幅・数式の元の
  // TeX を隠す規則・狭い幅で段組を縦に積む規則) で約 2.3KB 増えたので 98KiB へ上げた。dist の 128 KiB は維持する。
  // 紙面の値を document-surface-values.css の --doc-* へ移し、共有の文書面を値を var() で読む形にした
  // (デザインの検査を共有の文書面にも掛けるため)。定義のファイル (約 5.6KB) も手書き分に数え、
  // var() の名前と、要素ごとの教材の設定から求める行の理由つきの例外 (16 行) で約 12KB 増えたので 108KiB へ上げた。
  // 流す形と紙面の値の両方が入って約 109.5KB になったので 112KiB へ上げた。
  // リストの丸数字 (①〜㊿) の @counter-style (印刷・viewer も同じ番号を描く) で約 0.8KB 増えたので 113KiB へ上げた。
  // 数式の直後の「、」を行頭へ送らない包み (`.inline-math-glue`、編集面・印刷・viewer が共有) で
  // 約 0.6KB 増え、上限を超えたので 114KiB へ上げた。
  // ページを拡大した WebKit・Firefox で流す形の図の SVG だけが倍率ぶん大きく描かれる直し (紙面での幅の登録と、
  // WebKit だけの幅の補正) と、WebKit で下線の中の分数・根号の行の高さを戻す規則で約 0.5KB 増えたので 115KiB へ上げた。
  // 囲みの中の段組みの余白 (編集画面・PDF と同じ 2px) で約 0.2KB 増え、残りが無かったので 116KiB へ上げた。
  const MAX_AUTHORED_CSS_BYTES = 116 * 1024;
  const MAX_DIST_CSS_BYTES = 128 * 1024;

  it("keeps the authored CSS (viewer + shared document surface and its values) small", () => {
    const authoredBytes = Buffer.byteLength(viewerCss) + Buffer.byteLength(sharedCss) + Buffer.byteLength(valuesCss);
    expect(authoredBytes).toBeLessThan(MAX_AUTHORED_CSS_BYTES);
  });

  it("never imports globals.css wholesale", () => {
    // dist の実測ガードは dist が無い checkout では回らないので、肥大化の入口そのものを塞ぐ。
    const imports = [...viewerCss.matchAll(/@import\s+"([^"]+)"/g)].map((match) => match[1]);
    expect(imports).toEqual([
      "katex/dist/katex.min.css",
      "mathlive/static.css",
      VALUES_IMPORT_SPECIFIER,
      SHARED_IMPORT_SPECIFIER,
    ]);
  });

  it("keeps the built dist/styles.css small when it has been built", () => {
    let distBytes: number | null = null;
    try {
      distBytes = statSync(distCssPath).size;
    } catch {
      distBytes = null;
    }
    if (distBytes === null) {
      // `pnpm run viewer:build` has not run in this checkout; the authored-size guard above still
      // applies. Nothing to assert here.
      return;
    }
    expect(distBytes).toBeLessThan(MAX_DIST_CSS_BYTES);
  });
});
