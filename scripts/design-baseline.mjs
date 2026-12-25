// デザインの決まり (DESIGN.md) の検査で、すでにある違反を記録した apps/desktop/eslint-suppressions.json を扱う。
//
//   node scripts/design-baseline.mjs check --base <ref>   記録が base より増えていないかを確かめ、例外で新しく止めた違反を一覧にする (CI)
//   node scripts/design-baseline.mjs inventory            画面ごとの違反の一覧を Markdown で出す
//   node scripts/design-baseline.mjs prune-document-values 紙面の値の記録 (apps/desktop/document-values.json) から、定義の無くなった名前を消す
//
// ESLint の bulk suppressions は、記録より違反が増えたファイルだけを落とし、直して減ったのに記録が残ると落ちる。
// ただし `eslint --suppress-all` を打てば、新しい違反も記録に足せてしまう。ここではその足し算を止める。
// また記録は件数だけなので、古い違反を1件直して別の違反を1件足しても lint は通る。check は変えたファイルの違反を
// 記録を当てる前の診断で1件ずつ base と比べ、足した違反と書き換えた違反も止める。
// 例外 (`eslint-disable-next-line design-system/… -- 理由`) は、理由の文の良し悪しを機械では判定しない。check は、ESLint が例外で
// 止めた違反を base と比べ、この変更で新しく止めた違反をファイル・行・規則・理由の一覧にしてログとジョブのまとめ
// (GITHUB_STEP_SUMMARY) に出す。理由は PR のレビューで人が読む。
// 教材の紙面の値 (--doc-*) は値の規則から外したファイルに置くので、名前と値を apps/desktop/document-values.json に記録する。
// 記録に無い定義は lint (design-system/document-value) が直書きの値と同じに落とし、check は記録が base より増えたら落とす。
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const DESKTOP = "apps/desktop";
/** 検査するアプリ。iPad の画面のコード (apps/ipad) にも、PC と同じ規則を掛ける。 */
const APPS = [DESKTOP, "apps/ipad"];
/** apps/desktop からの相対パスを、リポジトリのルートからのパスにする (iPad のファイルは `../ipad/…`)。 */
const fromRoot = (file) => path.posix.join(DESKTOP, file);
export const SUPPRESSIONS = `${DESKTOP}/eslint-suppressions.json`;
export const DOCUMENT_VALUES = `${DESKTOP}/document-values.json`;
const DOCUMENT_VALUE_RULE = "design-system/document-value";
const PLUGIN = `${DESKTOP}/eslint/design-system.mjs`;
const RULE_PREFIX = "design-system/";
export const ALLOW_INCREASE_LABEL = "design-baseline-increase";

/**
 * 記録 (head) が base より増えた箇所を返す。
 * @param {object} options
 * @param {Record<string, Record<string, {count: number}>>} options.base base の記録 (ファイルが無ければ {})
 * @param {Record<string, Record<string, {count: number}>>} options.head いまの記録
 * @param {Map<string, string>} [options.renames] head のパス → base のパス (apps/desktop からの相対パス)
 * @param {Set<string>} [options.newRules] この変更で足した規則。足した規則の記録は増えてよい
 * @returns {{increases: Array<{file: string, rule: string, base: number, head: number}>, foreign: string[]}}
 */
export function compareBaselines({ base, head, renames = new Map(), newRules = new Set() }) {
  const increases = [];
  const foreign = [];
  for (const [file, rules] of Object.entries(head)) {
    const baseRules = base[file] ?? base[renames.get(file)] ?? {};
    for (const [rule, { count }] of Object.entries(rules)) {
      if (!rule.startsWith(RULE_PREFIX)) {
        foreign.push(`${file}: ${rule}`);
        continue;
      }
      if (newRules.has(rule)) continue;
      const before = baseRules[rule]?.count ?? 0;
      if (count > before) increases.push({ file, rule, base: before, head: count });
    }
  }
  return { increases, foreign };
}

// ---------------------------------------------------------------------------
// Document values
// ---------------------------------------------------------------------------

/**
 * 紙面の値の記録 (head) のうち、base に無い名前と、base と値が違う名前を返す。記録から消えた名前は数えない (減るのはよい)。
 * 値の定義のファイルは値の規則から外してあるので、記録に足した値は、直書きの値を1件足したのと同じに数える。
 * @param {object} options
 * @param {Record<string, Record<string, string>>} options.base base の記録 (ファイルが無ければ {})
 * @param {Record<string, Record<string, string>>} options.head いまの記録
 * @returns {Array<{file: string, name: string, value: string, base?: string}>} file は apps/desktop からの相対パス
 */
export function compareDocumentValues({ base, head }) {
  const added = [];
  for (const [file, values] of Object.entries(head)) {
    const before = base[file] ?? {};
    for (const [name, value] of Object.entries(values)) {
      const previous = Object.hasOwn(before, name) ? before[name] : undefined;
      if (previous !== value) added.push(previous === undefined ? { file, name, value } : { file, name, value, base: previous });
    }
  }
  return added;
}

/** 記録した紙面の値を1行にする。 */
const documentValueLine = ({ name, value, base }) => (base === undefined ? `${name}: ${value}` : `${name}: ${base} → ${value}`);

/**
 * 記録した紙面の値の一覧を Markdown にする (ジョブのまとめに出す)。
 * @param {Array<{file: string, name: string, value: string, base?: string}>} values
 * @param {string} baseRef
 */
export function recordedDocumentValuesMarkdown(values, baseRef) {
  const cell = (value) => value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  return [
    `### この変更で記録した紙面の値 (${values.length} 件)`,
    "",
    `${baseRef} の記録 (${DOCUMENT_VALUES}) に無い名前と、値を変えた名前。値の規則を通らない値なので、直書きの値を1件足したのと同じに数える。教材の紙面に要る値かを PR のレビューで確かめる (DESIGN.md > Checks)。`,
    "",
    "| ファイル | 名前 | 値 |",
    "| --- | --- | --- |",
    ...values.map(({ file, name, value, base }) => `| ${cell(`${DESKTOP}/${file}`)} | ${cell(name)} | ${cell(base === undefined ? value : `${base} → ${value}`)} |`),
    "",
  ].join("\n");
}

/**
 * 紙面の値の記録から、定義のファイルに無くなった名前を消した記録を返す。
 * @param {Record<string, Record<string, string>>} record
 * @param {(file: string) => Set<string>} definedNames ファイル (apps/desktop からの相対パス) で定義している名前
 */
export function prunedDocumentValues(record, definedNames) {
  return Object.fromEntries(
    Object.entries(record).map(([file, values]) => {
      const defined = definedNames(file);
      return [file, Object.fromEntries(Object.entries(values).filter(([name]) => defined.has(name)))];
    }),
  );
}

// ---------------------------------------------------------------------------
// Violations one by one
// ---------------------------------------------------------------------------

/**
 * head の行番号を base の行番号に引く関数を作る。足した行と書き換えた行には undefined を返す。
 * 差分は git diff (--no-index) に取らせる。
 * @param {string} baseText
 * @param {string} headText
 * @returns {(headLine: number) => number | undefined}
 */
export function lineMapping(baseText, headText) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-design-diff-"));
  let diff;
  try {
    writeFileSync(path.join(directory, "base"), baseText);
    writeFileSync(path.join(directory, "head"), headText);
    const result = spawnSync(
      "git",
      ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--diff-algorithm=histogram", "-U0", "base", "head"],
      { cwd: directory, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    // 終了コードは、差分が無ければ 0、あれば 1。
    if (result.status !== 0 && result.status !== 1) throw new Error(`git diff --no-index が失敗しました: ${result.stderr || result.error}`);
    diff = result.stdout;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  // `@@ -a,b +c,d @@`。d が 0 の塊 (消しただけ) は head の c 行目の後ろに当たる。
  const hunks = [];
  for (const match of diff.matchAll(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const removed = match[1] === undefined ? 1 : Number(match[1]);
    const start = Number(match[2]);
    const added = match[3] === undefined ? 1 : Number(match[3]);
    hunks.push({ start, added, removed, end: added > 0 ? start + added - 1 : start });
  }
  return (headLine) => {
    let shift = 0;
    for (const { start, added, removed, end } of hunks) {
      if (added > 0 && headLine >= start && headLine <= end) return undefined;
      if (headLine > end) shift += removed - added;
    }
    return headLine + shift;
  };
}

const isDesignRule = (message) => typeof message.ruleId === "string" && message.ruleId.startsWith(RULE_PREFIX);

/** 変えたファイルごとの行の対応 (lineMapping) を1度だけ作る。新しいファイルはどの行も base に無い。 */
const mappings = new WeakMap();
function mappingOf(change) {
  if (!mappings.has(change)) mappings.set(change, change.baseText === undefined ? () => undefined : lineMapping(change.baseText, change.headText));
  return mappings.get(change);
}

/**
 * head の診断のうち、base の同じ場所に同じものが無いものを返す。
 * 範囲がすべて変えていない行にあり、base の同じ場所に同じ規則・同じ文 (と extra が返す同じ値) の診断があるものだけを、
 * 前からあったものとみなす。範囲のどこかを足したり書き換えたりしたものは新しいものとして返す。
 */
function newMessages(headMessages, baseMessages, toBase, extra = () => "") {
  const key = (message, line) =>
    [message.ruleId, line, message.column, line + ((message.endLine ?? message.line) - message.line), message.endColumn, message.message, extra(message)].join("\u0000");
  const remaining = new Map();
  for (const message of baseMessages) {
    const id = key(message, message.line);
    remaining.set(id, (remaining.get(id) ?? 0) + 1);
  }
  return headMessages.filter((message) => {
    const endLine = message.endLine ?? message.line;
    const start = toBase(message.line);
    let unchanged = start !== undefined;
    for (let line = message.line + 1; unchanged && line <= endLine; line += 1) unchanged = toBase(line) === start + (line - message.line);
    const id = unchanged ? key(message, start) : undefined;
    if (id === undefined || (remaining.get(id) ?? 0) === 0) return true;
    remaining.set(id, remaining.get(id) - 1);
    return false;
  });
}

/**
 * @typedef {{ruleId: string | null, line: number, column: number, endLine?: number, endColumn?: number, message: string, suppressions?: Array<{kind: string, justification?: string}>}} LintMessage
 * @typedef {(text: string, file: string) => Promise<{messages: LintMessage[], suppressedMessages: LintMessage[]}>} Lint
 */

/**
 * 変えたファイルの違反を、記録 (eslint-suppressions.json) を当てる前の診断で1件ずつ base と突き合わせ、
 * 足した違反と書き換えた違反を返す。
 *
 * 記録はファイルと規則ごとの件数しか持たないので、古い違反を1件直して別の違反を1件足しても lint は通ってしまう。
 * ここでは、違反の範囲がすべて変えていない行にあり、base の同じ場所に同じ違反があるものだけを、すでにあった違反とみなす。
 * 範囲のどこかを足したり書き換えたりした違反は、新しい違反として返す。
 * base の中身も head の設定で検査するので、規則の変更で増えた違反はここでは数えない (記録の件数で compareBaselines が見る)。
 *
 * @param {object} options
 * @param {Array<{file: string, baseText?: string, headText: string}>} options.changes file は head での apps/desktop からの相対パス。新しいファイルは baseText なし
 * @param {Lint} options.lint
 * @returns {Promise<Array<{file: string, line: number, column: number, rule: string, message: string}>>}
 */
export async function findAddedViolations({ changes, lint }) {
  const added = [];
  for (const change of changes) {
    const { file, baseText, headText } = change;
    const head = (await lint(headText, file)).messages.filter(isDesignRule);
    if (head.length === 0) continue;
    const base = baseText === undefined ? [] : (await lint(baseText, file)).messages.filter(isDesignRule);
    for (const message of newMessages(head, base, mappingOf(change))) {
      added.push({ file, line: message.line, column: message.column, rule: message.ruleId, message: message.message });
    }
  }
  return added;
}

// ---------------------------------------------------------------------------
// Exceptions added in the change
// ---------------------------------------------------------------------------

/** 例外のコメント (eslint-disable-*) で止めた違反か。記録 (bulk suppressions) で止めたものは含めない。 */
const isStoppedByException = (message) => isDesignRule(message) && (message.suppressions ?? []).some(({ kind }) => kind === "directive");
/** 違反を止めた例外の理由 (`--` の後ろ)。 */
const reasonOf = (message) =>
  (message.suppressions ?? [])
    .filter(({ kind }) => kind === "directive")
    .map(({ justification }) => justification?.trim() ?? "")
    .join(" / ");

/**
 * この変更で新しく例外に止められた design-system の違反を返す。
 *
 * コメントの文字ではなく、ESLint が実際に止めた違反 (lint の結果の suppressedMessages) を base と head で比べる。
 * base の中身も head の設定で検査し、base で同じ場所の同じ違反が同じ理由の例外に止められていなければ、新しい例外として返す。
 * コメントの文字が base と同じでも、ブロックコメントを外したなどで head で初めて効いた例外は一覧に出る。
 * 理由だけを書き換えた例外も、止めた違反と理由の組が base に無いので一覧に出る。
 *
 * @param {object} options
 * @param {Array<{file: string, baseText?: string, headText: string}>} options.changes
 * @param {Lint} options.lint
 * @returns {Promise<Array<{file: string, line: number, column: number, rule: string, reason: string}>>} line は止めた違反の行
 */
export async function findAddedExceptions({ changes, lint }) {
  const added = [];
  for (const change of changes) {
    const { file, baseText, headText } = change;
    const head = (await lint(headText, file)).suppressedMessages.filter(isStoppedByException);
    if (head.length === 0) continue;
    const base = baseText === undefined ? [] : (await lint(baseText, file)).suppressedMessages.filter(isStoppedByException);
    for (const message of newMessages(head, base, mappingOf(change), reasonOf)) {
      added.push({ file, line: message.line, column: message.column, rule: message.ruleId, reason: reasonOf(message) });
    }
  }
  return added;
}

/**
 * 新しく足した例外の一覧を Markdown にする (ジョブのまとめに出す)。
 * @param {Array<{file: string, line: number, rule: string, reason: string}>} exceptions
 * @param {string} baseRef
 */
export function addedExceptionsMarkdown(exceptions, baseRef) {
  const heading = "### この変更で足したデザインの例外";
  if (exceptions.length === 0) return `${heading}\n\n${baseRef} から足した例外はありません。\n`;
  const cell = (value) => value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  return [
    `${heading} (${exceptions.length} 件)`,
    "",
    "例外のコメントで新しく止めた違反の一覧 (行は止めた違反の行)。理由が例外にあたるかは PR のレビューで確かめる (DESIGN.md > Checks > 例外)。",
    "",
    "| ファイル | 行 | 規則 | 理由 |",
    "| --- | --- | --- | --- |",
    ...exceptions.map(({ file, line, rule, reason }) => `| ${cell(fromRoot(file))} | ${line} | ${cell(rule)} | ${cell(reason) || "(理由なし)"} |`),
    "",
  ].join("\n");
}

/**
 * 新しく足した例外の一覧を、ログとジョブのまとめ (GITHUB_STEP_SUMMARY があるとき) に出す。失敗にはしない。
 * @param {Array<{file: string, line: number, rule: string, reason: string}>} exceptions
 * @param {string} baseRef
 * @param {{log?: (line: string) => void, summaryPath?: string}} [options]
 */
export function reportAddedExceptions(exceptions, baseRef, { log = console.log, summaryPath = process.env.GITHUB_STEP_SUMMARY } = {}) {
  if (exceptions.length === 0) {
    log(`${baseRef} から足したデザインの例外はありません。`);
  } else {
    log(`${baseRef} から足したデザインの例外 (${exceptions.length} 件。理由は PR のレビューで確かめる):`);
    for (const { file, line, rule, reason } of exceptions) log(`  ${fromRoot(file)}:${line}  ${rule}  -- ${reason || "(理由なし)"}`);
  }
  if (summaryPath) appendFileSync(summaryPath, `${addedExceptionsMarkdown(exceptions, baseRef)}\n`);
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

/** 記録のファイルを、画面 (利用者が見る場所) にまとめるための対応表。上から順に最初に当てはまったものを使う。 */
const SCREENS = [
  ["共通部品そのもの (components/ui)", [/^src\/components\/ui\//]],
  ["AIチャット・AIの提案", [/^src\/app\/styles\/ai-chat\.css$/, /^src\/features\/ai-edit\//, /^src\/components\/editor\/Ai/, /^src\/components\/editor\/ai-run-/, /^src\/components\/editor\/ChatPromptField/]],
  ["教材一覧", [/^src\/app\/styles\/workspace\.css$/, /^src\/components\/workspace\//, /^src\/app\/workspace\//, /^src\/components\/templates\//]],
  ["Word風リボン", [/^src\/app\/ribbon-chrome\.css$/]],
  ["編集画面のクローム (タイトル・メニュー・文書タブ・ツールバー)", [/^src\/components\/editor\/editor-shell\/chrome\//, /^src\/components\/editor\/WorkspaceTabStrip/, /^src\/components\/editor\/EditorToolbar/, /^src\/app\/styles\/controls\.css$/]],
  ["紙面・図形・選択", [/^src\/app\/styles\/page-and-selection\.css$/, /^src\/components\/editor\/(page-canvas|overlay-canvas|editor-shell\/selection-toolbar)\//, /^src\/components\/editor\/overlay-/]],
  ["グラフ・表・テキスト編集", [/^src\/app\/styles\/graph-and-text-editing\.css$/, /^src\/components\/editor\/(Graph|Chart|Table|BoxSettings|text-flow\/)/, /^src\/components\/graph\//]],
  ["数式・コメント", [/^src\/app\/styles\/math-and-comments\.css$/, /^src\/components\/editor\/Comment/, /^src\/components\/editor\/comment-rail\//, /^src\/components\/(math|tiptap)\//]],
  ["タスク・コマンドパレット・検索", [/^src\/app\/styles\/task-and-command-overlays\.css$/, /^src\/components\/editor\/(CommandPalette|Find)/]],
  ["教材の作成・ライブラリのダイアログ", [/^src\/app\/styles\/materials-and-dialogs\.css$/, /^src\/components\/editor\/editor-shell\/material-/, /^src\/components\/editor\/(ProblemLibrary|DocumentLibrary|ProblemImport)/]],
  ["右サイドバー", [/^src\/features\/right-dock\//]],
  ["ポケット", [/^src\/features\/pocket\//]],
  ["共有・アカウント", [/^src\/features\/collaboration\//]],
  ["範囲の切り取り", [/^src\/app\/styles\/region-capture\.css$/, /^src\/components\/editor\/region-capture\//]],
  ["印刷・PDF", [/^src\/app\/print\//, /^src\/components\/print\//, /^src\/components\/editor\/editor-shell\/editor-print-preview/]],
  ["初回案内", [/^src\/components\/onboarding\//]],
  ["起動画面・ロゴ", [/^src\/components\/branding\//]],
  ["教材を開けないときの画面", [/^src\/components\/ledger\//, /^src\/components\/editor\/DocumentOpenFailurePanel/]],
  ["編集画面のその他のパネルとダイアログ", [/^src\/components\/editor\//]],
];

const VALUE_COLUMNS = [
  ["color-token", "色"],
  ["spacing-token", "余白"],
  ["radius-token", "角丸"],
  ["font-size-scale", "文字"],
  ["font-weight-scale", "太さ"],
  ["shadow-token", "影"],
  ["z-index-token", "重なり"],
];

const COMPONENT_COLUMNS = [
  ["use-modal-frame", "自作のダイアログ → ModalFrame"],
  ["use-menu", "自作のメニュー → Menu"],
  ["use-button", "旧来の .button → Button"],
  ["use-icon-button", "素のアイコンボタン → IconButton"],
  ["use-search-field", "素の検索欄 → SearchField"],
  ["use-form-control", "素のチェック・ラジオ・スライダー → Checkbox・Radio・Slider"],
  ["use-toast", "自作のお知らせ → Toast"],
  ["plain-modal-title", "題のアイコン"],
  ["cancel-tone", "キャンセルの枠"],
  ["delete-tone", "削除の赤"],
  ["no-os-picker", "OSの選択UI → Select など"],
];

export function screenOf(file) {
  return SCREENS.find(([, patterns]) => patterns.some((pattern) => pattern.test(file)))?.[0] ?? path.posix.dirname(file);
}

/**
 * 画面ごとの違反の数を Markdown の表にする。多い順に並べる。
 * @param {Record<string, Record<string, {count: number}>>} suppressions
 */
export function inventoryMarkdown(suppressions) {
  const screens = new Map();
  const totals = Object.fromEntries([...VALUE_COLUMNS, ...COMPONENT_COLUMNS].map(([rule]) => [rule, 0]));
  for (const [file, rules] of Object.entries(suppressions)) {
    const screen = screenOf(file);
    const entry = screens.get(screen) ?? { counts: {}, files: new Map(), total: 0 };
    for (const [ruleId, { count }] of Object.entries(rules)) {
      const rule = ruleId.slice(RULE_PREFIX.length);
      entry.counts[rule] = (entry.counts[rule] ?? 0) + count;
      entry.files.set(file, (entry.files.get(file) ?? 0) + count);
      entry.total += count;
      totals[rule] = (totals[rule] ?? 0) + count;
    }
    screens.set(screen, entry);
  }

  const sorted = [...screens.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]));
  const componentTotal = (counts) => COMPONENT_COLUMNS.reduce((sum, [rule]) => sum + (counts[rule] ?? 0), 0);
  const lines = [
    `| 画面 | 合計 | ${VALUE_COLUMNS.map(([, label]) => label).join(" | ")} | 共通部品を使っていない | 多いファイル |`,
    `| --- | ---: | ${VALUE_COLUMNS.map(() => "---:").join(" | ")} | ---: | --- |`,
  ];
  for (const [screen, { counts, files, total }] of sorted) {
    const topFiles = [...files.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([file, count]) => `\`${file.replace(/^src\//, "")}\` ${count}`);
    lines.push(`| ${screen} | ${total} | ${VALUE_COLUMNS.map(([rule]) => counts[rule] ?? 0).join(" | ")} | ${componentTotal(counts)} | ${topFiles.join("、")} |`);
  }
  const grand = Object.values(totals).reduce((sum, count) => sum + count, 0);
  lines.push(`| **合計** | **${grand}** | ${VALUE_COLUMNS.map(([rule]) => `**${totals[rule]}**`).join(" | ")} | **${componentTotal(totals)}** | |`);

  lines.push("", "| 共通部品を使っていないUI | 件数 | ファイル |", "| --- | ---: | --- |");
  for (const [rule, label] of COMPONENT_COLUMNS) {
    const files = Object.entries(suppressions)
      .map(([file, rules]) => [file, rules[`${RULE_PREFIX}${rule}`]?.count ?? 0])
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1]);
    if (files.length === 0) {
      lines.push(`| ${label} | 0 | |`);
      continue;
    }
    lines.push(`| ${label} | ${totals[rule]} | ${files.map(([file, count]) => `\`${file.replace(/^src\//, "")}\` ${count}`).join("、")} |`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function git(args, cwd = root) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function readAtRef(ref, file, cwd = root) {
  try {
    return git(["show", `${ref}:${file}`], cwd);
  } catch {
    return undefined;
  }
}

/**
 * base の時点で定義されていた規則の名前。プラグインが無ければ空 (この変更で検査ごと足した)。
 * base のプラグインは apps/desktop の node_modules の下に書き出して読む。プラグインが import するパッケージ
 * (@eslint/plugin-kit など) を、apps/desktop のプラグインと同じように見つけられる場所でないと読めない。
 */
export async function rulesAtRef(ref) {
  const source = readAtRef(ref, PLUGIN);
  if (!source) return new Set();
  const cache = path.join(root, DESKTOP, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(path.join(cache, "design-baseline-plugin-"));
  try {
    const file = path.join(directory, "design-system.mjs");
    writeFileSync(file, source);
    const plugin = (await import(pathToFileURL(file).href)).default;
    return new Set(Object.keys(plugin.rules).map((rule) => `${RULE_PREFIX}${rule}`));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const SOURCE_FILE = /\.(?:css|[cm]?[jt]sx?)$/;

/**
 * base から検査するアプリ (APPS) の中で変わったファイル (作業ツリーの中身と、まだ git に伝えていない新しいファイルを含む)。
 * git の一覧は -z で取る。-z が無いと、日本語などの名前は引用符とエスケープ (`"\347\224\273..."`) で返ってくる。
 * @param {string} ref
 * @param {{cwd?: string}} [options] リポジトリのルート
 * @returns {Array<{status: string, basePath?: string, headPath?: string}>} パスはリポジトリのルートから
 */
export function fileChangesSince(ref, { cwd = root } = {}) {
  const fields = git(["diff", "--name-status", "-z", "-M", ref, "--", ...APPS], cwd).split("\0");
  const changes = [];
  for (let index = 0; index < fields.length; ) {
    const status = fields[index++];
    if (!status) continue;
    if (status.startsWith("R") || status.startsWith("C")) {
      changes.push({ status, basePath: fields[index++], headPath: fields[index++] });
      continue;
    }
    const file = fields[index++];
    changes.push({ status, basePath: status.startsWith("A") ? undefined : file, headPath: status.startsWith("D") ? undefined : file });
  }
  for (const file of git(["ls-files", "--others", "--exclude-standard", "-z", "--", ...APPS], cwd).split("\0")) {
    if (file) changes.push({ status: "A", headPath: file });
  }
  return changes;
}

/**
 * base から足した・変えたファイルの中身。file は head での apps/desktop からの相対パス、baseText は base での中身
 * (新しいファイルは無し。名前を変えたファイルは元の名前の中身)。
 * @param {string} ref
 * @param {{cwd?: string}} [options] リポジトリのルート
 */
export function changesSince(ref, { cwd = root } = {}) {
  return fileChangesSince(ref, { cwd })
    .filter(({ headPath }) => headPath !== undefined && SOURCE_FILE.test(headPath))
    .map(({ headPath, basePath }) => ({
      file: path.posix.relative(DESKTOP, headPath),
      baseText: basePath === undefined ? undefined : readAtRef(ref, basePath, cwd),
      headText: readFileSync(path.join(cwd, headPath), "utf8"),
    }));
}

/** apps/desktop が使う ESLint の ESLint クラス。 */
export async function desktopESLint() {
  const desktop = path.join(root, DESKTOP);
  return (await import(pathToFileURL(createRequire(path.join(desktop, "package.json")).resolve("eslint")).href)).ESLint;
}

/**
 * apps/desktop の ESLint で、記録を当てずに1ファイルずつ検査する関数。file は apps/desktop からの相対パス。
 * 結果の messages は記録を当てる前の違反、suppressedMessages は例外のコメントで止めた違反。同じ中身は1度だけ検査する。
 * 検査の対象外のファイル (eslint.config.mjs の ignores) はどちらも空。
 * @returns {Promise<Lint>}
 */
export async function desktopLint() {
  const desktop = path.join(root, DESKTOP);
  const ESLint = await desktopESLint();
  const eslint = new ESLint({ cwd: desktop, warnIgnored: false });
  const results = new Map();
  return (text, file) => {
    const key = `${file}\u0000${text}`;
    if (!results.has(key)) {
      results.set(
        key,
        eslint.lintText(text, { filePath: path.join(desktop, file) }).then(([result]) => ({ messages: result?.messages ?? [], suppressedMessages: result?.suppressedMessages ?? [] })),
      );
    }
    return results.get(key);
  };
}

/**
 * base からの名前の変更 (head のパス → base のパス)。どちらも apps/desktop からの相対パス。
 * @param {string} ref
 * @param {{cwd?: string}} [options] リポジトリのルート
 */
export function renamesSince(ref, { cwd = root } = {}) {
  const renames = new Map();
  for (const { status, basePath, headPath } of fileChangesSince(ref, { cwd })) {
    if (status.startsWith("R")) renames.set(path.posix.relative(DESKTOP, headPath), path.posix.relative(DESKTOP, basePath));
  }
  return renames;
}

async function check(baseRef) {
  const head = JSON.parse(readFileSync(path.join(root, SUPPRESSIONS), "utf8"));
  const base = JSON.parse(readAtRef(baseRef, SUPPRESSIONS) ?? "{}");
  const currentRules = new Set(Object.keys((await import(pathToFileURL(path.join(root, PLUGIN)).href)).default.rules).map((rule) => `${RULE_PREFIX}${rule}`));
  const baseRules = await rulesAtRef(baseRef);
  const newRules = new Set([...currentRules].filter((rule) => !baseRules.has(rule)));
  const { increases, foreign } = compareBaselines({ base, head, renames: renamesSince(baseRef), newRules });
  // 紙面の値の記録。記録を確かめる規則をこの変更で足したときは、記録が増えてよい (違反の記録と同じ)。
  const recordedValues = newRules.has(DOCUMENT_VALUE_RULE)
    ? []
    : compareDocumentValues({
        base: JSON.parse(readAtRef(baseRef, DOCUMENT_VALUES) ?? "{}"),
        head: JSON.parse(readFileSync(path.join(root, DOCUMENT_VALUES), "utf8")),
      });
  const changes = changesSince(baseRef);
  const lint = await desktopLint();
  const added = await findAddedViolations({ changes, lint });
  // 例外で新しく止めた違反は落とさずに一覧にする。理由が例外にあたるかは PR のレビューで人が読む。
  reportAddedExceptions(await findAddedExceptions({ changes, lint }), baseRef);

  if (newRules.size > 0) console.log(`この変更で足した規則 (記録が増えてよい): ${[...newRules].join(", ")}`);
  let failed = false;
  if (foreign.length > 0) {
    failed = true;
    console.error(`${SUPPRESSIONS} に design-system 以外の規則があります。bulk suppressions で記録してよいのはデザインの決まりだけです:`);
    for (const entry of foreign) console.error(`  ${entry}`);
  }
  if (recordedValues.length > 0 && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${recordedDocumentValuesMarkdown(recordedValues, baseRef)}\n`);
  }
  if (increases.length > 0 || added.length > 0 || recordedValues.length > 0) {
    const allowed = process.env.DESIGN_BASELINE_ALLOW_INCREASE === "true";
    const report = console[allowed ? "log" : "error"];
    if (increases.length > 0) {
      report(`${SUPPRESSIONS} の違反の記録が ${baseRef} より増えています:`);
      for (const { file, rule, base: before, head: after } of increases) report(`  ${file}  ${rule}  ${before} → ${after}`);
    }
    if (recordedValues.length > 0) {
      report(`${DOCUMENT_VALUES} の紙面の値の記録が ${baseRef} より増えています (直書きの値を足したのと同じに数えます):`);
      for (const value of recordedValues) report(`  ${DESKTOP}/${value.file}  ${documentValueLine(value)}`);
    }
    if (added.length > 0) {
      report(`${baseRef} から足した行・書き換えた行にデザインの決まりの違反があります (件数が記録の内でも落とします):`);
      for (const { file, line, column, rule } of added) report(`  ${fromRoot(file)}:${line}:${column}  ${rule}`);
    }
    if (allowed) {
      console.log(`PR に ${ALLOW_INCREASE_LABEL} ラベルが付いているので通します。`);
    } else {
      failed = true;
      console.error(
        [
          "",
          "新しく書いた箇所の違反は記録に足さず、トークンや共通部品に直してください (DESIGN.md > Checks)。",
          "どうしても決まりの外の値が要る1か所は、理由を添えて `eslint-disable-next-line design-system/<規則> -- 理由` と書きます。",
          `教材の紙面の値 (--doc-*) は、紙面に要る値だけを ${DOCUMENT_VALUES} に記録します。アプリの画面の見た目はトークンで書きます。`,
          `検査の範囲を広げた変更などで、記録を増やすのが正しいときは、PR に ${ALLOW_INCREASE_LABEL} ラベルを付けて再実行します。`,
        ].join("\n"),
      );
    }
  }
  if (!failed && increases.length === 0 && added.length === 0 && recordedValues.length === 0) {
    console.log(`${SUPPRESSIONS} と ${DOCUMENT_VALUES} は ${baseRef} より増えておらず、足した行・書き換えた行に違反はありません。`);
  }
  return failed ? 1 : 0;
}

/** 値の定義のファイル (CSS) が定義している名前。CSS は apps/desktop の @eslint/css-tree で読む。 */
export function definedDocumentValueNames(file) {
  const csstree = createRequire(path.join(root, DESKTOP, "package.json"))("@eslint/css-tree");
  const names = new Set();
  csstree.walk(csstree.parse(readFileSync(path.join(root, DESKTOP, file), "utf8")), {
    visit: "Declaration",
    enter(node) {
      names.add(node.property);
    },
  });
  return names;
}

function pruneDocumentValues() {
  const file = path.join(root, DOCUMENT_VALUES);
  const record = JSON.parse(readFileSync(file, "utf8"));
  const pruned = prunedDocumentValues(record, definedDocumentValueNames);
  const removed = Object.entries(record).flatMap(([name, values]) => Object.keys(values).filter((key) => !Object.hasOwn(pruned[name], key)).map((key) => `${name} ${key}`));
  if (removed.length === 0) return;
  writeFileSync(file, `${JSON.stringify(pruned, null, 2)}\n`);
  console.log(`${DOCUMENT_VALUES} から、定義の無くなった紙面の値を消しました:`);
  for (const entry of removed) console.log(`  ${entry}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "check") {
    const baseIndex = rest.indexOf("--base");
    const baseRef = baseIndex >= 0 ? rest[baseIndex + 1] : "origin/main";
    process.exitCode = await check(baseRef);
  } else if (command === "inventory") {
    console.log(inventoryMarkdown(JSON.parse(readFileSync(path.join(root, SUPPRESSIONS), "utf8"))));
  } else if (command === "prune-document-values") {
    pruneDocumentValues();
  } else {
    console.error("使い方: node scripts/design-baseline.mjs check [--base <ref>] | inventory | prune-document-values");
    process.exitCode = 2;
  }
}
