import { _electron as electron, expect, test as base, type Page } from "@playwright/test";
import { rm } from "node:fs/promises";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { notebookSections } from "@/lib/notebook";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { launchEnv, seedProfile } from "./ai-proposal-fixtures";
import { onPage, pullBehindNext, turnToPage } from "./notebook-page-list";
import { openMaterial } from "./open-material";

/**
 * 手書きツールのページの一覧 (メニューの削除・複製と、引いて動かす) で、ページに置いた箱・図形・手書きの線が、そのページと
 * 一緒に動く。見えている場所とファイルの両方で確かめる (MISS.md R33 の「消したほうが勝つ」も)。
 *
 * 以前は、前のページを消すと足したページの箱と図形も消え、ページを動かすと図形が元の場所に残り、図形を1つでも
 * 描いた後は手書きの線も前の場所に描かれたままだった。書いている箱がページごと消えると、箱と線が画面に残った。
 *
 * ほかに、見ている所に写真が入ることと、選んだ箱が、書く道具を持つと離れることも確かめる。以前、写真はいつも1ページ目に
 * 入った。箱は選ばれたままで、小窓の上から書き始められず、⌫ で箱が消えた。
 */
const paragraph = (id: string, text: string) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text }] });
const section = (id: string) => ({ type: "pageSection" as const, id });

/** 紙に見えている物。`page` と `x`・`y` は、そのページの左上からの場所 (px)。 */
type Thing = { kind: string; page: number; x: number; y: number };
type Material = {
  page: Page;
  open(document: SigmaDocument): Promise<void>;
  saved(): Promise<SigmaDocument>;
  shown(): Promise<Thing[]>;
};

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();
const count = (page: Page) => page.locator(".notebook-count");
const shapesOf = (document: SigmaDocument) => document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
const inOrder = (things: Thing[]) => things.toSorted((a, b) => a.page - b.page || a.kind.localeCompare(b.kind) || a.y - b.y || a.x - b.x);

const test = base.extend<{ material: Material }>({
  material: async ({}, run) => {
    const root = path.resolve(__dirname, "../..");
    const profile = await seedProfile("sigma-notebook-page-figures-");
    const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
    try {
      const page = await app.firstWindow();
      await page.waitForFunction(() => Boolean(window.desktopAPI));
      await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
      let fileId = "";
      const saved = async () => (await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId))!;
      await run({
        page,
        saved,
        async open(document) {
          fileId = await page.evaluate(async (input) => {
            localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
            localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
            localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
            return (await window.desktopAPI!.storage.createFileFromDocument({ document: input })).file.fileId;
          }, document);
          await openMaterial(page, fileId);
          await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
        },
        async shown() {
          const document = await saved();
          const kinds = Object.fromEntries([
            ...shapesOf(document).map((shape) => [shape.id, shape.type]), ...allInkStrokes(document).map((stroke) => [stroke.id, "stroke"]),
          ]) as Record<string, string>;
          return inOrder(await page.locator(".page-canvas").first().evaluate((element, kindOf) => {
            const canvas = element as HTMLElement;
            const box = canvas.getBoundingClientRect();
            const scale = box.width / parseFloat(getComputedStyle(canvas).width);
            const stride = Number(canvas.dataset.pageStride);
            const things = new Map<string, Thing>();
            for (const item of canvas.querySelectorAll<HTMLElement>("[data-overlay-shape-id]:not(.overlay-shape-hit-target)")) {
              const id = item.dataset.overlayShapeId!;
              const rect = item.getBoundingClientRect();
              if (things.has(id) || (!rect.width && !rect.height)) continue;
              const y = (rect.top - box.top) / scale;
              const page = Math.floor(y / stride);
              things.set(id, { kind: kindOf[id] ?? "not in the file", page: page + 1, x: (rect.left - box.left) / scale, y: y - page * stride });
            }
            return [...things.values()];
          }, kinds));
        },
      });
    } finally {
      await app.close().catch(() => {});
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    }
  },
});
test.describe.configure({ timeout: 180_000 });

/** ページの操作の後に、紙に見えているはずの物。 */
function after(things: Thing[], number: number, action: "削除" | "後ろへ" | "複製"): Thing[] {
  return inOrder(things.flatMap((thing) => {
    const on = (page: number) => ({ ...thing, page });
    if (action === "削除") return thing.page === number ? [] : [on(thing.page > number ? thing.page - 1 : thing.page)];
    if (action === "複製") return thing.page === number ? [thing, on(number + 1)] : [on(thing.page > number ? thing.page + 1 : thing.page)];
    return [on(thing.page === number ? number + 1 : thing.page === number + 1 ? number : thing.page)];
  }));
}

/** 場所は 1px までのずれを同じと見なす。 */
async function expectShown(material: Material, wanted: Thing[], message: string) {
  await expect.poll(async () => (await material.shown()).map((thing, i) => {
    const want = wanted[i];
    return want && want.kind === thing.kind && want.page === thing.page && Math.abs(want.x - thing.x) <= 1 && Math.abs(want.y - thing.y) <= 1 ? want : thing;
  }), { message }).toEqual(wanted);
}

/** ファイルにある本文・図形・手書き。 */
async function contents({ saved }: Material) {
  const document = await saved();
  return JSON.stringify({ content: document.content, shapes: shapesOf(document), ink: document.ink });
}
/** 書き終わるまで待ってから読む。図形の層は 250ms 後に書くので、しばらく変わらなくなるまで。 */
async function settled(material: Material) {
  for (let last = await contents(material); ;) {
    await material.page.waitForTimeout(800);
    const now = await contents(material);
    if (now === last) return now;
    last = now;
  }
}
/** ファイルが同じ中身になり、その後に余計な変更を書かない。 */
async function expectSaved(material: Material, wanted: string, message: string) {
  await expect.poll(async () => await contents(material) === wanted, { message }).toBe(true);
  expect(await settled(material) === wanted, `${message} (待った後)`).toBe(true);
}

async function openTools(page: Page) {
  if (!(await count(page).isVisible())) await button(page, "手書きツール").click();
  await expect(count(page)).toBeVisible();
}
async function closeTools(page: Page) {
  if (await count(page).isVisible()) await button(page, "通常の編集画面に戻る").click();
  await expect(count(page)).toBeHidden();
}
async function act(page: Page, number: number, action: "削除" | "後ろへ" | "複製") {
  await openTools(page);
  await turnToPage(page, number);
  await (action === "後ろへ" ? pullBehindNext(page, number) : onPage(page, action, { number }));
}

/** 紙の上の場所を、窓の中へ動かしてから、画面の場所にする。2列のときは、そのページが見えている所。 */
async function spot(page: Page, number: number, x: number, y: number) {
  return page.locator(".page-canvas").first().evaluate((element, [number, x, y]) => {
    const canvas = element as HTMLElement;
    const place = () => {
      const box = canvas.getBoundingClientRect();
      const scale = box.width / parseFloat(getComputedStyle(canvas).width);
      const sheet = canvas.querySelectorAll(".a4-page-sheet")[number! - 1]!.getBoundingClientRect();
      return { x: sheet.left + x! * scale, y: sheet.top + y! * scale };
    };
    const scroller = document.querySelector(".editor-canvas")!;
    const view = scroller.getBoundingClientRect();
    scroller.scrollBy({ top: place().y - (view.top + view.height / 2), behavior: "instant" });
    return place();
  }, [number, x, y]);
}
async function drag(page: Page, number: number, [x, y, w, h]: [number, number, number, number]) {
  const from = await spot(page, number, x, y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + w / 2, from.y + h, { steps: 5 });
  await page.mouse.move(from.x + w, from.y + h, { steps: 5 });
  await page.mouse.up();
}
async function writeStroke(page: Page, number: number, x: number, y: number) {
  await openTools(page);
  const pen = button(page, "書く");
  if (await pen.getAttribute("aria-pressed") !== "true") await pen.click();
  await drag(page, number, [x, y, 90, 12]);
}
/** 描いた箱に書き、書いているままにする。 */
async function writeBox(page: Page, number: number, x: number, y: number, text: string) {
  await closeTools(page);
  await button(page, "テキスト").click();
  await expect(page.locator(".overlay-canvas-editor.inserting").first()).toBeVisible();
  await drag(page, number, [x, y, 180, 54]);
  await expect(page.locator(".overlay-text-shape-content:focus")).toHaveCount(1);
  await page.keyboard.type(text);
}
async function drawRectangle(page: Page, number: number, x: number, y: number) {
  await closeTools(page);
  await button(page, "図形").click();
  await page.getByRole("menuitem", { name: "四角形", exact: true }).click();
  await expect(page.locator(".overlay-canvas-editor.inserting").first()).toBeVisible();
  await drag(page, number, [x, y, 110, 70]);
}

const notebook = (content: SigmaDocument["content"], shapes: OverlayShape[] = []): SigmaDocument => ({
  ...createBlankDocument("ページの操作"), version: "2.1", content,
  pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } },
});

test("a page takes its boxes, figures and ink with it, and undo and redo give back the same material", async ({ material }) => {
  const { page } = material;
  await material.open(notebook([section("first"), paragraph("p_first", "1ページ目の本文")]));
  await openTools(page);
  await button(page, "ページを追加").click();
  await expect(count(page)).toHaveText("2 / 2");
  await writeStroke(page, 1, 300, 300);
  await writeStroke(page, 2, 300, 200);
  await drawRectangle(page, 2, 200, 480);
  await writeBox(page, 2, 200, 320, "箱");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await openTools(page);
  await expect.poll(async () => (await material.shown()).map(({ kind, page }) => `${page} ${kind}`)).toEqual(["1 stroke", "2 geo", "2 stroke", "2 text"]);
  const start = await settled(material);
  const things = await material.shown();

  for (const [number, action] of [[1, "後ろへ"], [1, "削除"], [2, "複製"]] as const) {
    const step = `${number}ページ目を${action}`;
    await act(page, number, action);
    await expectShown(material, after(things, number, action), step);
    await expect.poll(async () => await contents(material) === start, { message: `${step}: ファイルに入る` }).toBe(false);
    const changed = await settled(material);
    await button(page, "取り消す").click();
    await expectShown(material, things, `${step}: 取り消し`);
    await expectSaved(material, start, `${step}: 取り消すと元の教材`);
    await button(page, "やり直す").click();
    await expectShown(material, after(things, number, action), `${step}: やり直し`);
    await expectSaved(material, changed, `${step}: やり直すと同じ教材`);
    await button(page, "取り消す").click();
    await expectShown(material, things, `${step}: もう一度取り消し`);
    await expectSaved(material, start, `${step}: もう一度取り消すと元の教材`);
  }

  // 書いている箱も、ページが消えると一緒に消える。線も残らない。
  await closeTools(page);
  await page.locator(".page-canvas .overlay-shape-text").first().dblclick();
  await expect(page.locator(".overlay-text-shape-content:focus")).toHaveCount(1);
  await page.keyboard.type("の続き");
  await act(page, 2, "削除");
  await expect(page.locator(".overlay-shape-text, .overlay-text-shape-content")).toHaveCount(0);
  await expectShown(material, things.filter((thing) => thing.page === 1), "書いている箱のページを削除");
  await button(page, "取り消す").click();
  await expect(page.locator(".page-canvas .overlay-shape-text")).toHaveText(/の続き/);
  await expect.poll(async () => (await material.shown()).map(({ kind, page }) => `${page} ${kind}`)).toEqual(["1 stroke", "2 geo", "2 stroke", "2 text"]);
});

test("a box without a connection, on a page without text, stays on its page", async ({ material }) => {
  const { page } = material;
  const box = (id: string, y: number): OverlayShape => ({
    id, type: "text", x: 200, y, props: { w: 110, h: 24, color: "black", size: "m", blocks: [paragraph(`in_${id}`, id)] },
  } as OverlayShape);
  const stride = 1123 + 36;
  const stroke = (sectionId: string, dy: number) => createInkStroke([{ x: 0, y: 0, pressure: 0.5, time: 0 }, { x: 40, y: 8, pressure: 0.5, time: 12 }],
    "pen", "#222222", 2, { type: "sheet", sectionId, leaf: 0, dx: 300, dy });
  await material.open(addInkStrokes(notebook(
    [section("first"), paragraph("p_first", "1ページ目の本文"), section("empty"), section("third"), paragraph("p_third", "3ページ目の本文")],
    [box("一", 500), box("二", stride + 300), box("三", 2 * stride + 500)],
  ), [stroke("first", 200), stroke("empty", 240), stroke("third", 280)], { layer: {} }));
  await openTools(page);
  await expect.poll(async () => (await material.shown()).map(({ kind, page }) => `${page} ${kind}`)).toEqual([1, 2, 3].flatMap((number) => [`${number} stroke`, `${number} text`]));
  await settled(material);
  const things = await material.shown();
  for (const [number, action] of [[1, "後ろへ"], [1, "削除"], [2, "複製"]] as const) {
    await act(page, number, action);
    await expectShown(material, after(things, number, action), `${number}ページ目を${action}`);
    await settled(material);
    await expectShown(material, after(things, number, action), `${number}ページ目を${action}した後`);
    await button(page, "取り消す").click();
    await expectShown(material, things, `${number}ページ目を${action}: 取り消し`);
  }
});

test("with two pages side by side, ink goes on the page it was written on", async ({ material }) => {
  const { page } = material;
  await material.open(notebook(["first", "second", "third"].flatMap((id, i) => [section(id), paragraph(`p_${id}`, `${i + 1}ページ目の本文`)])));
  await page.getByRole("button", { name: /^ページの並び/ }).first().click();
  const canvas = page.locator(".page-canvas").first();
  await expect(canvas).toHaveAttribute("data-page-arrangement", "spread");
  // 3 ページ目を見ている所で道具を開くと、縦に1列になり、同じページが見えたままになる。
  await spot(page, 3, 300, 400);
  // 見ているページの番号は、画面が動いた次のコマで変わる。
  await page.evaluate(async () => { for (let frame = 0; frame < 4; frame += 1) await new Promise(requestAnimationFrame); });
  await openTools(page);
  await expect(canvas).not.toHaveAttribute("data-page-arrangement", "spread");
  await expect(count(page)).toHaveText("3 / 3");
  await writeStroke(page, 3, 300, 400);
  await writeStroke(page, 2, 300, 420);
  const pins = async () => {
    const document = await material.saved();
    const names = notebookSections(document).map(({ id }) => id);
    return allInkStrokes(document).map(({ pin }) => pin?.type === "sheet" ? names.indexOf(pin.sectionId) + 1 : pin?.type);
  };
  await expect.poll(async () => (await pins()).toSorted()).toEqual([2, 3]);
  // 2列に戻すと、書いたページに見える。
  await closeTools(page);
  await expect(canvas).toHaveAttribute("data-page-arrangement", "spread");
  await expect.poll(() => canvas.evaluate((element) => {
    const sheets = [...element.querySelectorAll(".a4-page-sheet")].map((sheet) => sheet.getBoundingClientRect());
    return [...element.querySelectorAll("[data-ink-brush]:not(.overlay-shape-hit-target)")].map((line) => {
      const { left, top } = line.getBoundingClientRect();
      return sheets.findIndex((sheet) => left > sheet.left && left < sheet.right && top > sheet.top && top < sheet.bottom) + 1;
    }).sort();
  })).toEqual([2, 3]);
});

test("the photo button puts a photo on the page one looks at, in the middle of what is seen of it", async ({ material }) => {
  const { page } = material;
  await material.open(notebook(["first", "second", "third", "fourth"].flatMap((id, i) => [section(id), paragraph(`p_${id}`, `${i + 1}ページ目の本文`)])));
  const canvas = page.locator(".page-canvas").first();
  const photos = page.locator(".page-canvas .overlay-shape-image");
  const addPhoto = async (number: number, y: number) => {
    await spot(page, number, 300, y);
    await page.locator(".editor-canvas").first().evaluate((element, right) => { element.scrollLeft = right ? element.scrollWidth : 0; }, number % 2 === 0);
    const before = await photos.count();
    await page.getByTestId("overlay-image-input").setInputFiles({ name: "photo.svg", mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#2563eb"/></svg>') });
    await expect(photos).toHaveCount(before + 1);
    // そのページの見えている所の真ん中と、写真の真ん中のずれ。
    const off = await photos.last().evaluate((photo, index) => {
      const view = document.querySelector(".editor-canvas")!.getBoundingClientRect();
      const sheet = document.querySelectorAll(".a4-page-sheet")[index]!.getBoundingClientRect();
      const { left, top, width, height } = photo.getBoundingClientRect();
      const middle = (from: number, to: number, start: number, end: number) => (Math.max(from, start) + Math.min(to, end)) / 2;
      return [left + width / 2 - middle(view.left, view.right, sheet.left, sheet.right), top + height / 2 - middle(view.top, view.bottom, sheet.top, sheet.bottom)];
    }, number - 1);
    expect(Math.max(...off.map(Math.abs)), `${number}ページ目の見えている所の真ん中 (${off})`).toBeLessThanOrEqual(1);
  };
  await addPhoto(3, 700);
  await page.getByRole("button", { name: /^ページの並び/ }).first().click();
  await expect(canvas).toHaveAttribute("data-page-arrangement", "spread");
  // 2列のページは窓に収まる大きさになり、2つとも見える。左のページに入る。
  await addPhoto(1, 500);
  for (let i = 0; i < 4; i += 1) await page.getByRole("button", { name: "拡大", exact: true }).last().click();
  await addPhoto(4, 700);
  const stride = Number(await canvas.getAttribute("data-page-stride"));
  await expect.poll(async () => shapesOf(await material.saved()).map((shape) => `${Math.floor(shape.y / stride) + 1} ${shape.type}`)).toEqual(["3 image", "1 image", "4 image"]);
});

test("a tool that writes lets go of what was selected, and writes where its window was", async ({ material }) => {
  const { page } = material;
  await material.open(notebook([section("first"), paragraph("p_first", "本文の文字")]));
  const selected = page.locator(".overlay-shape.selected, .overlay-selection-box");
  const card = page.locator(".selection-action-popover");
  // 道具は前に使った物になる。ここではペン。
  await openTools(page);
  await expect(button(page, "書く")).toHaveAttribute("aria-pressed", "true");
  const takePen = async () => {
    await expect(card).toBeVisible();
    const { x, y, width, height } = (await card.boundingBox())!;
    await openTools(page);
    await expect(selected).toHaveCount(0);
    await expect(card).toBeHidden();
    const strokes = allInkStrokes(await material.saved()).length;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 50, y + height / 2 + 10, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => allInkStrokes(await material.saved()).length, { message: "小窓のあった所から書いた線" }).toBe(strokes + 1);
  };

  await closeTools(page);
  await page.locator(".page-flow .ProseMirror p").first().dblclick();
  await takePen();

  await writeBox(page, 1, 200, 320, "箱");
  await page.keyboard.press("Escape");
  await expect(selected).not.toHaveCount(0);
  await takePen();
  // 選んだままだと、箱を消す・箱に書く操作になる。
  await page.keyboard.press("Backspace");
  await page.keyboard.type("字");
  await settled(material);
  expect(shapesOf(await material.saved()).filter((shape) => shape.type === "text").map((shape) => JSON.stringify(shape.props))).toEqual([expect.stringMatching(/"text":"箱"/)]);
});
