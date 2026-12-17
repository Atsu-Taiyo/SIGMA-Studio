import { describe, expect, it } from "vitest";

import { parsePastedMarkdown, parsePastedMarkdownFromClipboard } from "./markdown-paste";

describe("parsePastedMarkdown", () => {
  it("creates a code block from pasted fenced Markdown without storing the fence", () => {
    expect(parsePastedMarkdown([
      "```typescript",
      "const answer: number = 42;",
      "```",
    ].join("\n"))).toMatchObject([{
      type: "codeBlock",
      language: "typescript",
      children: [{ type: "text", text: "const answer: number = 42;" }],
    }]);
  });

  it("keeps text glued to an unknown opening marker as code instead of discarding it", () => {
    expect(parsePastedMarkdown([
      "```asdasda",
      "asdasdasdsaadasdasdas",
    ].join("\n"))).toMatchObject([{
      type: "codeBlock",
      children: [{ type: "text", text: "asdasda\nasdasdasdsaadasdasdas" }],
    }]);
  });

  it("converts pasted Markdown paragraphs, headings, and bullet lists into text-flow blocks", () => {
    const blocks = parsePastedMarkdown([
      "md形式の文章",
      "",
      "## aaa",
      "- wagvw",
      "- **太字** と *斜体*",
    ].join("\n"));

    expect(blocks).toMatchObject([
      {
        type: "paragraph",
        children: [{ type: "text", text: "md形式の文章" }],
      },
      {
        type: "heading",
        level: 2,
        children: [{ type: "text", text: "aaa" }],
      },
      {
        type: "list",
        listType: "bullet",
        items: [
          {
            type: "listItem",
            children: [{ type: "text", text: "wagvw" }],
          },
          {
            type: "listItem",
            children: [
              { type: "text", text: "太字", marks: ["bold"] },
              { type: "text", text: " と " },
              { type: "text", text: "斜体", marks: ["italic"] },
            ],
          },
        ],
      },
    ]);
  });

  it("keeps ordered starts and nested list structure", () => {
    const blocks = parsePastedMarkdown([
      "3. first",
      "4. second",
      "   - child",
      "   - child 2",
    ].join("\n"));

    expect(blocks).toMatchObject([
      {
        type: "list",
        listType: "ordered",
        start: 3,
        items: [
          { children: [{ type: "text", text: "first" }] },
          {
            children: [{ type: "text", text: "second" }],
            nested: [{
              type: "list",
              listType: "bullet",
              items: [
                { children: [{ type: "text", text: "child" }] },
                { children: [{ type: "text", text: "child 2" }] },
              ],
            }],
          },
        ],
      },
    ]);
  });

  it("reads a pasted (1) block as one paren-marked ordered list", () => {
    expect(parsePastedMarkdown([
      "(1) first",
      "(2) second",
    ].join("\n"))).toMatchObject([
      {
        type: "list",
        listType: "ordered",
        markerStyle: "paren",
        items: [
          { children: [{ type: "text", text: "first" }] },
          { children: [{ type: "text", text: "second" }] },
        ],
      },
    ]);
  });

  it("keeps a non-1 start and skipped numbers on the pasted paren list", () => {
    expect(parsePastedMarkdown([
      "(2) second",
      "(5) fifth",
    ].join("\n"))).toMatchObject([
      {
        type: "list",
        listType: "ordered",
        markerStyle: "paren",
        start: 2,
        items: [
          { children: [{ type: "text", text: "second" }] },
          { children: [{ type: "text", text: "fifth" }] },
        ],
      },
    ]);
  });

  it("splits (1) and 1. runs into separate lists instead of merging the markers", () => {
    const blocks = parsePastedMarkdown([
      "(1) paren",
      "1. decimal",
    ].join("\n"));

    expect(blocks).toHaveLength(2);
    expect(blocks).toMatchObject([
      { type: "list", listType: "ordered", markerStyle: "paren" },
      { type: "list", listType: "ordered" },
    ]);
    expect(blocks?.[1]).not.toHaveProperty("markerStyle");
  });

  it("nests an indented (1) run under its parent item", () => {
    expect(parsePastedMarkdown([
      "(1) parent",
      "   (1) child",
    ].join("\n"))).toMatchObject([
      {
        type: "list",
        markerStyle: "paren",
        items: [{
          children: [{ type: "text", text: "parent" }],
          nested: [{ type: "list", listType: "ordered", markerStyle: "paren" }],
        }],
      },
    ]);
  });

  it("keeps a blank-line separated paren run in the same list", () => {
    expect(parsePastedMarkdown([
      "(1) first",
      "",
      "(2) second",
    ].join("\n"))).toMatchObject([
      { type: "list", markerStyle: "paren", items: [{}, {}] },
    ]);
  });

  it("reads a pasted ① block as one circled list, keeping a non-1 start and splitting other markers off", () => {
    const blocks = parsePastedMarkdown([
      "③ third",
      "④ fourth",
      "   ① inner",
      "(1) paren",
    ].join("\n"));

    expect(blocks).toMatchObject([
      {
        type: "list",
        listType: "ordered",
        markerStyle: "circled",
        start: 3,
        items: [
          { children: [{ type: "text", text: "third" }] },
          {
            children: [{ type: "text", text: "fourth" }],
            nested: [{ type: "list", markerStyle: "circled", items: [{ children: [{ type: "text", text: "inner" }] }] }],
          },
        ],
      },
      { type: "list", markerStyle: "paren" },
    ]);
    expect(blocks?.[0]?.type === "list" && blocks[0].items[1]?.nested?.[0]).not.toHaveProperty("start");
  });

  it("leaves a circled number that is not a list marker alone", () => {
    expect(parsePastedMarkdown("①空白がない\n次の行")).toBeNull();
    expect(parsePastedMarkdown("答えは ① の通り\n次の行")).toBeNull();
  });

  it("preserves Japanese circled labels in nested lists with full-width spaces and number gaps", () => {
    expect(parsePastedMarkdown([
      "⑲　親", "   ③　内 $x^2$", "   ⑤ gap", "⑳　次", "", "㉑　続き", "",
      "①　別のリスト", "", "①　    ", "①②③から選ぶ", "", "-　字下げでない普通の文",
    ].join("\n"))).toMatchObject([
      { type: "list", markerStyle: "circled", start: 19, items: [
        { children: [{ text: "親" }], nested: [
          { type: "list", markerStyle: "circled", start: 3, items: [{ children: [{ text: "内 " }, { type: "mathInline", tex: "x^2" }] }] },
          { type: "list", markerStyle: "circled", start: 5, items: [{ children: [{ text: "gap" }] }] },
        ] },
        { children: [{ text: "次" }] },
        { children: [{ text: "続き" }] },
      ] },
      { type: "list", markerStyle: "circled", items: [{ children: [{ text: "別のリスト" }] }] },
      { type: "paragraph", children: [{ text: "① ①②③から選ぶ" }] },
      { type: "paragraph", children: [{ text: "-　字下げでない普通の文" }] },
    ]);
  });

  it("does not take a line-start circled number out of a multiline math expression", () => {
    expect(parsePastedMarkdown([
      "$$", "①　+2", "$$", "", "①　行頭の項目", "    $$", "    ③　+4", "    $$",
    ].join("\n"))).toMatchObject([
      { type: "paragraph", children: [{ type: "mathInline", tex: "①　+2" }] },
      { type: "list", markerStyle: "circled", items: [
        { children: [{ type: "text", text: "行頭の項目 " }, { type: "mathInline", tex: "③　+4" }] },
      ] },
    ]);
  });

  it("keeps line-start cross-references and figure labels in prose, not list items", () => {
    expect(parsePastedMarkdown("① の境界はここ。\n②　のときも同様。\n③　より $x$ は正。\n①　　②（図）"))
      .toMatchObject([{ type: "paragraph", children: [
        { text: "① の境界はここ。 ②　のときも同様。 ③　より " }, { type: "mathInline", tex: "x" }, { text: " は正。 ①　　②（図）" },
      ] }]);
    expect(parsePastedMarkdown("①　のこりの条件\n②　より大きい値")).toMatchObject([
      { type: "list", markerStyle: "circled", items: [{}, {}] },
    ]);
  });

  it("keeps markers inside display math even after prose or a list marker", () => {
    expect(parsePastedMarkdown([
      "ここで $$", "①　+2", "$$", "", "①　$$", "  ②　+3", "  $$", "②　次",
    ].join("\n"))).toMatchObject([
      { type: "paragraph", children: [{ text: "ここで " }, { type: "mathInline", tex: "①　+2" }] },
      { type: "list", markerStyle: "circled", items: [
        { children: [{ type: "mathInline", tex: "②　+3" }] }, { children: [{ text: "次" }] },
      ] },
    ]);
  });

  it("protects single-dollar math and chained spans, without consuming a list after an unmatched opener", () => {
    expect(parsePastedMarkdown([
      "$x+", "①　+2$", "", "$$x+y", "①　+2$$ $$ z", "②　+4$$", "",
      "①　$x+", "  ②　+3$", "②　次", "", "$$未完", "③　別の項目",
    ].join("\n"))).toMatchObject([
      { type: "paragraph", children: [{ type: "mathInline", tex: "x+ ①　+2" }] },
      { type: "paragraph", children: [
        { type: "mathInline", tex: "x+y ①　+2" }, { text: " " }, { type: "mathInline", tex: "z ②　+4" },
      ] },
      { type: "list", items: [{ children: [{ type: "mathInline", tex: "x+ ②　+3" }] }, { children: [{ text: "次" }] }] },
      { type: "paragraph", children: [{ text: "$$未完" }] },
      { type: "list", start: 3, items: [{ children: [{ text: "別の項目" }] }] },
    ]);
  });

  it.each(["  ", "    "])("does not turn indented fenced code into child lists (%j)", (indent) => {
    expect(parsePastedMarkdown([
      "①　メイン", indent + "```", indent + "②　コード例", indent + "```", "②　次",
    ].join("\n"))).toMatchObject([
      { type: "list", markerStyle: "circled", items: [{ children: [{ text: "メイン" }] }] },
      { type: "codeBlock", children: [{ text: indent + "②　コード例" }] },
      { type: "list", markerStyle: "circled", start: 2, items: [{ children: [{ text: "次" }] }] },
    ]);
  });

  it("leaves parenthesised prose that is not a list marker alone", () => {
    expect(parsePastedMarkdown("(1)括弧のあとに空白がない\n次の行")).toBeNull();
    expect(parsePastedMarkdown("式 (1) を使う\n次の行")).toBeNull();
  });

  it("maps unsupported deeper Markdown heading levels to the deepest SigmaDoc heading", () => {
    expect(parsePastedMarkdown("###### 詳細 ###")).toMatchObject([
      {
        type: "heading",
        level: 3,
        children: [{ type: "text", text: "詳細" }],
      },
    ]);
  });

  it("leaves ordinary prose and ambiguous punctuation on the native paste path", () => {
    expect(parsePastedMarkdown("普通の文章\n次の行です")).toBeNull();
    expect(parsePastedMarkdown("#見出しではない")).toBeNull();
    expect(parsePastedMarkdown("-123 は負の数です")).toBeNull();
    expect(parsePastedMarkdown("価格は\\$5です")).toBeNull();
  });

  it("converts each $...$ range in pasted prose into an inline math node", () => {
    const blocks = parsePastedMarkdown([
      String.raw`$z=0$ の面内で点 $\mathrm{O}$ を中心とする半径 $a\,(\leqq R)$ の円を貫く磁束 $\Phi_a$ は，`,
      "",
      String.raw`$\Phi_a=\pi B_0a^2\left(1-\frac{2a}{3R}\right)$`,
      "",
      "であることを示せ。",
    ].join("\n"));

    expect(blocks).toMatchObject([
      {
        type: "paragraph",
        children: [
          { type: "mathInline", tex: "z=0", display: "inline" },
          { type: "text", text: " の面内で点 " },
          { type: "mathInline", tex: String.raw`\mathrm{O}`, display: "inline" },
          { type: "text", text: " を中心とする半径 " },
          { type: "mathInline", tex: String.raw`a\,(\leqq R)`, display: "inline" },
          { type: "text", text: " の円を貫く磁束 " },
          { type: "mathInline", tex: String.raw`\Phi_a`, display: "inline" },
          { type: "text", text: " は，" },
        ],
      },
      {
        type: "paragraph",
        children: [{
          type: "mathInline",
          tex: String.raw`\Phi_a=\pi B_0a^2\left(1-\frac{2a}{3R}\right)`,
          display: "inline",
        }],
      },
      {
        type: "paragraph",
        children: [{ type: "text", text: "であることを示せ。" }],
      },
    ]);
  });

  it("does not interpret underscores inside words as emphasis", () => {
    expect(parsePastedMarkdown("- snake_case and __bold__")).toMatchObject([
      {
        type: "list",
        items: [{
          children: [
            { type: "text", text: "snake_case and " },
            { type: "text", text: "bold", marks: ["bold"] },
          ],
        }],
      },
    ]);
  });
});

describe("parsePastedMarkdownFromClipboard", () => {
  const clipboard = (types: { html?: string; text: string }) => ({
    getData: (type: string) => (type === "text/html" ? types.html ?? "" : type === "text/plain" ? types.text : ""),
  });

  it("reads plain text as Markdown when nothing richer is on the clipboard", () => {
    expect(parsePastedMarkdownFromClipboard(clipboard({ text: "## 見出し\n$x^2$ です" }))?.[0])
      .toMatchObject({ type: "heading" });
  });

  it("keeps preferring Markdown over the HTML of an external page", () => {
    expect(parsePastedMarkdownFromClipboard(clipboard({
      html: "<p><span class=\"katex\">x</span></p>",
      text: "$x^2$ です",
    }))).not.toBeNull();
  });

  it("leaves the HTML of our own editors alone, so a frame around math survives a cut", () => {
    // 切り取りは payload を持たず、HTML (枠付きの数式) とプレーンテキスト (`$tex$`) だけが残る。
    expect(parsePastedMarkdownFromClipboard(clipboard({
      html: "<p data-pm-slice=\"1 1 []\">は明らか. <span class=\"boxed-text\"></span></p>",
      text: "は明らか. $0<|x|<1$",
    }))).toBeNull();
  });
});
