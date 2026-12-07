import css from "@eslint/css";
import { ESLint, RuleTester } from "eslint";
import { fileURLToPath } from "node:url";

import designSystem from "./design-system.mjs";
import { findInlineConfigBypasses } from "./inline-config-guard.mjs";

const { rules } = designSystem;

const cssTester = new RuleTester({ plugins: { css }, language: "css/css" });
const jsxTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module", parserOptions: { ecmaFeatures: { jsx: true } } },
});

// explained-exception の検査は、止める対象の規則が実在する設定で走らせる。
const exceptionCssTester = new RuleTester({ plugins: { css, "design-system": designSystem }, language: "css/css" });
const exceptionJsxTester = new RuleTester({
  plugins: { "design-system": designSystem },
  languageOptions: { ecmaVersion: "latest", sourceType: "module", parserOptions: { ecmaFeatures: { jsx: true } } },
});

const value = { messageId: "value" };
const component = { messageId: "component" };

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
    ],
  });

  jsxTester.run("inline style", rules["color-token"], {
    valid: [
      "<div style={{ color: 'var(--text-secondary)' }} />",
      "<div style={{ color: shape.color }} />",
      "<div style={{ background: 'transparent' }} />",
    ],
    invalid: [
      { code: "<div style={{ color: '#2563eb' }} />", errors: [value] },
      { code: "<div style={{ backgroundColor: 'white' }} />", errors: [value] },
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
    ],
  });

  jsxTester.run("inline style", rules["spacing-token"], {
    valid: ["<div style={{ padding: 'var(--space-sm)' }} />", "<div style={{ gap: 2 }} />", "<div style={{ margin: offset }} />"],
    invalid: [
      { code: "<div style={{ gap: 6 }} />", errors: [value] },
      { code: "<div style={{ paddingLeft: '10px' }} />", errors: [value] },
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
      "a { border-top-left-radius: var(--radius-tool-sm); }",
    ],
    invalid: [
      { code: "a { border-radius: 999px; }", errors: [value] },
      { code: "a { border-radius: 50%; }", errors: [value] },
      { code: "a { border-radius: 6px 6px 0 0; }", errors: [value] },
      { code: "a { border-end-end-radius: 4px; }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["radius-token"], {
    valid: ["<div style={{ borderRadius: 'var(--radius-round)' }} />", "<div style={{ borderRadius: 0 }} />"],
    invalid: [{ code: "<div style={{ borderRadius: '14px' }} />", errors: [value] }],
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
      { code: "a { font-size: 15px; }", options: [{ scale: [15] }] },
    ],
    invalid: [
      { code: "a { font-size: 11.5px; }", errors: [value] },
      { code: "a { font-size: 15px; }", errors: [value] },
      { code: "a { font-size: 0.85em; }", errors: [value] },
      { code: "a { font-size: 10pt; }", errors: [value] },
      { code: "a { font-size: small; }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["font-size-scale"], {
    valid: ["<div style={{ fontSize: 13 }} />", "<div style={{ fontSize: '11px' }} />", "<div style={{ fontSize: size }} />"],
    invalid: [
      { code: "<div style={{ fontSize: 15 }} />", errors: [value] },
      { code: "<div style={{ fontSize: '0.9em' }} />", errors: [value] },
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
    ],
    invalid: [
      { code: "a { box-shadow: 0 1px 2px rgb(17 17 17 / 6%); }", errors: [value] },
      { code: "a { box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent); }", errors: [value] },
      { code: "a { box-shadow: var(--panel-shadow); }", errors: [value] },
    ],
  });
});

describe("design-system/z-index-token", () => {
  cssTester.run("css", rules["z-index-token"], {
    valid: ["a { z-index: 2; }", "a { z-index: -1; }", "a { z-index: var(--z-modal); }", "a { z-index: auto; }"],
    invalid: [
      { code: "a { z-index: 140; }", errors: [value] },
      { code: "a { z-index: 11; }", errors: [value] },
    ],
  });

  jsxTester.run("inline style", rules["z-index-token"], {
    valid: ["<div style={{ zIndex: 1 }} />", "<div style={{ zIndex: layer }} />"],
    invalid: [{ code: "<div style={{ position: 'fixed', zIndex: 190 }} />", errors: [value] }],
  });
});

describe("design-system/no-os-picker", () => {
  jsxTester.run("jsx", rules["no-os-picker"], {
    valid: ["<input type='text' />", "<input type='file' />", "<Select value={x} />"],
    invalid: [
      { code: "<select><option /></select>", errors: [component] },
      { code: "<input type='color' />", errors: [component] },
      { code: "<input type={'date'} />", errors: [component] },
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
    ],
  });
});

describe("design-system/use-menu", () => {
  jsxTester.run("jsx", rules["use-menu"], {
    valid: ["<Menu trigger={t} />", "<div role='listbox' />"],
    invalid: [
      { code: "<div role='menu' />", errors: [component] },
      { code: "<ToolbarPopover role='menu' />", errors: [component] },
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

describe("design-system/use-icon-button", () => {
  jsxTester.run("jsx", rules["use-icon-button"], {
    valid: [
      "import { X } from 'lucide-react'; <IconButton label='close'><X /></IconButton>",
      "import { Bold } from 'lucide-react'; <button className='icon-button'><Bold /></button>",
      "import { X } from 'lucide-react'; <button><X />{label}</button>",
      // lucide のアイコンでなければ判断しない (図形の見本など)。
      "<button><Swatch /></button>",
    ],
    invalid: [
      { code: "import { X } from 'lucide-react'; <button aria-label='close'><X size={14} /></button>", errors: [component] },
      { code: "import * as Icons from 'lucide-react'; <button>\n  <Icons.Trash2 />\n</button>", errors: [component] },
    ],
  });
});

describe("design-system/use-search-field", () => {
  jsxTester.run("jsx", rules["use-search-field"], {
    valid: ["<SearchField value={q} />", "<input type='text' />"],
    invalid: [{ code: "<input type='search' />", errors: [component] }],
  });
});

describe("design-system/explained-exception", () => {
  exceptionCssTester.run("css", rules["explained-exception"], {
    valid: [
      "/* eslint-disable-next-line design-system/color-token -- 色相の帯は色そのものを見せる */\na { color: red; }",
      "/* eslint-disable-next-line css/no-empty-blocks */\na {}",
    ],
    invalid: [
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
        code: "// eslint-disable-next-line design-system/explained-exception -- 理由\n<div role='menu' />",
        errors: [{ messageId: "self" }],
      },
      { code: "/* eslint design-system/use-menu: 0 */\n<div role='menu' />", errors: [{ messageId: "config" }] },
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
