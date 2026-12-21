import { expect, type Locator, type Page } from "@playwright/test";
import { around, body, boxOf, clickAfterText, hoverSlowly, openDocument, scrollToTop, selectText, textBox, WINDOW, type Box, type Mark } from "../harness";
import { CASES, END_LINE, finishedSample, sampleDocument } from "../fixtures";
import type { Scenes } from "./types";

export const menuButton = (page: Page, name: string) => page.getByRole("navigation", { name: "メニュー" }).getByRole("button", { name, exact: true });

/** Opens a menu-bar menu and returns it. */
export async function openMenu(page: Page, name: string): Promise<Locator> {
  await menuButton(page, name).click();
  const menu = page.getByRole("menu", { name });
  await expect(menu).toBeVisible();
  return menu;
}

export const toolbarButton = (page: Page, name: string | RegExp) => page.getByRole("banner").getByRole("button", { name, exact: typeof name === "string" }).first();

/** Puts the caret on the sample's empty last line. */
export async function newLineAtEnd(page: Page): Promise<void> {
  const line = page.locator(`[data-sigma-doc-id="${END_LINE}"]`);
  const box = await boxOf(line);
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
}

/** Every toolbar button in its numbered group, left to right (the numbers of the guide's table). */
const TOOLBAR: [number, (string | RegExp)[]][] = [
  [1, ["元に戻す"]], [2, ["やり直す"]], [3, ["素材"]], [4, ["段落スタイル"]], [5, [/^フォント: /]],
  [6, ["フォントサイズを小さく"]], [7, ["フォントサイズ"]], [8, ["フォントサイズを大きく"]],
  [9, ["太字"]], [10, ["斜体"]], [11, ["下線"]], [12, ["囲み文字を適用", /^囲み文字の種類/]],
  [13, ["文字色"]], [14, ["文字背景色"]], [15, [/^行間: /]], [16, [/^文字揃え: /]],
  [17, ["箇条書き"]], [18, ["番号付きリスト"]], [19, ["その他のブロック"]],
  [20, ["数式"]], [21, ["テキスト"]], [22, ["グラフ"]], [23, ["3D教材"]], [24, ["構造式"]], [25, ["表"]], [26, ["図形"]], [27, ["線"]],
  [28, ["枠線"]], [29, ["内部塗りつぶし"]], [30, [/^線種/]], [31, [/^線幅/]], [32, [/^線の左端/]], [33, [/^線の右端/]],
  [34, ["図形の種類を変更"]], [35, ["最前面へ", "前面へ", "背面へ", "最背面へ"]],
  [36, ["検索置換"]], [37, [/^ページの並び/]], [38, ["縮小"]], [39, [/^ズーム$/]], [40, ["拡大"]],
];

async function toolbarParts(page: Page, from: number, to: number): Promise<{ marks: Mark[]; box: Box }> {
  const marks: Mark[] = [];
  const boxes: Box[] = [];
  for (const [number, names] of TOOLBAR) {
    if (number < from || number > to) continue;
    const parts: Box[] = [];
    for (const name of names) {
      const control = name instanceof RegExp && name.source === "^ズーム$"
        ? page.getByRole("banner").getByRole("combobox", { name: "ズーム" })
        : name === "フォントサイズ"
          ? page.getByRole("banner").getByRole("textbox", { name: "フォントサイズ" })
          : toolbarButton(page, name);
      parts.push(await boxOf(control));
    }
    const box = around(...parts);
    boxes.push(box);
    marks.push({ target: box, label: String(number), badge: true, pad: 0, side: "bottom" });
  }
  return { marks, box: around(...boxes) };
}

/** The part of the window around a row of buttons, with room below for their badges. */
const strip = (box: Box): Box => {
  const x = Math.max(0, box.x - 16);
  return { x, y: Math.max(0, box.y - 10), width: Math.min(WINDOW.width - x, box.width + 32), height: box.height + 40 };
};

export const editorScenes: Scenes = {
  "editor-overview": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await page.mouse.move(1500, 700);
    const banner = page.getByRole("banner");
    const titleRow = around(
      await boxOf(banner.getByRole("button", { name: "共有" })),
      await boxOf(banner.getByRole("button", { name: "サイドバーを開く" })),
    );
    const toolbar = await toolbarParts(page, 1, 27);
    const rail = around(await boxOf(page.getByRole("button", { name: "AIタスク" })), await boxOf(page.getByRole("button", { name: /^アウトライン/ })));
    const paper = await boxOf(page.locator(".page-flow").first());
    await session.shot("ed-overview.jpg", {
      marks: [
        { target: banner.getByRole("textbox", { name: "教材タイトル" }), label: "①", side: "right" },
        { target: page.getByRole("navigation", { name: "メニュー" }), label: "②", side: "bottom" },
        { target: banner.getByRole("tablist", { name: "教材タブ" }), label: "③", side: "right" },
        { target: titleRow, label: "④", side: "left" },
        { target: { x: 4, y: toolbar.box.y - 4, width: WINDOW.width - 8, height: toolbar.box.height + 8 }, label: "⑤", side: "bottom-start", pad: 0 },
        { target: rail, label: "⑥", side: "right" },
        { target: { x: paper.x, y: paper.y, width: paper.width, height: Math.min(paper.height, WINDOW.height - paper.y - 6) }, label: "⑦", side: "inside", pad: 0 },
      ],
    });
    const parts: [string | RegExp, string][] = [["共有", "共有"], ["過去の版", "過去の版"], ["問題を報告", "不具合の報告"], ["ワークスペース", "教材一覧へ"], ["ログイン", "ログイン"], ["サイドバーを開く", "右サイドバー"]];
    const titleMarks: Mark[] = [];
    for (const [name, label] of parts) titleMarks.push({ target: banner.getByRole("button", { name, exact: true }).last(), label, side: "bottom" });
    await session.shot("ed-titlerow.jpg", { marks: titleMarks, clip: { x: 0, y: 0, width: WINDOW.width, height: 284 } });
    await session.shot("ed-title.jpg", { marks: [{ target: banner.getByRole("textbox", { name: "教材タイトル" }), label: "クリックして名前を入力", side: "right" }] });
    const first = await toolbarParts(page, 1, 12);
    await session.shot("ed-toolbar-1.jpg", { marks: first.marks, clip: strip(first.box) });
    const second = await toolbarParts(page, 13, 27);
    await session.shot("ed-toolbar-2.jpg", { marks: second.marks, clip: strip(second.box) });
    await toolbarButton(page, "拡大").scrollIntoViewIfNeeded();
    const third = await toolbarParts(page, 28, 40);
    await session.shot("ed-toolbar-3.jpg", { marks: third.marks, clip: strip(third.box) });
  },

  "text-selection": async (session) => {
    const { page } = session;
    await openDocument(session, sampleDocument({ heading: true, boxedPoint: true, list: true }));
    await selectText(page, "頂点と端点");
    const groups: [number, string[]][] = [
      [1, ["選択範囲を太字に", "選択範囲を斜体に", "選択範囲に下線"]], [2, ["選択範囲を枠で囲む", "囲み文字の種類と上下余白 0px"]],
      [3, ["文字色", "文字背景色"]], [4, ["フォント: M PLUS 1p"]], [5, ["フォントサイズを小さく", "フォントサイズ", "フォントサイズを大きく"]],
      [6, ["ポケットに追加"]], [7, ["AIに追加"]], [8, ["コメントを追加"]],
    ];
    const marks: Mark[] = [];
    const boxes: Box[] = [];
    for (const [number, names] of groups) {
      const parts: Box[] = [];
      for (const name of names) parts.push(await boxOf(page.getByRole("button", { name, exact: true }).and(page.locator(":not(header *)")).first()));
      const box = around(...parts);
      boxes.push(box);
      marks.push({ target: box, label: String(number), badge: true, pad: 0 });
    }
    const bar = around(...boxes);
    await session.shot("ed-selbar-full.jpg", { marks: [{ target: bar, label: "選択バー", side: "right", pad: 6 }] });
    await session.shot("ed-selbar.jpg", { marks, clip: { x: Math.max(0, bar.x - 60), y: bar.y - 32, width: Math.min(WINDOW.width - Math.max(0, bar.x - 60), bar.width + 120), height: bar.height + 44 } });
  },

  "text-heading": async (session) => {
    const { page } = session;
    await openDocument(session, sampleDocument({ boxedPoint: true, redWords: true, list: true }));
    await selectText(page, "二次関数の最大・最小");
    await toolbarButton(page, "段落スタイル").click();
    const heading1 = page.getByRole("menu", { name: "段落スタイル" }).getByRole("menuitemradio", { name: "見出し 1" });
    await session.shot("ed-heading-1.jpg", { marks: [{ target: toolbarButton(page, "段落スタイル"), label: "① 段落スタイル", side: "bottom" }, { target: heading1, label: "② 見出し 1", side: "right" }] });
    await heading1.click();
    await expect(body(page).getByRole("heading", { level: 1 })).toBeVisible();
    await page.mouse.click(1400, 800);
    await session.shot("ed-heading-2.jpg", { marks: [{ target: body(page).getByRole("heading", { level: 1 }), label: "見出しになった", side: "right" }] });
  },

  "text-boxed": async (session) => {
    const { page } = session;
    await openDocument(session, sampleDocument({ heading: true, redWords: true, list: true }));
    await selectText(page, "ポイント");
    await toolbarButton(page, /^囲み文字の種類/).click();
    const kinds = page.getByRole("dialog", { name: "囲み文字" });
    await session.shot("ed-boxed-1.jpg", { marks: [{ target: toolbarButton(page, /^囲み文字の種類/), label: "① ▾", side: "bottom" }, { target: kinds.getByRole("button", { name: "角丸" }), label: "② 角丸", side: "right" }] });
    await kinds.getByRole("button", { name: "角丸" }).click();
    await page.keyboard.press("Escape");
    await page.mouse.click(1400, 800);
    const point = await textBox(body(page), "ポイント");
    await session.shot("ed-boxed-3.jpg", { marks: [{ target: { x: point.x1 - 8, y: point.top - 4, width: point.x2 - point.x1 + 16, height: point.bottom - point.top + 8 }, label: "角丸の枠で囲まれた", side: "right" }] });
  },

  "text-color": async (session) => {
    const { page } = session;
    await openDocument(session, sampleDocument({ heading: true, boxedPoint: true, list: true }));
    await selectText(page, "頂点と端点");
    await toolbarButton(page, "文字色").click();
    const palette = page.getByRole("dialog", { name: "文字色" });
    const red = palette.getByRole("listbox", { name: "標準カラー" }).getByRole("option", { name: "#e60000" });
    await session.shot("ed-color-1.jpg", { marks: [{ target: toolbarButton(page, "文字色"), label: "① 文字色", side: "bottom" }, { target: red, label: "② 赤", side: "right", pad: 2 }] });
    await red.click();
    await page.keyboard.press("Escape");
    await page.mouse.click(1400, 800);
    const words = await textBox(body(page), "頂点と端点");
    await session.shot("ed-color-2.jpg", { marks: [{ target: { x: words.x1 - 4, y: words.top - 2, width: words.x2 - words.x1 + 8, height: words.bottom - words.top + 4 }, label: "赤になった", side: "bottom" }] });
  },

  "text-font": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await clickAfterText(page, "最大値・最小値");
    await toolbarButton(page, /^フォント: /).click();
    const fonts = page.getByRole("dialog").or(page.getByRole("listbox")).or(page.getByRole("menu")).first();
    await expect(fonts).toBeVisible();
    await session.shot("ed-font.jpg", { marks: [{ target: toolbarButton(page, /^フォント: /), label: "フォント", side: "bottom" }, { target: fonts.getByRole("searchbox").or(fonts.getByRole("textbox")).first(), label: "名前で絞る", side: "right" }] });
    await page.keyboard.press("Escape");
    await toolbarButton(page, /^行間: /).click();
    const heights = page.getByRole("menu").or(page.getByRole("dialog")).or(page.getByRole("listbox")).first();
    await expect(heights).toBeVisible();
    await session.shot("ed-lineheight.jpg", { marks: [{ target: toolbarButton(page, /^行間: /), label: "行間", side: "bottom" }, { target: heights, label: "1～3行・数値で指定", side: "right" }] });
  },

  "text-list": async (session) => {
    const { page } = session;
    await openDocument(session, sampleDocument({ heading: true, boxedPoint: true, redWords: true }));
    const first = await textBox(body(page), CASES[0]!);
    const last = await textBox(body(page), CASES[2]!);
    await page.mouse.move(first.x1, first.y1);
    await page.mouse.down();
    await page.mouse.move(last.x2, last.y2, { steps: 8 });
    await page.mouse.up();
    await toolbarButton(page, "番号付きリスト").click();
    const shapes = page.getByRole("menu").or(page.getByRole("dialog")).first();
    await expect(shapes).toBeVisible();
    const paren = shapes.getByRole("menuitem", { name: /\(1\)/ }).or(shapes.getByRole("menuitemcheckbox", { name: /\(1\)/ })).or(shapes.getByRole("button", { name: /\(1\)/ })).first();
    await session.shot("ed-list-1.jpg", { marks: [{ target: toolbarButton(page, "番号付きリスト"), label: "① 番号付きリスト", side: "bottom" }, { target: paren, label: "② (1) (2) (3)", side: "right" }] });
    await paren.click();
    await page.mouse.click(1400, 800);
    const list = body(page).getByRole("list");
    await expect(list).toBeVisible();
    await session.shot("ed-list-2.jpg", { marks: [{ target: list, label: "(1)(2)(3) のリスト", side: "right" }] });
  },

  "text-insert": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await newLineAtEnd(page);
    await page.keyboard.type("/");
    const candidates = page.getByRole("listbox", { name: "挿入候補" });
    await expect(candidates).toBeVisible();
    await session.shot("ed-slash.jpg", { marks: [{ target: candidates, label: "入れるものを選ぶ", side: "right" }] });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Backspace");
    // Other materials for @ to offer.
    await page.evaluate(async () => {
      const storage = window.desktopAPI!.storage;
      for (const title of ["二次関数の最大・最小 解答", "三角比の基本"]) await storage.createDocument({ title });
    });
    await page.keyboard.type("解答は");
    await page.keyboard.type("@");
    const mentions = page.getByRole("listbox").last();
    await expect(mentions).toBeVisible();
    await session.shot("ed-at.jpg", { marks: [{ target: mentions, label: "リンクする教材を選ぶ", side: "right" }] });
  },

  math: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await newLineAtEnd(page);
    await page.keyboard.type("軸 ");
    await hoverSlowly(page, toolbarButton(page, "数式"));
    const palette = page.locator(".inline-math-toolbar-popover");
    await expect(palette).toBeVisible();
    await session.shot("ed-math-palette.jpg", { marks: [{ target: toolbarButton(page, "数式"), label: "① Σ にマウスを乗せる", side: "left" }, { target: palette, label: "② 形を選んで入れる", side: "left", pad: 2 }] });
    await page.mouse.move(700, 800, { steps: 4 });
    await expect(palette).toBeHidden();
    await toolbarButton(page, "数式").click();
    const field = page.locator("math-field").last();
    await expect(field).toBeVisible();
    await page.keyboard.type("x=2");
    await page.mouse.move(700, 800);
    await scrollToTop(page);
    await session.shot("ed-math-1.jpg", { marks: [{ target: toolbarButton(page, "数式"), label: "① Σ を押す", side: "left" }, { target: field, label: "② そのまま打つ", side: "bottom", pad: 4 }] });
    await page.keyboard.press("Enter");
    await page.keyboard.type(" のとき最小値 ");
    await page.keyboard.press("Control+m");
    await expect(page.locator("math-field").last()).toBeFocused();
    await page.keyboard.type("-");
    await page.keyboard.press("Control+/");
    await scrollToTop(page);
    await session.shot("ed-math-frac.jpg", { marks: [{ target: page.locator("math-field").last(), label: "⌃/ で分数。最初は分母に入る", side: "bottom", pad: 4 }] });
    await page.keyboard.type("2");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.type("1");
    await page.keyboard.press("Enter");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    const line = body(page).getByRole("paragraph").filter({ hasText: "のとき最小値" });
    await session.shot("ed-math-2.jpg", { marks: [{ target: line, label: "数式と分数が入った", side: "bottom" }] });
  },
};
