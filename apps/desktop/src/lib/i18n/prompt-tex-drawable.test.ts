import { describe, expect, it } from "vitest";
import { prompt as enPrompt } from "@/lib/i18n/dictionaries/en/prompt";
import { prompt as jaPrompt } from "@/lib/i18n/dictionaries/ja/prompt";
import { validateMathTex } from "@/lib/math-tex";

/**
 * AIへの指示文と作風の選択肢（texSentence など）が勧めるTeXは、書き込みの検査
 * （画面と同じ validateMathTex の判定）で描けるものだけにする。描けないTeXを勧めると、
 * AIがそれを書いて検査に断られる。公式スキルとツール説明の例は、実際のツールに
 * 通すテスト（official-skills / sigma-doc-mcp-official-skill-examples）が守る。
 */

// 区切り記号や相方と組で使うコマンドは、名前だけを挙げた箇所を最小の完全な形で確かめる。
const PAIRED_COMMAND_FORMS: Readonly<Record<string, string>> = {
  "\\left": String.raw`\left(x\right)`,
  "\\right": String.raw`\left(x\right)`,
  "\\bigl": String.raw`\bigl(x\bigr)`,
  "\\Bigl": String.raw`\Bigl(x\Bigr)`,
};

function collectStrings(value: unknown, path: string, out: Array<[path: string, text: string]>): void {
  if (typeof value === "string") {
    out.push([path, value]);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) collectStrings(child, path ? `${path}.${key}` : key, out);
  }
}

/** `$…$` の中身と、地の文に書かれたバックスラッシュつきの語。 */
function texFragments(text: string): string[] {
  const fragments = [...text.matchAll(/\$([^$\n]+)\$/g)].map((match) => match[1]!);
  // 例に書いたJSON文字列の改行・引用符のエスケープはTeXではない（\n に小文字以外が続くTeXコマンドはない）。
  const prose = text.replace(/\$[^$\n]+\$/g, " ").replace(/\\n(?![a-z])|\\"/g, " ");
  for (const word of prose.split(/[\s、。，．・「」（）`"]|, /u)) {
    if (!/\\(?:[a-zA-Z]|[^\sa-zA-Z])/.test(word)) continue;
    let fragment = word.replace(/(?<!\\)[,.;:]+$/u, "");
    const count = (char: string) => fragment.split(char).length - 1;
    if (fragment.startsWith("(") && count("(") > count(")")) fragment = fragment.slice(1);
    if (fragment.endsWith(")") && count(")") > count("(")) fragment = fragment.slice(0, -1);
    fragments.push(fragment);
  }
  return fragments;
}

function undrawable(dictionary: unknown): string[] {
  const strings: Array<[string, string]> = [];
  collectStrings(dictionary, "", strings);
  return strings.flatMap(([path, text]) => texFragments(text)
    .filter((fragment) => validateMathTex(PAIRED_COMMAND_FORMS[fragment] ?? fragment).length > 0)
    .map((fragment) => `${path}: ${fragment}`));
}

describe("TeX recommended by the AI prompts", () => {
  it.each([["ja", jaPrompt], ["en", enPrompt]] as const)("draws every TeX fragment in the %s prompt dictionary", (_, dictionary) => {
    expect(undrawable(dictionary)).toEqual([]);
  });

  it("finds the TeX the prompts recommend, including the style options", () => {
    const strings: Array<[string, string]> = [];
    collectStrings(jaPrompt, "", strings);
    const fragments = strings.flatMap(([, text]) => texFragments(text));
    // 作風の選択肢・指示文の両方から拾えていることを確かめ、抽出が空振りしないようにする。
    expect(fragments).toEqual(expect.arrayContaining([String.raw`\frac{dy}{dx}`, String.raw`\bigl`, "式", String.raw`\mathrm{O}`]));
  });

  it("rejects a prompt that recommends TeX the screen cannot draw", () => {
    expect(undrawable({ equationNumber: { tag: "式番号は \\tag で付ける。" } })).toEqual(["equationNumber.tag: \\tag"]);
    expect(undrawable({ macro: "記号は $\\newcommand{\\R}{\\mathbb{R}}\\R$ で定義する。" })).toHaveLength(1);
  });
});
