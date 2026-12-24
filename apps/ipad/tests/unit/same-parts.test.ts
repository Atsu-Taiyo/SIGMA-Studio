import { describe, expect, it } from "vitest";
import { having, rules, sources } from "./screens";

/**
 * Parts of the editor of the material which the iPad shows as they are. Its screens draw them with that part and make
 * none of their own, and its CSS gives them only room for a finger and a place: no colour, letter, space, line or corner.
 */
const PARTS = {
  "コメントの一覧": { part: /<CommentDockPanel\b/, inside: /\bCommentThreadsPanel\b|comment-(dock-|thread|compose|filter|message|empty)/, css: /\.comment-|\.notebook-comments/ },
};
const ROOM = /^(position|inset|top|right|bottom|left|content|touch-action|(min-|max-)?(width|height)|grid-template-columns|gap)$/;
const NOTE = "apps/desktop/src/components/editor/notebook/";

describe.each(Object.entries(PARTS))("%s は、PC の編集画面の部品をそのまま使う", (_, { part, inside, css }) => {
  it("iPad の画面は、その部品で出し、中身を自分で組まない", () => {
    expect(having(part)).toEqual([NOTE + "NotebookTools.tsx"]);
    expect(having(inside)).toEqual([]);
  });

  it("iPad の CSS が決めるのは、指で押せる広さと置き場所だけ", () => {
    const own = rules.filter(({ selector }) => css.test(selector));
    expect(own.length).toBeGreaterThan(0);
    expect(own.flatMap(({ path, selector, sets }) => sets.filter(name => !ROOM.test(name)).map(name => `${path}: ${selector} { ${name} }`))).toEqual([]);
  });
});

/**
 * Parts of the note which the pen screen of the PC (手書きツール) has as the iPad does. Each is written once for both: at
 * one place of the screen, and what it is made of (`made`) in its own files (`by`). It looks the same on both as well.
 */
const BOTH = {
  "道具の色と太さ": { part: /<ToolRow\b/g, made: /\bnotebook-(color|size|add-color)\b/, by: ["InkButtons.tsx", "ToolRow.tsx"], css: /\.notebook-(row|color|size|add-color|swatches)\b/ },
  "選んだ物の色と太さ": { part: /<SelectionActions\b/g, made: /<ChosenInks\b/, by: ["SelectionActions.tsx"], css: /\.notebook-(color|size|add-color)\b/ },
  "ページの一覧": { part: /<PageSidebar\b/g, made: /\bnotebook-thumbs\b|<PageThumb\b/, by: ["PageSidebar.tsx"], css: /\.notebook-(side|thumbs?|page)\b/ },
};

describe.each(Object.entries(BOTH))("%s は、PC のペンの画面と iPad で1つの部品", (_, { part, made, by, css }) => {
  it("画面の1か所に、両方のために1度だけ書いてある", () => {
    expect(sources.flatMap(({ path, text }) => Array.from(text.matchAll(part), () => path))).toEqual([NOTE + "NotebookTools.tsx"]);
    expect(having(made)).toEqual(by.map(name => NOTE + name));
  });

  it("iPad の CSS は、その見た目を変えない", () => {
    const own = rules.filter(({ path, selector }) => path.startsWith("apps/ipad/") && css.test(selector));
    expect(own.flatMap(({ path, selector, sets }) => sets.filter(name => !ROOM.test(name)).map(name => `${path}: ${selector} { ${name} }`))).toEqual([]);
  });
});
