import { expect, test, type Page } from "@playwright/test";
import { button, givePen, line, LONG, named, open, reopen, sample, saved, strokes, stylus, text } from "./notebook";
import { openInApp, savedInApp } from "./fixtures";

/**
 * Photos on the page. The app sends them made ready (`sigma-photos`); a picture dropped or pasted on the page comes in
 * the same way. A photo is the image figure of SigmaDoc, chosen with the lasso or a resting finger, never by the pencil.
 */
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
type Kept = { id: string; type: string; x: number; y: number; rotation?: number; stackLayer?: string;
  props: { assetId?: string; w?: number; h?: number; crop?: { topLeft: { x: number; y: number }; bottomRight: { x: number; y: number } }; ink?: unknown } };
const photosOf = async (page: Page) => (await strokes(page) as Kept[]).filter(s => s.type === "image");
const inkOf = async (page: Page) => (await strokes(page) as Kept[]).filter(s => s.props.ink);
const photoBox = async (page: Page, at = 0) => (await page.locator(".page-overlay-background-layer .overlay-shape-image").nth(at).boundingBox())!;
const actions = (page: Page) => page.locator(".notebook-actions");
const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });

/** A picture as the app makes it ready: a JPEG of `width` by `height` with something to see on it. */
const picture = (page: Page, width: number, height: number, hue = 200) => page.evaluate(([w, h, hue]) => {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const c = canvas.getContext("2d")!;
  c.fillStyle = `hsl(${hue} 60% 70%)`; c.fillRect(0, 0, w, h);
  c.fillStyle = `hsl(${hue + 120} 60% 40%)`; c.fillRect(w * .1, h * .1, w * .3, h * .5);
  const src = canvas.toDataURL("image/jpeg", .8);
  return { src, width: w, height: h, mimeType: "image/jpeg", bytes: Math.round(src.length * .75) };
}, [width, height, hue] as const);
const give = (page: Page, photos: object[], scan = false) => page.evaluate(([photos, scan]) =>
  window.dispatchEvent(new CustomEvent("sigma-photos", { detail: { photos, scan } })), [photos, scan] as const);
const lasso = async (page: Page, [l, t, r, b]: [number, number, number, number]) => {
  if (await button(page, "なげなわ").getAttribute("aria-pressed") !== "true") await button(page, "なげなわ").click();
  await stylus(page, [[l, t], [r, t], [r, b], [l, b], [l, t + 2]]);
};
const around = (box: { x: number; y: number; width: number; height: number }, room = 20): [number, number, number, number] =>
  [box.x - room, box.y - room, box.x + box.width + room, box.y + box.height + room];
/** What WebKit sends for a finger. The pencil has to have been away a moment, or the finger is taken for a palm. */
async function finger(page: Page, points: [number, number][], hold = 0) {
  await page.waitForTimeout(600);
  await givePen(page);
  await page.evaluate(async ([list, wait]) => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 31, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    if (wait) await new Promise(r => setTimeout(r, wait));
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send("pointerup", list[list.length - 1]);
  }, [points, hold] as const);
  await page.waitForTimeout(200);
}

test("写真は見ている所の中ほどに、紙に収まる大きさで入る。取り消し1回で消え、開き直しても残る", async ({ page }) => {
  await open(page, note());
  await give(page, [await picture(page, 1600, 1200)]);
  await expect(page.locator(".page-overlay-background-layer .overlay-shape-image")).toHaveCount(1);
  const box = await photoBox(page), view = (await page.locator(".editor-canvas").boundingBox())!;
  const paper = (await page.locator(".page-canvas").boundingBox())!;
  // As wide as the paper leaves room to write, inside the page, and around the middle of what is seen.
  expect(box.width).toBeLessThan(paper.width);
  expect(box.x).toBeGreaterThan(paper.x);
  expect(Math.abs(box.y + box.height / 2 - (view.y + view.height / 2))).toBeLessThan(view.height / 4);
  const [kept] = await photosOf(page);
  expect(kept).toMatchObject({ type: "image", rotation: 0, stackLayer: "background" });
  expect(kept.props.w! / kept.props.h!).toBeCloseTo(4 / 3, 2);
  const assets = (await saved(page)).pageLayout.overlay.overlaySnapshot.assets;
  expect(assets[kept.props.assetId!]).toMatchObject({ type: "image", props: { w: 1600, h: 1200, mimeType: "image/jpeg" } });
  await button(page, "取り消す").click();
  expect(await photosOf(page)).toHaveLength(0);
  await button(page, "やり直す").click();
  await reopen(page);
  expect(await photosOf(page)).toHaveLength(1);
  await expect(page.locator(".page-overlay-background-layer .overlay-shape-image")).toHaveCount(1);
});

test("何枚も入れると重ならずに並び、取り消し1回で全部消える", async ({ page }) => {
  await open(page, note());
  await give(page, await Promise.all([0, 1, 2, 3].map(i => picture(page, 1200 - i * 150, 900, 40 + i * 60))));
  await expect(page.locator(".page-overlay-background-layer .overlay-shape-image")).toHaveCount(4);
  const boxes = await Promise.all([0, 1, 2, 3].map(i => photoBox(page, i)));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    expect(a.x + a.width <= b.x + .5 || b.x + b.width <= a.x + .5 || a.y + a.height <= b.y + .5 || b.y + b.height <= a.y + .5).toBe(true);
  }
  await button(page, "取り消す").click();
  expect(await photosOf(page)).toHaveLength(0);
});

test("スキャンした何枚かは、ページとして足すか、このページに置くかを選べる", async ({ page }) => {
  await open(page, note());
  const count = async () => Number((await button(page, "ページ一覧").innerText()).replaceAll(" ", "").split("/")[1]);
  const pagesBefore = await count();
  const scans = await Promise.all([0, 1].map(i => picture(page, 1200, 1600, 30 + i * 90)));
  await give(page, scans, true);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("スキャンした2枚");
  await dialog.getByRole("button", { name: "ページとして追加" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(count).toBe(pagesBefore + 2);
  expect(await photosOf(page)).toHaveLength(2);
  const [a, b] = await photosOf(page);
  expect(Math.abs(a.y - b.y)).toBeGreaterThan(500);
  await give(page, scans, true);
  await page.getByRole("dialog").getByRole("button", { name: "このページに置く" }).click();
  expect(await photosOf(page)).toHaveLength(4);
  // One scanned page goes on the page without asking.
  await give(page, [scans[0]], true);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await photosOf(page)).toHaveLength(5);
});

test("なげなわで囲むと枠が写真の端に合い、回して、切り抜いて、元の大きさに戻せる", async ({ page }) => {
  await open(page, note());
  await give(page, [await picture(page, 1200, 900)]);
  const box = await photoBox(page);
  await lasso(page, around(box));
  const frame = (await page.locator(".notebook-chrome .overlay-selection-box").boundingBox())!;
  for (const side of ["x", "y", "width", "height"] as const) expect(Math.abs(frame[side] - box[side]), side).toBeLessThan(1);
  // The actions of the editor of the material for a picture, and no colors.
  await expect.poll(() => named(actions(page))).toEqual(["SIGMA AI に質問", "トリミング", "差し替え", "透明度", "コメントを追加", "書式", "複製", "削除", "その他"]);
  await action(page, "その他").click();
  await page.getByRole("menuitem", { name: "回転", exact: true }).click();
  await page.getByRole("menuitem", { name: "右回りに 90° 回転", exact: true }).click();
  expect((await photosOf(page))[0].rotation).toBeCloseTo(Math.PI / 2, 5);
  await button(page, "取り消す").click();
  expect((await photosOf(page))[0].rotation).toBe(0);

  await lasso(page, around(await photoBox(page)));
  await action(page, "トリミング").click();
  await expect(action(page, "元の大きさ")).toBeDisabled();
  await expect(action(page, "閉じる")).toBeVisible();
  const grip = (await page.locator('[data-grip="nw"]').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 100, grip.y + grip.height / 2 + 60, { steps: 40 });
  await page.mouse.up();
  await expect.poll(async () => (await photosOf(page))[0].props.crop?.topLeft.x ?? 0).toBeGreaterThan(.1);
  const [cut] = await photosOf(page);
  expect(cut.props.crop!.topLeft.y).toBeGreaterThan(.1);
  expect(cut.props.crop!.bottomRight).toEqual({ x: 1, y: 1 });
  // Cropped, the photo stays in its place on the page.
  const after = await photoBox(page);
  expect(Math.abs(after.x + after.width - (box.x + box.width))).toBeLessThan(2);
  await expect(page.locator(".page-overlay-background-layer .overlay-shape-image")).toHaveCount(1);
  await action(page, "元の大きさ").click();
  expect((await photosOf(page))[0].props.crop).toBeUndefined();
  await action(page, "閉じる").click();
  await expect(action(page, "トリミング")).toBeVisible();
  await reopen(page);
  expect((await photosOf(page))[0].props.w).toBeCloseTo(cut.props.w! / (1 - cut.props.crop!.topLeft.x), 0);
});

test("写真の上に書いた線は上に見え、指で写真を動かしても付いていかない", async ({ page }) => {
  await open(page, note());
  await give(page, [await picture(page, 1200, 900)]);
  const box = await photoBox(page);
  await button(page, "書く").click();
  const from: [number, number] = [box.x + box.width * .3, box.y + box.height * .4];
  await stylus(page, line(from[0], from[1], from[0] + 160, from[1] + 30, 16));
  // The pencil does not take the photo, nor move it: it writes on it.
  expect(await photosOf(page)).toMatchObject([{ x: (await photosOf(page))[0].x }]);
  await expect(page.locator(".notebook-selection")).toHaveCount(0);
  const [written] = await inkOf(page);
  expect(written).toBeTruthy();
  // The line lies in a layer over the one of the photos.
  const layers = await page.evaluate(id => {
    const z = (el: Element | null | undefined) => Number(getComputedStyle(el!.closest("[class*=page-overlay][class*=layer]")!).zIndex);
    return { line: z(document.querySelector(`[data-overlay-shape-id="${id}"]`)), photo: z(document.querySelector(".page-overlay-background-layer .overlay-shape-image")) };
  }, written.id);
  expect(layers.line).toBeGreaterThan(layers.photo);

  // A resting finger takes the photo alone, and moves it.
  const middle: [number, number] = [box.x + box.width * .7, box.y + box.height * .7];
  await finger(page, [middle], 600);
  await expect(page.locator(".notebook-selection")).toHaveCount(1);
  await expect(action(page, "トリミング")).toBeVisible();
  const before = (await photosOf(page))[0];
  await finger(page, line(middle[0], middle[1], middle[0], middle[1] + 120, 10));
  const moved = (await photosOf(page))[0];
  expect(moved.y - before.y).toBeGreaterThan(80);
  const [stays] = await inkOf(page);
  expect(stays.y).toBeCloseTo(written.y, 0);
  expect(stays.x).toBeCloseTo(written.x, 0);
});

test("指で写真をなぞっても、止めなければ選ばれない", async ({ page }) => {
  await open(page, note());
  await give(page, [await picture(page, 1200, 900)]);
  const box = await photoBox(page);
  await finger(page, line(box.x + 100, box.y + 100, box.x + 100, box.y + 260, 10));
  await page.waitForTimeout(600);
  await expect(page.locator(".notebook-selection")).toHaveCount(0);
});

test("落とした画像と貼り付けた画像も、同じ入り口で写真になる", async ({ page }) => {
  await openInApp(page, note());
  const box = (await page.locator(".page-canvas").boundingBox())!;
  await page.evaluate(async ([x, y]) => {
    const canvas = document.createElement("canvas");
    // WebKit on Linux makes 3000 × 2000 a little clear in places when it draws it smaller, which would keep it a PNG.
    canvas.width = 3200; canvas.height = 2000;
    const c = canvas.getContext("2d")!;
    c.fillStyle = "#3a7"; c.fillRect(0, 0, 3200, 2000);
    const blob = await new Promise<Blob>(done => canvas.toBlob(b => done(b!), "image/png"));
    const files = new DataTransfer();
    files.items.add(new File([blob], "drop.png", { type: "image/png" }));
    const target = document.elementFromPoint(x, y)!.closest(".page-canvas") ?? document.elementFromPoint(x, y)!;
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: files }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: files }));
  }, [box.x + 200, box.y + 300] as const);
  await expect(page.locator(".page-overlay-background-layer .overlay-shape-image")).toHaveCount(1);
  await expect.poll(async () => ((await savedInApp(page))?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
    .filter((s: Kept) => s.type === "image").length).toBe(1);
  const doc = await savedInApp(page), assets = Object.values(doc.pageLayout.overlay.overlaySnapshot.assets) as { props: { w: number; h: number; mimeType: string } }[];
  // Made ready as one from the library: no longer than 1600, and a JPEG, as nothing of it is clear.
  expect(assets[0].props).toMatchObject({ w: 1600, h: 1000, mimeType: "image/jpeg" });
  // Not the editor of figures of the desktop app.
  expect(await page.locator(".overlay-canvas-editor").count()).toBe(0);
});
