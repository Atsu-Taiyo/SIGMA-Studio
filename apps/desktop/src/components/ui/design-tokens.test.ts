import { readdirSync, readFileSync as readSource } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readStylesheet as readFileSync } from "../../../tests/helpers/read-stylesheet";

import { SPACE_TOKENS } from "./layout";

/** DESIGN.md の冒頭 (YAML) から、`colors:` のような1段のトークン表を読む。 */
function designTokens(section: string): Map<string, string> {
  const design = readFileSync(new URL("../../../../../DESIGN.md", import.meta.url), "utf8");
  const frontMatter = design.split(/^---$/m)[1] ?? "";
  const body = new RegExp(`^${section}:\\n((?:  .*\\n)+)`, "m").exec(frontMatter)?.[1] ?? "";
  return new Map(
    [...body.matchAll(/^  ([\w-]+): "?([^"\n]+)"?$/gm)].map(([, name, value]) => [name, value.trim()]),
  );
}

/** :root に書かれたカスタムプロパティの値。 */
function rootCustomProperties(): Map<string, string> {
  const css = ["../../app/globals.css", "../../app/palette.css"]
    .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const properties = new Map<string, string>();
  for (const [, block] of css.matchAll(/^:root\s*\{([^}]*)\}/gm)) {
    for (const [, name, value] of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) properties.set(name, value.trim());
  }
  return properties;
}

/** 注釈を除いたアプリ全体の CSS (globals.css から @import をたどったもの)。 */
function appCss(): string {
  return readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** `selector { … }` の規則 (本文と CSS の中の位置)。同じセレクタの規則が複数あれば全部。 */
function rulesOf(css: string, selector: string): { at: number; body: string }[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...css.matchAll(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, "g"))].map((match) => ({ at: match.index, body: match[1] }));
}

/** z-index の値を数にする。数・`var(--z-…)`・`calc(var(--z-…) ± n)` を :root の値でたどる。 */
function resolveZIndex(value: string, root: Map<string, string>): number {
  const trimmed = value.trim();
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  const token = /^var\((--[\w-]+)\)$/.exec(trimmed);
  if (token) return resolveZIndex(root.get(token[1]) ?? "", root);
  const offset = /^calc\(var\((--[\w-]+)\)\s*([+-])\s*(\d+)\)$/.exec(trimmed);
  if (offset) {
    const base = resolveZIndex(root.get(offset[1]) ?? "", root);
    return offset[2] === "+" ? base + Number(offset[3]) : base - Number(offset[3]);
  }
  throw new Error(`z-index を数にできません: ${value}`);
}

describe("design tokens", () => {
  it("keeps every DESIGN.md color, spacing and radius token defined in CSS with the same value", () => {
    // DESIGN.md says CSS is the source of truth. A token that exists only in the document (as
    // `tooltip-surface` and the Pro yellows once did) cannot be used by `design-system/color-token`.
    const properties = rootCustomProperties();
    const expectations: Array<[string, string, string]> = [
      ...[...designTokens("colors")].map(([name, value]): [string, string, string] => [name === "primary" ? "--primary-500" : `--${name}`, value, name]),
      ...[...designTokens("rounded")].map(([name, value]): [string, string, string] => [`--radius-${name}`, value, name]),
      ...[...designTokens("spacing")].map(([name, value]): [string, string, string] => [name.startsWith("content-width") ? `--${name}` : `--space-${name}`, value, name]),
    ];

    expect(expectations.length).toBeGreaterThan(40);
    for (const [property, value, name] of expectations) {
      const actual = properties.get(property);
      expect(actual, `${name} → ${property}`).toBeDefined();
      // 青の薄い段階は color-mix() で導くので、値は文書の近似と比べない。
      if (actual && !actual.startsWith("color-mix(")) expect(actual.toLowerCase(), `${name} → ${property}`).toBe(value.toLowerCase());
    }
  });

  it("defines every typed spacing token in the global theme", () => {
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

    for (const token of SPACE_TOKENS) {
      expect(css).toContain(`--space-${token}:`);
    }
  });

  it("defines the shared surface tokens documented by the UI system", () => {
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

    for (const token of [
      "radius-control",
      "radius-round",
      "radius-panel",
      "radius-dialog",
      "shadow-floating",
      "z-page-floating",
      "z-modal",
      "z-modal-nested",
      "z-tooltip",
    ]) {
      expect(css).toContain(`--${token}:`);
    }
  });

  it("keeps icon-only buttons circular through the shared round token", () => {
    // AIチャットの送信・「＋」も含め、アイコンだけのボタンは共通の IconButton が丸める。
    const buttonCss = readFileSync(new URL("./Button.module.css", import.meta.url), "utf8");
    const globalCss = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

    expect(buttonCss).toMatch(
      /\.button\[data-icon-only="true"\]\s*\{[^}]*border-radius:\s*var\(--radius-round\);/,
    );
    expect(globalCss).not.toMatch(/\.ai-chat-(?:icon|send)-button\s*[,{]/);
  });

  it("paints only the destructive confirm button red before hover", () => {
    // `DESIGN.md` (Components > Buttons): `danger` stays neutral until hover so that a row of delete
    // buttons does not shout, but the button that finally confirms a deletion is red from the start.
    const css = readFileSync(new URL("./Button.module.css", import.meta.url), "utf8");
    const danger = /\.button\[data-tone="danger"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const solid = /\.button\[data-tone="danger-solid"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const solidHover = /\.button\[data-tone="danger-solid"\]:hover:not\(:disabled\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(danger).toContain("background: var(--background);");
    expect(danger).not.toContain("var(--danger)");
    expect(solid).toContain("background: var(--danger);");
    expect(solid).toContain("border-color: var(--danger);");
    expect(solid).toContain("color: var(--background);");
    expect(solidHover).toMatch(/background:\s*color-mix\(in srgb, var\(--danger\)/);
  });

  it("gives the chat usage popover its own surface now that menus get theirs from Menu", () => {
    // `.ai-chat-model-menu` lost its surface when the chat menus moved onto `Menu`; the usage
    // popover is still a ToolbarPopover and must not render transparent over the chat.
    const globalCss = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    const popover = /\.ai-chat-usage-popover\s*\{([^}]*)\}/.exec(globalCss)?.[1] ?? "";

    expect(popover).toContain("background: var(--background);");
    expect(popover).toContain("border: 1px solid var(--border-subtle);");
    expect(popover).toContain("box-shadow: var(--shadow-floating);");
  });

  it("keeps a closed Disclosure from taking a row even when its content is a grid", () => {
    // Radix Collapsible leaves the closed content in the DOM with `hidden`; a caller's
    // `display: grid` would otherwise beat `hidden` and add an empty gap.
    const css = readFileSync(new URL("./Disclosure.module.css", import.meta.url), "utf8");

    expect(css).toMatch(/\.root > \.content\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  });

  it("wraps an exclusive choice in a soft grey face rather than a heavier border", () => {
    // `DESIGN.md` (Components > Selection): 選択中は濃い枠線でなく薄いグレーの面。A thicker border on selection
    // would also move the card, since the unselected state already reserves 1px.
    const css = readFileSync(new URL("./ChoiceGroup.module.css", import.meta.url), "utf8");
    const selected = /\.option\[data-selected="true"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(selected).toContain("background: var(--surface-muted);");
    expect(selected).not.toMatch(/border-width|border:\s/);
    // The face is not the only signal: the card also takes a border colour and a text-colour step,
    // so the state survives being seen without colour.
    expect(selected).toContain("border-color: var(--border-subtle);");
    expect(selected).toContain("color: var(--text-primary);");
  });

  it("keeps the choice card's resting label readable and its focus ring visible", () => {
    const css = readFileSync(new URL("./ChoiceGroup.module.css", import.meta.url), "utf8");
    const base = /\.option\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const focus = /\.option:focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    // `--text-muted` (#8a8a8a) at 11px is ~3:1 — below the 4.5:1 AA floor for the primary label of
    // an interactive control. `--text-secondary` (#555) is what the sibling pickers use.
    expect(base).toContain("color: var(--text-secondary);");
    // A ring mixed down to a pale tint cannot carry the focus indicator on its own, and arrow keys
    // move focus onto the already-grey selected card — so it has to be a solid accent.
    expect(focus).toContain("outline: var(--outline-focus);");
    expect(rootCustomProperties().get("--outline-focus")).toBe("2px solid var(--accent)");
  });

  it("wraps a long choice label instead of clipping it", () => {
    // 300px panel / 4 columns leaves ~56px per card: `折れ線グラフ` and `Scatter plot` both need
    // more, and `DESIGN.md` (Typography > Overflow) prescribes wrapping rather than an ellipsis.
    const css = readFileSync(new URL("./ChoiceGroup.module.css", import.meta.url), "utf8");
    const label = /\.label\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(label).not.toContain("text-overflow");
    expect(label).not.toContain("nowrap");
  });

  it("keeps the choice card on shared spacing and radius tokens, with no shadow", () => {
    const css = readFileSync(new URL("./ChoiceGroup.module.css", import.meta.url), "utf8");
    const option = /\.option\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(option).toContain("border-radius: var(--radius-control);");
    expect(option).toMatch(/padding:\s*var\(--space-[a-z0-9]+\)/);
    expect(css).not.toContain("box-shadow");
  });

  it("leaves no chart settings rule reaching for a token the theme never defines", () => {
    // `var(--color-text-muted, #6b7280)` reads as a token but always falls through to the literal,
    // which is a different grey from `--text-muted` and outside the monochrome scale.
    const globalCss = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

    // Scoped to the chart-settings rules this WI touched, and to *reads* of the name: a whole-file
    // ban would also fire the day someone legitimately defines such a token.
    for (const rule of [".chart-settings-source", ".chart-settings-source.broken", ".chart-settings-hint"]) {
      const body = new RegExp(`\\${rule}\\s*\\{([^}]*)\\}`).exec(globalCss)?.[1] ?? "";
      expect(body, rule).not.toMatch(/var\(--color-[a-z-]+/);
      expect(body, rule).toMatch(/color:\s*var\(--(text-secondary|danger)\);/);
    }
  });

  it("draws one focus treatment on text fields: the accent border and the shared ring", () => {
    // 同じ詳細度の :focus が2つあると、後の outline が `outline: none` を上書きし、輪と枠が二重に出る。
    const css = readFileSync(new URL("./TextField.module.css", import.meta.url), "utf8");
    const blocks = [...css.matchAll(/\.field:focus[\w-]*\s*\{([^}]*)\}/g)];

    expect(blocks).toHaveLength(1);
    expect(blocks[0][1]).toContain("border-color: var(--border-field-focus);");
    expect(blocks[0][1]).toContain("outline: none;");
    expect(blocks[0][1]).toContain("box-shadow: var(--shadow-field-focus);");
    expect(rootCustomProperties().get("--border-field-focus")).toBe("var(--accent)");
    expect(rootCustomProperties().get("--shadow-field-focus")).toBe("var(--shadow-focus-ring)");
  });

  it("takes the frame of every field being written in from those two tokens, which the iPad quiets in one place", () => {
    // 書き込む欄は `:focus`・`:focus-within` で書き、押すだけの部品は `:focus-visible` で書いている。
    const src = new URL("../../", import.meta.url);
    const sheets = readdirSync(fileURLToPath(src), { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".css"));
    const framed = sheets.flatMap((path) => {
      const css = readSource(new URL(path, src), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
        .filter(([, selector, body]) => /:focus(?:-within)?(?![\w-])/.test(selector) && /(?:border(?:-color)?|box-shadow|outline):[^;]*var\(--/.test(body))
        .map(([, selector, body]) => ({ rule: `${path}: ${selector.trim().replace(/\s+/g, " ")}`, body }));
    });

    expect(framed.filter(({ body }) => /var\(--(?:border|shadow)-field-focus\)/.test(body)).length).toBeGreaterThanOrEqual(9);
    expect(framed.filter(({ body }) => /var\(--(?:accent|primary-\d+|shadow-focus-ring|outline-focus)\)/.test(body)).map(({ rule }) => rule)).toEqual([]);
  });

  it("lets no screen resize a shared part with a rule as strong as the part's own", () => {
    // 共通部品の `[data-size]` と同じ強さの規則は、CSS をまとめる順番しだいで勝ったり負けたりする
    // (囲み枠の設定は、同じ中身のまま 1040px と 1000px を行き来した)。大きさは部品の `size` で選ぶ。
    const src = new URL("../../", import.meta.url);
    const sheets = readdirSync(fileURLToPath(src), { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".module.css") && !path.startsWith("components/ui/"));
    const resized = sheets.flatMap((path) => {
      const css = readSource(new URL(path, src), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      return [...css.matchAll(/([^{};]+)\{/g)].flatMap(([, selectors]) => selectors.split(","))
        .filter((selector) => /^\s*\.[\w-]+\[data-size[^\]]*\]\s*$/.test(selector))
        .map((selector) => `${path}: ${selector.trim()}`);
    });

    expect(sheets.length).toBeGreaterThan(40);
    expect(resized).toEqual([]);
  });

  it("keeps modal stacking on shared tokens instead of feature-level overrides", () => {
    const globalCss = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    const modalCss = readFileSync(new URL("./Modal.module.css", import.meta.url), "utf8");
    const root = rootCustomProperties();

    expect(rulesOf(modalCss, ".backdrop")[0].body).toContain("z-index: var(--z-modal);");
    expect(rulesOf(modalCss, '.backdrop[data-layer="nested"]')[0].body).toContain("z-index: var(--z-modal-nested);");
    expect(resolveZIndex("var(--z-modal-nested)", root)).toBeGreaterThan(resolveZIndex("var(--z-modal)", root));
    expect(globalCss).not.toMatch(/\.ai-chat-room-dialog-backdrop[^{}]*\{[^}]*z-index:/);
  });

  it("keeps every dialog header compact, in one place", () => {
    const modalCss = readFileSync(new URL("./Modal.module.css", import.meta.url), "utf8");
    const header = rulesOf(modalCss, ".header")[0].body;

    // 上下12px (下は線の1pxを含む) + 30px の × = 54px。見出しの行と × を同じ1行にそろえる。
    expect(header).toContain("padding: var(--space-md) var(--space-lg) calc(var(--space-md) - 1px) var(--space-xl);");
    expect(header).toContain("align-items: flex-start;");
    expect(rulesOf(modalCss, ".title")[0].body).toContain("line-height: 24px;");
    // 線の場所はいつも取り、見えるのは本文を送っている間と、余白を持たない本文の上だけ。
    expect(header).toContain("border-bottom: 1px solid transparent;");
    expect(rulesOf(modalCss, '.header:has(+ .body:is([data-scrolled], [data-padding="none"]))')[0].body).toContain("border-bottom-color: var(--border-subtle);");
    // × の見た目は30px (枠線の内側は28px) のまま、押せる範囲を44px四方にする。
    const [top, right, bottom, left] = /inset: -(\d+)px -(\d+)px -(\d+)px -(\d+)px;/.exec(rulesOf(modalCss, ".close::after")[0].body)!.slice(1).map(Number);
    expect([28 + left + right, 28 + top + bottom]).toEqual([44, 44]);
    // 画面ごとの見出しの上書きを残さない。
    expect(appCss()).not.toMatch(/(?:dialog|modal)[^{},]*(?:-head\b|> header)[^{}]*\{/u);
  });

  it("keeps cards left floating over the page below dialogs opened later", () => {
    // 固定した AI の実行中カードやヘッダーの設定カードを紙面に残したまま用紙設定などを開いても、
    // ダイアログ (共通の Modal は --z-modal) と画面全体を覆う画像の拡大表示がカードを覆う。
    const css = appCss();
    const root = rootCustomProperties();
    const modalCss = readFileSync(new URL("./Modal.module.css", import.meta.url), "utf8");
    const zIndexOf = (selector: string) => {
      const values = rulesOf(css, selector).flatMap(({ body }) => [...body.matchAll(/z-index:\s*([^;]+);/g)].map((match) => match[1]));
      expect(values, selector).not.toHaveLength(0);
      return Math.max(...values.map((value) => resolveZIndex(value, root)));
    };

    expect(modalCss).toContain("z-index: var(--z-modal);");
    const dialog = resolveZIndex("var(--z-modal)", root);
    const lightbox = zIndexOf(".ai-activity-image-lightbox");
    for (const card of [".ai-run-anchor-card", ".page-running-options-card"]) {
      expect(zIndexOf(card), card).toBeLessThan(dialog);
      expect(zIndexOf(card), card).toBeLessThan(lightbox);
    }
  });

  it("leaves the top right corner to the round button of the handwriting tools, and lets popovers cover it", () => {
    // 丸いボタンが上に重なると、コメントの操作の「…」や、検索の「次へ」「閉じる」を押せない。
    const root = rootCustomProperties();
    const css = appCss();
    const button = rulesOf(css, ".app-shell .notebook-activate")[0].body;
    // 出力の紙面を開いている間に隠す決まり (印刷用) も同じ要素にあるので、重なりの順を書いた決まりから選ぶ。
    const paper = rulesOf(css, ".workspace-persistent-grid").filter(({ body }) => body.includes("z-index:")).at(-1)!.body;
    const buttonCss = readFileSync(new URL("./Button.module.css", import.meta.url), "utf8");
    const railCss = readFileSync(new URL("../editor/CommentRail.module.css", import.meta.url), "utf8");
    const popover = /\bzIndex = (\d+),/.exec(readFileSync(new URL("../editor/ToolbarPopover.tsx", import.meta.url), "utf8"))![1];
    /** `top: calc(var(--editor-chrome-height) + …)` の、道具列の下端からの距離 (px)。 */
    const below = (body: string) => [.../top:\s*calc\(var\(--editor-chrome-height\)([^;]*)\);/.exec(body)![1].matchAll(/\+ (?:var\((--[\w-]+)\)|(\d+)px)/g)]
      .reduce((sum, [, token, length]) => sum + Number.parseInt(token ? root.get(token)! : length, 10), 0);
    const size = Number(/width:\s*(\d+)px;/.exec(rulesOf(buttonCss, '.button[data-icon-only="true"]')[0].body)![1]);

    const layer = (body: string) => resolveZIndex(/z-index:\s*([^;]+);/.exec(body)![1], root);
    expect(layer(button)).toBeGreaterThan(layer(paper));
    expect(layer(button)).toBeLessThan(Number(popover));
    expect(below(rulesOf(railCss, ":global(.notebook-activate) ~ .rail")[0].body)).toBeGreaterThanOrEqual(below(button) + size);
  });

  it("keeps what floats at the top right clear of the opened pocket, and of the history beside the paper", () => {
    // 避けないと、「ポケットを閉じる」と、過去の版の「×」に丸いボタンが重なって、どちらも押せない。
    const css = appCss();
    const railCss = readFileSync(new URL("../editor/CommentRail.module.css", import.meta.url), "utf8");
    const button = rulesOf(css, ".app-shell .notebook-activate")[0].body;
    const rail = rulesOf(railCss, ".rail")[0].body;
    const belowButton = rulesOf(railCss, ":global(.notebook-activate) ~ .rail")[0].body;
    for (const body of [button, rail, belowButton]) {
      expect(body).toMatch(/top:\s*calc\(var\(--editor-chrome-height\) \+ var\(--editor-pocket-height\) \+ /);
    }
    for (const body of [button, rail]) expect(body).toMatch(/right:\s*calc\(var\(--right-dock-column, 0px\) \+ /);
    // 過去の版は本文の中の列なので、サイドバーと同じ名前で、その列の幅を伝える。
    const history = rulesOf(css, ".app-shell:has(> .workspace.ai-sidebar-open)")[0].body;
    const [, least, width] = /minmax\((\d+px), (var\(--ai-sidebar-width\))\);/.exec(rulesOf(css, ".workspace.ai-sidebar-open")[0].body)!;
    expect(history).toContain(`--right-dock-column: max(${least}, ${width});`);
    // 畳んだポケットのチップも、残った紙面の真ん中に置く。
    expect(rulesOf(css, '.app-shell:has(> .workspace.ai-sidebar-open) > [data-pocket-root][data-phase="collapsed"]')[0].body)
      .toContain("margin-right: var(--right-dock-column);");
  });

  it("ends the chip of the display filter before the round button, however narrow the paper is", () => {
    const root = rootCustomProperties();
    const css = appCss();
    /** `calc(… - var(--x) - 34px)` の、引いている長さの合計 (px)。 */
    const lengths = (value: string) => [...value.matchAll(/(?:var\((--space-[\w-]+)\)|\b(\d+)px)/g)]
      .reduce((sum, [, token, length]) => sum + Number.parseInt(token ? root.get(token)! : length, 10), 0);
    const chip = rulesOf(css, '.app-shell[data-pocket="collapsed"] .problem-display-chip')[0].body;
    const fromMiddle = lengths(/translate:\s*calc\(50% \+ ([^;]+)\);/.exec(chip)![1]);
    const room = lengths(/max-width:\s*calc\(50% - ([^;]+)\);/.exec(chip)![1]);
    const button = rulesOf(css, ".app-shell .notebook-activate")[0].body;
    const inset = lengths(/right:\s*calc\(var\(--right-dock-column, 0px\) \+ ([^;]+)\);/.exec(button)![1]);
    const buttonCss = readFileSync(new URL("./Button.module.css", import.meta.url), "utf8");
    const size = Number(/width:\s*(\d+)px;/.exec(rulesOf(buttonCss, '.button[data-icon-only="true"]')[0].body)![1]);
    // チップは真ん中の線から始まり、右端は、紙面の右端から (room - fromMiddle) だけ手前になる。
    expect(room - fromMiddle).toBeGreaterThan(inset + size);
  });

  it("keeps a chosen comment clear of the faded edge of the list", () => {
    const railCss = readFileSync(new URL("../editor/CommentRail.module.css", import.meta.url), "utf8");
    const list = rulesOf(railCss, ".list")[0].body;
    const faded = rulesOf(railCss, '.list[data-more-below="true"]')[0].body;
    const room = rootCustomProperties().get(/scroll-padding-bottom:\s*var\((--[\w-]+)\);/.exec(list)![1])!;
    expect(Number.parseInt(room, 10)).toBeGreaterThanOrEqual(Number(/#000 calc\(100% - (\d+)px\)/.exec(faded)![1]));
  });

  it("keeps the yellow adjustment handle a diamond over the round point handle", () => {
    // 調整ハンドルの要素には .overlay-point-handle も付く。調整ハンドル側で角丸を決めないと、
    // 点ハンドルの丸 (radius-round) が効いて、45度回したひし形が丸に見える。
    const css = appCss();
    const radiusRules = (selector: string) => rulesOf(css, selector).flatMap(({ at, body }) => {
      const radius = /border-radius:\s*([^;]+);/.exec(body)?.[1].trim();
      return radius ? [{ at, radius }] : [];
    });
    const point = radiusRules(".overlay-point-handle");
    const adjust = radiusRules(".overlay-adjust-handle");

    expect(point.map((rule) => rule.radius)).toEqual(["var(--radius-round)"]);
    expect(adjust).toHaveLength(1);
    expect(adjust[0].radius).not.toMatch(/radius-round|999px|50%/);
    // 同じ詳細度なので、後に書いた調整ハンドルの角丸が勝つ。
    expect(adjust[0].at).toBeGreaterThan(point[0].at);
  });

  it("keeps portalled tooltips above shared modal layers", () => {
    const tooltipCss = readFileSync(new URL("./Tooltip.module.css", import.meta.url), "utf8");

    expect(tooltipCss).toContain("z-index: var(--z-tooltip);");
  });

  it("dismisses shared and legacy app modals from pointer input on their backdrop", () => {
    const modalSource = readFileSync(new URL("./Modal.tsx", import.meta.url), "utf8");
    expect(modalSource).toContain("onPointerDown={handlePointerDown}");
    expect(modalSource).toContain("event.target === event.currentTarget");

    // ページ設定・書き出しの完了・素材・テンプレート・教材一覧の作成と削除は共通の ModalFrame に移った
    // (上の Modal.tsx の検査が受け持つ)。
    for (const path of [
      "../editor/PageSettingsDialog.tsx",
      "../print/PdfExportSuccessDialog.tsx",
      "../editor/editor-shell/material-dialogs.tsx",
      "../editor/editor-shell/material-library-dialogs.tsx",
      "../templates/TemplateGallery.tsx",
      "../workspace/WorkspaceCreateDialog.tsx",
      "../workspace/WorkspaceConfirmDialog.tsx",
    ]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(source).toContain("<ModalFrame");
      expect(source).not.toContain('aria-modal="true"');
    }
  });

  it("keeps interactive popovers inside a modal's isolation and focus scope", () => {
    const modalSource = readFileSync(new URL("./Modal.tsx", import.meta.url), "utf8");
    const popoverSource = readFileSync(new URL("../editor/ToolbarPopover.tsx", import.meta.url), "utf8");

    expect(popoverSource).toContain('closest<HTMLElement>("[data-modal-backdrop]")');
    expect(popoverSource).toContain('data-toolbar-popover=""');
    expect(popoverSource).toContain('event.key !== "Escape"');
    expect(modalSource).toContain("getFocusableElements(backdrop)");
    expect(modalSource).toContain("backdrop.contains(event.target as Node)");
    // 共通の Modal が背面に目印を付けるので、その中で開いたポップオーバー (BoxSettingsDialog の色など) は
    // 背面ではなくダイアログの中へ描かれる。
    expect(modalSource).toContain('data-modal-backdrop=""');
  });
});
