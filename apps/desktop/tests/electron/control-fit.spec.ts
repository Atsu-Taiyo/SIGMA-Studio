import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { APP_ROOT, close, launch, openDocument, scrollToTop, type Session } from "../docs-shots/harness";
import { shortDocument } from "../docs-shots/library";
import { openMenu } from "../docs-shots/scenes/editor";
import { clipping, settledHeight } from "./control-fit-measure";

/**
 * Controls keep the sizes DESIGN.md gives them (Buttons: sm 30 / md 34 / lg 40) and their text is not
 * cut (Typography > Overflow: a one-line name ends in "…" or a fade, never in cut glyphs). Each case
 * is one the layout audit (`pnpm run layout:audit`) found in the running app. The 3D card's name is
 * in `graph3d-card-name-fit.spec.ts`, which runs where the 3D figures do (macOS and Windows).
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
