// デザインの決まり (DESIGN.md) の検査で、すでにある違反を記録した apps/desktop/eslint-suppressions.json を扱う。
//
//   node scripts/design-baseline.mjs check --base <ref>   記録が base より増えていないかを確かめる (CI)
//   node scripts/design-baseline.mjs inventory            画面ごとの違反の一覧を Markdown で出す
//
// ESLint の bulk suppressions は、記録より違反が増えたファイルだけを落とし、直して減ったのに記録が残ると落ちる。
// ただし `eslint --suppress-all` を打てば、新しい違反も記録に足せてしまう。ここではその足し算を止める。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const DESKTOP = "apps/desktop";
export const SUPPRESSIONS = `${DESKTOP}/eslint-suppressions.json`;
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
  ["shadow-token", "影"],
  ["z-index-token", "重なり"],
];

const COMPONENT_COLUMNS = [
  ["use-modal-frame", "自作のダイアログ → ModalFrame"],
  ["use-menu", "自作のメニュー → Menu"],
  ["use-button", "旧来の .button → Button"],
  ["use-icon-button", "素のアイコンボタン → IconButton"],
  ["use-search-field", "素の検索欄 → SearchField"],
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

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function readAtRef(ref, file) {
  try {
    return git(["show", `${ref}:${file}`]);
  } catch {
    return undefined;
  }
}

/** base の時点で定義されていた規則の名前。プラグインが無ければ空 (この変更で検査ごと足した)。 */
async function rulesAtRef(ref) {
  const source = readAtRef(ref, PLUGIN);
  if (!source) return new Set();
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-design-plugin-"));
  try {
    const file = path.join(directory, "design-system.mjs");
    writeFileSync(file, source);
    const plugin = (await import(pathToFileURL(file).href)).default;
    return new Set(Object.keys(plugin.rules).map((rule) => `${RULE_PREFIX}${rule}`));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** base からの名前の変更 (head のパス → base のパス)。どちらも apps/desktop からの相対パス。 */
function renamesSince(ref) {
  const renames = new Map();
  for (const line of git(["diff", "--name-status", "-M", ref, "--", DESKTOP]).split("\n")) {
    const [status, from, to] = line.split("\t");
    if (!status?.startsWith("R")) continue;
    renames.set(path.posix.relative(DESKTOP, to), path.posix.relative(DESKTOP, from));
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

  if (newRules.size > 0) console.log(`この変更で足した規則 (記録が増えてよい): ${[...newRules].join(", ")}`);
  let failed = false;
  if (foreign.length > 0) {
    failed = true;
    console.error(`${SUPPRESSIONS} に design-system 以外の規則があります。bulk suppressions で記録してよいのはデザインの決まりだけです:`);
    for (const entry of foreign) console.error(`  ${entry}`);
  }
  if (increases.length > 0) {
    const allowed = process.env.DESIGN_BASELINE_ALLOW_INCREASE === "true";
    console[allowed ? "log" : "error"](`${SUPPRESSIONS} の違反の記録が ${baseRef} より増えています:`);
    for (const { file, rule, base: before, head: after } of increases) console[allowed ? "log" : "error"](`  ${file}  ${rule}  ${before} → ${after}`);
    if (allowed) {
      console.log(`PR に ${ALLOW_INCREASE_LABEL} ラベルが付いているので通します。`);
    } else {
      failed = true;
      console.error(
        [
          "",
          "新しく書いた箇所の違反は記録に足さず、トークンや共通部品に直してください (DESIGN.md > Checks)。",
          "どうしても決まりの外の値が要る1か所は、理由を添えて `eslint-disable-next-line design-system/<規則> -- 理由` と書きます。",
          `検査の範囲を広げた変更などで、記録を増やすのが正しいときは、PR に ${ALLOW_INCREASE_LABEL} ラベルを付けて再実行します。`,
        ].join("\n"),
      );
    }
  }
  if (!failed && increases.length === 0) console.log(`${SUPPRESSIONS} は ${baseRef} より増えていません。`);
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "check") {
    const baseIndex = rest.indexOf("--base");
    const baseRef = baseIndex >= 0 ? rest[baseIndex + 1] : "origin/main";
    process.exitCode = await check(baseRef);
  } else if (command === "inventory") {
    console.log(inventoryMarkdown(JSON.parse(readFileSync(path.join(root, SUPPRESSIONS), "utf8"))));
  } else {
    console.error("使い方: node scripts/design-baseline.mjs check [--base <ref>] | inventory");
    process.exitCode = 2;
  }
}
