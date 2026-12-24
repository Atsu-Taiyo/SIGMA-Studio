import { describe, expect, it } from "vitest";
import { having, read, rules, sources } from "./screens";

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
 * A number which − and ＋ move is one part (`components/ui/Stepper.tsx`), in the ribbon, beside what is chosen, in the settings
 * and on the iPad. The iPad makes it larger for a finger, in one place, and draws none of its own.
 */
describe("「− 数 ＋」は、PC と iPad のどの画面でも1つの部品", () => {
  /** What moves one step up and one step down: the pictures of both, or the size of the letters with them. */
  const both = /name="less"[^]*?name="plus"/;
  it("iPad の画面は、− と ＋ を自分で並べない。文字の大きさを出す PC の「手書きツール」の行だけが残る", () => {
    expect(having(both)).toEqual(["apps/desktop/src/components/editor/notebook/ToolRow.tsx"]);
    expect(having(/<Stepper\b/)).toEqual(["apps/desktop/src/components/editor/notebook/TextFormatRows.tsx"]);
  });

  it("囲み文字の種類・余白・丸みは、上部ツールバー・選んだ所の帯・iPad の書式が、同じ1つの部品を出す", () => {
    const places = ["editor-shell/chrome/editor-chrome.tsx", "editor-shell/selection-toolbar/TextSelectionTools.tsx", "notebook/TextFormatRows.tsx"].map(name => `apps/desktop/src/components/editor/${name}`);
    for (const path of places) expect(read(path).text.match(/<BoxedTextSettings\b/g), path).toHaveLength(1);
  });

  it("iPad の CSS は、指で押せる大きさを1か所で決めるだけで、箱を描かない", () => {
    expect(rules.filter(({ sets }) => sets.includes("--number-field-step")).map(({ path, selector }) => `${path} ${selector}`)).toEqual(["apps/ipad/tablet.css :root"]);
    expect(rules.filter(({ selector }) => /stepper/i.test(selector)).map(({ path, selector }) => `${path} ${selector}`)).toEqual([]);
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
