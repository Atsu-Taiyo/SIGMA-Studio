import { expect, test, type Page, type TestInfo } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { LocalSigmaDocStore } from "../../../desktop/electron/local-sigma-doc-store";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { allInkStrokes } from "../../../desktop/src/lib/notebook-ink";
import { parseSigmaDocument } from "../../../desktop/src/lib/sigma-doc-schema";
import { deck, DECK } from "../deck";
import { looks } from "./material";
import { bodyOf, button, line, pencil, ready, sheetsOf, text } from "./notebook";
import { TabletApp, type Account } from "./tablet-app";

/** What comes in from PowerPoint, TeX and the clipboard, and what goes out as text. */
const alice: Account = { actorId: "00000000-0000-4000-8000-0000000000a1", email: "alice@example.test", displayName: "alice" };
const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TEX = String.raw`\documentclass{article}
\begin{document}
\section{極限}
次の極限を求めよ。$\lim_{x\to 0}\frac{\sin x}{x}$
\end{document}`;

const picture = (id: string, name: string) => ({ id, type: "image", props: { w: 120, h: 90, name, src: PHOTO, mimeType: "image/png", isAnimated: false, fileSize: 70 } });
/** A note with a photo on its paper, and the data of another one which was taken away. */
const note = (title: string, version: SigmaDocument["version"] = "2.1") => {
  const blank = createBlankDocument(title);
  return parseSigmaDocument({ ...blank, version, docId: "doc_photo", content: [...(version === "2.0" ? [] : [{ type: "pageSection", id: "s0" }]), text("p_a", "放物線の頂点を求めよ。")],
    pageLayout: { ...blank.pageLayout, overlay: { overlaySnapshot: { version: 1, assets: { kept: picture("kept", "残した写真"), gone: picture("gone", "消した写真") },
      shapes: [{ id: "photo", type: "image", x: 120, y: 300, rotation: 0, props: { assetId: "kept", w: 120, h: 90 } }] } } } });
};
async function app(page: Page, notes: SigmaDocument[] = []) {
  const tablet = new TabletApp(page, new ShareService([alice.actorId]), alice);
  notes.forEach(note => tablet.put(note));
  await tablet.start();
  return tablet;
}
const open = async (page: Page, name: string) => { await page.getByRole("button", { name: new RegExp(`^${name}(?!の操作)`) }).click(); await ready(page); };
const more = async (page: Page, name: string) => { await button(page, "その他").click(); await button(page, name).click(); };
/** Opens the dialog for a pasted text. It takes the focus a frame later: what is put in before that is lost. */
async function pasting(page: Page) {
  await button(page, "新しく作る").click();
  await page.getByRole("menuitem", { name: "テキストから取り込む" }).click();
  const dialog = page.getByRole("dialog", { name: "テキストから取り込む" });
  await expect(dialog.getByRole("button", { name: "閉じる" })).toBeFocused();
  return dialog;
}
/** Kept in the library of the desktop app, opened there, and shown: nothing looks different. */
async function onPc(page: Page, info: TestInfo, tablet: TabletApp, name: string) {
  const seen = await looks(page), dir = info.outputPath("library");
  const { file } = await new LocalSigmaDocStore(dir).createFileFromDocument({ document: tablet.note(name)! });
  const back = (await new LocalSigmaDocStore(dir).loadDocument(file.fileId))!;
  expect(back.content).toEqual(tablet.note(name)!.content);
  tablet.notes.set("PCから", JSON.stringify(back));
  await tablet.open("PCから");
  await ready(page);
  expect(await looks(page)).toEqual(seen);
}
/** The figures of each page, in the pixels of its paper. */
const places = (page: Page) => page.locator(".tablet-editor:not([hidden]) .editor-canvas .page-canvas").evaluate(root => {
  const scale = root.getBoundingClientRect().width / (root as HTMLElement).offsetWidth;
  return Array.from(root.querySelectorAll(".page-backdrop .a4-page-sheet"), sheet => {
    const paper = sheet.getBoundingClientRect();
    return Array.from(root.querySelectorAll("[data-overlay-shape-id]"), el => el.getBoundingClientRect()).filter(at => at.top < paper.bottom && at.bottom > paper.top)
      .map(at => [at.left - paper.left, at.top - paper.top, at.width, at.height].map(px => Math.round(px / scale)));
  });
});

test("PowerPoint は1枚のスライドが1ページになり、図は PC と同じ所にあって、その上に書ける", async ({ page }, info) => {
  const tablet = await app(page);
  await tablet.take("授業.pptx", await deck(["はじめに", "例題", "まとめ"]));
  await ready(page);
  expect([...tablet.notes.keys()]).toEqual(["授業"]);
  expect(tablet.report).toBe("");
  const canvas = page.locator(".tablet-editor:not([hidden]) .editor-canvas .page-canvas");
  await expect(canvas).toHaveAttribute("data-page-count", "3");
  const { box, picture } = DECK, slide = [[box.x, box.y, box.w, box.h], [picture.x, picture.y, picture.w, picture.h]];
  await expect.poll(() => places(page)).toEqual([slide, slide, slide]);
  for (const words of ["はじめに", "例題", "まとめ"]) await expect(canvas.getByText(words)).toHaveCount(1);

  // The pencil writes on the slide itself, in the same file, and the stroke belongs to its page.
  const paper = (await canvas.locator(".a4-page-sheet").first().boundingBox())!;
  await button(page, "書く").click();
  await pencil(page, line(paper.x + 60, paper.y + paper.height * .8, paper.x + 220, paper.y + paper.height * .8));
  await tablet.emit("sigma-flush", true);
  await expect.poll(() => allInkStrokes(tablet.note("授業")!).length).toBe(1);
  const written = tablet.note("授業")!, [first] = sheetsOf(written);
  expect(written.version).toBe("2.1");
  expect(allInkStrokes(written)[0].pin).toMatchObject({ type: "sheet", sectionId: first.id });
  expect(await page.evaluate(() => (window as unknown as { sent: { action: string; separate?: boolean }[] }).sent.filter(m => m.action === "save" && m.separate))).toEqual([]);
  await onPc(page, info, tablet, "授業");

  // A slide is a page as any other: it is taken away with its figures.
  await button(page, "ページ一覧").click();
  await button(page, "選ぶ").click();
  await button(page, "1 ページ").click();
  await button(page, "削除").click();
  await expect(canvas).toHaveAttribute("data-page-count", "2");
  await expect(canvas.getByText("はじめに")).toHaveCount(0);
  await expect.poll(() => places(page)).toEqual([slide, slide]);
});

test("TeX の本文と数式がノートになり、PC で開いても同じに見える", async ({ page }, info) => {
  const tablet = await app(page);
  await tablet.take("問題.tex", TEX);
  await ready(page);
  expect(tablet.report).toBe("");
  const made = tablet.note("問題")!;
  expect(bodyOf(made).map(block => block.type)).toEqual(["section", "paragraph"]);
  await expect(page.locator(".editor-canvas .page-canvas").getByText("次の極限を求めよ。")).toBeVisible();
  await onPc(page, info, tablet, "問題");
});

test("読めないファイルは、ノートを作らずに理由を言う", async ({ page }) => {
  const tablet = await app(page);
  await tablet.take("壊れた.pptx", "PK broken");
  await expect.poll(() => tablet.report).toBe("PowerPointのファイルを開けませんでした。壊れているか、パスワードが付いている可能性があります。");
  await tablet.take("空.tex", "% 何もない");
  await expect.poll(() => tablet.report).toBe("TeXファイル内に取り込める本文が見つかりませんでした。");
  expect(tablet.notes.size).toBe(0);
  await expect(page.locator(".note-loading")).toHaveCount(0);
});

test("貼り付けたテキストが、今のフォルダのノートになる。読めないときは、欄をそのままにして理由を言う", async ({ page }) => {
  const tablet = await app(page, [note("二次関数", "2.0")]);
  const dialog = await pasting(page), field = dialog.getByRole("textbox"), take = dialog.getByRole("button", { name: "取り込む" });
  // The keyboard comes with a tap on the field, and there is one way out.
  await expect(field).not.toBeFocused();
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toHaveCount(0);
  await take.click();
  await expect(dialog.getByRole("alert")).toHaveText("取り込むテキストを貼り付けてください");
  await field.fill('{"version":');
  await take.click();
  await expect(dialog.getByRole("alert")).toContainText("JSONの構文が壊れています。");
  await field.fill("% 何もない");
  await take.click();
  await expect(dialog.getByRole("alert")).toHaveText("TeXファイル内に取り込める本文が見つかりませんでした。");
  await expect(field).toHaveValue("% 何もない");
  await field.fill(TEX);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await take.click();
  await expect.poll(() => tablet.note("貼り付けた教材")).toBeTruthy();
  await ready(page);
  await expect(dialog).toHaveCount(0);
  expect(bodyOf(tablet.note("貼り付けた教材")).map(block => block.type)).toEqual(["section", "paragraph"]);
});

test("テキストでコピーした教材を貼ると、写真ごと同じ教材になる。消した写真は入らない", async ({ page }) => {
  const tablet = await app(page, [note("二次関数", "2.0")]);
  await open(page, "二次関数");
  await more(page, "テキストでコピー");
  await expect(page.getByText("教材をテキストでコピーしました")).toBeVisible();
  expect(tablet.clipboard).toHaveLength(1);
  const copy = JSON.parse(tablet.clipboard[0]) as SigmaDocument;
  expect(copy.version).toBe("2.0");
  expect(Object.values(copy.pageLayout!.overlay!.overlaySnapshot!.assets)).toMatchObject([{ id: "kept", props: { src: PHOTO } }]);

  await button(page, "ホーム").click();
  const dialog = await pasting(page);
  await dialog.getByRole("textbox").fill(tablet.clipboard[0]);
  await dialog.getByRole("button", { name: "取り込む" }).click();
  await expect.poll(() => tablet.note("二次関数 2")).toBeTruthy();
  await ready(page);
  const again = tablet.note("二次関数 2")!;
  expect(again.docId).not.toBe(copy.docId);
  expect({ version: again.version, content: again.content, overlay: again.pageLayout!.overlay!.overlaySnapshot }).toEqual({ version: "2.0", content: copy.content, overlay: copy.pageLayout!.overlay!.overlaySnapshot });
  const photo = page.locator(".tablet-editor:not([hidden]) .page-canvas [data-overlay-shape-id] img");
  await expect(photo).toHaveCount(1);
  expect(await photo.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(1);
});

test("共有の教材のコピーにも、写真が入る。TeX にも出力できる", async ({ page }) => {
  test.setTimeout(90_000);
  const tablet = await app(page, [note("二次関数")]);
  await open(page, "二次関数");
  await more(page, "共有する");
  const dialog = page.getByRole("dialog", { name: "「二次関数」を共有" });
  await dialog.getByRole("button", { name: "共有を開始" }).click();
  await expect(dialog.getByRole("listitem")).toContainText("自分");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator("[data-shared-screen]:not([hidden])")).toHaveCount(1);
  await ready(page);
  const photos = (json: string) => Object.values((JSON.parse(json) as SigmaDocument).pageLayout!.overlay!.overlaySnapshot!.assets).map(({ props }) => props.src);
  await more(page, "テキストでコピー");
  await expect.poll(() => tablet.clipboard.length).toBe(1);
  expect(photos(tablet.clipboard[0])).toEqual([PHOTO]);
  for (const [name, action] of [["コピーを送る", "share"], ["ファイルに保存", "export"]]) {
    await more(page, name);
    const sent = () => page.evaluate(action => (window as unknown as { sent: { action: string; json: string }[] }).sent.filter(m => m.action === action).map(m => m.json), action);
    await expect.poll(async () => (await sent()).length).toBe(1);
    expect(photos((await sent())[0])).toEqual([PHOTO]);
  }
  await more(page, "TeX");
  await page.getByRole("dialog", { name: "出力する", exact: true }).getByRole("button", { name: "出力する", exact: true }).click();
  await expect.poll(() => tablet.tex.at(-1)?.name, { timeout: 40_000 }).toBe("二次関数.zip");
  expect(tablet.tex[0].sheets[0].words).toContain("放物線の頂点を求めよ。");
});
