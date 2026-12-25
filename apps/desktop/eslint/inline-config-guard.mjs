// デザインの決まりの例外の書き方を、ソースのコメントでは止められないやり方で確かめる。
//
//   node eslint/inline-config-guard.mjs   (apps/desktop で。pnpm lint の後半で走る)
//
// ふつうの lint では、コメントがそのまま検査を止められる。規則名の無い `eslint-disable`、
// `explained-exception` を名指しした `eslint-disable`、`/* eslint design-system/color-token: off */` は、
// 例外を確かめる explained-exception の報告ごと消してしまう。ここでは同じファイルを2回検査して突き合わせる。
//
// 1. コメントを読まない (allowInlineConfig: false) で、design-system の規則と explained-exception を走らせる。
//    コメントは効かないので、explained-exception の報告は消せない。あわせて、無効化のコメントがどこにあり、
//    どの行のどの規則を止めるのかを ESLint 自身の読み方で書き出す。
// 2. ふつうに (コメントを読んで) design-system の規則を走らせる。
//
// 1 で見つかった違反は、2 でも報告されるか、1 で書き出した「1行ずつ・理由つき」の例外のどれか1つに止められている
// はずである。どちらでもない違反は、設定コメントなど別の書き方で止めている (規則名をエスケープしていても、ESLint が
// 解いた後の結果で見るので見逃さない)。例外1つが止めてよい違反は1件だけで、2件以上止めていれば落とす。
// ESLint のコメントは必ず `eslint` で始まるので、その文字列を含むファイルだけを読む。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

import { directiveRuleIds } from "./design-system.mjs";

const DESKTOP = fileURLToPath(new URL("../", import.meta.url));
const RULE_PREFIX = "design-system/";
const EXPLAINED_EXCEPTION = "design-system/explained-exception";
const DIRECTIVES = "design-guard/directives";
const SOURCE_FILE = /\.(?:css|[cm]?[jt]sx?)$/;

/**
 * 無効化のコメントを1つずつ、止める行と規則と一緒に報告する (この検査の中だけで使う規則)。
 * 止める行は ESLint と同じ: `eslint-disable-line` はコメントの行、`eslint-disable-next-line` はコメントの終わりの次の行。
 */
const directivesRule = {
  meta: { type: "problem", languages: ["js/js", "css/css"], schema: [], messages: { directive: "{{json}}" } },
  create(context) {
    const { sourceCode } = context;
    return {
      [sourceCode.ast.type === "StyleSheet" ? "StyleSheet" : "Program"]() {
        for (const directive of sourceCode.getDisableDirectives?.().directives ?? []) {
          if (directive.type === "enable") continue;
          const loc = directive.node.loc;
          const target = directive.type === "disable-line" ? loc.start.line : directive.type === "disable-next-line" ? loc.end.line + 1 : null;
          const json = JSON.stringify({ type: directive.type, target, rules: directiveRuleIds(directive) });
          context.report({ loc, messageId: "directive", data: { json } });
        }
      },
    };
  },
};

const isDesignRule = (message) => typeof message.ruleId === "string" && message.ruleId.startsWith(RULE_PREFIX);
const violationKey = (message) => [message.ruleId, message.line, message.column, message.endLine, message.endColumn, message.message].join("\u0000");

/**
 * コメントで検査を止めている箇所を返す。
 * @param {{cwd?: string, sources: Array<{filePath: string, text: string}>}} options filePath は cwd からの相対パス
 * @returns {Promise<Array<{filePath: string, line: number, column: number, message: string}>>}
 */
export async function findInlineConfigBypasses({ cwd = DESKTOP, sources }) {
  const withoutComments = new ESLint({
    cwd,
    allowInlineConfig: false,
    warnIgnored: false,
    overrideConfig: [{ plugins: { "design-guard": { rules: { directives: directivesRule } } }, rules: { [DIRECTIVES]: "error" } }],
    ruleFilter: ({ ruleId }) => ruleId.startsWith(RULE_PREFIX) || ruleId === DIRECTIVES,
  });
  const withComments = new ESLint({ cwd, warnIgnored: false, ruleFilter: ({ ruleId }) => ruleId.startsWith(RULE_PREFIX) });

  const problems = [];
  for (const { filePath, text } of sources) {
    if (!text.includes("eslint")) continue;
    const absolute = path.resolve(cwd, filePath);
    const [plain] = await withoutComments.lintText(text, { filePath: absolute });
    if (!plain) continue;
    const report = (line, column, message) => problems.push({ filePath, line, column, message });

    const directives = [];
    const violations = [];
    for (const message of plain.messages) {
      if (message.ruleId === DIRECTIVES) directives.push({ ...JSON.parse(message.message), line: message.line, column: message.column, hidden: 0 });
      else if (message.ruleId === EXPLAINED_EXCEPTION) report(message.line, message.column, message.message);
      else if (isDesignRule(message)) violations.push(message);
    }
    if (violations.length === 0) continue;

    const [commented] = await withComments.lintText(text, { filePath: absolute });
    const reported = new Set(commented.messages.filter(isDesignRule).map(violationKey));
    const suppressed = new Set(commented.suppressedMessages.filter(isDesignRule).map(violationKey));
    for (const violation of violations) {
      const key = violationKey(violation);
      if (reported.has(key)) continue;
      if (!suppressed.has(key)) {
        report(violation.line, violation.column, `${violation.ruleId} の違反が、設定コメントなど1行ずつの例外ではない書き方で止められている。1か所の例外は eslint-disable-next-line に理由を添えて書く`);
        continue;
      }
      const owners = directives.filter((directive) => directive.target === violation.line && directive.rules.includes(violation.ruleId));
      if (owners.length === 0) {
        report(violation.line, violation.column, `${violation.ruleId} の違反が、1行ずつの例外ではない書き方で止められている`);
        continue;
      }
      for (const owner of owners) owner.hidden += 1;
    }
    for (const directive of directives) {
      if (directive.hidden > 1) {
        report(directive.line, directive.column, `1つの例外で ${directive.hidden} 件の違反を止めている。例外1つで止めるのは1件だけにし、ほかは決まりに沿って直す`);
      }
    }
  }
  return problems;
}

/** lint の対象になりうる、PC (apps/desktop) と iPad (apps/ipad) のファイル (git が追っているものと、まだ追っていない新しいもの)。 */
function sourceFiles(cwd) {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ".", "../ipad"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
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
    console.log("デザインの決まりを止めるコメントは、どれも1行ずつ理由つきで、1件ずつ書かれています。");
  }
}
