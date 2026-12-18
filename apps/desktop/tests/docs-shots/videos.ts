import { expect, type Locator, type Page } from "@playwright/test";
import { boxOf, openDocument, resetClock, scrollToTop, type Session } from "./harness";
import { finishedSample } from "./fixtures";
import { dropSampleMaterial, toWorkspace } from "./library";
import { menuButton, toolbarButton } from "./scenes/editor";
import { shareButton, signIn, stubSharing } from "./scenes/sharing";

/**
 * The short operation videos of the README (`docs/images/videos/`). Each clip is one operation, played at
 * a hand's pace, from a state set up off camera. The recording runs from launch to close; `film` marks
 * where the clip starts and ends, and `scripts/encode-docs-videos.mjs` cuts it out and makes the GIF.
 */
export type Clip = {
  /** File name without extension: `<name>.webm` is recorded, `<name>.gif` is made from it. */
  name: string;
  /** What the clip shows (the README's caption). */
  shows: string;
  /** Sets the window up off camera, then films the operation with `film`. */
  run: (session: Session, film: Film) => Promise<void>;
};

/** Runs `action` on camera: the clip is the time between its start and its end. */
export type Film = (action: () => Promise<void>) => Promise<void>;

/** Pauses so the viewer can read the screen. */
const hold = (page: Page, ms = 900) => page.waitForTimeout(ms);

/** Where the pointer is: `glide` starts from here. */
const pointers = new WeakMap<Page, { x: number; y: number }>();

/** Moves the pointer to `point` the way a hand does: easing in and out, over about `ms`. */
async function glide(page: Page, point: { x: number; y: number }, ms = 600): Promise<void> {
  const from = pointers.get(page) ?? point;
  const steps = Math.max(2, Math.round(ms / 20));
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.mouse.move(from.x + (point.x - from.x) * eased, from.y + (point.y - from.y) * eased);
    await page.waitForTimeout(20);
  }
  pointers.set(page, point);
}

/** Puts the pointer at `point` without showing the move (before filming). */
export async function placePointer(page: Page, point: { x: number; y: number }): Promise<void> {
  await page.mouse.move(point.x, point.y);
  pointers.set(page, point);
}

const centre = async (target: Locator) => {
  const box = await boxOf(target);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Glides to `target`, rests a moment on it, and clicks. */
async function press(page: Page, target: Locator, options: { button?: "left" | "right" } = {}): Promise<void> {
  const point = await centre(target);
  await glide(page, point);
  await hold(page, 250);
  await page.mouse.click(point.x, point.y, options);
}

async function typeSlowly(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text, { delay: 90 });
}

/**
 * Videos do not show the pointer. This draws one (and a ring on each click) into the page, following
 * the real mouse events, so the viewer sees where the hand goes.
 */
export function drawPointer(): void {
  const install = () => {
    if (document.querySelector("[data-docs-video-pointer]")) return;
    const pointer = document.createElement("div");
    pointer.dataset.docsVideoPointer = "";
    pointer.style.cssText = "position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:2147483647;transform:translate(-100px,-100px);";
    pointer.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 14 L10.5 20.5 L13 19.3 L10 13 L16 13 Z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    document.documentElement.append(pointer);
    addEventListener("mousemove", (event) => { pointer.style.transform = `translate(${event.clientX - 3}px,${event.clientY - 2}px)`; }, true);
    addEventListener("mousedown", (event) => {
      const ring = document.createElement("div");
      ring.style.cssText = `position:fixed;left:${event.clientX - 16}px;top:${event.clientY - 16}px;width:32px;height:32px;border-radius:50%;border:3px solid rgba(242,138,24,.9);pointer-events:none;z-index:2147483646;transition:transform .35s ease-out,opacity .35s ease-out;`;
      document.documentElement.append(ring);
      requestAnimationFrame(() => { ring.style.transform = "scale(1.6)"; ring.style.opacity = "0"; });
      setTimeout(() => ring.remove(), 450);
    }, true);
  };
  if (document.documentElement) install();
  else addEventListener("DOMContentLoaded", install);
}

/** The paper's top-left corner plus (`dx`, `dy`), in window pixels. */
async function paperSpot(page: Page, dx: number, dy: number): Promise<{ x: number; y: number }> {
  const paper = await boxOf(page.locator(".page-flow").first());
  return { x: paper.x + dx, y: paper.y + dy };
}

export const CLIPS: readonly Clip[] = [
  {
    name: "create-and-math",
    shows: "教材を作って、数式を入れる",
    run: async (session, film) => {
      const { page } = session;
      await dropSampleMaterial(page);
      await openDocument(session, finishedSample());
      await toWorkspace(page);
      await resetClock(session);
      await film(async () => {
        await hold(page);
        const sidebar = page.getByRole("complementary", { name: "ワークスペース" });
        await press(page, sidebar.getByRole("button", { name: "新規", exact: true }));
        await press(page, page.getByRole("menu", { name: "新規" }).getByRole("menuitem", { name: "新しい教材" }));
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await press(page, dialog.getByRole("textbox").first());
        await page.keyboard.press("ControlOrMeta+a");
        await typeSlowly(page, "二次関数の軸");
        await hold(page, 400);
        await press(page, dialog.getByRole("button", { name: "作成して開く" }));
        const editor = page.locator(".page-flow .ProseMirror").first();
        await expect(editor).toBeVisible({ timeout: 60_000 });
        await hold(page);
        await press(page, editor);
        await page.keyboard.insertText("放物線 ");
        await hold(page, 300);
        await press(page, toolbarButton(page, "数式"));
        await expect(page.locator("math-field").last()).toBeFocused();
        await typeSlowly(page, "y=ax^2");
        await page.keyboard.press("ArrowRight");
        await typeSlowly(page, "+bx+c");
        await page.keyboard.press("Enter");
        await page.keyboard.insertText(" の軸は ");
        await hold(page, 300);
        // ⌃M starts a formula from the keyboard; ⌃/ makes a fraction (the denominator first).
        await page.keyboard.press("Control+m");
        await expect(page.locator("math-field").last()).toBeFocused();
        await typeSlowly(page, "x=-");
        await page.keyboard.press("Control+/");
        await typeSlowly(page, "2a");
        await page.keyboard.press("ArrowUp");
        await typeSlowly(page, "b");
        await page.keyboard.press("Enter");
        await hold(page, 400);
        await glide(page, { x: 1400, y: 800 });
        await hold(page, 1500);
      });
    },
  },
  {
    name: "shape-menu",
    shows: "図形を描いて、右クリックのメニューで操作する",
    run: async (session, film) => {
      const { page } = session;
      await openDocument(session, finishedSample());
      await scrollToTop(page);
      await film(async () => {
        await hold(page);
        await press(page, toolbarButton(page, "図形"));
        const shapes = page.getByRole("menu").or(page.getByRole("dialog")).last();
        await expect(shapes).toBeVisible();
        await hold(page, 400);
        await press(page, shapes.getByRole("menuitem", { name: "四角形", exact: true }));
        const from = await paperSpot(page, 140, 420);
        const to = await paperSpot(page, 360, 540);
        await glide(page, from);
        await page.mouse.down();
        await glide(page, to, 1200);
        await page.mouse.up();
        await hold(page);
        const fill = page.getByRole("button", { name: /塗りつぶし/ }).and(page.locator(":not(header *)")).first();
        await press(page, fill);
        await press(page, page.getByRole("dialog").last().getByRole("option", { name: "#94c8f5" }).first());
        await page.keyboard.press("Escape");
        await hold(page);
        const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        await glide(page, middle);
        await page.mouse.click(middle.x, middle.y, { button: "right" });
        const menu = page.getByRole("menu").last();
        await expect(menu).toBeVisible();
        await hold(page, 900);
        await press(page, menu.getByRole("menuitem", { name: /^複製/ }).first());
        await hold(page, 1500);
      });
    },
  },
  {
    name: "pdf-export",
    shows: "PDF に書き出す",
    run: async (session, film) => {
      const { page } = session;
      await openDocument(session, finishedSample());
      await scrollToTop(page);
      await film(async () => {
        await hold(page);
        await press(page, menuButton(page, "ファイル"));
        const file = page.getByRole("menu", { name: "ファイル" });
        await expect(file).toBeVisible();
        const exportItem = file.getByRole("menuitem", { name: "エクスポート", exact: true }).first();
        const exportAt = await centre(exportItem);
        // Down the menu first, then onto the item: a diagonal would leave the menu.
        await glide(page, { x: (await boxOf(exportItem)).x + 20, y: exportAt.y });
        await glide(page, exportAt, 300);
        const pdfItem = page.getByRole("menuitem", { name: "PDFを書き出し", exact: true });
        await expect(pdfItem).toBeVisible();
        await hold(page, 400);
        await glide(page, { x: (await boxOf(pdfItem)).x + 20, y: exportAt.y }, 300);
        await press(page, pdfItem);
        const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
        await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
        await hold(page, 2000);
        // Saving opens the system's save dialog, which the video cannot show: rest on the button instead.
        await glide(page, await centre(preview.getByRole("button", { name: "PDF保存", exact: true })), 900);
        await hold(page, 2500);
      });
    },
  },
  {
    name: "share-invite",
    shows: "教材を共有して、招待リンクを作る",
    run: async (session, film) => {
      const { page, app } = session;
      await signIn(session);
      const document = finishedSample();
      await stubSharing(app, document.metadata.title);
      await openDocument(session, document);
      await scrollToTop(page);
      await film(async () => {
        await hold(page, 1400);
        await press(page, shareButton(page));
        const dialog = page.getByRole("dialog").filter({ hasText: "を共有" });
        await expect(dialog.getByText("sato@example.jp")).toBeVisible();
        await hold(page, 1800);
        await press(page, dialog.getByRole("button", { name: "招待リンクを作成" }));
        await expect(dialog.getByRole("textbox", { name: "招待リンク・コード" })).toBeVisible();
        await hold(page, 1500);
        // Copying would write to this PC's clipboard: rest on the button instead.
        await glide(page, await centre(dialog.getByRole("button", { name: "招待リンクをコピー" })));
        await hold(page, 2500);
      });
    },
  },
];
