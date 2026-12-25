import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { action, around, item, kept, library, make, note, one, paint as fill, tap, type Kept } from "./material";
import { button, line, shape, stylus } from "./notebook";

/**
 * What the editor of the material does with a picture, and the files it makes of what is chosen: another picture in the
 * same frame, its own size, an SVG as figures, and what is chosen as an SVG or a PDF. The app hands the files over.
 */
const image = (id: string, x: number, y: number, w: number, h: number, props = {}) => ({ id, type: "image", x, y, rotation: 0, props: { assetId: "asset_" + id, w, h, ...props } });
const asset = (id: string, w: number, h: number, mimeType: string, src: string) => ({ ["asset_" + id]: { id: "asset_" + id, type: "image", props: { w, h, name: id, isAnimated: false, mimeType, src, fileSize: src.length } } });
/** A picture of one color, as the page can make it. */
const paint = (page: Page, w: number, h: number, color: string, type = "image/png") => page.evaluate(([w, h, color, type]) => {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const c = canvas.getContext("2d")!;
  c.fillStyle = color; c.fillRect(0, 0, w, h);
  return canvas.toDataURL(type);
}, [w, h, color, type] as const);
const FIGURE = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect x="20" y="30" width="100" height="60" fill="#dde6f5" stroke="#334455"/><circle cx="210" cy="90" r="40" fill="none" stroke="#aa3333"/><text x="40" y="160" font-size="20">三角形</text></svg>`;
const svg = (source: string) => "data:image/svg+xml," + encodeURIComponent(source);
const kind = (s: Kept) => s.type === "geo" ? s.props.geo as string : s.type;
const menu = async (page: Page, name: string) => { await action(page, "その他").tap(); await item(page, name).tap(); };
const assetsOf = async (page: Page) => Object.values((await note(page) as SigmaDocument).pageLayout!.overlay!.overlaySnapshot!.assets) as { id: string; props: { w: number; h: number; mimeType: string; src: string } }[];
const sent = (page: Page, name: string) => page.evaluate(name => window.tablet.sent.find(m => m.action === name), name) as Promise<Record<string, never> | undefined>;

test("画像を別のものに置き換えても枠はそのままで、元のサイズに戻せ、どちらも1回で取り消せる", async ({ page }, info) => {
  await page.goto("/");
  const old = await paint(page, 400, 300, "#88aacc", "image/jpeg"), next = await paint(page, 320, 200, "#cc6655");
  const half = { topLeft: { x: 0, y: 0 }, bottomRight: { x: .5, y: 1 } };
  const lib = await library(page, info, [image("photo", 220, 420, 240, 180, { crop: half })], asset("photo", 400, 300, "image/jpeg", old));
  await tap(page, "photo");
  // It is no drawing, which could become figures.
  await action(page, "その他").tap();
  await expect(item(page, "図形に変換")).toHaveCount(0);
  const chooser = page.waitForEvent("filechooser");
  await item(page, "画像を置き換え…").tap();
  await (await chooser).setFiles({ name: "次.png", mimeType: "image/png", buffer: Buffer.from(next.split(",")[1], "base64") });
  await expect.poll(async () => (await one(page, "photo")).props.assetId).not.toBe("asset_photo");
  const replaced = await one(page, "photo");
  expect(replaced).toMatchObject({ x: 220, y: 420, props: { w: 240, h: 180 } });
  expect(replaced.props.crop).toBeUndefined();
  // The picture which nothing shows any more is not kept.
  expect(await assetsOf(page)).toMatchObject([{ id: replaced.props.assetId, props: { w: 320, h: 200 } }]);
  await expect(page.locator(".notebook-selection")).toBeVisible();

  await menu(page, "元のサイズに戻す");
  expect((await one(page, "photo")).props).toMatchObject({ w: 320, h: 200 });
  await button(page, "取り消す").tap();
  expect((await one(page, "photo")).props).toMatchObject({ w: 240, h: 180, assetId: replaced.props.assetId });
  await button(page, "取り消す").tap();
  expect((await one(page, "photo")).props).toMatchObject({ assetId: "asset_photo", crop: half });
  await button(page, "やり直す").tap(); await button(page, "やり直す").tap();
  const [back] = await lib.roundTrip();
  expect(back).toMatchObject({ x: 220, y: 420, props: { w: 320, h: 200, assetId: replaced.props.assetId } });
});

test("メニューの透明度は、引いている間は紙の上で見え、離すと1回で入る", async ({ page }, info) => {
  await page.goto("/");
  await library(page, info, [image("photo", 220, 420, 240, 180)], asset("photo", 400, 300, "image/jpeg", await paint(page, 400, 300, "#88aacc", "image/jpeg")));
  await tap(page, "photo");
  await action(page, "その他").tap();
  const slider = page.locator(".overlay-shape-context-menu").getByRole("slider", { name: "画像の透明度" }), track = (await slider.boundingBox())!;
  await page.mouse.move(track.x + track.width - 8, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2, { steps: 8 });
  await expect(page.locator(".notebook-reshaped > *")).toHaveCount(1);
  expect((await one(page, "photo")).opacity ?? 1).toBe(1);
  await page.mouse.up();
  await expect(page.locator(".notebook-reshaped")).toHaveCount(0);
  const { opacity } = await one(page, "photo");
  expect(opacity).toBeGreaterThan(.35); expect(opacity).toBeLessThan(.65);
  await expect(slider).toHaveValue(String(Math.round(opacity! * 100)));
  await page.keyboard.press("Escape");
  await button(page, "取り消す").tap();
  expect((await one(page, "photo")).opacity ?? 1).toBe(1);
});

test("読み込めないファイルを選んでも、元の画像が残る", async ({ page }, info) => {
  await page.goto("/");
  await library(page, info, [image("photo", 220, 420, 240, 180)], asset("photo", 400, 300, "image/jpeg", await paint(page, 400, 300, "#88aacc", "image/jpeg")));
  await tap(page, "photo");
  const chooser = page.waitForEvent("filechooser");
  await menu(page, "画像を置き換え…");
  await (await chooser).setFiles({ name: "壊れた.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
  await expect(page.getByText("この画像は読み込めませんでした")).toBeVisible();
  expect((await one(page, "photo")).props.assetId).toBe("asset_photo");
});

test("SVGの画像を図形に変換でき、部品を1つずつ直せる", async ({ page }, info) => {
  const lib = await library(page, info, [image("figure", 220, 420, 300, 200)], asset("figure", 300, 200, "image/svg+xml", svg(FIGURE)));
  await tap(page, "figure");
  await menu(page, "図形に変換");
  await expect(page.getByText(/3個の図形に変換しました/)).toBeVisible();
  const parts = await kept(page), group = parts.find(s => s.type === "group")!;
  expect(group.id).toBe("figure");
  expect(parts.filter(s => s.parentId === "figure").map(kind).sort()).toEqual(["ellipse", "rectangle", "text"]);
  expect(await assetsOf(page)).toHaveLength(0);
  // The figures are chosen as one, and can be taken apart.
  await expect(page.locator(".notebook-selection")).toBeVisible();
  await menu(page, "グループ解除");
  await tap(page, (await kept(page)).find(s => kind(s) === "rectangle")!.id);
  await fill(page, "内部塗りつぶし", "#a5cf3a");
  const own = await lib.roundTrip();
  expect(own.map(kind).sort()).toEqual(["ellipse", "rectangle", "text"]);
  expect(own.find(s => kind(s) === "rectangle")!.props).toMatchObject({ fill: "solid", fillColor: "#a5cf3a" });
});

test("変換は1回の取り消しで元の画像に戻る", async ({ page }, info) => {
  await library(page, info, [image("figure", 220, 420, 300, 200)], asset("figure", 300, 200, "image/svg+xml", svg(FIGURE)));
  await tap(page, "figure");
  await menu(page, "図形に変換");
  await expect.poll(async () => (await kept(page)).length).toBe(4);
  await button(page, "取り消す").tap();
  expect(await kept(page)).toMatchObject([{ id: "figure", type: "image" }]);
  expect(await assetsOf(page)).toHaveLength(1);
});

test("選んだものだけを、SVGとPDFのファイルにしてアプリへ渡す", async ({ page }, info) => {
  await library(page, info, [make("rectangle", "box", 220, 420, 200, 100), make("ellipse", "other", 220, 700, 120, 80)]);
  // A line written on it goes along.
  await button(page, "書く").tap();
  const { x, y, width, height } = await shape(page, "box");
  await stylus(page, line(x + 30, y + 30, x + width - 30, y + 40));
  await button(page, "なげなわ").tap();
  await around(page, [x - 16, y - 16, x + width + 16, y + height + 16]);
  const written = (await kept(page)).find((s: Kept) => s.props.ink)!;
  await menu(page, "SVGを出力する");
  await expect.poll(() => sent(page, "file"), { timeout: 20_000 }).toMatchObject({ name: "SIGMA.svg" });
  const { data } = (await sent(page, "file"))!;
  const source = Buffer.from(data, "base64").toString();
  // The box and the line on it, and not the other figure.
  expect(source).toMatch(/<rect[^>]* width="200" height="100"/);
  expect(source.match(/<path/g)).toHaveLength(1);
  expect(source).not.toContain("<ellipse");
  const size = await page.evaluate(async data => {
    const picture = new Image();
    picture.src = "data:image/svg+xml;base64," + data;
    await picture.decode();
    return [picture.naturalWidth, picture.naturalHeight];
  }, data as string);
  expect(size[0]).toBeGreaterThan(200); expect(size[0]).toBeLessThan(260);
  expect(size[1]).toBeGreaterThan(100); expect(size[1]).toBeLessThan(160);

  await menu(page, "PDFを出力する");
  await expect.poll(() => sent(page, "pageOutput"), { timeout: 20_000 }).toBeTruthy();
  const { surface, format, pages } = (await sent(page, "pageOutput"))!.output as { surface: string; format: string; pages: number[] };
  expect([format, pages]).toEqual(["pdf", [0]]);
  const sheet = page.locator(`[data-paged-surface-id="${surface}"] .paged-surface-pages .paged-surface-page`);
  await expect(sheet).toHaveCount(1);
  await expect(sheet.locator('[data-overlay-shape-id="box"]')).not.toHaveCount(0);
  await expect(sheet.locator(`[data-overlay-shape-id="${written.id}"]`)).not.toHaveCount(0);
  await expect(sheet.locator('[data-overlay-shape-id="other"]')).toHaveCount(0);
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-page-output", { detail })), surface);
  await expect(page.locator(".notebook-page-output")).toHaveCount(0);
  // Nothing of it is left in the note.
  expect((await kept(page)).map(s => s.id).sort()).toEqual(["box", "other", written.id].sort());
});
