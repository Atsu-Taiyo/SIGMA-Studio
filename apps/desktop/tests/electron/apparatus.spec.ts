import { expect, test } from "@playwright/test";
import type { OverlayShape } from "@/features/document";
import { chemistryParityMaterial } from "./pdf-parity-fixtures";
import { openForParity } from "./pdf-parity-session";

test("insert titration, resize the liquid with a group handle, save and reopen", async ({}, info) => {
  test.setTimeout(120_000);
  const doc = chemistryParityMaterial();
  doc.metadata.title = "中和滴定";
  doc.content = [{ type: "paragraph", id: "intro", children: [{ type: "text", text: "中和滴定の装置" }] }];
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes: [], assets: {} } };
  const { page, close } = await openForParity(doc, "intro");
  try {
    const files = await page.evaluate(() => window.desktopAPI!.storage.listFiles());
    const fileId = files.find(file => file.title === doc.metadata.title)!.fileId;
    const saved = () => page.evaluate(async id =>
      (await window.desktopAPI!.storage.loadDocument(id))?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], fileId);
    await page.getByRole("button", { name: "挿入", exact: true }).click();
    await page.getByRole("menuitem", { name: "実験装置", exact: true }).click();
    const category = (name: string) => page.getByRole("button", { name, exact: true });
    await category("粒子と結晶").click();
    await expect(page.getByRole("button", { name: "面心立方格子 を挿入", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "中和滴定 を挿入", exact: true })).toHaveCount(0);
    await category("ひな形").click();
    await page.locator(".material-library-toolbar input").fill("酸塩基滴定");
    const insert = page.getByRole("button", { name: "中和滴定 を挿入", exact: true }).first();
    await expect(insert).toBeVisible();
    const selected = category("ひな形");
    const settledColors = () => selected.evaluate(async button => {
      await Promise.all(button.getAnimations().map(animation => animation.finished));
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.color];
    });
    await page.mouse.move(0, 0);
    const colors = await settledColors();
    await selected.hover();
    expect(await settledColors()).toEqual(colors);
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: info.outputPath("apparatus-library.png") });
    await insert.click();
    const group = (shapes: OverlayShape[], name: string) => shapes.find(s => s.type === "group" && s.props.name === name);
    await expect.poll(async () => group(await saved(), "中和滴定")?.id).toBeTruthy();
    const original = await saved();
    expect(original.filter(s => !s.parentId)).toHaveLength(1);
    const flask = group(original, "三角フラスコ")!;
    const liquid = group(original.filter(s => s.parentId === flask.id), "液体")!;
    const fill = original.find(s => s.parentId === liquid.id && s.type === "line" && s.props.fillPattern)!;
    const polygon = page.locator(`.page-stack .overlay-shape[data-overlay-shape-id="${fill.id}"] polygon`);
    await expect(polygon).toBeVisible();
    await page.keyboard.press("Escape");
    // The selection card sits under the selected setup and, in a short window (the macOS runner's),
    // overlaps the bottom of the flask. Bring the liquid to the middle of the view so the clicks reach it.
    await polygon.evaluate(element => element.scrollIntoView({ block: "center", inline: "center" }));
    await page.screenshot({ path: info.outputPath("apparatus-before.png") });
    const before = (await polygon.boundingBox())!;
    const x = before.x + before.width / 2, y = before.y + before.height / 2;
    const hitShape = () => page.evaluate(([px, py]) =>
      document.elementFromPoint(px, py)?.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id"), [x, y]);
    // The point must reach the drawing (the selected group may answer for its parts), not the card.
    const drawn = original.map(s => s.id);
    // Enter the setup, then the flask. The next selection is the liquid group.
    expect(drawn).toContain(await hitShape());
    await page.mouse.dblclick(x, y);
    expect(drawn).toContain(await hitShape());
    await page.mouse.dblclick(x, y);
    const handle = page.locator(".overlay-selection-box .overlay-resize-handle.n").first();
    await expect(handle).toBeAttached();
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 14, { steps: 8 });
    await page.mouse.up();
    await page.screenshot({ path: info.outputPath("apparatus-resize.png") });
    const after = (await polygon.boundingBox())!;
    expect(after.height).toBeLessThan(before.height - 4);
    expect(Math.abs(after.width - before.width)).toBeLessThan(1);
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(async () => (await saved()).find(s => s.id === fill.id)).not.toEqual(fill);
    const changed = await saved();
    expect(changed.map(s => s.id)).toEqual(original.map(s => s.id));
    expect(changed.filter(s => s.parentId === flask.id && s.id !== liquid.id))
      .toEqual(original.filter(s => s.parentId === flask.id && s.id !== liquid.id));
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(polygon).toBeVisible({ timeout: 30_000 });
    expect((await polygon.boundingBox())!.height).toBeCloseTo(after.height, 0);
    expect((await saved()).find(s => s.id === fill.id)).toEqual(changed.find(s => s.id === fill.id));
    await page.screenshot({ path: info.outputPath("apparatus-reopened.png") });
  } finally { await close(); }
});
