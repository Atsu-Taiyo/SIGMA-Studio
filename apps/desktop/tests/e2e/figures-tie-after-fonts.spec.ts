import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import type { SigmaDocument } from "@/features/document";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { anchors, FONT_FILES, insertWordsBeforeFigures, lessonWithTiedFigures, selectText, splitParagraphOfFigures, texts, ties } from "./tied-figures";

/**
 * 図形は「段落の何行目」に結び付いている。本文を編集すると、同じ文字が載っている行の番号へ付け直す。字体が載る前の
 * 折り返しで付け直すと、載った後は別の行になり、図形がずれたまま保存されていた。
 */

/** 教材を開く。`held` の字体は、返した関数を呼ぶまで載らない。 */
async function open(page: Page, lessonDocument: SigmaDocument, held?: RegExp): Promise<() => void> {
  const released = Promise.withResolvers<void>();
  if (held) await page.route(held, async (route) => {
    await released.promise;
    await route.continue().catch(() => undefined);
  });
  await installDesktopRuntimeMock(page, lessonDocument, { waitForFonts: !held });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.locator('[data-overlay-shape-id="p2line4"]').first()).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(500);
  return released.resolve;
}

const savedDocument = (page: Page): Promise<SigmaDocument> => page.evaluate(() => JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document")!));

/** 字体が載り、紙面と保存が静かになるまで待つ。 */
async function settled(page: Page) {
  await page.waitForFunction(() => document.fonts.status === "loaded");
  let last = "";
  await expect.poll(async () => {
    const now = JSON.stringify(await savedDocument(page));
    const same = now === last;
    last = now;
    return same;
  }, { intervals: [900] }).toBe(true);
  return savedDocument(page);
}

test.describe.configure({ mode: "parallel" });

type Edit = (page: Page) => Promise<void>;
const EDITS: Record<string, Edit> = {
  "段落の途中で改行": splitParagraphOfFigures,
  "段落の先頭に40字を足す": insertWordsBeforeFigures,
  "段落の先頭の60字を消す": async (page) => {
    await selectText(page, { paragraph: "p2", offset: 4 }, { paragraph: "p2", offset: 64 });
    await page.keyboard.press("Backspace");
  },
  "前の段落とつなぐ": async (page) => {
    await selectText(page, { paragraph: "p2", offset: 0 });
    await page.keyboard.press("Backspace");
  },
  "2つの段落にまたがって消す": async (page) => {
    await selectText(page, { paragraph: "p1", offset: 100 }, { paragraph: "p2", offset: 60 });
    await page.keyboard.press("Backspace");
  },
};

/** ふつうの画面 (字体が載った後) で編集したときに保存される教材。 */
async function editedAsUsual(context: BrowserContext, before: SigmaDocument, ...edits: Edit[]) {
  const page = await context.newPage();
  await open(page, before);
  let saved = await settled(page);
  for (const edit of edits) {
    const unedited = texts(saved);
    await edit(page);
    await expect.poll(async () => texts(await savedDocument(page))).not.toEqual(unedited);
    saved = await settled(page);
  }
  await page.close();
  return saved;
}

/** 編集した本文が保存されるまで待つ。結び付きが後から書き換わるなら、それも済むまで。 */
async function savedWhileWaiting(page: Page, edited: SigmaDocument) {
  await expect.poll(async () => texts(await savedDocument(page))).toEqual(texts(edited));
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => document.fonts.status)).toBe("loading");
  return savedDocument(page);
}

for (const [name, edit] of Object.entries(EDITS)) test(`字体が載る前の編集でも、図形は載った後の編集と同じ行に付く: ${name}`, async ({ page, context }) => {
  const before = lessonWithTiedFigures(), usual = await editedAsUsual(context, before, edit);
  expect(ties(usual)).not.toEqual(ties(before));
  const release = await open(page, before, FONT_FILES);
  await edit(page);
  // 字体を待つ間に保存される結び付きは、元のまま。段落ごと無くなったときだけ、残った段落へすぐに移す。
  const waiting = await savedWhileWaiting(page, usual), left = waiting.content.map(({ id }) => id);
  const original = new Map(anchors(before).map(({ id, anchor }) => [id, anchor]));
  for (const { id, anchor } of anchors(waiting)) {
    const was = original.get(id);
    if (was?.type === "block" && left.includes(was.blockId)) expect(anchor, id).toEqual(was);
    else expect(anchor?.type === "block" && left.includes(anchor.blockId), id).toBe(true);
  }
  release();
  expect(ties(await settled(page))).toEqual(ties(usual));
});

test("字体を待つ間に取り消しても、待っていた編集を後から取り消しても、図形は元の行に戻る", async ({ page, context }) => {
  const split = splitParagraphOfFigures, join: Edit = async (page) => {
    await selectText(page, { paragraph: "p1", offset: 0 });
    await page.keyboard.press("Backspace");
  };
  const undo: Edit = (page) => page.keyboard.press("ControlOrMeta+z"), redo: Edit = (page) => page.keyboard.press("ControlOrMeta+Shift+z");
  const before = lessonWithTiedFigures(), once = await editedAsUsual(context, before, split), twice = await editedAsUsual(context, before, split, join);
  const release = await open(page, before, FONT_FILES);
  await split(page);
  await savedWhileWaiting(page, once);
  await undo(page);
  expect(anchors(await savedWhileWaiting(page, before))).toEqual(anchors(before));

  await split(page);
  await savedWhileWaiting(page, once);
  await join(page);
  await savedWhileWaiting(page, twice);
  release();
  expect(ties(await settled(page))).toEqual(ties(twice));
  await undo(page);
  await expect.poll(async () => texts(await savedDocument(page))).toEqual(texts(once));
  expect(ties(await settled(page))).toEqual(ties(once));
  await redo(page);
  await expect.poll(async () => texts(await savedDocument(page))).toEqual(texts(twice));
  expect(ties(await settled(page))).toEqual(ties(twice));
  await undo(page);
  await undo(page);
  await expect.poll(async () => texts(await savedDocument(page))).toEqual(texts(before));
  expect(anchors(await settled(page))).toEqual(anchors(before));
});

test("はじめての数式を入れても、数式の字体が載った後の行に付く", async ({ page, context }) => {
  const FORMULA_FONTS = /KaTeX.*\.(woff2?|ttf)(\?|$)/;
  const insertFormula: Edit = async (page) => {
    await selectText(page, { paragraph: "p2", offset: 90 });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-studio:insert-inline-math", {
      detail: { tex: "\\int_0^{\\infty} e^{-x^2}\\,dx=\\frac{\\sqrt{\\pi}}{2}", target: "document", edit: false },
    })));
  };
  const before = lessonWithTiedFigures({ formulas: false });
  const ready = await context.newPage();
  await open(ready, before);
  await ready.evaluate(async () => {
    await Promise.all([...document.fonts].filter(({ family }) => family.includes("KaTeX")).map((face) => face.load()));
  });
  await insertFormula(ready);
  await expect.poll(async () => texts(await savedDocument(ready))).not.toEqual(texts(before));
  const usual = await settled(ready);
  await ready.close();
  expect(ties(usual)).not.toEqual(ties(before));

  // 数式を入れた時に読みに行く字体は、ふつうはすぐに届く。
  const soon = await editedAsUsual(context, before, insertFormula);
  expect(ties(soon)).toEqual(ties(usual));

  const release = await open(page, before, FORMULA_FONTS);
  await insertFormula(page);
  expect(anchors(await savedWhileWaiting(page, usual))).toEqual(anchors(before));
  release();
  expect(ties(await settled(page))).toEqual(ties(usual));
});

test("1字ずつ打つ間に字体が次々に載っても、図形は同じ文を一度に入れたときと同じ行に付く", async ({ context }) => {
  // まだ使っていない漢字を打つと、その字体を読みに行く。図形の文字など、本文の外の字でも同じ。
  const SENTENCE = "麒麟と鳳凰と獅子が並ぶ絵を", OUTSIDE = ["鱧", "珊"], MORE = "描いてから示す";
  const write = async (page: Page, words: string) => {
    for (const letter of words) {
      await page.keyboard.type(letter);
      await page.waitForFunction(() => document.fonts.status === "loaded");
    }
  };
  const before = lessonWithTiedFigures();
  const usual = await editedAsUsual(context, before, async (page) => {
    await selectText(page, { paragraph: "p2", offset: 4 });
    await page.keyboard.insertText(SENTENCE + MORE);
  });
  expect(ties(usual)).not.toEqual(ties(before));
  const typed = await editedAsUsual(context, before, async (page) => {
    await page.route(FONT_FILES, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      await route.continue().catch(() => undefined);
    });
    await selectText(page, { paragraph: "p2", offset: 4 });
    await write(page, SENTENCE);
    // 1 つ目が載って紙面を測り直す時、2 つ目はまだ載っていない。
    await page.evaluate(([first, second]) => new Promise((resolve) => {
      const load = (text: string) => document.fonts.load('16px "M PLUS 1p"', text);
      document.fonts.addEventListener("loadingdone", () => resolve(load(second)), { once: true });
      void load(first);
    }), OUTSIDE);
    await write(page, MORE);
  });
  expect(texts(typed)).toEqual(texts(usual));
  expect(ties(typed)).toEqual(ties(usual));
});
