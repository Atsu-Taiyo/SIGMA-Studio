import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { FIGURE_ASSETS, FIGURES } from "../../../desktop/tests/helpers/chosen-figures";
import { openInApp } from "./fixtures";
import { material } from "./material";
import { button } from "./notebook";
import { openEditor, placeOf } from "./pc-page/open";
import { island } from "./writing-aids";

/**
 * What a button does has one picture, in a note as in the editor of the material: `components/ui/icons.ts` names the
 * picture of each operation. The bars and the menus of both are opened here, and what the browser draws on their buttons
 * is compared. That the screens of the note take no picture from elsewhere is seen to by `tests/unit/icons.test.ts`.
 */
test.describe.configure({ mode: "default" });
let editor: Page, note: Page;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const doc = material(FIGURES, FIGURE_ASSETS);
  editor = await openEditor(browser, test.info(), doc);
  // High enough for the longest menu.
  note = await browser.newPage({ ...test.info().project.use, viewport: { width: 834, height: 1500 } });
  await openInApp(note, doc);
});
test.afterAll(async () => { await editor?.close(); await note?.close(); });

type Pictures = Map<string, string>;
/** The buttons and the items which show a picture before their word, or alone: what they are called, and what is drawn. */
const drawn = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("button, [role^=menuitem]")).flatMap(of => {
  const icon = of.querySelector<SVGElement>('svg[viewBox="0 0 24 24"]'), { width = 0 } = icon?.getBoundingClientRect() ?? {};
  if (!icon || !width || !icon.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return [];
  const word = document.createTreeWalker(of, NodeFilter.SHOW_TEXT, node => node.nodeValue!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP).nextNode();
  // After the word stands only the mark that something opens.
  if (word && word.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING) return [];
  const { strokeWidth, strokeLinecap, strokeLinejoin } = getComputedStyle(icon);
  // "文字揃え: 左揃え" is the button for "文字揃え".
  return [{ name: (of.getAttribute("aria-label") ?? word?.nodeValue ?? "").split(": ")[0].trim(), draws: icon.innerHTML, line: `${strokeWidth} ${strokeLinecap} ${strokeLinejoin}`, width }];
}));
/** Adds what the buttons show now. Whatever is called the same shows the same wherever it is seen, in one of the three sizes and with one line. */
async function see(page: Page, all: Pictures) {
  // What opens comes up with a short movement.
  await page.waitForTimeout(250);
  for (const { name, draws, line, width } of await drawn(page)) {
    expect(all.get(name) ?? draws, name).toBe(draws);
    expect([14, 16, 18], name).toContain(Math.round(width));
    expect(line, name).toBe("2px round round");
    all.set(name, draws);
  }
}
/** `both`: what has to be found under the same name. `said`: by its name there, how the note calls it. All else which has one name in both is compared as well. */
function compare(there: Pictures, here: Pictures, both: string[], said: Record<string, string>) {
  for (const name of [...new Set([...both, ...there.keys()])]) if (both.includes(name) || here.has(name)) expect.soft([name, here.get(name)]).toEqual([name, there.get(name) ?? "missing in the editor"]);
  for (const [name, as] of Object.entries(said)) expect.soft([`${name} = ${as}`, here.get(as)]).toEqual([`${name} = ${as}`, there.get(name) ?? "missing in the editor"]);
}

test("what is inserted, written, looked for and saved has the pictures of the toolbar and the menus of the editor of the material", async () => {
  const there: Pictures = new Map(), here: Pictures = new Map();
  await see(editor, there);
  for (const name of ["ファイル", "挿入", "設定", "図形", "線", "文字揃え: 左揃え"]) {
    await editor.getByRole("button", { name, exact: true }).click();
    await see(editor, there);
    if (name === "ファイル") { await editor.getByRole("menuitem", { name: "書き出す", exact: true }).hover(); await expect(editor.getByRole("menuitem", { name: "PDFを書き出す" })).toBeVisible(); await see(editor, there); await editor.keyboard.press("Escape"); }
    await editor.keyboard.press("Escape");
    await expect(editor.getByRole("menuitem")).toHaveCount(0);
  }
  await see(note, here);
  for (const tool of ["消しゴム", "なげなわ", "テキスト・数式"]) { await button(note, tool).tap(); await see(note, here); }
  // While text is written, its format is beside it: what is used most, and all of it.
  const { x, y, width, height } = (await note.locator('.page-canvas [data-overlay-shape-id="text"]').first().boundingBox())!;
  await note.touchscreen.tap(x + width / 3, y + height / 2);
  await expect(island(note)).toBeVisible();
  await see(note, here);
  await button(note, "ほかの書式").tap();
  await see(note, here);
  await button(note, "閉じる").tap();
  for (const tool of ["図形", "ほかの図形"]) { await button(note, tool).tap(); await see(note, here); }
  await note.keyboard.press("Escape");
  for (const menu of ["挿入", "その他"]) { await button(note, menu).tap(); await see(note, here); await note.keyboard.press("Escape"); await note.waitForTimeout(250); }
  await button(note, "書く").tap();
  compare(there, here, ["数式", "グラフ", "3D教材", "実験装置", "表", "図形", "素材", "四角形", "三角柱", "矢印", "折れ線", "縮小", "拡大", "テキストでコピー", "太字", "斜体", "下線", "フォントサイズを小さく", "フォントサイズを大きく", "文字背景色", "左揃え", "中央揃え", "右揃え"], {
    "元に戻す": "直前の操作を戻す", "やり直す": "戻した操作をやり直す", "検索置換": "検索", "テキスト": "テキスト・数式", "画像": "写真から選ぶ", "新規教材": "新しく作る", "コメント表示": "コメント",
    "取り込む（.sigma / TeX）": "ファイルを読み込む", "sigmaファイルを書き出す": "ファイルに保存", "PDFを書き出す": "PDFにする",
    "太字": "選択範囲を太字に", "斜体": "選択範囲を斜体に", "下線": "選択範囲に下線",
  });
});

test("what is done to a figure has the pictures of its card and of its menu in the editor of the material", async () => {
  const there: Pictures = new Map(), here: Pictures = new Map();
  await see(editor, there);
  for (const id of ["rectangle", "image", "text"]) {
    const margin = (await editor.locator(".page-canvas").first().boundingBox())!;
    await editor.mouse.click(margin.x + 620, margin.y + 1060);
    await expect(editor.locator(".page-canvas .overlay-selection-box")).toHaveCount(0);
    await editor.keyboard.down("ControlOrMeta"); await editor.mouse.click(...await placeOf(editor, id)); await editor.keyboard.up("ControlOrMeta");
    await see(editor, there);
    await editor.locator(".selection-action-popover").getByRole("button", { name: "その他", exact: true }).click();
    await see(editor, there);
    for (const more of ["順序", "回転"]) { await editor.getByRole("menuitem", { name: more, exact: true }).hover(); await see(editor, there); }
    for (let i = 0; i < 3; i++) await editor.keyboard.press("Escape");

    // Two taps in a row on what is chosen open it.
    await note.waitForTimeout(550);
    await note.touchscreen.tap(...await placeOf(note, id));
    const bar = note.locator(".notebook-actions");
    await expect(bar).toBeVisible();
    await see(note, here);
    await bar.getByRole("button", { name: "その他", exact: true }).tap();
    await expect(note.getByRole("menuitem", { name: "素材に追加" })).toBeVisible();
    await see(note, here);
    await note.keyboard.press("Escape");
    await expect(note.getByRole("menuitem")).toHaveCount(0);
  }
  compare(there, here, ["枠線", "内部塗りつぶし", "トリミング", "差し替え", "透明度", "文字背景色", "コメントを追加", "その他", "位置とサイズ", "図形の種類を変更", "順序", "回転", "ロック", "素材に追加", "SVGで保存", "複製", "削除"], {
    "画像としてコピー": "コピー", "PNGで保存": "画像にする", "太字": "選択範囲を太字に", "斜体": "選択範囲を斜体に", "下線": "選択範囲に下線",
  });
});
