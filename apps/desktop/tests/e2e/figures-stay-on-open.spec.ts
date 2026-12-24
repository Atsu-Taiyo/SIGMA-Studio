import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import type { OverlayShape, SigmaDocument } from "@/features/document";
import { sampleDocument } from "../../src/lib/sample-document";
import { grabShapeFromBody } from "./body-overlay-entry";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

const FONT_FILES = /\.(woff2?|ttf|otf)(\?|$)/;
const FIGURES = ["fixed", "loose"];
const Y = 420;

interface Slow {
  /** 字体が遅れて載る・読めない・いつまでも来ない。 */
  fonts?: "late" | "unreadable" | "never";
  /** 遅れた字体が載るのは、これが済んでから。無ければ 900 ms 後。 */
  fontsAfter?: Promise<void>;
  /** 描画の予約 (`requestAnimationFrame`) が走るまでの遅れ。 */
  framesMs?: number;
}

/** 本文へ繋がっていない図形 (ページに固定・錨なし) のある教材。行の高さは字体で変わる。 */
function lesson({ breakAt, columnCount = 1 }: { breakAt?: number; columnCount?: number } = {}): SigmaDocument {
  const lessonDocument = structuredClone(sampleDocument);
  lessonDocument.docId = "doc_figures_stay_on_open";
  lessonDocument.content = Array.from({ length: columnCount > 1 ? 40 : 14 }, (_, index) => ({
    type: "paragraph", id: `p${index}`,
    ...(index === breakAt ? { pagination: { break: true } } : {}),
    children: [
      { type: "text", text: `本文の${index + 1}行目です。関数 ` },
      { type: "mathInline", id: `m${index}`, tex: "f(x)=\\frac{1}{x}" },
      { type: "text", text: " を考える。" },
    ],
  })) as SigmaDocument["content"];
  const box = (id: string, x: number, anchor?: OverlayShape["anchor"]) => ({
    id, type: "geo", x, y: Y, ...(anchor ? { anchor } : {}),
    props: { w: 80, h: 40, geo: "rectangle", fill: "none", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
  });
  lessonDocument.pageLayout = {
    ...lessonDocument.pageLayout!,
    flow: { type: "columns", columnCount, columnGapMm: 8 },
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [box(FIGURES[0], 420, { type: "page" }), box(FIGURES[1], 560)] } },
  } as SigmaDocument["pageLayout"];
  return lessonDocument;
}

async function open(page: Page, lessonDocument: SigmaDocument, { fonts, fontsAfter, framesMs }: Slow = {}) {
  if (fonts) await page.route(FONT_FILES, async (route) => {
    if (fonts === "never") return;
    if (fonts === "late") await (fontsAfter ?? new Promise((resolve) => setTimeout(resolve, 900)));
    await (fonts === "unreadable" ? route.abort() : route.continue());
  });
  // 忙しい画面は、字体が載ったことを後から知る。その間に図形を繋ぐと、載る前の行の位置で繋がる。
  if (fonts === "late") await page.addInitScript(() => {
    const { addEventListener } = FontFaceSet.prototype;
    const ready = Object.getOwnPropertyDescriptor(FontFaceSet.prototype, "ready")!.get!;
    const heard = new WeakMap<object, Promise<unknown>>();
    const later = (tell: () => void) => window.setTimeout(tell, 450);
    FontFaceSet.prototype.addEventListener = function (this: FontFaceSet, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      const tell = type === "loadingdone" && typeof listener === "function" ? (event: Event) => later(() => listener(event)) : listener;
      addEventListener.call(this, type, tell, options);
    } as typeof addEventListener;
    Object.defineProperty(FontFaceSet.prototype, "ready", { configurable: true, get(this: FontFaceSet) {
      const own = ready.call(this) as Promise<unknown>;
      if (!heard.has(own)) heard.set(own, own.then((set) => new Promise((resolve) => later(() => resolve(set)))));
      return heard.get(own);
    } });
  });
  if (framesMs) await page.addInitScript((late) => {
    const request = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
    const timers = new Map<number, number>();
    window.requestAnimationFrame = (run) => {
      const id = request(() => timers.set(id, window.setTimeout(() => { timers.delete(id); run(performance.now()); }, late)));
      return id;
    };
    window.cancelAnimationFrame = (id) => { cancel(id); window.clearTimeout(timers.get(id)); };
  }, framesMs);
  await installDesktopRuntimeMock(page, lessonDocument, { waitForFonts: !fonts });
  await page.goto("/", { waitUntil: "commit" });
  await expect(figure(page, FIGURES[0])).toBeVisible({ timeout: 40_000 });
}

const figure = (page: Page, id: string) => page.locator(`[data-overlay-shape-id="${id}"]`).first();
const drawnAt = (page: Page) => Promise.all(FIGURES.map((id) =>
  figure(page, id).evaluate((element) => Math.round(parseFloat((element as HTMLElement).style.top)))));
const savedDocument = (page: Page): Promise<SigmaDocument> => page.evaluate(() => JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document")!));
const savedFigures = async (page: Page) => (await savedDocument(page)).pageLayout!.overlay!.overlaySnapshot!.shapes
  .map(({ id, x, y, anchor }) => ({ id, x, y, anchor }));

/** 図形が本文へ繋がって保存され、紙面が静かになるまで待つ。 */
async function connected(page: Page, ids = FIGURES) {
  const figures = async () => (await savedFigures(page)).filter(({ id }) => ids.includes(id));
  await expect.poll(async () => (await figures()).every(({ anchor }) => anchor?.type === "block"), { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(700);
  return figures();
}

/** 図形を選んで 1 つ右へ動かし、保存されるまで待つ。 */
async function nudge(page: Page, id: string) {
  const x = (await savedFigures(page)).find((shape) => shape.id === id)!.x;
  if (!await page.locator('[data-overlay-editing="true"]').count()) await grabShapeFromBody(page, figure(page, id));
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await savedFigures(page)).find((shape) => shape.id === id)!.x).toBe(x + 1);
}

/** 遅い画面で開いても図形は元の場所に描かれ、ふつうの画面で開いたときと同じに保存される。開き直しても動かない。 */
async function expectSameAsUsual(page: Page, context: BrowserContext, lessonDocument: SigmaDocument, slow: Slow) {
  await open(page, lessonDocument, slow);
  const late = await connected(page);
  expect(await drawnAt(page)).toEqual([Y, Y]);
  const usual = await context.newPage();
  await open(usual, lessonDocument);
  expect(late).toEqual(await connected(usual));
  const again = await context.newPage();
  await open(again, await savedDocument(page));
  await again.waitForTimeout(700);
  expect(await drawnAt(again)).toEqual([Y, Y]);
}

test("字体が遅れて載っても、図形は元の場所のまま本文へ繋がる", async ({ page, context }) => {
  await expectSameAsUsual(page, context, lesson(), { fonts: "late" });
});

test("字体が載る前に図形を動かしても、ほかの図形は載る前の行へ繋がない", async ({ page, context }) => {
  const moved = Promise.withResolvers<void>();
  await open(page, lesson(), { fonts: "late", fontsAfter: moved.promise });
  await nudge(page, "fixed");
  moved.resolve();
  const late = await connected(page, ["loose"]);
  expect((await drawnAt(page))[1]).toBe(Y);
  const usual = await context.newPage();
  await open(usual, lesson());
  expect(late).toEqual(await connected(usual, ["loose"]));
});

test("字体が載る間に図形を動かしても、ほかの繋がった図形はずれない", async ({ page, context }) => {
  const usual = await context.newPage();
  await open(usual, lesson());
  const [fixed] = await connected(usual);
  const picked = Promise.withResolvers<void>();
  await open(page, await savedDocument(usual), { fonts: "late", fontsAfter: picked.promise });
  await grabShapeFromBody(page, figure(page, "loose"));
  picked.resolve();
  await page.waitForFunction(() => document.fonts.status === "loaded");
  await nudge(page, "loose");
  await page.waitForTimeout(1200);
  expect((await savedFigures(page))[0].anchor).toEqual(fixed.anchor);
  expect((await drawnAt(page))[0]).toBe(Y);
});

test("図形を1つ動かしても、触っていない図形の結び付きは書き換えない", async ({ page }) => {
  const before = lesson();
  const [untouched] = before.pageLayout!.overlay!.overlaySnapshot!.shapes;
  // 古い版が書いた、行を持たない結び付き。
  untouched.anchor = { type: "block", blockId: "p2", dy: 200 };
  await open(page, before);
  await connected(page);
  await nudge(page, "loose");
  expect((await savedFigures(page))[0].anchor).toEqual(untouched.anchor);
});

test("描き直しが遅くても、図形は改ページした本文に付いて次のページへ行かない", async ({ page, context }) => {
  await expectSameAsUsual(page, context, lesson({ breakAt: 3 }), { framesMs: 400 });
});

test("描き直しが遅くても、図形は隣の段へ送られた本文に付いて行かない", async ({ page, context }) => {
  await expectSameAsUsual(page, context, lesson({ breakAt: 3, columnCount: 2 }), { framesMs: 400 });
});

test("字体が読めなくても教材は開き、図形は元の場所のまま本文へ繋がる", async ({ page }) => {
  await open(page, lesson(), { fonts: "unreadable" });
  await connected(page);
  expect(await drawnAt(page)).toEqual([Y, Y]);
});

test("字体が来ないままでも教材は開いて書ける。図形は繋がず、動かさない", async ({ page }) => {
  await open(page, lesson(), { fonts: "never" });
  await page.locator('[data-sigma-doc-id="p2"]').first().click();
  await page.keyboard.insertText("追記");
  await expect(page.locator(".page-flow")).toContainText("追記");
  await page.waitForTimeout(1500);
  expect(await drawnAt(page)).toEqual([Y, Y]);
  expect((await savedFigures(page)).map(({ anchor }) => anchor?.type)).toEqual(["page", undefined]);
});
