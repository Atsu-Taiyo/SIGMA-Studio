import { expect } from "@playwright/test";
import type { OverlayShape } from "@/features/document";
import { boxOf, openDocument, scrollToTop } from "../harness";
import { shortDocument } from "../library";
import { openMenu } from "./editor";
import type { Scenes } from "./types";

/** The steps of `tests/electron/chemical-insertion.spec.ts` and `apparatus.spec.ts`, as pictures. */
export const chemistryScenes: Scenes = {
  chemistry: async (session) => {
    const { page } = session;
    const material = shortDocument("フェノールと中和滴定", "構造式と実験装置を入れます。");
    const fileId = await openDocument(session, material);
    await scrollToTop(page);

    const insert = await openMenu(page, "挿入");
    const entry = insert.getByRole("menuitem", { name: "構造式", exact: true });
    await session.shot("chem-insert-menu.jpg", { marks: [{ target: entry, label: "構造式", side: "right" }] });
    await entry.click();
    const picker = page.getByRole("dialog", { name: "化学構造式を挿入" });
    await expect(picker).toBeVisible();
    const search = picker.getByRole("searchbox");
    await search.fill("フェノール");
    const phenol = picker.locator("[data-chemical-templates]").getByRole("button", { name: "フェノール", exact: true });
    await expect(phenol).toBeVisible();
    await page.mouse.move(5, 5);
    await session.shot("chem-search.jpg", { marks: [{ target: search, label: "名前や分子式で探す", side: "bottom" }] });
    await search.press("Enter");
    await expect(picker).toHaveCount(0);
    const diagram = page.locator(".overlay-shape-chemicalStructureShape").first();
    await expect(diagram.locator(".chemical-structure-svg")).toBeVisible();
    await page.waitForTimeout(500);
    await session.shot("chem-inserted.jpg", { marks: [{ target: diagram, label: "挿入した構造式", side: "right", pad: 8 }] });

    await diagram.dblclick();
    const editor = page.getByRole("dialog", { name: "構造式を編集" });
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "頂点 1", exact: true }).click();
    await expect(editor.getByRole("textbox", { name: "元素・原子団" })).toBeFocused();
    await page.waitForTimeout(300);
    await session.shot("chem-edit.jpg", {
      marks: [
        { target: editor.getByRole("button", { name: "頂点 1", exact: true }), label: "① 原子を選ぶ", side: "left", pad: 6 },
        { target: editor.getByRole("textbox", { name: "元素・原子団" }), label: "② 元素を入れる", side: "bottom" },
      ],
    });
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");

    const menu = await openMenu(page, "挿入");
    await menu.getByRole("menuitem", { name: "実験装置", exact: true }).click();
    const titration = page.getByRole("button", { name: "中和滴定 を挿入", exact: true }).first();
    await expect(titration).toBeVisible();
    await page.mouse.move(5, 5);
    await session.shot("chem-apparatus.jpg", { marks: [{ target: titration, label: "中和滴定", side: "right", pad: 4 }] });
    await titration.click();

    const saved = () => page.evaluate(async (id) =>
      (await window.desktopAPI!.storage.loadDocument(id))?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], fileId) as Promise<OverlayShape[]>;
    const group = (shapes: OverlayShape[], name: string) => shapes.find((shape) => shape.type === "group" && (shape.props as { name?: string }).name === name);
    await expect.poll(async () => group(await saved(), "中和滴定")?.id).toBeTruthy();
    // It lands at the top of the page: move it below the text.
    const placed = await boxOf(page.locator(".overlay-selection-box").first());
    await page.mouse.move(placed.x + placed.width / 2, placed.y + placed.height / 2);
    await page.mouse.down();
    await page.mouse.move(placed.x + placed.width / 2 + 60, placed.y + placed.height / 2 + 120, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(1500);
    const shapes = await saved();
    const flask = group(shapes, "三角フラスコ")!;
    const liquid = group(shapes.filter((shape) => shape.parentId === flask.id), "液体")!;
    const fill = shapes.find((shape) => shape.parentId === liquid.id && shape.type === "line" && (shape.props as { fillPattern?: unknown }).fillPattern)!;
    await page.keyboard.press("Escape");
    const polygon = page.locator(`.page-stack .overlay-shape[data-overlay-shape-id="${fill.id}"] polygon`);
    await page.mouse.click(1450, 700);
    await scrollToTop(page);
    // A group has no element of its own: frame its drawn parts.
    const parts = shapes.filter((shape) => shape.type !== "group").map((shape) => shape.id);
    const whole = await page.evaluate((ids) => {
      const rects = ids.flatMap((id) => [...document.querySelectorAll(`.page-stack .overlay-shape[data-overlay-shape-id="${id}"]`)].map((element) => element.getBoundingClientRect()));
      const left = Math.min(...rects.map((rect) => rect.left)), top = Math.min(...rects.map((rect) => rect.top));
      return { x: left, y: top, width: Math.max(...rects.map((rect) => rect.right)) - left, height: Math.max(...rects.map((rect) => rect.bottom)) - top };
    }, parts);
    await page.mouse.move(5, 5);
    await session.shot("chem-titration.jpg", { marks: [{ target: whole, label: "中和滴定の装置", side: "right", pad: 8 }] });

    await polygon.evaluate((element) => element.scrollIntoView({ block: "center", inline: "center" }));
    const at = await boxOf(polygon);
    const x = at.x + at.width / 2, y = at.y + at.height / 2;
    // Into the setup, then the flask: the next selection is the liquid.
    await page.mouse.dblclick(x, y);
    await page.mouse.dblclick(x, y);
    const handle = page.locator(".overlay-selection-box .overlay-resize-handle.n").first();
    await expect(handle).toBeAttached();
    const grip = await boxOf(handle);
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 14, { steps: 8 });
    await page.mouse.up();
    await session.shot("chem-liquid.jpg", { marks: [{ target: await boxOf(handle), label: "上辺のつまみで液面を調整", side: "right", pad: 6 }] });
  },
};
