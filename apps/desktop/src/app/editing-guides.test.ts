import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * 入力の案内 (「タイトルを入力」など) を紙面へ出さないための約束。
 *
 * プレビュー・サムネイル・PDF は編集画面の DOM を複製して作るので、編集画面に描いた案内はそのまま
 * 紙面にも出る。案内を必ず `data-placeholder` から描けば、`.paged-render` の 1 つの規則で、今ある案内も
 * あとから足す案内もまとめて消える。文字を直に書いた `content` はその規則をすり抜けるので、ここで止める。
 * 実際の紙面に何も残らないことは `tests/electron/pdf-editing-guides.spec.ts` が確かめる。
 */
const srcDir = path.join(import.meta.dirname, "..");

/** 擬似要素が描いてよい文字と、紙面でどうなるか。 */
const DRAWN_BY_PSEUDO_ELEMENTS: Record<string, string> = {
  "attr(data-placeholder)": "入力の案内。`.paged-render [data-placeholder]` がまとめて隠す",
  "attr(data-problem-number)": "教材の中身 (問題番号)。紙面にも出す",
  "attr(data-code-language)": "教材の中身 (コードの言語名)。紙面にも出す",
  "attr(data-count)": "ページの一覧で引いているページの枚数。紙面の外",
  "attr(data-readout)": "段の幅のつまみが出す比率。つまみは button なので `.paged-render button` で隠れる",
  "\"↵\"": "編集記号。`.paged-render .text-formatting-mark` が隠す",
  "\"\\200b\"": "編集中の数式の高さをそろえる、幅も見た目も無い文字",
  "\"·\"": "版の履歴の区切り。紙面の外",
  "\"#\"": "問題ライブラリの札。紙面の外",
};

function stylesheets(): Array<{ file: string; css: string }> {
  return readdirSync(srcDir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".css"))
    .map((file) => ({
      file,
      css: readFileSync(path.join(srcDir, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""),
    }));
}

/** 何か文字を描く `content` の値。`none`・`""`・空白だけのものは何も描かない。 */
function drawnContents(css: string): string[] {
  return [...css.matchAll(/(?<![\w-])content:\s*((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;}])+)/g)]
    .map((match) => match[1]!.trim())
    .filter((value) => /attr\(|var\(|counters?\(|url\(/.test(value) || /["'][^"']*[^\s"'][^"']*["']/.test(value));
}

describe("editing guides stay off paper", () => {
  it("lets stylesheets draw words only through data-placeholder or a listed exception", () => {
    const unlisted = stylesheets().flatMap(({ file, css }) => (
      drawnContents(css)
        .filter((value) => !(value in DRAWN_BY_PSEUDO_ELEMENTS))
        .map((value) => `${file}: content: ${value}`)
    ));
    expect(unlisted).toEqual([]);
  });

  it("keeps the list free of entries nothing draws any more", () => {
    const drawn = new Set(stylesheets().flatMap(({ css }) => drawnContents(css)));
    expect(Object.keys(DRAWN_BY_PSEUDO_ELEMENTS).filter((value) => !drawn.has(value))).toEqual([]);
  });

  it("hides every guide on the paged surface without moving anything", () => {
    const rule = stylesheets()
      .flatMap(({ css }) => css.split("}"))
      .find((candidate) => candidate.includes(".paged-render [data-placeholder]::before"));
    const [selectors = "", declarations = ""] = (rule ?? "").split("{");
    expect(selectors).toContain(".paged-render [data-placeholder]::after");
    // `visibility` だけ。案内が行の高さに効いている欄があるので、箱ごと消すと編集画面と位置がずれる。
    expect(declarations.trim()).toBe("visibility: hidden;");
  });

  it("prints a reference as the text it is, and leaves the public viewer's look alone", () => {
    const rules = stylesheets().flatMap(({ file, css }) => css.split("}")
      .map((rule) => rule.split("{").map((part) => part.trim()))
      .filter(([selector]) => selector?.endsWith(".document-reference"))
      .map(([selector, declarations]) => ({ file, selector, declarations })));
    expect(rules.map(({ file, selector }) => [file, selector])).toEqual([
      // The only one of the two that the viewer packages import.
      ["app/document-surface.css", ".document-reference"],
      ["app/styles/task-and-command-overlays.css", ".paged-render .document-reference"],
    ]);
    expect(rules[1]!.declarations!.split(/;\s*/).filter(Boolean)).toEqual(["color: inherit", "text-decoration: none"]);
  });
});
