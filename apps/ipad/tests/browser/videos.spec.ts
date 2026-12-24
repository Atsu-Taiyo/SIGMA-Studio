import { expect, test, type Page } from "@playwright/test";
import { openAgain, openInApp, savedInApp } from "./fixtures";
import { atRest, button, LONG, opened, pencil, sample, shape, shapesOf, stylus, text } from "./notebook";

/**
 * Videos: an address pasted on the paper, or typed in from the menu, becomes a grey frame. Nothing is loaded before
 * play is pressed; then the app plays it over the frame in a player of its own (`VideoPlayer.swift`).
 */
const ID = "M7lc1UVf-VE";
const note = () => sample([text("p_a", LONG), { ...text("p_b", LONG), pagination: { break: true } }], [], "2.1");
type Sent = { action: string; operation?: string; id?: string; url?: string; link?: string; rect?: { x: number; y: number; width: number; height: number } };
const sent = (page: Page) => page.evaluate(() => window.tablet.sent as Sent[]);
const videoMessages = async (page: Page) => (await sent(page)).filter(m => m.action === "video");
const frames = (page: Page) => page.locator(".editor-canvas .notebook-video");
type Row = { url: string; start?: number };
async function file(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-flush", { detail: true })));
  await expect.poll(() => page.evaluate(() => window.tablet.saves)).toBeGreaterThan(0);
  const doc = await atRest(page, () => savedInApp(page));
  const snapshot = doc.pageLayout.overlay.overlaySnapshot;
  return { doc, shapes: shapesOf(doc) as { id: string; type: string; props: { label?: string; w: number; h: number } }[], rows: (snapshot.extensions?.["sigma.video"] ?? {}) as Record<string, Row> };
}
async function askFor(page: Page, url: string) {
  await button(page, "挿入").click();
  await button(page, "動画").click();
  const dialog = await opened(page.getByRole("dialog"));
  await dialog.getByRole("textbox", { name: "動画やページの URL" }).fill(url);
  await dialog.getByRole("button", { name: "入れる", exact: true }).click();
  return dialog;
}
const paste = (page: Page, value: string) => page.evaluate(value => {
  const data = new DataTransfer();
  data.setData("text/plain", value);
  document.querySelector(".editor-canvas")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}, value);

test("動画の URL から枠ができ、押すまで何も読み込まず、押すとアプリが枠の上で再生する", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", request => { if (/youtube|vimeo|ytimg|googlevideo/.test(request.url())) outside.push(request.url()); });
  await openInApp(page, note());

  const dialog = await askFor(page, "javascript:alert(1)");
  await expect(dialog.getByRole("textbox")).toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("textbox").fill(`https://youtu.be/${ID}?t=1m30s`);
  await dialog.getByRole("button", { name: "入れる", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(frames(page)).toHaveCount(1);
  const play = frames(page).getByRole("button", { name: "再生" });
  await expect(play).toBeVisible();

  // Only the address and where it starts are kept, beside a frame which any reader draws with the address.
  const { shapes, rows } = await file(page);
  const frame = shapes.find(s => s.type === "geo")!;
  expect(rows).toEqual({ [frame.id]: { url: `https://www.youtube.com/watch?v=${ID}`, start: 90 } });
  expect(frame.props).toMatchObject({ w: 480, h: 270, label: `YouTube  https://www.youtube.com/watch?v=${ID}&t=90s` });
  // The frame is on the page that is seen, inside the paper.
  const box = await shape(page, frame.id), canvas = await page.locator(".editor-canvas").boundingBox();
  expect(box.y).toBeGreaterThan(canvas!.y);
  expect(box.y + box.height).toBeLessThan(canvas!.y + canvas!.height);

  // With the pencil, the button is part of the paper (see the last test); with the lasso it is pressed as any button.
  await button(page, "なげなわ").click();
  await play.click();
  const [started] = await videoMessages(page);
  expect(started).toMatchObject({ operation: "play", id: frame.id, url: `https://www.youtube-nocookie.com/embed/${ID}?playsinline=1&autoplay=1&rel=0&start=90`,
    link: `https://www.youtube.com/watch?v=${ID}&t=90s` });
  // Over the frame, where it is on the screen.
  const over = await shape(page, frame.id);
  expect(Math.abs(started.rect!.x - over.x)).toBeLessThan(2);
  expect(Math.abs(started.rect!.width - over.width)).toBeLessThan(2);
  await expect(frames(page)).toHaveAttribute("data-video-state", "playing");

  // Zoomed, the player follows the frame. Taken away, it stops.
  await button(page, "その他").click();
  await page.locator(".notebook-pop").getByRole("button", { name: "拡大" }).click();
  await button(page, "その他").click();
  await expect(page.locator(".notebook-pop")).toBeHidden();
  await expect.poll(async () => (await videoMessages(page)).some(m => m.operation === "move" && m.rect!.width > started.rect!.width + 10)).toBe(true);
  await frames(page).getByRole("button", { name: "止める" }).click();
  await expect(frames(page)).not.toHaveAttribute("data-video-state", /./);
  expect((await videoMessages(page)).at(-1)).toMatchObject({ operation: "stop" });

  // The app could not play it: the reason, and the site.
  await play.click();
  await page.evaluate(id => window.dispatchEvent(new CustomEvent("sigma-video", { detail: { id, state: "failed", reason: "offline" } })), frame.id);
  await expect(frames(page).getByRole("status")).toHaveText("オフラインのため再生できません");
  await frames(page).getByRole("button", { name: "YouTube で開く" }).click();
  expect((await videoMessages(page)).at(-1)).toMatchObject({ operation: "open", link: `https://www.youtube.com/watch?v=${ID}&t=90s` });
  // Stopped by the app, as when the frame left the screen.
  await play.click();
  await page.evaluate(id => window.dispatchEvent(new CustomEvent("sigma-video", { detail: { id, state: "stopped" } })), frame.id);
  await expect(frames(page).getByRole("button", { name: "再生" })).toBeVisible();

  // The page itself never loads anything of the sites, nor puts a frame of them in.
  expect(outside).toEqual([]);
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("貼り付けた URL は、YouTube と Vimeo なら動画の枠、ほかは名前の付いたリンクの枠になり、複製・取り消し・読み直しで残る", async ({ page }) => {
  await openInApp(page, note());
  await paste(page, `https://www.youtube.com/shorts/${ID}`);
  await expect(frames(page)).toHaveCount(1);
  await page.locator(".editor-canvas").evaluate(el => el.scrollBy({ top: 320 }));
  await paste(page, "https://vimeo.com/76979871#t=30s");
  await page.locator(".editor-canvas").evaluate(el => el.scrollBy({ top: 320 }));
  await paste(page, "https://example.com/notes/limits");
  await expect(frames(page)).toHaveCount(3);
  await paste(page, "ただの文字");
  await expect(frames(page)).toHaveCount(3);
  await expect(frames(page).getByRole("button", { name: "example.com で開く" })).toBeVisible();
  let { rows, shapes } = await file(page);
  expect(Object.values(rows)).toEqual([{ url: `https://www.youtube.com/watch?v=${ID}` }, { url: "https://vimeo.com/76979871", start: 30 }, { url: "https://example.com/notes/limits" }]);
  const link = shapes.find(s => rows[s.id]?.url.startsWith("https://example.com"))!;
  expect(link.props).toMatchObject({ w: 360, h: 56, label: "example.com  https://example.com/notes/limits" });

  // A link opens in Safari, through the app.
  await button(page, "なげなわ").click();
  await frames(page).getByRole("button", { name: "example.com で開く" }).click();
  expect((await videoMessages(page)).at(-1)).toMatchObject({ operation: "open", link: "https://example.com/notes/limits" });

  // A copy of the frame plays the same video. Undo takes it away again.
  const vimeo = shapes.find(s => rows[s.id]?.url.includes("vimeo"))!;
  const at = await shape(page, vimeo.id);
  await stylus(page, [[at.x + 3, at.y + at.height - 12]]);
  await page.locator(".notebook-actions").getByRole("button", { name: "複製", exact: true }).click();
  await expect(frames(page)).toHaveCount(4);
  ({ rows } = await file(page));
  expect(Object.values(rows).filter(r => r.url === "https://vimeo.com/76979871")).toHaveLength(2);
  await button(page, "取り消す").click();
  await expect(frames(page)).toHaveCount(3);

  // Opened again, the frames are there as they were.
  const { doc } = await file(page);
  await openAgain(page, doc, "app2");
  await expect(frames(page)).toHaveCount(3);
});

test("ペンで書いているときは、枠のボタンの上にも書け、指で押すと再生する", async ({ page }) => {
  await openInApp(page, note());
  await paste(page, `https://youtu.be/${ID}`);
  const play = frames(page).getByRole("button", { name: "再生" });
  await expect(play).toBeVisible();
  const { x, y, width, height } = (await play.boundingBox())!;
  const before = (await file(page)).shapes.length;
  await pencil(page, [[x - 20, y + height / 2], [x + width / 2, y + height / 2], [x + width + 20, y + height / 2]]);
  await expect.poll(async () => (await file(page)).shapes.length).toBe(before + 1);
  expect(await videoMessages(page)).toEqual([]);
  // A finger presses it.
  await play.dispatchEvent("pointerup", { pointerType: "touch", bubbles: true });
  await expect.poll(async () => (await videoMessages(page)).map(m => m.operation)).toEqual(["play"]);
});
