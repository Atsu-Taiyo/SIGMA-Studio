import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  addedExceptionsMarkdown,
  changesSince,
  compareBaselines,
  desktopESLint,
  desktopLint,
  findAddedExceptions,
  findAddedViolations,
  inventoryMarkdown,
  lineMapping,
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
    const { rules = {} } = await eslint.calculateConfigForFile(path.join(DESKTOP, file));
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
  // 教材を紙面に描くコードは値の規則だけを、共通部品そのものは部品の規則だけを外す。
  const rendering = await enabled("src/features/rendering/design-scope-probe.ts");
  assert.deepEqual([values.some((id) => rendering.has(id)), components.every((id) => rendering.has(id))], [false, true]);
  const shared = await enabled("src/components/ui/DesignScopeProbe.tsx");
  assert.deepEqual([values.every((id) => shared.has(id)), components.filter((id) => id !== "design-system/no-os-picker").some((id) => shared.has(id))], [true, false]);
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

test("a new file with a Japanese name that git does not track yet is checked", async () => {
  const { directory, base } = repositoryWith({ "apps/desktop/src/app/styles/base.css": ".a {\n  color: var(--text-primary);\n}\n" });
  try {
    writeFileSync(path.join(directory, "apps/desktop", JAPANESE_CSS), ".title {\n  color: #ffffff;\n}\n");
    assert.deepEqual(await addedIn(changesSince(base, { cwd: directory })), [{ file: JAPANESE_CSS, line: 2, rule: COLOR }]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
