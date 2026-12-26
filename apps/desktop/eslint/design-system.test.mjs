import css from "@eslint/css";
import { ESLint, RuleTester } from "eslint";
import nextTypescript from "eslint-config-next/typescript";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import designSystem, { VALUE_FORMS } from "./design-system.mjs";
import { findInlineConfigBypasses } from "./inline-config-guard.mjs";

const { rules } = designSystem;

const cssTester = new RuleTester({ plugins: { css }, language: "css/css" });
const jsxTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module", parserOptions: { ecmaFeatures: { jsx: true } } },
});
// TSX の書き方 (`as`・`satisfies`) を読むテスト。パーサーはアプリの lint と同じ typescript-eslint を使う。
const tsParser = nextTypescript.find((config) => config.languageOptions?.parser).languageOptions.parser;
const tsxTester = new RuleTester({
  languageOptions: { parser: tsParser, ecmaVersion: "latest", sourceType: "module", parserOptions: { ecmaFeatures: { jsx: true } } },
});

// explained-exception の検査は、止める対象の規則が実在する設定で走らせる。
const exceptionCssTester = new RuleTester({ plugins: { css, "design-system": designSystem }, language: "css/css" });
const exceptionJsxTester = new RuleTester({
  plugins: { "design-system": designSystem },
  languageOptions: { ecmaVersion: "latest", sourceType: "module", parserOptions: { ecmaFeatures: { jsx: true } } },
});

const value = { messageId: "value" };
const component = { messageId: "component" };

describe("JSX の style で組み立てた値", () => {
  jsxTester.run("spacing-token", rules["spacing-token"], {
    valid: [
      'const gap = "var(--space-sm)"; <div style={{ padding: gap, left: `${x}px`, width: w + "px", "--x": `${x}px` }} />',
      'const gap = "13px"; function Panel(gap) { return <div style={{ gap }} />; }',
      'let gap = "13px"; gap = props.gap; <div style={{ gap }} />',
      'const a = b; const b = a; <div style={{ padding: a }} />',
      '<div style={{ padding: compact ? "var(--space-sm)" : "var(--space-md)", margin: offset ?? 1 }} />',
      '<div style={{ gap: active && "var(--space-sm)", padding: `var(--space-${size})`, margin: `${ratio}%` }} />',
      'const base = { padding: "13px" }; <div style={{ ...base, padding: "var(--space-sm)" }} />',
      'const styles = { panel: { padding: 1 }, other: { padding: 13 } }; <div style={styles.panel} />',
      'const style = useMemo(() => ({ padding: "var(--space-sm)", left: `${x}px` }), [x]); <div style={style} />',
      'const padding = "var(--space-sm)"; <div style={{ padding: padding ?? 13, gap: false && 7, margin: 1 || 8 }} />',
      'import { useMemo } from "./other"; <div style={useMemo(() => ({ padding: 13 }))} />',
      'const gap = 1; <div style={{ padding: `${gap}px`, margin: `${n}vw`, gap: "var(--space-" + size + ")" }} />',
      'function panel(w) { function other() { return { padding: 9 }; } return { width: `${w}px`, gap: 2 }; } <div style={panel(width)} />',
      'function panel() { return panel(); } <div style={panel()} />',
    ],
    invalid: [
      { code: 'const gap = "13px"; const inset = gap; <div style={{ padding: inset }} />', errors: [value] },
      { code: 'let gap = 13; <div style={{ gap }} />', errors: [value] },
      { code: '<div style={{ padding: compact ? "6px" : "10px" }} />', errors: [value] },
      { code: '<div style={{ gap: active && 8, margin: offset || "9px", padding: size ?? 10 }} />', errors: [value, value, value] },
      { code: '<div style={{ padding: `${n}px`, gap: n + "px", margin: "1" + "3px" }} />', errors: [value, value, value] },
      { code: 'const n = compact ? 1 : 13; <div style={{ padding: `${n}px` }} />', errors: [value] },
      { code: 'const base = { padding: "13px" }; <><div style={base} /><div style={{ ...base }} /></>', errors: [value] },
      { code: 'const styles = { panel: { padding: "13px" } }; <div style={styles.panel} />', errors: [value] },
      { code: 'const base = { margin: 5 }; <div style={{ ...(active && base), ...props.style }} />', errors: [value] },
      { code: 'const style = useMemo(() => ({ padding: "13px" }), []); <div style={style} />', errors: [value] },
      { code: 'function panel(w) { if (!w) return { gap: 1 }; return { padding: "13px", width: w }; } <div style={panel(width)} />', errors: [value] },
      { code: 'const style = gap => ({ gap }); <div style={style(13)} />', errors: [value] },
      { code: '<div style={panel()} />; function panel() { return { gap: 13 }; }', errors: [value] },
      { code: 'const gap = 4; <div style={{ padding: gap + 1 }} />', errors: [value] },
    ],
  });

  tsxTester.run("color-token", rules["color-token"], {
    valid: [
      'const ink = "var(--text-primary)"; <div style={{ border: "1px solid " + ink, color: active ? ink : "currentColor" }} />',
      'const base = { width: `${w}px`, "--x": x + "px" }; <div style={{ ...base, color: props.color }} />',
      'const panel = (w: number) => ({ left: `${x}px`, width: w, color: "var(--accent)" }); <div style={React.useMemo(() => panel(w), [w])} />',
    ],
    invalid: [
      { code: 'const color = "#123456" as const; <div style={{ border: "1px solid " + color }} />', errors: [value] },
      { code: '<div style={{ border: w + "px solid #123456", background: `rgb(${r} 0 0)` }} />', errors: [value, value] },
      { code: 'const base = { background: "#fff" } satisfies CSSProperties; <div style={{ ...base, color: "#123456" }} />', errors: [value, value] },
      { code: 'const style = React.useMemo(() => { const color = "#abc"; return { color }; }, []); <div style={style} />', errors: [value] },
      { code: 'import { useMemo as memo } from "react"; const style = memo(() => ({ color: "#abc" }), []); <div style={style} />', errors: [value] },
      { code: 'const style = (color: string) => ({ color }); <div style={style("#fff")} />', errors: [value] },
      { code: 'const style = { "--ink": active ? "var(--accent)" : "#abc" }; <div style={style} />', errors: [value] },
    ],
  });

  for (const [rule, key, bad, good] of [
    ["radius-token", "borderRadius", "6px", "var(--radius-panel)"],
    ["font-size-scale", "fontSize", 15, 13],
    ["font-weight-scale", "fontWeight", 700, 650],
    ["shadow-token", "boxShadow", "0 2px 8px var(--accent)", "var(--shadow-floating)"],
    ["z-index-token", "zIndex", 99, "var(--z-modal)"],
  ]) {
    const panel = (v) => `const panel = () => ({ ${key}: ${JSON.stringify(v)}, width: w + "px" }); <div style={active ? panel() : undefined} />`;
    jsxTester.run(rule, rules[rule], { valid: [panel(good)], invalid: [{ code: panel(bad), errors: [value] }] });
  }
});

describe("design-system/closable-tab", () => {
  const decoration = { messageId: "decoration" };
  const dock = "src/features/right-dock/view/RightDock.module.css";
  cssTester.run("css", rules["closable-tab"], {
    valid: [
      '[data-closable-tab] > [aria-selected="true"] { color: var(--text-primary); }',
      '.button[data-tone="tab-close"] { background: transparent; }',
      ".document-tab-main { border: 0; box-shadow: none; }",
      ".document-tab-close:hover { color: var(--text-primary); }",
      ".document-tab-main:focus-visible { outline: 2px solid var(--accent); }",
      '.workspace-tab[data-drop-before="true"]::before { background: var(--text-primary); }',
      ".document-tab-save-dot.saved { background: var(--success); }",
      ".document-tab-action:hover, .ribbon-tab.active, .tab:hover { background: var(--surface-muted); }",
      { filename: dock, code: '.tab[data-selected="true"] { color: var(--text-primary); }' },
    ],
    invalid: [
      { code: ".document-tab.active { box-shadow: inset 0 3px 0 var(--text-primary); }", errors: [decoration] },
      { code: ".workspace-tab.active::before { border-top: 3px solid currentColor; }", errors: [decoration] },
      { code: '[data-closable-tab] [aria-selected="true"] { text-decoration: underline; }', errors: [decoration] },
      { code: ".document-tab-close:hover, .document-tab-action:hover { background: var(--surface-muted); }", errors: [decoration] },
      { code: '.button[data-tone="tab-close"]:hover:not(:disabled) { background-color: var(--surface-muted); }', errors: [decoration] },
      { code: '.workspace-tabs-row[data-grouped="true"] .workspace-tab:hover { background: var(--background); }', errors: [decoration] },
      { code: ".document-tab { &:hover { background: var(--surface); } }", errors: [decoration] },
      { code: ":is(.document-tab, .workspace-tab).active::after { background-image: var(--line); }", errors: [decoration] },
      { filename: dock, code: ".tab:hover .tabClose { background: var(--surface); }", errors: [decoration] },
    ],
  });
});

describe("design-system/color-token", () => {
  cssTester.run("css", rules["color-token"], {
    valid: [
      "a { color: var(--text-primary); }",
      "a { background: color-mix(in srgb, var(--accent) 12%, transparent); }",
      "a { border-color: currentColor; }",
      "a { background: url('data:image/svg+xml,%3Csvg fill=%22%23fff%22/%3E'); }",
      // マスクの黒は不透明度だけを表す (Overflow Fade)。
      "a { mask-image: linear-gradient(to right, #000 80%, transparent); }",
      // 強制カラーモードではシステム色に任せる。
      "@media (forced-colors: active) { a { outline: 1px solid white; } }",
      // 色名は色を取るプロパティでだけ色として扱う。
      "a { animation-name: tomato; }",
      { code: ":root { --surface: #fafafa; }", options: [{ allowRootTokens: true }] },
      // 強制カラーモードの例外は @media の条件を読んで決める。大文字や入れ子の条件でも、必ず forced-colors: active なら例外。
      "@media (FORCED-COLORS: ACTIVE) { a { color: white; } }",
      "@media screen and (forced-colors) and (min-width: 1px) { a { color: white; } }",
      "@media (forced-colors: active) and ((hover) or (not (pointer: fine))) { a { color: white; } }",
      "@media (forced-colors: active), print and (forced-colors: active) { a { color: white; } }",
      // 文法データにあって引数に色が来ない関数 (画像・置き換えの関数など) は通す。色が来る位置だけを見る。
      "a { filter: grayscale(1) blur(2px); }",
      "a { border-width: max(1px, 0.5px); }",
      "a { background-image: image-set(url(/a.png) 1x, url(/a2.png) 2x); }",
      "a { background-image: -webkit-image-set(url(/a.png) 1x, url(/a2.png) 2x); }",
      "a { background-image: image-set('/a.avif' type('image/avif'), url(/a.png) type('image/png')); }",
      "a { border-image: url(/frame.png) 30 round; }",
      "a { border-color: attr(data-color); }",
      // element() の # は要素の id で、色ではない。
      "a { background-image: element(#figure); }",
      // 色のキーワードは <color> が来る位置でだけ色として扱う (list-style の red は番号の付け方の名前)。
      "a { list-style: square inside red; }",
      // 色名と色以外のキーワード・プロパティ名を兼ねる語は、カスタムプロパティの値では色とみなさない。
      ".x { --transition: background 120ms ease; }",
      ".x { --ui-font: menu; }",
      // @property の initial-value は、登録の syntax を文法として読んで見る。<color> を含まない型は、色の規則では見ない。
      '@property --pocket { syntax: "<length>"; inherits: true; initial-value: 0px; }',
      '@property --mark-name { syntax: "<custom-ident>"; inherits: false; initial-value: red; }',
      '@property --ink { syntax: "<color>"; inherits: false; initial-value: transparent; }',
      '@property --figure { syntax: "<image>"; inherits: false; initial-value: url(/a.png); }',
      "a { transition: background-color 120ms ease; }",
      ".x { --ease: cubic-bezier(0.2, 0, 0, 1); }",
    ],
    invalid: [
      { code: "a { color: #111; }", errors: [value] },
      { code: "a { background: rgb(17 17 17 / 8%); }", errors: [value] },
      { code: "a { border: 1px solid white; }", errors: [value] },
      { code: "a { background: linear-gradient(#fff, var(--surface)); }", errors: [value] },
      { code: "a { color: var(--missing, #6b7280); }", errors: [value] },
      { code: "a { color: color-mix(in srgb, var(--danger) 82%, black); }", errors: [value] },
      { code: ".panel { --panel-ink: #333; }", errors: [value] },
      // :root でもトークンの置き場所 (controls.css / palette.css) の外では止める。
      { code: ":root { --surface: #fafafa; }", errors: [value] },
      { code: ".x { --surface: #fafafa; }", options: [{ allowRootTokens: true }], errors: [value] },
      { code: ":root { .x { --surface: #fafafa; } }", options: [{ allowRootTokens: true }], errors: [value] },
      // 条件の原文に forced-colors という文字があるだけでは例外にしない。
      { code: "@media (forced-colors: none) { a { color: white; } }", errors: [value] },
      { code: "@media not all and (forced-colors: active) { a { color: white; } }", errors: [value] },
      { code: "@media (not (forced-colors: active)) { a { color: white; } }", errors: [value] },
      { code: "@media (min-width: 1px) /* forced-colors: active */ { a { color: white; } }", errors: [value] },
      { code: "@media (forced-colors: active) or (hover: hover) { a { color: white; } }", errors: [value] },
      { code: "@media (forced-colors: active), print { a { color: white; } }", errors: [value] },
      { code: "@media (forced-colors-x: active) { a { color: white; } }", errors: [value] },
      // ブラウザはエスケープを解いて読む (`col\or` は color、`\72 ed` は red、`rg\62 ()` は rgb())。
      { code: "a { col\\or: \\72 ed; }", errors: [value] },
      { code: "a { color: rg\\62 (0 0 0); }", errors: [value] },
      { code: ".x { --ink: \\72 ed; }", errors: [value] },
      { code: "a { color: var(--ink, var(--ink-2, \\72 ed)); }", errors: [value] },
      // 許す形の一覧に無い色の書き方。システムカラー・色の関数・一覧に無い関数は、強制カラーモードの外では違反。
      { code: "a { color: CanvasText; }", errors: [value] },
      { code: "a { background: buttonface; }", errors: [value] },
      { code: ".x { --chip: Canvas; }", errors: [value] },
      { code: "a { color: light-dark(var(--ink), var(--ink-dark)); }", errors: [value] },
      { code: "a { color: device-cmyk(0 0 0 1); }", errors: [value] },
      { code: "a { color: contrast-color(var(--surface)); }", errors: [value] },
      // 色を取るプロパティは css-tree の文法データ (構文に <color> を含むもの、一括指定も) から作る。
      { code: "a { text-emphasis: filled red; }", errors: [value] },
      { code: "a { -webkit-text-stroke: 1px white; }", errors: [value] },
      { code: "a { list-style-image: linear-gradient(red, blue); }", errors: [value] },
      { code: "a { content: linear-gradient(white, black); }", errors: [value] },
      { code: "a { shape-outside: linear-gradient(45deg, white 50%, transparent 50%); }", errors: [value] },
      { code: "a { -webkit-box-reflect: below 0 linear-gradient(transparent, white); }", errors: [value] },
      // 色が来ない関数の中でも、色が来る位置 (グラデーション・image()・drop-shadow() の引数) は見る。
      { code: "a { background-image: image-set(linear-gradient(red, blue) 1x); }", errors: [value] },
      { code: "a { background-image: image(red); }", errors: [value] },
      { code: "a { filter: drop-shadow(0 0 2px black); }", errors: [value] },
      // attr()・env() の代替値は、関数が置かれた位置の値として見る。
      { code: "a { border-color: attr(data-color, red); }", errors: [value] },
      { code: "a { color: env(--ink, white); }", errors: [value] },
      // 文法データに無い関数は、色が来るプロパティでは何を返すか確かめられないので違反。
      { code: "a { color: ink(1); }", errors: [value] },
      { code: "a { background-image: -webkit-canvas(figure); }", errors: [value] },
      // @property で <color> に登録した初期値も、色のプロパティの値と同じに見る (color: var(--review-ink) で赤になる)。
      { code: '@property --review-ink { syntax: "<color>"; inherits: false; initial-value: red; }', errors: [value] },
      { code: "@property --review-ink { syntax: '<color> | none'; inherits: false; initial-value: canvastext; }", errors: [value] },
      { code: '@property --review-inks { syntax: "<color>+"; inherits: false; initial-value: var(--accent) red; }', errors: [value] },
      { code: '@property --review-ink { initial-value: red; syntax: "<color>"; inherits: false; }', errors: [value] },
      // syntax が * (何でも) なら、ふつうのカスタムプロパティの値と同じに見る。
      { code: '@property --anything { syntax: "*"; inherits: false; initial-value: red; }', errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["color-token"], {
    valid: [
      "<div style={{ color: 'var(--text-secondary)' }} />",
      "<div style={{ color: shape.color }} />",
      "<div style={{ background: 'transparent' }} />",
      "<div style={{ backgroundImage: 'image-set(url(/a.png) 1x, url(/a2.png) 2x)' }} />",
      "CSS.registerProperty({ name: '--pocket', syntax: '<length>', inherits: true, initialValue: '0px' });",
      "CSS.registerProperty({ name: '--ink', syntax: '<color>', inherits: false, initialValue: 'transparent' });",
    ],
    invalid: [
      { code: "<div style={{ color: '#2563eb' }} />", errors: [value] },
      { code: "<div style={{ textEmphasis: 'filled red' }} />", errors: [value] },
      // JS で登録するカスタムプロパティの初期値も、@property と同じに見る。
      { code: "CSS.registerProperty({ name: '--review-ink', syntax: '<color>', inherits: false, initialValue: 'red' });", errors: [value] },
      { code: "window.CSS.registerProperty({ name: '--review-ink', syntax: `<color>`, inherits: false, initialValue: '#f00' });", errors: [value] },
      { code: "CSS.registerProperty({ name: '--anything', inherits: false, initialValue: 'red' });", errors: [value] },
      { code: "<div style={{ backgroundColor: 'white' }} />", errors: [value] },
      // CSS と同じく、色を取るプロパティでなくても 16進や rgb() は色として止める。
      { code: "<div style={{ textEmphasis: 'dot #f00' }} />", errors: [value] },
      { code: "<div style={{ ['color']: '#2563eb' }} />", errors: [value] },
      { code: "<div style={{ color: 'var(--accent, rgb(0 0 0))' }} />", errors: [value] },
    ],
  });

  tsxTester.run("inline style in TSX", rules["color-token"], {
    valid: ["<div style={{ color: 'var(--text-secondary)' } as CSSProperties} />"],
    invalid: [
      { code: "<div style={{ color: '#2563eb' } as CSSProperties} />", errors: [value] },
      { code: "<div style={{ '--chip-ink': '#2563eb' } satisfies CSSProperties} />", errors: [value] },
      { code: "<div style={{ color: '#2563eb' as const }} />", errors: [value] },
    ],
  });
});

describe("design-system/spacing-token", () => {
  cssTester.run("css", rules["spacing-token"], {
    valid: [
      "a { padding: var(--space-sm) var(--space-md); }",
      "a { margin: 0 auto; }",
      "a { gap: 1px; }",
      "a { padding: 2px var(--space-xs); }",
      "a { margin-left: -1px; }",
      "a { padding: 0 4%; }",
      "a { padding: calc(var(--space-sm) - 1px); }",
    ],
    invalid: [
      { code: "a { gap: 6px; }", errors: [value] },
      { code: "a { padding: 8px 12px; }", errors: [value] },
      { code: "a { margin-top: -6px; }", errors: [value] },
      { code: "a { padding-inline: 0.5em; }", errors: [value] },
      { code: "a { padding: calc(var(--space-md) + 4px); }", errors: [value] },
      // var() の代替値も、トークンが無いときに出る直書きの値として同じ検査にかける。
      { code: "a { padding: var(--space-panel, 13px); }", errors: [value] },
      { code: "a { gap: var(--space-a, var(--space-b, 6px)); }", errors: [value] },
      { code: "a { margin: calc(var(--space-md, 0.5em) * -1); }", errors: [value] },
      { code: "a { paddin\\g: 13px; }", errors: [value] },
      // 許す形 (DESIGN.md > Checks) に無い関数・掛け算・割り算・数の定数は、トークンだけでできていても違反。
      { code: "a { padding: calc(var(--space-md) * 2); }", errors: [value] },
      { code: "a { padding: calc(var(--space-md) / 2); }", errors: [value] },
      { code: "a { margin: calc(var(--space-md) * pi); }", errors: [value] },
      { code: "a { gap: max(var(--space-sm), var(--space-md)); }", errors: [value] },
      { code: "a { gap: clamp(var(--space-sm), 2vw, var(--space-lg)); }", errors: [value] },
      { code: "a { padding-left: calc((var(--depth) + 11) * var(--space-lg)); }", errors: [value] },
      { code: "a { padding-left: calc(var(--depth, 20) * var(--space-lg)); }", errors: [value] },
      { code: "a { padding-top: calc(max(0px, calc(var(--offset, 0px) * 2))); }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["spacing-token"], {
    valid: ["<div style={{ padding: 'var(--space-sm)' }} />", "<div style={{ gap: 2 }} />", "<div style={{ margin: offset }} />"],
    invalid: [
      { code: "<div style={{ gap: 6 }} />", errors: [value] },
      { code: "<div style={{ paddingLeft: '10px' }} />", errors: [value] },
      { code: "<div style={{ padding: 'var(--space-panel, 13px)' }} />", errors: [value] },
      { code: "<div style={{ ['margin']: 13 }} />", errors: [value] },
    ],
  });
});

describe("design-system/radius-token", () => {
  cssTester.run("css", rules["radius-token"], {
    valid: [
      "a { border-radius: var(--radius-control); }",
      "a { border-radius: 0; }",
      "a { border-radius: inherit; }",
      "a { border-radius: calc(var(--radius-control) - 2px); }",
      "a { border-radius: calc(var(--radius-control) - var(--space-xs)); }",
      "a { border-top-left-radius: var(--radius-tool-sm); }",
      "a { border-radius: var(--radius-panel) / var(--radius-control); }",
    ],
    invalid: [
      { code: "a { border-radius: 999px; }", errors: [value] },
      { code: "a { border-radius: 50%; }", errors: [value] },
      { code: "a { border-radius: 6px 6px 0 0; }", errors: [value] },
      { code: "a { border-end-end-radius: 4px; }", errors: [value] },
      { code: "a { border-radius: var(--radius-panel, 13px); }", errors: [value] },
      { code: "a { border-radius: calc(var(--radius-control, 13px) - 2px); }", errors: [value] },
      { code: "a { -webkit-border-radius: 6px; }", errors: [value] },
      // 関数にトークンが1つあっても、その先の数は同じように見る。許すのは calc でトークンを 2px までずらす形だけ。
      { code: "a { border-radius: var(--radius-missing, max(var(--radius-control), 48px)); }", errors: [value] },
      { code: "a { border-radius: max(var(--radius-control), 48px); }", errors: [value] },
      { code: "a { border-radius: calc(var(--radius-control) - 6px); }", errors: [value] },
      { code: "a { border-radius: calc(var(--radius-control) * 2); }", errors: [value] },
      // 許すのは calc(var(--…) - Npx) (N は 0〜2) と calc(var(--…) - var(--…)) だけ。関数・数の定数・掛け算・割り算・足し算は違反。
      { code: "a { border-radius: calc(var(--radius-control) * pi); }", errors: [value] },
      { code: "a { border-radius: calc(var(--radius-control) / e); }", errors: [value] },
      { code: "a { border-radius: calc(var(--radius-control) + 2px); }", errors: [value] },
      { code: "a { border-radius: calc(var(--radius-control) - -2px); }", errors: [value] },
      { code: "a { border-radius: round(up, var(--radius-control), 8px); }", errors: [value] },
      { code: "a { border-radius: min(var(--radius-control), var(--radius-panel)); }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["radius-token"], {
    valid: ["<div style={{ borderRadius: 'var(--radius-round)' }} />", "<div style={{ borderRadius: 0 }} />"],
    invalid: [
      { code: "<div style={{ borderRadius: '14px' }} />", errors: [value] },
      { code: "<div style={{ borderRadius: 'var(--radius-panel, 13px)' }} />", errors: [value] },
      { code: "<div style={{ borderRadius: 'var(--radius-control) 13px' }} />", errors: [value] },
      { code: "<div style={{ borderRadius: 'var(--radius-missing, max(var(--radius-control), 48px))' }} />", errors: [value] },
    ],
  });
});

describe("design-system/font-size-scale", () => {
  cssTester.run("css", rules["font-size-scale"], {
    valid: [
      "a { font-size: 12px; }",
      "a { font-size: 18px; }",
      "a { font-size: var(--editor-body-font-size); }",
      "a { font-size: inherit; }",
      "a { font-size: 1em; }",
      "a { font-size: var(--font-ui, 13px); }",
      "a { font: 500 11px/16px var(--font-ui, system-ui, sans-serif); }",
      "a { font: 12px var(--app-ui-font-family); }",
      "a { font: oblique 10deg 13px system-ui; }",
      "a { font: inherit; }",
      "a { font: caption; }",
      { code: "a { font-size: 15px; }", options: [{ scale: [15] }] },
      // font の一括指定は CSS Fonts 4 の並びで読む。/ の後ろ (line-height) は文字の大きさではなく、var() の代替値はその var() の位置の役割で見る。
      "a { font: 13px/var(--missing-line, 1.5em) system-ui; }",
      "a { font: 13px/1.7 var(--font-mono, monospace); }",
      "a { font: var(--font-weight-strong) 13px system-ui; }",
      "a { font: 600 var(--ui-font-size) var(--font-ui, system-ui); }",
      "a { font: italic small-caps bold condensed 16px/2 cursive; }",
      "a { font: -apple-system-body; }",
      // 大きさの位置が決まるとき、前置きの位置の var() の代替値は大きさではない。
      "a { font: var(--weight-medium, 500) var(--font-ui, 13px) system-ui; }",
      "a { font: var(--weight, 15px) 13px system-ui; }",
      // var() が2つ以上並んで大きさの位置を決められないときは見ない。
      "a { font: var(--a, 15px) var(--b, 15px) system-ui; }",
    ],
    invalid: [
      { code: "a { font-size: 11.5px; }", errors: [value] },
      { code: "a { font-size: 15px; }", errors: [value] },
      { code: "a { font-size: 0.85em; }", errors: [value] },
      { code: "a { font-size: 10pt; }", errors: [value] },
      { code: "a { font-size: small; }", errors: [value] },
      { code: "a { font-size: var(--font-panel, 15px); }", errors: [value] },
      { code: "a { font-size: var(--font-a, var(--font-b, 0.9em)); }", errors: [value] },
      // font の一括指定の中の大きさも同じ段階で見る。
      { code: "a { font: 15px system-ui; }", errors: [value] },
      { code: "a { font: italic bold 15px/1.4 system-ui; }", errors: [value] },
      { code: "a { font: normal 0.75em/1 sans-serif; }", errors: [value] },
      { code: "a { font: var(--font-panel, 15px system-ui); }", errors: [value] },
      { code: "a { font: round(15px, 1px) system-ui; }", errors: [value] },
      { code: "a { font-size: round(15px, 1px); }", errors: [value] },
      { code: "a { font: calc(var(--font-ui) * 1.2) system-ui; }", errors: [value] },
      // var() の並びでも、大きさの位置が1つに決まれば、その var() の代替値を大きさとして見る。
      { code: "a { font: bold var(--size, 15px)/1.2 system-ui; }", errors: [value] },
      { code: "a { font: var(--size, 15px) system-ui; }", errors: [value] },
      { code: "a { font: var(--weight-medium, 500) var(--font-ui, 15px) / 1.2 system-ui; }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["font-size-scale"], {
    valid: ["<div style={{ fontSize: 13 }} />", "<div style={{ fontSize: '11px' }} />", "<div style={{ fontSize: size }} />", "<div style={{ font: '13px/1.5 system-ui' }} />"],
    invalid: [
      { code: "<div style={{ fontSize: 15 }} />", errors: [value] },
      { code: "<div style={{ fontSize: '0.9em' }} />", errors: [value] },
      { code: "<div style={{ fontSize: 'var(--font-panel, 15px)' }} />", errors: [value] },
      { code: "<div style={{ font: '15px system-ui' }} />", errors: [value] },
    ],
  });
});

describe("design-system/shadow-token", () => {
  cssTester.run("css", rules["shadow-token"], {
    valid: [
      "a { box-shadow: none; }",
      "a { box-shadow: var(--shadow-floating); }",
      "a { box-shadow: var(--shadow-focus-ring); }",
      "a { box-shadow: var(--shadow-floating), var(--shadow-focus-ring); }",
      "a { box-shadow: var(--shadow-floating, none); }",
    ],
    invalid: [
      { code: "a { box-shadow: 0 1px 2px rgb(17 17 17 / 6%); }", errors: [value] },
      { code: "a { box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent); }", errors: [value] },
      { code: "a { box-shadow: var(--panel-shadow); }", errors: [value] },
      { code: "a { box-shadow: var(--shadow-floating, 0 1px 2px black); }", errors: [value] },
      { code: "a { -webkit-box-shadow: 0 1px 2px black; }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["shadow-token"], {
    valid: ["<div style={{ boxShadow: 'var(--shadow-floating)' }} />", "<div style={{ boxShadow: shadow }} />"],
    invalid: [
      { code: "<div style={{ boxShadow: '0 1px 2px black' }} />", errors: [value] },
      { code: "<div style={{ boxShadow: 'var(--shadow-floating, 0 1px 2px black)' }} />", errors: [value] },
    ],
  });
});

describe("design-system/z-index-token", () => {
  cssTester.run("css", rules["z-index-token"], {
    valid: ["a { z-index: 2; }", "a { z-index: -1; }", "a { z-index: var(--z-modal); }", "a { z-index: auto; }", "a { z-index: calc(var(--z-modal) + 1); }", "a { z-index: calc(var(--z-modal) - 1); }"],
    invalid: [
      { code: "a { z-index: 140; }", errors: [value] },
      { code: "a { z-index: 11; }", errors: [value] },
      { code: "a { z-index: var(--z-modal, 5000); }", errors: [value] },
      { code: "a { z-index: calc(5000); }", errors: [value] },
      // 関数にトークンが1つあっても、その先の数は同じように見る。許すのは calc で層を 0〜10 ずらす形だけ。
      { code: "a { z-index: var(--z-missing, max(var(--z-local), 10000)); }", errors: [value] },
      { code: "a { z-index: max(var(--z-local), 10000); }", errors: [value] },
      { code: "a { z-index: calc(var(--z-modal) + 100); }", errors: [value] },
      { code: "a { z-index: calc(var(--z-modal) * 2); }", errors: [value] },
      // 許すのは calc(var(--…) ± n) (n は 0〜10) だけ。数だけの calc・項を足した calc・数の定数・ほかの関数は違反。
      { code: "a { z-index: calc(9 + 9); }", errors: [value] },
      { code: "a { z-index: calc(var(--z-modal) + 9 + 9); }", errors: [value] },
      { code: "a { z-index: calc(var(--z-modal) + 2 * 5); }", errors: [value] },
      { code: "a { z-index: calc(var(--z-modal) + e); }", errors: [value] },
      { code: "a { z-index: min(var(--z-modal), 10); }", errors: [value] },
      { code: "a { z-index: round(var(--z-modal), 10); }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["z-index-token"], {
    valid: ["<div style={{ zIndex: 1 }} />", "<div style={{ zIndex: layer }} />"],
    invalid: [
      { code: "<div style={{ position: 'fixed', zIndex: 190 }} />", errors: [value] },
      { code: "<div style={{ zIndex: 'var(--z-modal, 5000)' }} />", errors: [value] },
      { code: "<div style={{ zIndex: 'var(--z-missing, max(var(--z-local), 10000))' }} />", errors: [value] },
    ],
  });
});

describe("design-system/font-weight-scale", () => {
  cssTester.run("css", rules["font-weight-scale"], {
    valid: ["a { font-weight: 400; }", "a { font-weight: 650; }", "a { font-weight: inherit; }", "a { font-weight: var(--weight, 650); }", "a { font: 650 12px system-ui; }", "a { font: 0/0 a; }", "a { font: caption; }"],
    invalid: [
      { code: "a { font-weight: 600; }", errors: [value] },
      { code: "a { font-weight: bold; }", errors: [value] },
      { code: "a { font-weight: var(--weight, 700); }", errors: [value] },
      { code: "a { font: 700 12px system-ui; }", errors: [value] },
      { code: "a { font: italic bold 12px/1.4 system-ui; }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["font-weight-scale"], {
    valid: ["<div style={{ fontWeight: 650 }} />", "<div style={{ fontWeight: weight }} />"],
    invalid: [{ code: "<div style={{ fontWeight: 700 }} />", errors: [value] }],
  });
});

describe("design-system/floating-radius", () => {
  const radius = { messageId: "radius" };
  cssTester.run("css", rules["floating-radius"], {
    valid: [
      "a { border-radius: var(--radius-control); box-shadow: var(--shadow-floating); }",
      "a { border-radius: var(--radius-dialog); box-shadow: var(--shadow-floating); }",
      "a { border-radius: var(--radius-round); box-shadow: var(--shadow-floating); }",
      "a { box-shadow: var(--shadow-floating); }",
      // 影の無い面は見ない。
      "a { border-radius: var(--radius-panel); }",
      "a { border-radius: var(--radius-tool); box-shadow: none; }",
    ],
    invalid: [
      { code: "a { border-radius: var(--radius-panel); box-shadow: var(--shadow-floating); }", errors: [radius] },
      { code: "a { box-shadow: var(--shadow-floating); border-radius: var(--radius-tool); }", errors: [radius] },
    ],
  });
});

describe("design-system/icon-scale", () => {
  const size = { messageId: "size" };
  const stroke = { messageId: "stroke" };
  const lucide = 'import { X } from "lucide-react";';
  jsxTester.run("jsx", rules["icon-scale"], {
    valid: [
      `${lucide} <X size={14} />`,
      `${lucide} <X size={16} strokeWidth={2} />`,
      `${lucide} <X size="18" />`,
      `${lucide} <X size={ICON_SIZE} />`,
      'import { Icon } from "@/components/ui/Icon"; <Icon name="close" size={14} />',
      // Lucide ではない部品の size は見ない。
      "<Logo size={34} />",
      "<Icon size={34} />",
    ],
    invalid: [
      { code: 'import { Icon } from "@/components/ui/Icon"; <Icon name="close" size={15} />', errors: [size] },
      { code: `${lucide} <X size={15} />`, errors: [size] },
      { code: `${lucide} <X size={24} />`, errors: [size] },
      { code: `${lucide} <X size={menu ? 15 : 18} />`, errors: [size] },
      { code: `${lucide} <X size={14} strokeWidth={2.4} />`, errors: [stroke] },
    ],
  });
});

// 値の規則の許す形は、検査 (VALUE_FORMS) と DESIGN.md > Checks > 許す形 とテストで同じ一覧を使う。
describe("allowed value forms", () => {
  for (const [rule, forms] of Object.entries(VALUE_FORMS)) {
    cssTester.run(`${rule} examples`, rules[rule], { valid: forms.flatMap(({ examples }) => examples.map((example) => `a { ${example}; }`)), invalid: [] });
  }

  it("lists the same forms in DESIGN.md", () => {
    const design = readFileSync(new URL("../../../DESIGN.md", import.meta.url), "utf8");
    const section = design.slice(design.indexOf("### 許す形"), design.indexOf("### 記録済みの違反"));
    expect(section.length).toBeGreaterThan(0);
    for (const [rule, forms] of Object.entries(VALUE_FORMS)) {
      expect(section).toContain(`\`${rule}\``);
      for (const { form } of forms) expect(section, `${rule}: ${form}`).toContain(`\`${form}\``);
    }
  });
});

describe("design-system/no-os-picker", () => {
  jsxTester.run("jsx", rules["no-os-picker"], {
    valid: ["<input type='text' />", "<input type='file' />", "<Select value={x} />"],
    invalid: [
      { code: "<select><option /></select>", errors: [component] },
      { code: "<input type='color' />", errors: [component] },
      { code: "<input type={'date'} />", errors: [component] },
      // type は大文字小文字を区別しない。
      { code: "<input type='COLOR' />", errors: [component] },
    ],
  });
});

describe("design-system/use-modal-frame", () => {
  jsxTester.run("jsx", rules["use-modal-frame"], {
    valid: [
      "<ModalFrame open label='x' />",
      // ポップオーバーは role=dialog でも背面を隔離しない (DESIGN.md > Menus And Popovers)。
      "<div role='dialog' aria-label='x' />",
      "<div role='dialog' aria-modal='false' />",
    ],
    invalid: [
      { code: "<section role='dialog' aria-modal='true' />", errors: [component] },
      { code: "<div aria-modal />", errors: [component] },
      { code: "<div role='alertdialog' />", errors: [component] },
      { code: "<dialog open />", errors: [component] },
      { code: "<div role='AlertDialog' />", errors: [component] },
    ],
  });
});

describe("design-system/use-menu", () => {
  jsxTester.run("jsx", rules["use-menu"], {
    valid: ["<Menu trigger={t} />", "<div role='listbox' />"],
    invalid: [
      { code: "<div role='menu' />", errors: [component] },
      { code: "<ToolbarPopover role='menu' />", errors: [component] },
      // role は空白区切りの語で、大文字小文字を区別しない。
      { code: "<div role=' menu ' />", errors: [component] },
      { code: "<div role='MENU' />", errors: [component] },
    ],
  });
});

describe("design-system/use-button", () => {
  jsxTester.run("jsx", rules["use-button"], {
    valid: ["<Button tone='primary'>OK</Button>", "<button className='icon-button' />", "<button className='workspace-row-button' />"],
    invalid: [
      { code: "<button className='button primary'>OK</button>", errors: [component] },
      { code: "<button className={`button ${tone}`}>OK</button>", errors: [component] },
      { code: "<button className={busy ? 'button' : 'button primary'}>OK</button>", errors: [component] },
    ],
  });
});

describe("design-system/use-toast", () => {
  jsxTester.run("jsx", rules["use-toast"], {
    valid: ["<Toast kind='error'>x</Toast>", "<div className='toaster-grid' />"],
    invalid: [
      { code: "<div className='toast' />", errors: [component] },
      { code: "<div className={`workspace-status-toast ${status}`} />", errors: [component] },
    ],
  });
});

describe("design-system/plain-modal-title", () => {
  const icons = "import { Keyboard } from 'lucide-react';";
  jsxTester.run("jsx", rules["plain-modal-title"], {
    valid: [
      "<ModalHeader title={t('x')} />",
      `${icons} <ModalHeader title={t('x')} actions={<Keyboard size={16} />} />`,
      "<ModalHeader title={<MathText text={name} />} />",
    ],
    invalid: [
      { code: `${icons} <ModalHeader title={<span><Keyboard size={18} />{t('x')}</span>} />`, errors: [component] },
      { code: `${icons} <ModalHeader title={open ? <Keyboard /> : t('x')} />`, errors: [component] },
      { code: "import { Icon } from '@/components/ui/Icon'; <ModalHeader title={<><Icon name='shortcuts' />{t('x')}</>} />", errors: [component] },
    ],
  });
});

describe("design-system/cancel-tone", () => {
  jsxTester.run("jsx", rules["cancel-tone"], {
    valid: [
      "<Button>{t('actions.cancel')}</Button>",
      "<Button tone='secondary'>{t('actions.cancel')}</Button>",
      "<Button tone='ghost'>{t('actions.details')}</Button>",
    ],
    invalid: [
      { code: "<Button tone='ghost'>{t('collaboration.cancel')}</Button>", errors: [component] },
      { code: "<Button tone='primary'>{t('versionHistory.cancelRestore')}</Button>", errors: [component] },
    ],
  });
});

describe("design-system/delete-tone", () => {
  const icons = "import { Trash2, Trash2 as Bin, Copy } from 'lucide-react'; import { Icon } from '@/components/ui/Icon';";
  jsxTester.run("jsx", rules["delete-tone"], {
    valid: [
      `${icons} <MenuItem danger icon={<Trash2 size={16} />}>x</MenuItem>`,
      `${icons} <MenuItem icon={<Copy size={16} />}>x</MenuItem>`,
      `${icons} <IconButton tone='danger' label='x'><Trash2 size={14} /></IconButton>`,
      `${icons} <Button tone='danger-solid'><Trash2 size={14} />x</Button>`,
      `${icons} <MenuItem danger icon={<Icon name='delete' />}>x</MenuItem>`,
      `${icons} <MenuItem icon={<Icon name='duplicate' />}>x</MenuItem>`,
      `${icons} <MenuItem icon={<Icon name={icon} />}>x</MenuItem>`,
    ],
    invalid: [
      { code: `${icons} <ContextMenuItem icon={<Trash2 size={16} />}>x</ContextMenuItem>`, errors: [component] },
      { code: `${icons} <IconButton tone='ghost' label='x'><Bin size={14} /></IconButton>`, errors: [component] },
      { code: `${icons} <Button>{busy ? <Trash2 size={14} /> : null}x</Button>`, errors: [component] },
      { code: `${icons} <ContextMenuItem icon={<Icon name='delete' />}>x</ContextMenuItem>`, errors: [component] },
      { code: `${icons} <Button><Icon name={busy ? 'loading' : 'delete'} size={14} />x</Button>`, errors: [component] },
    ],
  });
});

describe("design-system/use-icon-button", () => {
  jsxTester.run("jsx", rules["use-icon-button"], {
    valid: [
      "import { X } from 'lucide-react'; <IconButton label='close'><X /></IconButton>",
      "import { Bold } from 'lucide-react'; <button className='icon-button'><Bold /></button>",
      "import { X } from 'lucide-react'; <button><X />{label}</button>",
      "import { Icon } from '@/components/ui/Icon'; <button className='icon-button'><Icon name='bold' /></button>",
      "import { Icon } from '@/components/ui/Icon'; <button><Icon name='close' />{label}</button>",
      // lucide のアイコンでなければ判断しない (図形の見本など)。
      "<button><Swatch /></button>",
      "import { Bold } from 'lucide-react'; <button className={joinClassNames('icon-button', active && 'active')}><Bold /></button>",
      "import { Bold } from 'lucide-react'; <button className={active ? 'icon-button active' : 'icon-button'}><Bold /></button>",
    ],
    invalid: [
      // .icon-button が条件しだいで付かない、または式とつながって別のクラス名になるなら、ツールボタンとして扱わない。
      { code: "import { X } from 'lucide-react'; <button className={active ? 'icon-button' : 'plain'}><X /></button>", errors: [component] },
      { code: "import { X } from 'lucide-react'; <button className={active && 'icon-button'}><X /></button>", errors: [component] },
      { code: "import { X } from 'lucide-react'; <button className={`${prefix}icon-button`}><X /></button>", errors: [component] },
      { code: "import { X } from 'lucide-react'; <button aria-label='close'><X size={14} /></button>", errors: [component] },
      { code: "import * as Icons from 'lucide-react'; <button>\n  <Icons.Trash2 />\n</button>", errors: [component] },
      { code: "import { Icon } from '@/components/ui/Icon'; <button aria-label='close'><Icon name='close' size={14} /></button>", errors: [component] },
      { code: "import { Icon } from '../../ui/Icon'; <button><Icon name={open ? 'openUp' : 'openDown'} /></button>", errors: [component] },
    ],
  });
});

describe("design-system/use-search-field", () => {
  jsxTester.run("jsx", rules["use-search-field"], {
    valid: ["<SearchField value={q} />", "<input type='text' />"],
    invalid: [
      { code: "<input type='search' />", errors: [component] },
      { code: "<input type='Search' />", errors: [component] },
    ],
  });
});

describe("design-system/use-form-control", () => {
  jsxTester.run("jsx", rules["use-form-control"], {
    valid: ["<Checkbox checked={on} />", "<Slider min={0} max={1} value={v} />", "<input type='text' />", "<input type={kind} />"],
    invalid: ["checkbox", "radio", "range"].map((type) => ({ code: `<input type="${type}" />`, errors: [component] })),
  });
});

describe("design-system/focus-ring", () => {
  cssTester.run("css", rules["focus-ring"], {
    valid: [
      ".a:focus-visible { outline: var(--outline-focus); outline-offset: 2px; }",
      ".a:focus { outline: none; box-shadow: var(--shadow-focus-ring); }",
      ".a:focus-within { outline: 0; }",
      // 焦点の印でない outline (紙面の選択枠など) は見ない。
      ".a.selected { outline: 1px solid var(--accent); }",
    ],
    invalid: [
      { code: ".a:focus-visible { outline: 2px solid var(--accent); }", errors: [{ messageId: "outline" }] },
      { code: ".a:hover, .b:focus { outline: 1px solid var(--border-strong); }", errors: [{ messageId: "outline" }] },
      { code: ".a:focus-visible { outline: auto; }", errors: [{ messageId: "outline" }] },
    ],
  });
});

describe("design-system/document-value", () => {
  const recorded = (values) => [{ recorded: values }];
  cssTester.run("css", rules["document-value"], {
    valid: [
      { code: ":root { --doc-ink: #111111; --shadow-doc-edge: inset 0 0 0 1px var(--border); }", options: recorded({ "--doc-ink": "#111111", "--shadow-doc-edge": "inset 0 0 0 1px var(--border)" }) },
      // 空白の違いは同じ値とみなす。
      { code: ":root {\n  --doc-gap:   0.5em\n    1em;\n}", options: recorded({ "--doc-gap": "0.5em 1em" }) },
    ],
    invalid: [
      // 記録に無い名前は、直書きの値を足したのと同じに落ちる。
      { code: ":root { --doc-ink: #111111; --doc-warning-ink: #b91c1c; }", options: recorded({ "--doc-ink": "#111111" }), errors: [{ messageId: "unrecorded", line: 1, column: 29 }] },
      { code: ":root { --doc-ink: #b91c1c; }", options: recorded({ "--doc-ink": "#111111" }), errors: [{ messageId: "changed" }] },
      { code: ":root { --doc-ink: #111111; }", options: recorded({ "--doc-ink": "#111111", "--doc-gone": "1px" }), errors: [{ messageId: "stale" }] },
      // 定義のほかは書けない。
      { code: ".graph2d-visibility-warning { fill: #b91c1c; font-size: 17px; }", errors: [{ messageId: "definitionsOnly" }, { messageId: "definitionsOnly" }, { messageId: "definitionsOnly" }] },
      { code: ":root { color: red; --gap: 13px; }", errors: [{ messageId: "definitionsOnly" }, { messageId: "definitionsOnly" }] },
      // at-rule の中の :root は定義に数えない。
      { code: "@media print { :root { --doc-ink: #000000; } }", options: recorded({ "--doc-ink": "#000000" }), errors: [{ messageId: "stale" }, { messageId: "definitionsOnly" }] },
      // :root 以外と並べたルールの中も定義に数えない (記録の名前は定義の無いものになる)。
      { code: ":root, .page { --doc-ink: #111111; }", options: recorded({ "--doc-ink": "#111111" }), errors: [{ messageId: "stale" }, { messageId: "definitionsOnly" }, { messageId: "definitionsOnly" }] },
    ],
  });
});

describe("design-system/explained-exception", () => {
  exceptionCssTester.run("css", rules["explained-exception"], {
    valid: [
      "/* eslint-disable-next-line design-system/color-token -- 色相の帯は色そのものを見せる */\na { color: red; }",
      "/* eslint-disable-next-line css/no-empty-blocks */\na {}",
      // 参照や数字があっても、理由の言葉が残れば通す。
      "/* eslint-disable-next-line design-system/color-token -- 印刷される見出しの色 (#333) は紙面の黒に合わせる */\na { color: red; }",
      "/* eslint-disable-next-line design-system/color-token -- see DESIGN.md > Colors > Exceptions */\na { color: red; }",
      // 理由の文の良し悪しは機械では判定しない。先送りの言い回しは、CI が出す新しい例外の一覧を見てレビューで止める。
      "/* eslint-disable-next-line design-system/color-token -- 後ほど対応します (#123) */\na { color: red; }",
      "/* eslint-disable-next-line design-system/color-token -- need to fix eventually (#123) */\na { color: red; }",
    ],
    invalid: [
      // 理由から URL・チケット番号・規則名・数字・記号を取り除いて、仮の言葉しか残らなければ落とす。
      ...[
        "TODO (#123)",
        "TODO #123",
        "FIXME: https://github.com/example/app/issues/1",
        "あとで直す（#12）",
        "後で修正します ABC-123",
        "ｔｏｄｏ",
        "todo: design-system/color-token",
        "WIP example/app#571",
      ].map((reason) => ({
        code: `/* eslint-disable-next-line design-system/color-token -- ${reason} */\na { color: red; }`,
        errors: [{ messageId: "placeholder" }],
      })),
      { code: "/* eslint-disable-next-line design-system/color-token */\na { color: red; }", errors: [{ messageId: "reason" }] },
      { code: "/* eslint-disable design-system/color-token -- いろいろ */\na { color: red; }", errors: [{ messageId: "scope" }] },
      { code: "/* eslint design-system/color-token: off */\na { color: red; }", errors: [{ messageId: "config" }] },
    ],
  });

  exceptionJsxTester.run("jsx", rules["explained-exception"], {
    valid: [
      "// eslint-disable-next-line design-system/use-menu -- 右クリックの位置に出す\n<div role='menu' />",
      "// eslint-disable-next-line no-console\nconsole.log(1);",
      // 設定コメントでも design-system 以外の規則は見ない。
      "/* eslint no-console: off */\nconsole.log(1);",
    ],
    invalid: [
      { code: "// eslint-disable-next-line design-system/use-menu\n<div role='menu' />", errors: [{ messageId: "reason" }] },
      { code: "/* eslint-disable design-system/use-menu -- まとめて */\n<div role='menu' />", errors: [{ messageId: "scope" }] },
      { code: "// eslint-disable-next-line\n<div role='menu' />", errors: [{ messageId: "blanket" }] },
      {
        code: "/* eslint-disable design-system/use-menu, design-system/explained-exception */\n<div role='menu' />",
        errors: [{ messageId: "self" }, { messageId: "scope" }],
      },
      {
        code: "// eslint-disable-next-line design-system/explained-exception -- 右クリックの位置に出す\n<div role='menu' />",
        errors: [{ messageId: "self" }],
      },
      { code: "/* eslint design-system/use-menu: 0 */\n<div role='menu' />", errors: [{ messageId: "config" }] },
      { code: "// eslint-disable-next-line design-system/use-menu -- TODO (#123)\n<div role='menu' />", errors: [{ messageId: "placeholder" }] },
    ],
  });
});

// コメントで検査を止める書き方。ふつうの lint ではコメント自身が explained-exception の報告まで消せる
// (bypassesPlainLint) ので、pnpm lint の後半 (inline-config-guard.mjs) がコメントを読まずに explained-exception を走らせて止める。
describe("comments that stop the design checks", () => {
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  const cssFile = { filePath: "src/app/styles/new-screen.css", body: ".title {\n  color: #ff0000;\n}\n" };
  const tsxFile = {
    filePath: "src/components/editor/NewPanel.tsx",
    body: 'import { X } from "lucide-react";\nexport function Panel() {\n  return <button type="button" aria-label="close"><X /></button>;\n}\n',
  };
  // 別々のセレクタにある色の違反2件が、同じ1行に並んでいる。
  const twoOnOneLine = { filePath: "src/app/styles/new-screen.css", body: ".title { color: #ff0000; } .note { color: #000000; }\n" };
  const oneOnOneLine = { filePath: "src/app/styles/new-screen.css", body: ".title { color: #ff0000; }\n" };
  const config = "設定コメント (";
  const hidden = "の違反が";
  const cases = [
    { name: "a config comment that turns a rule off in CSS", file: cssFile, comment: "/* eslint design-system/color-token: off */", expected: [config, hidden] },
    {
      name: "a config comment that also turns explained-exception off in CSS",
      file: cssFile,
      comment: "/* eslint design-system/color-token: off, design-system/explained-exception: off */",
      expected: [config, hidden],
      bypassesPlainLint: true,
    },
    {
      name: "a config comment with escaped rule names in CSS",
      file: cssFile,
      comment: '/* eslint "design-system\\u002fcolor-token": "off", "design-system\\u002fexplained-exception": "off" */',
      expected: [config, hidden],
      bypassesPlainLint: true,
    },
    { name: "a config comment that turns a rule off in TSX", file: tsxFile, comment: "/* eslint design-system/use-icon-button: off */", expected: [config, hidden] },
    {
      name: "a config comment that also turns explained-exception off in TSX",
      file: tsxFile,
      comment: '/* eslint "design-system/use-icon-button": 0, "design-system/explained-exception": 0 */',
      expected: [config, hidden],
      bypassesPlainLint: true,
    },
    {
      name: "a config comment with escaped rule names in TSX",
      file: tsxFile,
      comment: '/* eslint "design-system\\u002Fuse-icon-button": 0, "design-system\\/explained-exception": 0 */',
      expected: [config, hidden],
      bypassesPlainLint: true,
    },
    {
      name: "a whole-file disable that also names explained-exception in TSX",
      file: tsxFile,
      comment: "/* eslint-disable design-system/use-icon-button, design-system/explained-exception */",
      expected: ["explained-exception は止めない", "ファイルや範囲ごと止めない", hidden],
      bypassesPlainLint: true,
    },
    {
      name: "a whole-file disable with quoted rule names in TSX",
      file: tsxFile,
      comment: '/* eslint-disable "design-system/use-icon-button", "design-system/explained-exception" */',
      expected: ["explained-exception は止めない", "ファイルや範囲ごと止めない", hidden],
      bypassesPlainLint: true,
    },
    { name: "a disable without rule names in CSS", file: cssFile, comment: "/* eslint-disable */", expected: ["規則名の無い", hidden], bypassesPlainLint: true },
    { name: "a disable without rule names in TSX", file: tsxFile, comment: "/* eslint-disable */", expected: ["規則名の無い", hidden], bypassesPlainLint: true },
    {
      name: "one exception with a TODO reason that hides two violations",
      file: twoOnOneLine,
      comment: "/* eslint-disable-next-line design-system/color-token -- TODO */",
      expected: ["仮の言葉", "1つの例外で 2 件"],
    },
    {
      name: "one exception with a reason that hides two violations",
      file: twoOnOneLine,
      comment: "/* eslint-disable-next-line design-system/color-token -- 見本の色そのものを見せる */",
      expected: ["1つの例外で 2 件"],
      bypassesPlainLint: true,
    },
    {
      name: "an exception whose reason is only a placeholder",
      file: oneOnOneLine,
      comment: "/* eslint-disable-next-line design-system/color-token -- FIXME: あとで直す */",
      expected: ["仮の言葉"],
    },
    {
      name: "an exception whose placeholder reason carries a ticket number",
      file: oneOnOneLine,
      comment: "/* eslint-disable-next-line design-system/color-token -- TODO (#123) */",
      expected: ["仮の言葉"],
    },
  ];

  it.each(cases)("fails on $name", async ({ file, comment, expected, bypassesPlainLint }) => {
    const text = `${comment}\n${file.body}`;
    if (bypassesPlainLint) {
      const [plain] = await new ESLint({ cwd }).lintText(text, { filePath: `${cwd}${file.filePath}` });
      expect(plain.messages.filter((message) => message.severity === 2)).toEqual([]);
    }
    const problems = await findInlineConfigBypasses({ cwd, sources: [{ filePath: file.filePath, text }] });
    expect(problems.map(({ message }) => expected.find((part) => message.includes(part)) ?? message).sort()).toEqual([...expected].sort());
  });

  it("checks a registered color's initial value, and lets a fixed one through with a one-line reason", async () => {
    const filePath = `${cwd}src/app/styles/new-screen.css`;
    const registration = '@property --review-ink {\n  syntax: "<color>";\n  inherits: false;\n  initial-value: red;\n}\n';
    const designMessages = async (text) => (await new ESLint({ cwd }).lintText(text, { filePath }))[0].messages.filter((message) => message.ruleId?.startsWith("design-system/"));
    expect((await designMessages(registration)).map((message) => message.ruleId)).toEqual(["design-system/color-token"]);
    const excepted = registration.replace("  initial-value", "  /* eslint-disable-next-line design-system/color-token -- 確認の印は地の色によらず同じ赤にする */\n  initial-value");
    expect(await designMessages(excepted)).toEqual([]);
    expect(await findInlineConfigBypasses({ cwd, sources: [{ filePath: "src/app/styles/new-screen.css", text: excepted }] })).toEqual([]);
  });

  it("lets one-line exceptions with a reason through, one violation each", async () => {
    const text = tsxFile.body.replace("  return", "  // eslint-disable-next-line design-system/use-icon-button -- 文中のチップに入る小さな×\n  return");
    expect(await findInlineConfigBypasses({ cwd, sources: [{ filePath: tsxFile.filePath, text }] })).toEqual([]);
    // 同じ行の2件は、行の上と行の中の2つの例外で1件ずつ止められる。
    const css = "/* eslint-disable-next-line design-system/color-token -- 見本の色そのものを見せる */\n.title { color: #ff0000; } .note { color: #000000; } /* eslint-disable-line design-system/color-token -- 見本の色そのものを見せる */\n";
    expect(await findInlineConfigBypasses({ cwd, sources: [{ filePath: cssFile.filePath, text: css }] })).toEqual([
      expect.objectContaining({ message: expect.stringContaining("1つの例外で 2 件") }),
      expect.objectContaining({ message: expect.stringContaining("1つの例外で 2 件") }),
    ]);
  });
});
