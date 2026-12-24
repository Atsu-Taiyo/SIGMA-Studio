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

describe.each(Object.entries(PARTS))("%s は、PC の編集画面の部品をそのまま使う", (_, { part, inside, css }) => {
  it("iPad の画面は、その部品で出し、中身を自分で組まない", () => {
    expect(having(part)).toEqual(["apps/desktop/src/components/editor/notebook/NotebookTools.tsx"]);
    expect(having(inside)).toEqual([]);
  });

  it("iPad の CSS が決めるのは、指で押せる広さと置き場所だけ", () => {
    const own = rules.filter(({ selector }) => css.test(selector));
    expect(own.length).toBeGreaterThan(0);
    expect(own.flatMap(({ path, selector, sets }) => sets.filter(name => !ROOM.test(name)).map(name => `${path}: ${selector} { ${name} }`))).toEqual([]);
  });
});

/**
 * A field which is typed into is the one of the editor of the material. While the caret is in it the iPad draws no frame of
 * its own: the line of the field gets a little darker, and nothing comes around it. Both are said once, in two tokens
 * (`design-tokens.test.ts` of the desktop app holds the fields to them).
 */
describe("書き込む欄は、書いている間も、iPad だけの枠や輪を出さない", () => {
  it("枠の色と輪は、2つのトークンだけで静かにする", () => {
    const set = rules.flatMap(({ path, selector, body }) => [...body.matchAll(/(--(?:border|shadow)-field-focus)\s*:\s*([^;]+)/g)].map(([, name, value]) => `${path} ${selector} ${name}:${value.trim()}`));
    expect(set).toEqual([
      "apps/ipad/tablet.css :root --border-field-focus:var(--border-strong)",
      "apps/ipad/tablet.css :root --shadow-field-focus:none",
    ]);
  });

  it("iPad の CSS は、焦点のある欄に自分の枠・輪・影を付けない", () => {
    const own = rules.filter(({ selector }) => /:focus(?:-within)?(?![\w-])/.test(selector))
      .flatMap(({ path, selector, body }) => [...body.matchAll(/(border(?:-color)?|outline|box-shadow)\s*:\s*([^;]+)/g)]
        .filter(([, , value]) => !/^(none|0|var\(--(border|shadow)-field-focus\))$/.test(value.trim())).map(([, name, value]) => `${path}: ${selector} { ${name}:${value.trim()} }`));
    expect(own).toEqual([]);
  });

  it("新しいコメントの欄は、PC で浮かぶ欄と同じく、カードで囲まない", () => {
    expect(sources.find(({ path }) => path.endsWith("/NotebookTools.tsx"))!.text).toMatch(/<CommentDockPanel\b[^]*?bareComposer: tablet\b/);
  });
});
