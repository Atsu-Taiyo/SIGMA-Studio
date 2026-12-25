import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  addedExceptionsMarkdown,
  changesSince,
  compareBaselines,
  compareDocumentValues,
  desktopESLint,
  desktopLint,
  findAddedExceptions,
  findAddedViolations,
  inventoryMarkdown,
  lineMapping,
  prunedDocumentValues,
  renamesSince,
  reportAddedExceptions,
  rulesAtRef,
  screenOf,
  SUPPRESSIONS,
} from "./design-baseline.mjs";

const entry = (count) => ({ count });

test("a violation added to an already recorded file fails", () => {
  const { increases } = compareBaselines({
    base: { "src/a.css": { "design-system/color-token": entry(3) } },
    head: { "src/a.css": { "design-system/color-token": entry(4) } },
  });
  assert.deepEqual(increases, [{ file: "src/a.css", rule: "design-system/color-token", base: 3, head: 4 }]);
});

test("a new file may not start with recorded violations", () => {
  const { increases } = compareBaselines({
    base: {},
    head: { "src/new-screen.module.css": { "design-system/spacing-token": entry(1) } },
  });
  assert.equal(increases.length, 1);
});

test("fixed violations and renamed files pass", () => {
  const { increases } = compareBaselines({
    base: { "src/old.css": { "design-system/radius-token": entry(5) } },
    head: { "src/new.css": { "design-system/radius-token": entry(4) } },
    renames: new Map([["src/new.css", "src/old.css"]]),
  });
  assert.deepEqual(increases, []);
});

test("a rule added in the same change may record what it finds", () => {
  const { increases } = compareBaselines({
    base: {},
    head: { "src/a.tsx": { "design-system/use-new-thing": entry(7) } },
    newRules: new Set(["design-system/use-new-thing"]),
  });
  assert.deepEqual(increases, []);
});

test("only design-system rules may be bulk suppressed", () => {
  const { foreign } = compareBaselines({
    base: {},
    head: { "src/a.tsx": { "react-hooks/exhaustive-deps": entry(1) } },
  });
  assert.deepEqual(foreign, ["src/a.tsx: react-hooks/exhaustive-deps"]);
});

// base のプラグインが import するパッケージ (@eslint/plugin-kit) を見つけられないと、base より後の PR の CI がすべて落ちる。
test("the rules defined at a ref are read even when the plugin imports packages", async () => {
  const rules = await rulesAtRef("HEAD");
  assert.ok(rules.has("design-system/explained-exception"));
  assert.ok(rules.has("design-system/color-token"));
});

test("files group into the screens people see", () => {
  assert.equal(screenOf("src/app/styles/workspace.css"), "教材一覧");
  assert.equal(screenOf("src/components/workspace/WorkspaceCreateDialog.tsx"), "教材一覧");
  assert.equal(screenOf("src/features/ai-edit/view/FrameChat.module.css"), "AIチャット・AIの提案");
  assert.equal(screenOf("src/components/editor/SomeNewPanel.tsx"), "編集画面のその他のパネルとダイアログ");
});

test("the recorded baseline only holds design-system rules and every file maps to a named screen", () => {
  const suppressions = JSON.parse(readFileSync(new URL(`../${SUPPRESSIONS}`, import.meta.url), "utf8"));
  assert.deepEqual(compareBaselines({ base: suppressions, head: suppressions }).foreign, []);
  const unnamed = Object.keys(suppressions).filter((file) => screenOf(file).startsWith("src/"));
  assert.deepEqual(unnamed, [], "Add the directory to SCREENS in scripts/design-baseline.mjs");
  assert.match(inventoryMarkdown(suppressions), /\| \*\*合計\*\* \|/);
});

// ---------------------------------------------------------------------------
// Violations one by one
// ---------------------------------------------------------------------------

const DESKTOP = fileURLToPath(new URL("../apps/desktop/", import.meta.url));
const CSS_FILE = "src/app/styles/design-baseline-fixture.css";
const TSX_FILE = "src/components/editor/DesignBaselineFixture.tsx";
const COLOR = "design-system/color-token";
const ICON_BUTTON = "design-system/use-icon-button";

const lint = await desktopLint();
const addedIn = async (changes) => (await findAddedViolations({ changes, lint })).map(({ file, line, rule }) => ({ file, line, rule }));

test("head lines map back to base lines around added, removed and rewritten lines", () => {
  const toBase = lineMapping("a\nb\nc\nd\ne\n", "a\nnew\nb\nd\nE\ne\n");
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(toBase), [1, undefined, 2, 4, undefined, 5]);
  assert.deepEqual([1, 2].map(lineMapping("same\n", "same\n")), [1, 2]);
});

// Reviewer の再現手順: CSS の色の直書き1件を記録 → 古い1件をトークンに直し、別の箇所に1件足す。
test("fixing a recorded violation does not make room for a new one", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n.body {\n  padding: var(--space-sm);\n}\n";
  const headText = ".title {\n  color: var(--text-primary);\n}\n.body {\n  padding: var(--space-sm);\n  color: #000000;\n}\n";
  const record = { [CSS_FILE]: { [COLOR]: { count: 1 } } };

  // 件数だけの比べ方ではすり抜ける: 記録を当てた lint は通り、記録の JSON も変わらない。
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-design-suppressions-"));
  try {
    const suppressionsLocation = path.join(directory, "eslint-suppressions.json");
    writeFileSync(suppressionsLocation, JSON.stringify(record));
    const ESLint = await desktopESLint();
    const eslint = new ESLint({ cwd: DESKTOP, applySuppressions: true, suppressionsLocation });
    const [result] = await eslint.lintText(headText, { filePath: path.join(DESKTOP, CSS_FILE) });
    assert.equal(result.errorCount, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.deepEqual(compareBaselines({ base: record, head: record }).increases, []);

  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), [{ file: CSS_FILE, line: 6, rule: COLOR }]);
});

test("the same declaration moved to another place counts as new", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n.body {\n  padding: var(--space-sm);\n}\n";
  const headText = ".title {\n  color: var(--text-primary);\n}\n.body {\n  padding: var(--space-sm);\n  color: #ffffff;\n}\n";
  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), [{ file: CSS_FILE, line: 6, rule: COLOR }]);
});

test("a violation rewritten in place counts as new", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n";
  const headText = ".title {\n  color: #eeeeee;\n}\n";
  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), [{ file: CSS_FILE, line: 2, rule: COLOR }]);
});

test("violations left as they were pass, even when lines around them change or the file is renamed", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n.body {\n  padding: var(--space-sm);\n}\n.note {\n  color: #000000;\n}\n";
  const headText = "/* 見出し */\n.title {\n  color: #ffffff;\n  margin: 0;\n}\n.note {\n  color: #000000;\n}\n";
  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), []);
  assert.deepEqual(await addedIn([{ file: "src/app/styles/renamed-fixture.css", baseText, headText: baseText }]), []);
});

test("a new file starts without violations", async () => {
  assert.deepEqual(await addedIn([{ file: CSS_FILE, headText: ".title {\n  color: #ffffff;\n}\n" }]), [{ file: CSS_FILE, line: 2, rule: COLOR }]);
});

// Reviewer の再現手順: 通常の .ts・.js に置いた CSS.registerProperty も、実際の eslint.config.mjs と design:check で落ちる。
test("a color registered from a .ts or .js file fails through the real config and design:check", async () => {
  const ESLint = await desktopESLint();
  const eslint = new ESLint({ cwd: DESKTOP });
  const headText = "window.CSS.registerProperty({ name: '--review-ink', syntax: '<color>', inherits: false, initialValue: 'CanvasText' });\n";
  for (const file of ["src/lib/register-review-ink.ts", "src/lib/register-review-ink.js", "src/lib/register-review-ink.mjs"]) {
    const [result] = await eslint.lintText(headText, { filePath: path.join(DESKTOP, file) });
    const design = result.messages.filter(({ ruleId }) => ruleId?.startsWith("design-system/")).map(({ ruleId, line }) => ({ ruleId, line }));
    assert.deepEqual(design, [{ ruleId: COLOR, line: 1 }], file);
    assert.deepEqual(await addedIn([{ file, headText }]), [{ file, line: 1, rule: COLOR }], file);
  }
});

// JS 側の値の規則と部品の規則は、src 以下の UI のコードに拡張子によらずそろって効く。外すのはテストと、理由を書いた場所だけ。
test("the design rules reach every JS and TS file under src the same way", async () => {
  const ESLint = await desktopESLint();
  const eslint = new ESLint({ cwd: DESKTOP });
  const { componentRules, valueRules } = await import(pathToFileURL(path.join(DESKTOP, "eslint/design-system.mjs")).href);
  const ids = (rules) => Object.keys(rules).map((name) => `design-system/${name}`);
  const enabled = async (file) => {
    const { rules = {} } = (await eslint.calculateConfigForFile(path.join(DESKTOP, file))) ?? {};
    const severity = (setting) => (Array.isArray(setting) ? setting[0] : setting);
    return new Set(Object.entries(rules).filter(([, setting]) => [2, "error"].includes(severity(setting))).map(([id]) => id));
  };
  const values = ids(valueRules);
  const components = ids(componentRules);
  for (const extension of ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"]) {
    const ui = await enabled(`src/lib/design-scope-probe.${extension}`);
    for (const id of [...values, ...components, "design-system/explained-exception"]) assert.ok(ui.has(id), `${id} on .${extension}`);
    // テストは期待値や入力として直書きの値と素の要素を書く。OS のピッカーの規則と例外の規則だけは、どこにでも掛ける。
    const tests = await enabled(`src/lib/design-scope-probe.test.${extension}`);
    for (const id of [...values, ...components]) assert.equal(tests.has(id), id === "design-system/no-os-picker", `${id} on .test.${extension}`);
  }
  // 値の規則はフォルダごとには外さない。教材を描くフォルダに足したファイルも、何もしなければ検査される。
  for (const probe of ["src/features/rendering/adapters/react/DesignScopeProbe.tsx", "src/components/print/paged-render/DesignScopeProbe.tsx"]) {
    const rules = await enabled(probe);
    assert.ok([...values, ...components].every((id) => rules.has(id)), probe);
  }
  // 共有の文書面の CSS (印刷・PDF・ビューア・編集画面) は検査する。外すのは値の定義のファイルだけ。
  const surface = await enabled("src/app/document-surface.css");
  // 太さだけは掛けない。紙面の見出しや問題番号の太さは組版で決めた値で、画面の2段階 (400・650) に寄せると PDF が変わる。
  assert.deepEqual(values.filter((id) => !surface.has(id)), ["design-system/font-weight-scale"], "src/app/document-surface.css");
  // 外すのは、教材の中身だけを描くと確かめて一覧に書いたファイルの値の規則だけ。部品の規則はそのまま掛かる。
  for (const { file } of await documentContentFiles()) {
    const rules = await enabled(file);
    assert.equal(values.some((id) => rules.has(id)), false, file);
    if (!file.endsWith(".css")) assert.ok(components.every((id) => rules.has(id)), file);
    // 値の定義のファイルには、値の規則のかわりに、定義と記録を見る規則と例外の規則を掛ける。
    if (file.endsWith(".css")) assert.ok(["design-system/document-value", "design-system/explained-exception"].every((id) => rules.has(id)), file);
  }
  // 共通部品そのものは部品の規則だけを外す。
  const shared = await enabled("src/components/ui/DesignScopeProbe.tsx");
  assert.deepEqual([values.every((id) => shared.has(id)), components.filter((id) => id !== "design-system/no-os-picker").some((id) => shared.has(id))], [true, false]);
});

// iPad の画面のコード (apps/ipad) にも、PC と同じ規則が掛かる。掛けないのはビルドの出力と試験だけ。
test("the design rules reach the iPad app the same way", async () => {
  const ESLint = await desktopESLint();
  const eslint = new ESLint({ cwd: DESKTOP });
  const { componentRules, cssRules, errorRules, jsxValueRules } = await import(pathToFileURL(path.join(DESKTOP, "eslint/design-system.mjs")).href);
  const inIpad = (file) => path.join(DESKTOP, "../ipad", file);
  const enabled = async (file) =>
    Object.entries((await eslint.calculateConfigForFile(inIpad(file))).rules)
      .filter(([id, [severity]]) => id.startsWith("design-system/") && severity === 2)
      .map(([id]) => id)
      .sort();
  for (const file of ["tablet.css", "settings.css", "shared/design-scope-probe.css"]) assert.deepEqual(await enabled(file), Object.keys(cssRules).sort(), file);
  const code = Object.keys({ ...jsxValueRules, ...errorRules(componentRules), "design-system/explained-exception": "error" }).sort();
  for (const file of ["Workspace.tsx", "ai/DesignScopeProbe.tsx", "shared/design-scope-probe.ts", "design-scope-probe.mjs"]) assert.deepEqual(await enabled(file), code, file);
  for (const file of ["Web/notebook.css", "tests/browser/design-scope-probe.ts"]) assert.equal(await eslint.isPathIgnored(inIpad(file)), true, file);
});

// ---------------------------------------------------------------------------
// Files left out of the value rules
// ---------------------------------------------------------------------------

const SPACING = "design-system/spacing-token";
const FONT_SIZE = "design-system/font-size-scale";
const documentContentFiles = async () => (await import(pathToFileURL(path.join(DESKTOP, "eslint.config.mjs")).href)).DOCUMENT_CONTENT_FILES;

// 操作の要素と操作の役割。外したファイルにこれがあれば、アプリの操作のUIが混ざっている。
const INTERACTIVE_ELEMENTS = new Set(["button", "input", "select", "textarea", "form", "details", "summary", "dialog", "option"]);
const INTERACTIVE_ROLES = new Set(
  "button link checkbox radio switch slider spinbutton textbox searchbox combobox listbox option menu menubar menuitem menuitemcheckbox menuitemradio tab tablist tree treeitem grid gridcell scrollbar dialog alertdialog".split(" "),
);

/**
 * ファイルの中の、操作の要素・イベントの処理・操作の役割・フォーカスの順番と、アプリの文言 (i18n) や共通部品を使う箇所。
 * 読み方は実際の設定のパーサー (TSX も読める) に任せ、その場の規則で木をたどる。
 */
async function operationsIn(file, text) {
  const operations = {
    meta: { type: "problem", schema: [] },
    create(context) {
      const at = (node, what) => context.report({ node, message: what });
      const nameOf = (node) => (node?.type === "JSXIdentifier" ? node.name : node?.type === "JSXNamespacedName" ? `${node.namespace.name}:${node.name.name}` : undefined);
      return {
        ImportDeclaration(node) {
          const from = String(node.source.value);
          if (/(^|\/)i18n(\/|$)/.test(from) || from.startsWith("@/components/ui")) at(node, `import ${from}`);
        },
        JSXOpeningElement(node) {
          const tag = nameOf(node.name);
          if (INTERACTIVE_ELEMENTS.has(tag)) at(node, `<${tag}>`);
        },
        JSXAttribute(node) {
          const name = nameOf(node.name);
          const value = node.value?.type === "Literal" ? String(node.value.value) : undefined;
          if (/^on[A-Z]/.test(name) || name === "tabIndex" || name === "contentEditable") at(node, name);
          if (name === "role" && (value === undefined || INTERACTIVE_ROLES.has(value))) at(node, `role=${value ?? "{…}"}`);
        },
        CallExpression(node) {
          if (node.callee.type === "Identifier" && ["useT", "createTranslator"].includes(node.callee.name)) at(node, `${node.callee.name}()`);
        },
      };
    },
  };
  const ESLint = await desktopESLint();
  const eslint = new ESLint({
    cwd: DESKTOP,
    overrideConfig: [{ files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"], plugins: { probe: { rules: { operations } } }, rules: { "probe/operations": "error" } }],
    ruleFilter: ({ ruleId }) => ruleId === "probe/operations",
  });
  const [result] = await eslint.lintText(text, { filePath: path.join(DESKTOP, file) });
  assert.equal(result.messages.filter(({ fatal }) => fatal).length, 0, `${file} を読めない`);
  return result.messages.map(({ line, message }) => `${line}: ${message}`);
}

const DOCUMENT_VALUE = "design-system/document-value";
const VALUES_FILE = "src/app/document-surface-values.css";
const SURFACE_FILE = "src/app/document-surface.css";
const readDesktop = (file) => readFileSync(path.join(DESKTOP, file), "utf8");

/** 実際の設定で値の定義のファイルを検査し、design-system/document-value の報告を `行 messageId` で返す。 */
async function documentValueReports(text, options = {}) {
  const ESLint = await desktopESLint();
  const eslint = new ESLint({ cwd: DESKTOP, ...options });
  const [result] = await eslint.lintText(text, { filePath: path.join(DESKTOP, VALUES_FILE) });
  assert.equal(result.messages.filter(({ fatal }) => fatal).length, 0, "CSS を読めない");
  return result.messages.filter(({ ruleId }) => ruleId === DOCUMENT_VALUE).map(({ line, messageId }) => `${line} ${messageId}`);
}

/** 値の定義のファイルの :root の終わりに定義を足す。 */
function withDefinitions(text, lines) {
  const head = text.replace(/\n\}\n$/, `\n${lines.map((line) => `  ${line}`).join("\n")}\n}\n`);
  assert.notEqual(head, text, ":root の終わりが見つからない");
  return head;
}

/** 文字列の中で、その文字列で始まる行の行番号。 */
const lineOf = (text, start) => text.split("\n").findIndex((line) => line.trim().startsWith(start)) + 1;

test("files left out of the value rules only draw document content", async () => {
  const files = await documentContentFiles();
  assert.ok(files.length > 0);
  for (const { file, reason } of files) {
    assert.ok(typeof reason === "string" && reason.trim().length > 0, `${file}: 理由を1行書く`);
    const text = readFileSync(path.join(DESKTOP, file), "utf8");
    if (file.endsWith(".css")) {
      assert.deepEqual(await documentValueReports(text), [], `${file} は :root に記録した --doc-* を定義するだけにする。ルールは検査される CSS に書く`);
      continue;
    }
    assert.deepEqual(await operationsIn(file, text), [], `${file} に操作のUIかアプリの文言がある。別のコンポーネントのファイルに分ける`);
  }
  // 見つけ方そのものの確かめ: 操作のUIが混ざったファイルは、この一覧に入れられない。
  const found = async (file, text = readFileSync(path.join(DESKTOP, file), "utf8")) => (await operationsIn(file, text)).map((entry) => entry.replace(/^\d+: /, ""));
  const graph = await found("src/features/rendering/adapters/react/Graph2DPreview.tsx");
  for (const expected of ["onPointerDown", "useT()", "import @/lib/i18n/react"]) assert.ok(graph.includes(expected), expected);
  const surface = await found("src/components/print/paged-render/PagedRenderSurface.tsx");
  for (const expected of ["onClick", "useT()", "import @/components/ui/Button"]) assert.ok(surface.includes(expected), expected);
  assert.deepEqual(await found("src/lib/operations-probe.tsx", 'export const A = () => <div role="button" tabIndex={0}><input /><span role="img" /></div>;'), ["role=button", "tabIndex", "<input>"]);
});

test("the document values file only holds recorded :root definitions", async () => {
  const text = readDesktop(VALUES_FILE);
  // 規則を書くと落ちる (10回目の Reviewer の再現の、編集用の注意書きの規則を足す)。
  const rule = `${text}\n.graph2d-visibility-warning { fill: #b91c1c; font-size: 17px; }\n`;
  const ruleLine = lineOf(rule, ".graph2d-visibility-warning");
  assert.deepEqual(await documentValueReports(rule), [`${ruleLine} definitionsOnly`, `${ruleLine} definitionsOnly`, `${ruleLine} definitionsOnly`]);
  // :root の中でも、紙面の値でない宣言は落ちる。at-rule は中の :root ごと落ちる。
  const others = withDefinitions(text, ["color: red;", "--gap: 13px;"]);
  assert.deepEqual(await documentValueReports(others), [`${lineOf(others, "color:")} definitionsOnly`, `${lineOf(others, "--gap:")} definitionsOnly`]);
  const media = `${text}@media print { :root { --doc-ink: #000; } }\n`;
  assert.deepEqual(await documentValueReports(media), [`${lineOf(media, "@media")} definitionsOnly`]);
  // 記録に無い名前、記録と違う値、記録にあって定義の無い名前は落ちる。
  const added = withDefinitions(text, ["--doc-new-ink: #b91c1c;"]);
  assert.deepEqual(await documentValueReports(added), [`${lineOf(added, "--doc-new-ink:")} unrecorded`]);
  const changed = text.replace("--doc-ink: #111111;", "--doc-ink: #b91c1c;");
  assert.deepEqual(await documentValueReports(changed), [`${lineOf(changed, "--doc-ink:")} changed`]);
  const removed = text.replace(/\n\s*--doc-reference:[^\n]*/, "");
  assert.deepEqual(await documentValueReports(removed), ["1 stale"]);
});

test("the document value record grows only by names added or values changed", () => {
  const file = VALUES_FILE;
  const base = { [file]: { "--doc-a": "#111111", "--doc-b": "8px", "--doc-c": "1px" } };
  const head = { [file]: { "--doc-a": "#111111", "--doc-b": "9px", "--doc-d": "#b91c1c" } };
  assert.deepEqual(compareDocumentValues({ base, head }), [
    { file, name: "--doc-b", value: "9px", base: "8px" },
    { file, name: "--doc-d", value: "#b91c1c" },
  ]);
  assert.deepEqual(compareDocumentValues({ base: {}, head }).length, 3);
  // 定義の無くなった名前は design:prune が記録から消す。
  assert.deepEqual(prunedDocumentValues(base, () => new Set(["--doc-a", "--doc-c"])), { [file]: { "--doc-a": "#111111", "--doc-c": "1px" } });
  // 記録は、いまの定義のファイルの名前と値そのもの。
  const record = JSON.parse(readDesktop("document-values.json"));
  assert.deepEqual(Object.keys(record), [VALUES_FILE]);
  assert.deepEqual(prunedDocumentValues(record, (name) => new Set(Object.keys(record[name]))), record);
});

/** `src` 以下の JS・TS・CSS (テストを除く) のうち、`var(--doc-*)` で紙面の値を読むもの。 */
function documentValueReaders() {
  const source = path.join(DESKTOP, "src");
  return readdirSync(source, { recursive: true })
    .map((entry) => `src/${entry.split(path.sep).join("/")}`)
    .filter((file) => /\.(?:css|[cm]?[jt]sx?)$/.test(file) && !/\.(?:test|spec)\./.test(file))
    .filter((file) => /var\(\s*--(?:shadow-)?doc-/.test(readFileSync(path.join(DESKTOP, file), "utf8")))
    .sort();
}

// 値の定義のファイルは検査されないので、そこへ置いた値をアプリの画面の CSS や style から読むと、検査を通らずに直書きの値を使える。
// 紙面の値を読むのは共有の文書面の CSS だけにする。アプリの画面はトークンを使い、紙面の規則は document-surface.css に置く。
test("only the shared document surface reads the document values (--doc-*)", () => {
  assert.deepEqual(documentValueReaders(), ["src/app/document-surface.css"]);
});

const csstree = createRequire(path.join(DESKTOP, "package.json"))("@eslint/css-tree");

/** CSS の宣言が要素を消すか (display: none・visibility: hidden)。 */
const hides = (declaration) =>
  (declaration.property === "display" && csstree.generate(declaration.value).trim().toLowerCase() === "none") ||
  (declaration.property === "visibility" && csstree.generate(declaration.value).trim().toLowerCase() === "hidden");

/** CSS の宣言が入力の案内を描くか。印刷・PDF では `.paged-render [data-placeholder]::before` がまとめて隠す。 */
const drawsGuide = (declaration) => declaration.property === "content" && /\battr\(\s*data-placeholder\b/.test(csstree.generate(declaration.value));

/** 中身が空の要素だけに当たるセレクタの部分。`br.ProseMirror-trailingBreak` は ProseMirror が空の欄に置く改行。 */
const EMPTY_ONLY = /^\[data-empty=|:empty\b|\.ProseMirror-trailingBreak:only-child/;

/**
 * セレクタの最後の複合セレクタ (対象の要素) にあるクラス。空のときだけ当たるものは、中身があれば印刷される教材の部品
 * (枠のタイトル・数式など) なので、編集画面だけの印や案内には数えない。
 */
function subjectClasses(selector) {
  let last = [];
  selector.children.forEach((node) => {
    last = node.type === "Combinator" ? [] : [...last, node];
  });
  if (last.some((node) => EMPTY_ONLY.test(csstree.generate(node)))) return [];
  return last.filter(({ type }) => type === "ClassSelector").map(({ name }) => name);
}

/**
 * 印刷で隠すクラス。編集画面の CSS (共有の紙面の CSS と値の定義のファイルを除く src の CSS) で、`.paged-render …`
 * (印刷・PDF の描画) か `@media print` の中で display: none・visibility: hidden にするルールと、入力の案内を描くルールの、対象の要素のクラス。
 * 印刷・PDF は編集画面と同じ PageCanvasEditor で紙面を描くので、編集画面だけの印や案内はここで隠している。
 */
function printHiddenClasses() {
  const hidden = new Set();
  const files = readdirSync(path.join(DESKTOP, "src"), { recursive: true })
    .map((entry) => `src/${entry.split(path.sep).join("/")}`)
    .filter((file) => file.endsWith(".css") && file !== SURFACE_FILE && file !== VALUES_FILE);
  for (const file of files) {
    csstree.walk(csstree.parse(readDesktop(file)), {
      visit: "Rule",
      enter(rule) {
        const guide = rule.block.children.some(drawsGuide);
        if (rule.prelude.type !== "SelectorList" || !(guide || rule.block.children.some(hides))) return;
        const print = this.atrule?.name === "media" && /\bprint\b/i.test(csstree.generate(this.atrule.prelude ?? { type: "Raw", value: "" }));
        rule.prelude.children.forEach((selector) => {
          if (guide || print || /^\.paged-render\s/.test(csstree.generate(selector))) for (const name of subjectClasses(selector)) hidden.add(name);
        });
      },
    });
  }
  return hidden;
}

/** CSS の中で、印刷で隠すクラスを使うセレクタのクラス名 (出てくる順)。 */
function printHiddenClassesStyledIn(text, hidden = printHiddenClasses()) {
  const found = [];
  csstree.walk(csstree.parse(text), {
    visit: "ClassSelector",
    enter(node) {
      if (hidden.has(node.name)) found.push(node.name);
    },
  });
  return found;
}

// 印刷で隠すもの (編集記号・改ページの印・表示範囲外の案内など、編集画面だけの印や案内) の見た目は、共有の紙面の CSS に置かない。
// 置くと、紙面の値 (--doc-*) を読んで検査を通らずに見た目を決められる。編集画面だけの見た目はエディタの CSS にトークンで書く。
test("the shared document surface CSS styles no class that print hides as an editing aid", () => {
  const hidden = printHiddenClasses();
  // 見つけ方そのものの確かめ: 編集記号、空の段落の案内、改ページの印、グラフの表示範囲外の案内は、印刷で隠している。
  for (const name of ["text-formatting-mark", "is-editor-empty", "page-break-marker", "graph2d-visibility-warning"]) assert.ok(hidden.has(name), name);
  // 枠のタイトルと数式は、空のときだけ隠す教材の部品。見た目は共有の紙面の CSS に置く。
  for (const name of ["sigma-doc-box-title", "math-preview"]) assert.ok(!hidden.has(name), name);
  const surface = readDesktop(SURFACE_FILE);
  assert.deepEqual(printHiddenClassesStyledIn(surface, hidden), [], `${SURFACE_FILE} に編集画面だけの見た目がある。エディタの CSS に移してトークンで書く`);
  assert.deepEqual(printHiddenClassesStyledIn(`${surface}\n.ProseMirror p .text-formatting-mark::after { color: var(--doc-ink); }\n`, hidden), ["text-formatting-mark"]);
});

// Reviewer の再現手順 (11回目): 直書きの値を紙面の値 (--doc-*) に切り出し、共有の紙面の CSS の編集用の警告から var() で読む。
// 値の定義のファイルをファイルごと値の規則から外していたので、ESLint も design:check も通り、新しい例外の一覧にも出なかった。
test("raw values moved into new document values fail through the real config, design:check and the record comparison", async () => {
  const valuesBase = readDesktop(VALUES_FILE);
  const valuesHead = withDefinitions(valuesBase, ["--doc-graph-warning-ink: #b91c1c;", "--doc-graph-warning-size: 17px;"]);
  const surfaceBase = readDesktop(SURFACE_FILE);
  const surfaceHead = `${surfaceBase}\n.graph2d-visibility-warning { fill: var(--doc-graph-warning-ink); font-size: var(--doc-graph-warning-size); }\n`;
  const definitionLines = ["--doc-graph-warning-ink:", "--doc-graph-warning-size:"].map((start) => lineOf(valuesHead, start));
  // ESLint: 記録に無い紙面の値が2件。読む側は var() なので値の規則には掛からない。
  assert.deepEqual(await documentValueReports(valuesHead), definitionLines.map((line) => `${line} unrecorded`));
  // design:check: 足した行の違反として2件。
  const changes = [
    { file: VALUES_FILE, baseText: valuesBase, headText: valuesHead },
    { file: SURFACE_FILE, baseText: surfaceBase, headText: surfaceHead },
  ];
  assert.deepEqual(await addedIn(changes), definitionLines.map((line) => ({ file: VALUES_FILE, line, rule: DOCUMENT_VALUE })));
  // 記録に足せば lint は通るが、design:check が記録の増えた2件を数えて落とす (design-baseline-increase ラベルで通す)。
  const record = JSON.parse(readDesktop("document-values.json"));
  const grown = { ...record, [VALUES_FILE]: { ...record[VALUES_FILE], "--doc-graph-warning-ink": "#b91c1c", "--doc-graph-warning-size": "17px" } };
  const withGrownRecord = { overrideConfig: [{ files: [VALUES_FILE], rules: { [DOCUMENT_VALUE]: ["error", { recorded: grown[VALUES_FILE] }] } }] };
  assert.deepEqual(await documentValueReports(valuesHead, withGrownRecord), []);
  assert.deepEqual(compareDocumentValues({ base: record, head: grown }), [
    { file: VALUES_FILE, name: "--doc-graph-warning-ink", value: "#b91c1c" },
    { file: VALUES_FILE, name: "--doc-graph-warning-size", value: "17px" },
  ]);
  // 編集画面だけの警告 (印刷で隠す) の見た目を共有の紙面の CSS に置いたことも落ちる。
  assert.deepEqual(printHiddenClassesStyledIn(surfaceHead), ["graph2d-visibility-warning"]);
});

// Reviewer の再現手順: 教材の紙面の CSS (document-surface.css) に、編集用の注意書きの直書きの色と文字の大きさを足す。
// ファイルごと値の規則から外していたときは ESLint も design:check も通っていた。
test("an editing warning style added to the shared document surface CSS fails through the real config and design:check", async () => {
  const ESLint = await desktopESLint();
  const eslint = new ESLint({ cwd: DESKTOP });
  const file = "src/app/document-surface.css";
  const baseText = readFileSync(path.join(DESKTOP, file), "utf8");
  const headText = `${baseText}\n.graph2d-visibility-warning { fill: #b91c1c; font-size: 17px; }\n`;
  const line = headText.split("\n").length - 1;
  const byPlace = (a, b) => a.line - b.line || a.rule.localeCompare(b.rule);
  const expected = [COLOR, FONT_SIZE].map((rule) => ({ file, line, rule })).sort(byPlace);
  const [result] = await eslint.lintText(headText, { filePath: path.join(DESKTOP, file) });
  const design = result.messages.filter(({ ruleId }) => ruleId?.startsWith("design-system/")).map(({ ruleId, line }) => ({ file, line, rule: ruleId }));
  assert.deepEqual(design.sort(byPlace), expected);
  assert.deepEqual((await addedIn([{ file, baseText, headText }])).sort(byPlace), expected);
});

// Reviewer の再現手順: 教材を描くフォルダにある操作のUI (グラフの切り取りの案内、印刷プレビューの失敗の案内) に、
// 直書きの色と余白を足す。フォルダごと外していたときは ESLint も design:check も通っていた。
test("raw colors and spacing added to operation UI in rendering files fail through the real config and design:check", async () => {
  const ESLint = await desktopESLint();
  const eslint = new ESLint({ cwd: DESKTOP });
  const injected = ' style={{ color: "#e11d48", background: "#fff1f2", padding: "13px" }}';
  const cases = [
    { file: "src/features/rendering/adapters/react/Graph2DPreview.tsx", anchor: '<div className="graph2d-crop-hint" role="note"' },
    { file: "src/components/print/paged-render/PagedRenderSurface.tsx", anchor: 'className="paged-surface-stalled"' },
  ];
  const byPlace = (a, b) => a.line - b.line || a.rule.localeCompare(b.rule);
  for (const { file, anchor } of cases) {
    const baseText = readFileSync(path.join(DESKTOP, file), "utf8");
    assert.equal(baseText.split(anchor).length, 2, `${file}: ${anchor}`);
    const headText = baseText.replace(anchor, anchor + injected);
    const line = headText.slice(0, headText.indexOf(anchor)).split("\n").length;
    const expected = [COLOR, COLOR, SPACING].map((rule) => ({ file, line, rule })).sort(byPlace);
    const [result] = await eslint.lintText(headText, { filePath: path.join(DESKTOP, file) });
    const design = result.messages.filter(({ ruleId }) => ruleId?.startsWith("design-system/")).map(({ ruleId, line }) => ({ file, line, rule: ruleId }));
    assert.deepEqual(design.sort(byPlace), expected, file);
    assert.deepEqual((await addedIn([{ file, baseText, headText }])).sort(byPlace), expected, file);
  }
});

test("replacing one raw icon button and adding another in TSX fails", async () => {
  const component = (body) => `import { Plus, X } from "lucide-react";\nimport { IconButton } from "@/components/ui/Button";\nexport function Panel() {\n  return (\n    <div>\n${body}\n    </div>\n  );\n}\n`;
  const raw = (icon) => `      <button type="button" aria-label="${icon}"><${icon} /></button>`;
  const shared = '      <IconButton label="X"><X /></IconButton>';
  const baseText = component([raw("X"), "      <p>本文</p>"].join("\n"));
  const headText = component([shared, "      <p>本文</p>", raw("Plus")].join("\n"));
  assert.deepEqual(await addedIn([{ file: TSX_FILE, baseText, headText }]), [{ file: TSX_FILE, line: 8, rule: ICON_BUTTON }]);
  // 書き換えていない素のボタンは、そのままなら通る。
  const untouched = component([raw("X"), "      <p>本文を書き換えた</p>"].join("\n"));
  assert.deepEqual(await addedIn([{ file: TSX_FILE, baseText, headText: untouched }]), []);
});

// ---------------------------------------------------------------------------
// Exceptions added in the change
// ---------------------------------------------------------------------------

const exceptionsIn = async (changes) => (await findAddedExceptions({ changes, lint })).map(({ file, line, rule, reason }) => ({ file, line, rule, reason }));
const cssException = (reason) => `/* eslint-disable-next-line design-system/color-token -- ${reason} */`;

// 一覧の行は、例外が止めた違反の行。
test("exceptions added or rewritten in the change are listed with file, line, rule and reason", async () => {
  const baseText = [".swatch {", `  ${cssException("見本の色そのものを見せる")}`, "  color: #ff0000;", "}", ""].join("\n");
  const headText = [
    ".swatch {",
    `  ${cssException("見本の色そのものを見せる")}`,
    "  color: #ff0000;",
    "}",
    ".hue {",
    `  ${cssException("後ほど対応します (#123)")}`,
    "  background: #00ff00;",
    "  /* eslint-disable-next-line css/no-important -- design-system の規則ではない */",
    "  color: red !important;",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(await exceptionsIn([{ file: CSS_FILE, baseText, headText }]), [
    { file: CSS_FILE, line: 7, rule: COLOR, reason: "後ほど対応します (#123)" },
  ]);
  // 理由だけを書き換えた例外も、新しい例外として出す。
  const rewritten = baseText.replace("見本の色そのものを見せる", "need to fix eventually (#123)");
  assert.deepEqual(await exceptionsIn([{ file: CSS_FILE, baseText, headText: rewritten }]), [
    { file: CSS_FILE, line: 3, rule: COLOR, reason: "need to fix eventually (#123)" },
  ]);
  // 前からある例外は、周りの行が変わっても出さない。
  assert.deepEqual(await exceptionsIn([{ file: CSS_FILE, baseText, headText: `/* 見出し */\n${baseText}` }]), []);
});

test("exceptions in a new TSX file are listed", async () => {
  const headText = [
    'import { X } from "lucide-react";',
    "export function Chip() {",
    "  return (",
    "    // eslint-disable-next-line design-system/use-icon-button -- 文中のチップに入る12pxの×",
    '    <button type="button" aria-label="remove"><X size={12} /></button>',
    "  );",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(await exceptionsIn([{ file: TSX_FILE, headText }]), [
    { file: TSX_FILE, line: 5, rule: ICON_BUTTON, reason: "文中のチップに入る12pxの×" },
  ]);
});

// コメントの文字ではなく、ESLint が実際に止めた違反 (suppressedMessages) を base と比べる。
test("an exception that starts to stop a violation is listed even when its comment did not change", async () => {
  const menu = (lines) => ["export function ContextMenu() {", ...lines, '  return <div role="menu" />;', "}", ""].join("\n");
  const comment = "  // eslint-disable-next-line design-system/use-menu -- 右クリックの位置に出す";
  // ブロックコメントの中の eslint-disable-next-line は効かない。外すと初めて効く。
  const baseText = menu(["  /*", comment, "  */"]);
  const headText = menu([comment]);
  assert.deepEqual(await exceptionsIn([{ file: TSX_FILE, baseText, headText }]), [
    { file: TSX_FILE, line: 3, rule: "design-system/use-menu", reason: "右クリックの位置に出す" },
  ]);
  // 前からある例外の下の行を書き換えて、別の違反を止めさせた場合も出す。
  const cssBase = [".swatch {", `  ${cssException("見本の色そのものを見せる")}`, "  color: #ff0000;", "}", ""].join("\n");
  assert.deepEqual(await exceptionsIn([{ file: CSS_FILE, baseText: cssBase, headText: cssBase.replace("#ff0000", "#00ff00") }]), [
    { file: CSS_FILE, line: 3, rule: COLOR, reason: "見本の色そのものを見せる" },
  ]);
});

test("the added exceptions go to the log and the job summary without failing", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-design-summary-"));
  try {
    const summaryPath = path.join(directory, "summary.md");
    const lines = [];
    const exceptions = [{ file: CSS_FILE, line: 6, rule: COLOR, reason: "色相の帯 | 見本の色" }];
    reportAddedExceptions(exceptions, "origin/main", { log: (line) => lines.push(line), summaryPath });
    assert.match(lines.join("\n"), /apps\/desktop\/src\/app\/styles\/design-baseline-fixture\.css:6 {2}design-system\/color-token {2}-- 色相の帯 \| 見本の色/);
    const summary = readFileSync(summaryPath, "utf8");
    assert.match(summary, /\| ファイル \| 行 \| 規則 \| 理由 \|/);
    assert.ok(summary.includes(`| apps/desktop/${CSS_FILE} | 6 | ${COLOR} | 色相の帯 \\| 見本の色 |`), summary);
    assert.match(addedExceptionsMarkdown([], "origin/main"), /足した例外はありません/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Paths git would quote
// ---------------------------------------------------------------------------

/** apps/desktop を持つ一時リポジトリに files をコミットし、base のコミットを返す。 */
function repositoryWith(files) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-design-repo-"));
  const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: directory, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.name", "design-baseline-test");
  git("config", "user.email", "design-baseline-test@example.invalid");
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { directory, git, base: git("rev-parse", "HEAD").trim() };
}

const JAPANESE_CSS = "src/app/styles/画面の見本.css";

// Reviewer の再現手順: 日本語の名前のファイルは、git が名前を引用・エスケープして返すので変更を見逃していた。
test("a change to a file with a Japanese name is checked", async () => {
  const { directory, base } = repositoryWith({ [`apps/desktop/${JAPANESE_CSS}`]: ".title {\n  color: var(--text-primary);\n}\n" });
  try {
    writeFileSync(path.join(directory, "apps/desktop", JAPANESE_CSS), ".title {\n  color: var(--text-primary);\n}\n.note {\n  color: #000000;\n}\n");
    const changes = changesSince(base, { cwd: directory });
    assert.deepEqual(changes.map(({ file }) => file), [JAPANESE_CSS]);
    assert.deepEqual(await addedIn(changes), [{ file: JAPANESE_CSS, line: 5, rule: COLOR }]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Reviewer の再現手順: 日本語の名前のファイルの名前を変えると、前からある違反も新しいものとして落ちていた。
test("renaming a file with a Japanese name keeps its recorded violations", async () => {
  const text = ".title {\n  color: #ffffff;\n}\n";
  const { directory, git, base } = repositoryWith({ [`apps/desktop/${JAPANESE_CSS}`]: text });
  try {
    const renamed = "src/app/styles/新しい画面の見本.css";
    git("mv", `apps/desktop/${JAPANESE_CSS}`, `apps/desktop/${renamed}`);
    const renames = renamesSince(base, { cwd: directory });
    assert.deepEqual([...renames], [[renamed, JAPANESE_CSS]]);
    const record = (file) => ({ [file]: { [COLOR]: { count: 1 } } });
    assert.deepEqual(compareBaselines({ base: record(JAPANESE_CSS), head: record(renamed), renames }).increases, []);
    const changes = changesSince(base, { cwd: directory });
    assert.deepEqual(changes.map(({ file, baseText }) => ({ file, baseText })), [{ file: renamed, baseText: text }]);
    assert.deepEqual(await addedIn(changes), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// iPad の画面のファイルは `../ipad/…` で扱い、一覧にはリポジトリのルートからのパスで出す。
test("a change to the iPad app is checked and listed under its own path", async () => {
  const { directory, base } = repositoryWith({ "apps/ipad/tablet.css": ".title {\n  color: var(--text-primary);\n}\n" });
  try {
    const exception = `  ${cssException("見本の色そのものを見せる")}\n  color: #ff0000;\n`;
    writeFileSync(path.join(directory, "apps/ipad/tablet.css"), `.title {\n  color: var(--text-primary);\n}\n.note {\n  color: #000000;\n}\n.swatch {\n${exception}}\n`);
    writeFileSync(path.join(directory, "apps/ipad/new.css"), ".new {\n  color: #ffffff;\n}\n");
    const changes = changesSince(base, { cwd: directory });
    assert.deepEqual(await addedIn(changes), [
      { file: "../ipad/tablet.css", line: 5, rule: COLOR },
      { file: "../ipad/new.css", line: 2, rule: COLOR },
    ]);
    const exceptions = await exceptionsIn(changes);
    assert.deepEqual(exceptions, [{ file: "../ipad/tablet.css", line: 9, rule: COLOR, reason: "見本の色そのものを見せる" }]);
    const lines = [];
    reportAddedExceptions(exceptions, "origin/main", { log: (line) => lines.push(line), summaryPath: undefined });
    assert.match(lines.join("\n"), /^ {2}apps\/ipad\/tablet\.css:9 /m);
    assert.ok(addedExceptionsMarkdown(exceptions, "origin/main").includes("| apps/ipad/tablet.css | 9 |"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a new file with a Japanese name that git does not track yet is checked", async () => {
  const { directory, base } = repositoryWith({ "apps/desktop/src/app/styles/base.css": ".a {\n  color: var(--text-primary);\n}\n" });
  try {
    writeFileSync(path.join(directory, "apps/desktop", JAPANESE_CSS), ".title {\n  color: #ffffff;\n}\n");
    assert.deepEqual(await addedIn(changesSince(base, { cwd: directory })), [{ file: JAPANESE_CSS, line: 2, rule: COLOR }]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
