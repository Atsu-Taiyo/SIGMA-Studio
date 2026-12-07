// デザインの決まりの例外の書き方を、ソースのコメントでは止められないやり方で確かめる。
//
//   node eslint/inline-config-guard.mjs   (apps/desktop で。pnpm lint の後半で走る)
//
// ふつうの lint では、コメントがそのまま検査を止められる。規則名の無い `eslint-disable`、
// `explained-exception` を名指しした `eslint-disable`、`/* eslint design-system/color-token: off */` は、
// 例外を確かめる explained-exception の報告ごと消してしまう。
// ここでは ESLint にコメントを読ませず (allowInlineConfig: false)、explained-exception だけを走らせる。
// ESLint のコメントは必ず `eslint` で始まるので、その文字列を含むファイルだけを読む。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const DESKTOP = fileURLToPath(new URL("../", import.meta.url));
const RULE = "design-system/explained-exception";
const SOURCE_FILE = /\.(?:css|[cm]?[jt]sx?)$/;

/**
 * コメントを読まない ESLint で explained-exception を走らせ、その報告を返す。
 * @param {{cwd?: string, sources: Array<{filePath: string, text: string}>}} options filePath は cwd からの相対パス
 * @returns {Promise<Array<{filePath: string, line: number, column: number, message: string}>>}
 */
export async function findInlineConfigBypasses({ cwd = DESKTOP, sources }) {
  const eslint = new ESLint({ cwd, allowInlineConfig: false, ruleFilter: ({ ruleId }) => ruleId === RULE, warnIgnored: false });
  const problems = [];
  for (const { filePath, text } of sources) {
    if (!text.includes("eslint")) continue;
    const [result] = await eslint.lintText(text, { filePath: path.resolve(cwd, filePath) });
    for (const message of result?.messages ?? []) {
      if (message.ruleId !== RULE) continue;
      problems.push({ filePath, line: message.line, column: message.column, message: message.message });
    }
  }
  return problems;
}

/** lint の対象になりうるファイル (git が追っているものと、まだ追っていない新しいもの)。 */
function sourceFiles(cwd) {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((file) => SOURCE_FILE.test(file));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sources = [];
  for (const filePath of sourceFiles(DESKTOP)) {
    let text;
    try {
      text = readFileSync(path.join(DESKTOP, filePath), "utf8");
    } catch {
      continue; // 消したがまだ git に伝えていないファイル
    }
    sources.push({ filePath, text });
  }
  const problems = await findInlineConfigBypasses({ sources });
  if (problems.length > 0) {
    console.error("デザインの決まりを止めるコメントの書き方に誤りがあります (DESIGN.md > Checks):");
    for (const { filePath, line, column, message } of problems) console.error(`  ${filePath}:${line}:${column}  ${message}`);
    process.exitCode = 1;
  } else {
    console.log("デザインの決まりを止めるコメントは、どれも1行ずつ理由つきで書かれています。");
  }
}
