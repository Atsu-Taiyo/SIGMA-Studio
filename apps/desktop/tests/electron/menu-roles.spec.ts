import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Locator } from "@playwright/test";
import { createBoxBlock } from "@/lib/box-blocks";
import { sampleDocument } from "@/lib/sample-document";
import type { OverlayShape } from "@/features/document";
import { openMaterial } from "./open-material";

const root = path.resolve(__dirname, "../..");
/** 書体と大きさのボタン。選択カードと、右クリックのメニューの書式の段に、同じ形で並ぶ。 */
const TEXT_PARTS = [".selection-toolbar-font", ".selection-toolbar-size-value"];
const lookOf = (part: Locator) => part.first().evaluate(node => {
  const { height, minWidth, padding, borderWidth, borderStyle, borderColor, borderRadius, backgroundColor, color, fontSize } = getComputedStyle(node);
  return { height, minWidth, padding, borderWidth, borderStyle, borderColor, borderRadius, backgroundColor, color, fontSize };
});

test("selection card, more and context menu on the same material", async ({}, testInfo) => {
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shape-card-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  const app = await electron.launch({ args: [root, `--user-data-dir=${profile}`], cwd: root, env });
  try {
    const page = await app.firstWindow();
    await (await app.browserWindow(page)).evaluate(win => win.setContentSize(1400, 900));
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#dbedf8"/><circle cx="100" cy="50" r="35" fill="#4689b6"/></svg>';
    const shapes: OverlayShape[] = [
      { id: "rect", type: "geo", x: 100, y: 240, anchor: { type: "page" },
        props: { w: 180, h: 100, geo: "rectangle", fill: "solid", color: "#376649", labelColor: "black", dash: "solid", size: "m" } },
      { id: "picture", type: "image", x: 410, y: 240, anchor: { type: "page" }, props: { assetId: "asset", w: 200, h: 100 } },
      { id: "words", type: "text", x: 100, y: 420, anchor: { type: "page" },
        props: { w: 180, h: 40, color: "#111111", size: "m", blocks: [{ type: "paragraph", id: "words_p", children: [{ type: "text", text: "図の中の文字" }] }] } },
      ...(["left", "right"] as const).map((id, index): OverlayShape => ({ id, type: "geo", x: 410 + index * 110, y: 420, parentId: "pair", anchor: { type: "page" },
        props: { w: 90, h: 60, geo: "rectangle", fill: "none", color: "#111111", labelColor: "black", dash: "solid", size: "m" } })),
      { id: "pair", type: "group", x: 410, y: 420, anchor: { type: "page" }, props: { w: 200, h: 60 } },
    ];
    const source = structuredClone(sampleDocument);
    source.docId = "selection_menu_roles";
    source.metadata = { title: "選択メニューの確認" };
    source.content = [createBoxBlock("fancybox", "例題", { id: "box", bodyId: "inside", bodyText: "長方形と円の面積を求めよう。" })];
    source.pageLayout = { ...source.pageLayout!, overlay: { overlaySnapshot: { version: 1, shapes, assets: {
      asset: { id: "asset", type: "image", props: { w: 200, h: 100, name: "円.svg", mimeType: "image/svg+xml", isAnimated: false,
        fileSize: svg.length, src: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64") } },
    } } } };
    const fileId = await page.evaluate(async document => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const created = await window.desktopAPI!.storage.createFileFromDocument({ document });
      await window.desktopAPI!.storage.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
      return created.file.fileId;
    }, source);
    await openMaterial(page, fileId);
    await expect(page.locator(".startup-splash")).toBeHidden();

    const capture = async (name: string) => {
      await page.screenshot({ path: testInfo.outputPath(name + ".png"), animations: "disabled" });
    };
    const inside = page.locator('.page-flow [data-sigma-doc-id="inside"]').first();
    await inside.click();
    await inside.hover();
    const dots = page.locator(".sigma-doc-box-action-button").first();
    await expect(dots).toBeVisible();
    await capture("box-selected");
    await dots.click();
    await expect(page.locator(".box-action-dialog")).toBeVisible();
    await expect(page.locator(".box-action-dialog").getByRole("button", { name: "枠だけ外す" })).toBeVisible();
    await expect(page.locator(".selection-action-popover")).toBeHidden();
    await capture("box-more");
    await page.keyboard.press("Escape");
    await inside.click({ button: "right" });
    await expect(page.locator(".page-context-menu")).toBeVisible();
    await expect(page.locator(".selection-action-popover")).toBeHidden();
    await expect(page.locator(".page-context-menu").getByRole("menuitem", { name: "枠だけ外す" })).toBeVisible();
    await capture("box-right");
    await page.keyboard.press("Escape");
    const rect = page.locator('.page-stack .overlay-shape[data-overlay-shape-id="rect"]').first();
    const image = page.locator('.page-stack .overlay-shape[data-overlay-shape-id="picture"]').first();
    const card = page.locator(".selection-action-popover--card");
    const menu = page.locator(".overlay-shape-context-menu");
    for (const kind of ["shape", "image", "multi"]) {
      const target = kind === "shape" ? rect : image;
      if (kind === "shape") await rect.evaluate(node => node.scrollIntoView({ block: "start" }));
      const bounds = (await target.boundingBox())!;
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      if (kind === "multi") {
        const first = (await rect.boundingBox())!;
        await page.mouse.click(first.x + 25, first.y + 75);
        await page.keyboard.down("Shift");
      }
      await page.mouse.click(x, y);
      if (kind === "multi") await page.keyboard.up("Shift");
      await expect(card).toBeVisible();
      if (kind === "multi") await expect(card.getByRole("button", { name: "グループ化", exact: true })).toBeVisible();
      await capture(kind + "-selected");
      await card.getByRole("button", { name: "その他", exact: true }).click();
      await expect(menu).toBeVisible();
      await capture(kind + "-more");
      const labels = await menu.innerText();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await page.mouse.click(x, y, { button: "right" });
      await expect(menu).toBeVisible();
      await expect(card).toBeHidden();
      for (const name of ["ポケットに追加", "AIに依頼", "コメントを追加"]) {
        await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible();
      }
      await capture(kind + "-right");
      expect(await menu.innerText()).toEqual(labels);
      if (kind === "shape") {
        const stroke = menu.getByRole("button", { name: "枠線", exact: true });
        await stroke.click();
        const palette = page.locator(".color-popover[data-placement=top]");
        await expect(palette).toBeVisible();
        const anchor = (await stroke.boundingBox())!;
        expect((await palette.boundingBox())!.y).toBeGreaterThanOrEqual(anchor.y + anchor.height);
        await capture("shape-palette-below");
        const color = palette.getByRole("option").first();
        await color.click();
        await expect(palette).toBeHidden();
        await expect(menu).toBeVisible();
      }
      if (kind === "image") {
        await menu.getByRole("menuitem", { name: "コメントを追加" }).scrollIntoViewIfNeeded();
        await capture("image-right-bottom");
      }
      await page.keyboard.press("Escape");
      await expect(card).toBeVisible();
    }
    // 図の中の文字: メニューの書体と大きさのボタンは、選択カードと同じ形。区切り線だけが行の頭に残らない。
    const words = (await page.locator('.page-stack .overlay-shape[data-overlay-shape-id="words"]').first().boundingBox())!;
    await page.mouse.click(words.x + 30, words.y + 12);
    await expect(card.locator(TEXT_PARTS[0])).toBeVisible();
    await page.mouse.move(5, 5);
    const inCard = await Promise.all(TEXT_PARTS.map(part => lookOf(card.locator(part))));
    await page.mouse.click(words.x + 30, words.y + 12, { button: "right" });
    await expect(menu).toBeVisible();
    await page.mouse.move(5, 5);
    await capture("words-right");
    expect(await Promise.all(TEXT_PARTS.map(part => lookOf(menu.locator(part))))).toEqual(inCard);
    await expect(menu.locator(".overlay-menu-format .selection-action-divider").filter({ visible: true })).toHaveCount(0);
    const rows = await Promise.all([...TEXT_PARTS, ".selection-toolbar-step"].map(async part => {
      const { y, height } = (await menu.locator(part).first().boundingBox())!;
      return Math.round(y + height / 2);
    }));
    expect(new Set(rows).size).toBe(1);
    await page.keyboard.press("Escape");
    // グループ: 中の図形の線を、メニューからまとめて変える。
    const pair = (await page.locator('.page-stack .overlay-shape[data-overlay-shape-id="left"]').first().boundingBox())!;
    await page.mouse.click(pair.x + 30, pair.y);
    await page.mouse.click(pair.x + 30, pair.y, { button: "right" });
    await expect(menu.getByRole("menuitem", { name: "グループ解除", exact: true })).toBeVisible();
    await expect(menu.getByRole("button", { name: "内部塗りつぶし", exact: true })).toBeVisible();
    await capture("group-right");
    await menu.getByRole("button", { name: "枠線", exact: true }).click();
    await page.locator(".color-popover[data-placement=top]").getByTitle("#3b6ef7", { exact: true }).first().click();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(async id => (await window.desktopAPI!.storage.loadDocument(id))?.pageLayout?.overlay?.overlaySnapshot?.shapes
      .flatMap(shape => shape.parentId === "pair" && shape.type === "geo" ? [shape.props.color] : []), fileId)).toEqual(["#3b6ef7", "#3b6ef7"]);
    // 回している間は角度をポインターの横に出し、選択カードはその数字を覆わない。
    await expect(card).toBeVisible();
    const box = (await page.locator(".overlay-selection-box").boundingBox())!;
    const grip = (await page.locator(".overlay-rotate-handle").boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const reach = middle.y - (grip.y + grip.height / 2);
    await page.mouse.move(middle.x, middle.y - reach);
    await page.mouse.down();
    await page.mouse.move(middle.x + reach, middle.y, { steps: 6 });
    await expect(page.locator(".overlay-drag-readout")).toHaveText("90°");
    await expect(card).toBeHidden();
    await capture("group-turning");
    await page.mouse.up();
    await expect(page.locator(".overlay-drag-readout")).toHaveCount(0);
    await expect(card).toBeVisible();
    await openMaterial(page, fileId);
    await inside.click({ button: "right" });
    await page.locator(".page-context-menu").getByRole("menuitem", { name: "枠だけ外す" }).click();
    await expect.poll(async () => page.evaluate(async id =>
      (await window.desktopAPI!.storage.loadDocument(id))?.content.map(block => block.type), fileId),
    ).toEqual(["paragraph", "paragraph"]);
    await openMaterial(page, fileId);
    await expect(inside).toHaveText("長方形と円の面積を求めよう。");
    await expect(page.locator(".sigma-doc-box-block")).toHaveCount(0);
    await inside.click({ position: { x: 5, y: 10 } });
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.locator(".selection-action-popover").getByRole("button", { name: "文字色", exact: true })).toBeVisible();
    await inside.click({ button: "right", position: { x: 5, y: 10 } });
    await page.locator(".overlay-menu-format").getByRole("button", { name: "文字色", exact: true }).click();
    const textPalette = page.locator(".color-popover[data-placement=top]");
    await expect(textPalette).toBeVisible();
    await capture("text-right-palette");
    await textPalette.getByRole("option").first().click();
    await expect(textPalette).toBeHidden();
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true });
  }
});
