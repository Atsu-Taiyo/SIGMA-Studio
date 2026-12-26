import { describe, expect, it } from "vitest";
import { everything, having, read, rules, sources } from "./screens";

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
  "道具の色と太さ": { part: /<ToolRow\b/g, made: /\bnotebook-(color|size|add-color)\b/, by: ["InkButtons.tsx"], css: /\.notebook-(row|color|size|add-color|swatches)\b/ },
  "選んだ物の色と太さ": { part: /<SelectionActions\b/g, made: /<ChosenInks\b/, by: ["SelectionActions.tsx"], css: /\.notebook-(color|size|add-color)\b/ },
  "赤のポインタの光": { part: /<PointerOnPaper\b/g, made: /["']notebook-(light|trails)["']/, by: ["red-pointer.ts"], css: /\.notebook-(pointer|light|trails)\b/ },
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

/** What is looked for in a material, and the words put in its place, are asked by one part (`SearchPanel.tsx`). Another one finds them, on each screen in the same way (`NoteSearchPanel.tsx`). */
describe("検索と置換の欄は、PC のツールバー・「手書きツール」・iPad で1つの部品", () => {
  const using = (pattern: RegExp) => everything.filter(({ text }) => pattern.test(text)).map(({ path }) => path).sort();
  const EDITOR = "apps/desktop/src/components/editor/";
  it("どの画面もその部品を出し、欄・件数・前後のボタンを自分で並べない", () => {
    expect(using(/<NoteSearchPanel\b/)).toEqual([EDITOR + "editor-shell/chrome/editor-chrome.tsx", NOTE + "NotebookTools.tsx"]);
    expect(using(/<SearchPanel\b/)).toEqual([NOTE + "NoteSearchPanel.tsx"]);
    expect(using(/["']search\.(find|matchCount|previous|next|replace|replaceAll)["']\)|name="find(Previous|Next)"/)).toEqual([EDITOR + "SearchPanel.tsx"]);
  });

  it("探し方・進み方・置き換え方も、どの画面でも同じもの", () => {
    expect(using(/(?<!function )\b(findInNote|replaceInNote)\(/)).toEqual([NOTE + "use-note-search.ts"]);
    expect(using(/(?<!function )\breplaceInDocument\(/)).toEqual([NOTE + "note-search.ts"]);
    expect(using(/(?<!function )\bmarkSearchQuery\(/)).toEqual([NOTE + "NoteSearchPanel.tsx"]);
  });

  it("iPad の CSS が決めるのは、指で押せる広さだけ", () => {
    const own = rules.filter(({ path, selector }) => path.startsWith("apps/ipad/") && /data-menu=["']?search/.test(selector));
    expect(own.length).toBeGreaterThan(0);
    expect(own.flatMap(({ selector, sets }) => sets.filter(name => !ROOM.test(name)).map(name => `${selector} { ${name} }`))).toEqual([]);
  });
});

/** The small picture of a page is made once, from what the paper shows: for the list, and for the cover of the note on the home screen. */
describe("ページの小さな絵は、一覧とホームの表紙で1つの部品", () => {
  it("文・図形・手書き・段の線・ヘッダーは、その部品だけが並べる", () => {
    expect(having(/<PageInside\b/)).toEqual([NOTE + "NoteCover.tsx", NOTE + "PageThumb.tsx"]);
    expect(having(/<(PageText|PageMarks|PageColumnRules|RunningRegionPageView)\b/)).toEqual([NOTE + "PageThumb.tsx"]);
  });

  it("何を描くかは、どちらも紙から同じ読み方で取る", () => {
    expect(having(/(?<!function )\bpartsOnPages\(/)).toEqual([NOTE + "page-pictures.ts"]);
    expect(having(/\bfirstPage\(/)).toEqual([NOTE + "NoteCover.tsx"]);
  });
});

/** What is in the notes is found on the home screen as in the library of the PC: with its index and its rules, and shown by its parts. */
describe("ホームの検索は、PC の一覧と同じ探し方・同じ部品で、教材の中も探す", () => {
  it("索引と語の当て方は PC のもので、iPad は読み方だけを渡す", () => {
    expect(having(/(?<!function )\buseWorkspaceBodySearch\(/)).toEqual(["apps/ipad/workspace-data.ts"]);
    expect(having(/\bnew WorkspaceBodySearchSession\(/)).toEqual(["apps/ipad/body-search.ts"]);
    // What is read of a note, by the page and by the app without it.
    expect(having(/\bdocumentSearchText\(/)).toEqual(["apps/ipad/body-search.ts", "apps/ipad/note-text.ts"]);
  });

  it("前後の文・見つかった言葉・続き・探している間の表示は、PC の部品だけが出す", () => {
    const screen = ["apps/ipad/Workspace.tsx"];
    for (const part of [/<WorkspaceSearchExcerpt\b/, /<WorkspaceSearchMore\b/, /"workspace-body-search-progress"><Shimmer>/]) expect(having(part), String(part)).toEqual(screen);
    expect(having(/\bexcerpt\??\.(before|match|after)\b|検索結果|本文も検索/)).toEqual([]);
    const own = rules.filter(({ path, selector }) => path.startsWith("apps/ipad/") && /workspace-(body-search|search)-/.test(selector));
    expect(own.flatMap(({ selector, sets }) => sets.filter(name => !ROOM.test(name) && name !== "margin-left").map(name => `${selector} { ${name} }`))).toEqual([]);
  });

  it("開いた教材で見つかった所の印は、教材の中の検索と同じ部品が付ける", () => {
    expect(having(/<FoundMarks\b/)).toEqual([NOTE + "FoundPlace.tsx", NOTE + "NoteSearchPanel.tsx"]);
    expect(having(/className=[^>]*\bnotebook-found\b/)).toEqual([NOTE + "found-marks.tsx"]);
  });
});

/** A paper is chosen by its picture and its name, which one part has (`PaperPicture.tsx`): for a new note, a page and the whole material, on the iPad and on the PC. */
describe("用紙の背景は、PC と iPad のどの画面でも、同じ絵と名前から選ぶ", () => {
  const using = (pattern: RegExp) => everything.filter(({ text }) => pattern.test(text)).map(({ path }) => path).sort();
  const EDITOR = "apps/desktop/src/components/editor/";
  it("どの画面も同じ部品を出し、ページ設定の見本もその絵を敷く", () => {
    expect(using(/<PaperChoice\b/)).toEqual([EDITOR + "PageSettingsDialog.tsx", NOTE + "NotebookTools.tsx", NOTE + "PageSidebar.tsx", "apps/ipad/CreateDialog.tsx", "apps/ipad/Settings.tsx"]);
    expect(using(/\bpaperPictureStyle\(background,/)).toEqual([EDITOR + "PageSetupPreview.tsx", NOTE + "NoteCover.tsx", NOTE + "PaperPicture.tsx"]);
  });

  it("用紙を並べて名前を出すのは、その部品と、ホワイトボードの右下の帯だけ", () => {
    expect(using(/\bnotebook\.papers\./)).toEqual([NOTE + "PaperPicture.tsx", EDITOR + "page-canvas/WhiteboardBackgroundControl.tsx"]);
    expect(using(/\bPAGE_BACKGROUNDS\b/).filter(path => path.endsWith(".tsx"))).toEqual([NOTE + "PaperPicture.tsx", EDITOR + "page-canvas/WhiteboardBackgroundControl.tsx"]);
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
    expect(having(both)).toEqual([NOTE + "ToolRow.tsx"]);
    expect(having(/<Stepper\b/)).toEqual([NOTE + "TextFormatRows.tsx"]);
  });

  it("囲み文字の種類・余白・丸みは、上部ツールバー・選んだ所の帯・iPad の書式が、同じ1つの部品を出す", () => {
    const places = ["editor-shell/chrome/editor-chrome.tsx", "editor-shell/selection-toolbar/TextSelectionTools.tsx", "notebook/TextFormatRows.tsx"].map(name => `apps/desktop/src/components/editor/${name}`);
    for (const path of places) expect(read(path).text.match(/<BoxedTextSettings\b/g), path).toHaveLength(1);
  });

  it("iPad の CSS は、指で押せる大きさを1か所で決めるだけで、箱を描かない", () => {
    expect(rules.filter(({ sets }) => sets.includes("--number-field-step")).map(({ path, selector }) => `${path} ${selector}`)).toEqual(["apps/ipad/tablet.css :root"]);
    // Nor does it reach for what is inside, by the field or its name: whatever is there today would be laid out like the box of yesterday.
    expect(rules.filter(({ selector }) => /stepper|type=["']?number|:has\(> ?(input|#)/i.test(selector)).map(({ path, selector }) => `${path} ${selector}`)).toEqual([]);
  });
});

/** The colors used last stand in the palette itself: whatever opens it, in the bar, in the panel or on the PC, shows the same row. */
describe("「最近使った色」は、PC と iPad の色のパレットが持つ", () => {
  it("覚えるのも出すのも ColorPalette だけで、画面は自分の行を足さない", () => {
    expect(everything.filter(({ text }) => /\b(readRecentColors|rememberColor|withRecentColor)\b|color\.recent\b/.test(text)).map(({ path }) => path))
      .toEqual(["apps/desktop/src/components/editor/ColorPalette.tsx", "apps/desktop/src/components/editor/recent-colors.ts"]);
    expect(having(/最近使った色|recentColors/)).toEqual([]);
  });
});

/** What the PC has a part or a word for is drawn and said with it on the screens which only the iPad has: the tabs, the home screen, the settings and the question. */
describe("タブ・ホーム・設定・質問の画面も、PC にある部品と言葉で出す", () => {
  const screen = (name: string) => read(`apps/ipad/${name}`).text;
  it("ノートの名前に入れた数式は、PC のタブや一覧と同じく、数式の形で出す", () => {
    expect(having(/<DocumentTitleText\b/)).toEqual(["apps/ipad/NoteTabs.tsx", "apps/ipad/Workspace.tsx"]);
    for (const name of ["NoteTabs.tsx", "Workspace.tsx"]) expect(screen(name), name).not.toMatch(/<(span|strong)\b[^>]*>\{(tab\.)?name\}</);
  });

  it("答えを待つ言葉は、光が流れる", () => {
    expect(Array.from(screen("ai/AskPanel.tsx").matchAll(/(<\w+\b[^<>]*>)\{t\("ipadAi\.(thinking|building)"\)\}/g), ([, around]) => around)).toEqual(["<Shimmer>", "<Shimmer>", "<Shimmer>"]);
  });

  it("質問を打つ欄と、自分の質問の吹き出しは、PC の部品で出す", () => {
    expect(having(/<ChatPromptField\b/)).toEqual(["apps/ipad/ai/AskPanel.tsx"]);
    expect(having(/<AiUserBubble\b/)).toEqual(["apps/ipad/ai/AskPanel.tsx"]);
    expect(everything.filter(({ text }) => /\bai-chat-user-bubble\b/.test(text)).map(({ path }) => path)).toEqual(["apps/desktop/src/features/ai-edit/view/AiUserBubble.tsx"]);
    expect(having(/<AiChatTextInput\b|<textarea\b/)).toEqual([]);
  });

  it("AI の使用量は、割合・戻る時刻・使い切ったときの言葉を持つ PC の部品で出す", () => {
    expect(having(/<AiUsageWindows\b/)).toEqual(["apps/ipad/ai/AiSettings.tsx"]);
    expect(having(/\busedRatio\b/)).toEqual([]);
  });

  it("進み具合の棒は、取り込みもページの書き出しも、PC と同じ部品で出す", () => {
    expect(having(/<ProgressBar\b/)).toEqual(["apps/ipad/Loading.tsx", NOTE + "PageSidebar.tsx"]);
    expect(having(/<progress\b|role="progressbar"/)).toEqual([]);
    expect(rules.filter(({ selector }) => /(^|[\s>])progress\b|progressbar/.test(selector)).map(({ path, selector }) => `${path} ${selector}`)).toEqual([]);
  });

  it("ホームで見つからないとき・ブックマークや最近や共有が無いときは、PC の一覧と同じ形で出し、CSS は高さだけを決める", () => {
    expect(Array.from(screen("Workspace.tsx").matchAll(/<EmptyState className="tablet-empty" icon=\{([^}]+)\}/g), ([, icon]) => icon))
      .toEqual(["ICONS.shared.picture", "ICONS.recent.picture", "needle ? ICONS.notFound.picture : ICONS.bookmark.picture"]);
    expect(rules.filter(({ selector }) => selector === ".tablet-empty").map(({ sets }) => sets)).toEqual([["min-height"]]);
  });

  it("拡張機能は、設定の行で並べる", () => {
    expect(screen("Extensions.tsx")).toMatch(/return <SettingsRow key=\{row\.id\}/);
  });

  it("名前を付け直す・閉じる・戻る・「…」は、PC の言葉で呼ぶ", () => {
    expect(having(/名前を変え|編集に戻る|\+ ?"(を閉じる|の操作)"/)).toEqual([]);
  });
});

/** When a part gives way to a shared one, the rules which were made for it go with it. Those left over fall on the new part, or on nothing. */
describe("iPad の CSS に、無くなった部品のための規則を残さない", () => {
  it("名前で指すクラス・id・data 属性は、どれも今の画面が書いている", () => {
    const attribute = (name: string) => "data-" + name.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
    const written = new Set(everything.flatMap(({ text }) => [...text.match(/[A-Za-z][\w-]*/g) ?? [], ...Array.from(text.matchAll(/dataset\.(\w+)/g), ([, name]) => attribute(name))]));
    written.add("is-editor-empty"); // By Tiptap, on a paragraph which shows its placeholder.
    const named = rules.flatMap(({ path, selector }) => Array.from(selector.matchAll(/([.#]|\[(?=data-))([A-Za-z][\w-]*)/g), ([, kind, name]) => ({ path, selector, name, kind })));
    const gone = named.filter(({ name }) => !written.has(name));
    expect(named.length).toBeGreaterThan(400);
    expect(gone.map(({ path, selector, kind, name }) => `${path}: ${kind}${name} in ${selector}`)).toEqual([]);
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
