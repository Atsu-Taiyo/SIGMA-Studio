import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import type { OverlayShape } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { APP_ROOT, close, launch, openDocument, scrollToTop, type Session } from "../docs-shots/harness";
import { shortDocument } from "../docs-shots/library";
import { openMenu } from "../docs-shots/scenes/editor";

/**
 * Controls keep the sizes DESIGN.md gives them (Buttons: sm 30 / md 34 / lg 40) and their text is not
 * cut (Typography > Overflow: a one-line name ends in "…" or a fade, never in cut glyphs). Each case
 * is one the layout audit (`pnpm run layout:audit`) found in the running app.
 */
test.use({ trace: "off", screenshot: "off" });

const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));
let session: Session | undefined;

test.beforeEach(async () => {
  test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
  test.setTimeout(180_000);
  session = await launch(() => undefined);
});
test.afterEach(async () => {
  await close(session);
  session = undefined;
});

/** The height once the dialog's opening motion has ended (it scales in). */
const settledHeight = async (target: Locator) => {
  let previous = -1;
  await expect.poll(async () => {
    const value = (await target.boundingBox())!.height;
    const settled = Math.abs(value - previous) < 0.01;
    previous = value;
    return settled;
  }, { intervals: [100] }).toBe(true);
  return previous;
};

/** How far the glyphs of a one-line label reach past the box that clips them, and whether it ends in "…". */
const clipping = (target: Locator) => target.evaluate((element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(element);
  const glyphs = range.getBoundingClientRect();
  const style = getComputedStyle(element);
  return {
    clientHeight: element.clientHeight,
    cut: Math.max(box.top + element.clientTop - glyphs.top, glyphs.bottom - (box.top + element.clientTop + element.clientHeight)),
    overflowing: glyphs.width > element.parentElement!.clientWidth,
    ellipsis: style.textOverflow === "ellipsis",
    right: box.right,
    parentRight: element.parentElement!.getBoundingClientRect().right,
  };
});

test("the toolbar's font name keeps the descender of p", async () => {
  const { page } = session!;
  await openDocument(session!, shortDocument("書体の名前", "本文の書体の名前がツールバーに出ます。"));
  await page.locator(".page-flow .ProseMirror").first().click();
  const label = page.locator(".toolbar-font-select-label").filter({ hasText: "M PLUS 1p" }).first();
  await expect(label).toBeVisible();
  const measured = await clipping(label);
  expect(measured.clientHeight).toBeGreaterThan(0);
  expect(measured.cut).toBeLessThanOrEqual(0.5);
});

test("the language button in the app settings is a md button (34px)", async () => {
  const { page } = session!;
  await (await openMenu(page, "設定")).getByRole("menuitem", { name: "アプリ設定" }).click();
  const trigger = page.locator(".language-setting-trigger");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute("data-size", "md");
  expect(await settledHeight(trigger)).toBeCloseTo(34, 0);
});

test("the chemistry search's insert button keeps the md height beside the taller search field", async () => {
  const { page } = session!;
  await openDocument(session!, shortDocument("構造式", "構造式を入れます。"));
  await scrollToTop(page);
  await (await openMenu(page, "挿入")).getByRole("menuitem", { name: "構造式", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "化学構造式を挿入" });
  await picker.getByRole("searchbox").fill("フェノール");
  const insert = picker.getByRole("button", { name: "入れる", exact: true });
  await expect(insert).toBeEnabled();
  expect(await settledHeight(insert)).toBeCloseTo(34, 0);
});

test("Google's sign-in button is the lg button (40px, Google's own height)", async () => {
  const { page } = session!;
  await openDocument(session!, shortDocument("共有", "共有するにはログインします。"));
  await page.getByRole("banner").getByRole("button", { name: "共有", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ hasText: "を共有" });
  // The button reads "Googleでログイン" (or "ブラウザでログイン中…" while a sign-in waits); the mark is Google's G.
  const google = dialog.locator('button:has([class*="googleMark"])');
  await expect(google).toBeVisible();
  await expect(google).toHaveAttribute("data-size", "lg");
  expect(await settledHeight(google)).toBeCloseTo(40, 0);
});

test("a 3D parameter's long name ends in an ellipsis inside its card", async () => {
  const { page } = session!;
  const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
  const longName = "回転体を切る平面の高さを動かしたときの断面の面積の変化を調べるための値";
  spec.parameters = spec.parameters.map((parameter) => ({ ...parameter, label: longName }));
  const material = shortDocument("3D教材", "回転体の断面を動かします。");
  const shape: OverlayShape = {
    id: "fit_graph3d", type: "graph3dShape", x: 0, y: 0,
    anchor: { type: "block", blockId: "p_body", dx: 40, dy: 24 },
    props: { w: 260, h: 200, spec },
  } as OverlayShape;
  material.pageLayout = { ...material.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [shape] } } };
  await openDocument(session!, material);
  await scrollToTop(page);
  const figure = page.locator(".overlay-shape-graph3dShape").first();
  await expect(figure).toBeVisible();
  const box = (await figure.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const name = page.getByRole("dialog").last().locator("strong").filter({ hasText: longName.slice(0, 6) }).first();
  await expect(name).toBeVisible();
  const measured = await clipping(name);
  expect(measured.overflowing, "the name is longer than the card").toBe(true);
  expect(measured.ellipsis).toBe(true);
  expect(measured.clientHeight).toBeGreaterThan(0);
  expect(measured.cut).toBeLessThanOrEqual(0.5);
  expect(measured.right).toBeLessThanOrEqual(measured.parentRight + 0.5);
});
