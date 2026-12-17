import { expect, test } from "@playwright/test";
import { chemistryParityMaterial } from "./pdf-parity-fixtures";
import { openForParity } from "./pdf-parity-session";

test("assemble, connect and reopen a neutralization titration by hand", async ({}, info) => {
  test.skip(process.env.NEXT_PUBLIC_SIGMA_APPARATUS_PREVIEW !== "1", "Requires the preview desktop build");
  test.setTimeout(150_000);
  const doc = chemistryParityMaterial();
  doc.metadata.title = "中和滴定";
  doc.content = [{ type: "paragraph", id: "intro", children: [{ type: "text", text: "中和滴定の装置" }] }];
  const { page, close } = await openForParity(doc, "intro");
  try {
    await page.getByRole("button", { name: "挿入", exact: true }).click();
    await page.getByRole("menuitem", { name: "実験装置", exact: true }).click();
    const stage = page.getByTestId("apparatus-stage");
    const inspector = page.getByTestId("apparatus-inspector");
    async function fill(name: string, value: string) {
      const input = inspector.getByLabel(name, { exact: true });
      await input.fill(value);
      await input.blur();
    }
    async function add(kind: string, x: number, y: number, height: number) {
      await page.getByTestId("apparatus-add-" + kind).click();
      await fill("横位置", String(x));
      await fill("縦位置", String(y));
      await fill("高さ", String(height));
    }
    await add("stand", 69, 34, 380);
    await add("burette", 232, 16, 269);
    await fill("ラベル", "NaOH");
    await fill("ラベル横位置", "72");
    await fill("ラベル縦位置", "-42");
    await inspector.getByRole("button", { name: "固定具", exact: true }).click();
    await add("erlenmeyer", 184, 290, 124);
    await fill("ラベル", "HCl");
    await fill("ラベル横位置", "88");
    await fill("ラベル縦位置", "39");
    await expect(stage.locator("[data-apparatus-part]")).toHaveCount(3);
    await expect(stage.locator("[data-apparatus-link]")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("assemble.png"), animations: "disabled" });
    await page.getByTestId("apparatus-apply").click();
    const diagram = page.locator(".overlay-shape-apparatusShape");
    await expect(diagram).toHaveCount(1);
    await expect(diagram).toContainText("NaOH");
    await expect(diagram).toContainText("HCl");
    await diagram.screenshot({ path: info.outputPath("titration.png") });

    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-studio:flush-overlay-changes")));
    await diagram.dblclick();
    await expect(stage).toBeVisible();
    const burette = stage.locator("rect[data-item]").nth(1);
    const arm = stage.locator("[data-apparatus-link] polyline").first();
    const grip = stage.locator("[data-apparatus-grip]");
    const expectGrippingGlass = async () => {
      const tube = (await burette.boundingBox())!;
      const band = (await grip.boundingBox())!;
      expect(band.x).toBeLessThan(tube.x);
      expect(band.x + band.width).toBeGreaterThan(tube.x + tube.width);
      expect(band.y).toBeGreaterThan(tube.y);
      expect(band.y + band.height).toBeLessThan(tube.y + tube.height);
    };
    await expectGrippingGlass();
    const before = await arm.getAttribute("points");
    const rect = (await burette.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + 30);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2 + 20, rect.y + 30, { steps: 6 });
    await page.mouse.up();
    await expect(arm).not.toHaveAttribute("points", before!);
    await expectGrippingGlass();
    await page.getByRole("dialog").getByRole("button", { name: "元に戻す", exact: true }).click();
    await expect(arm).toHaveAttribute("points", before!);
    await expectGrippingGlass();
    await fill("ラベル", "NaOH (aq)");
    await page.getByTestId("apparatus-apply").click();
    await expect(diagram).toContainText("NaOH (aq)");
    await page.keyboard.press("ControlOrMeta+s");
    const files = await page.evaluate(() => window.desktopAPI!.storage.listFiles());
    const fileId = files.find(file => file.title === doc.metadata.title)!.fileId;
    await expect.poll(() => page.evaluate(async id =>
      JSON.stringify((await window.desktopAPI!.storage.loadDocument(id))?.pageLayout?.overlay), fileId)).toContain("NaOH (aq)");
    await page.reload();
    await expect(diagram).toContainText("NaOH (aq)", { timeout: 30_000 });
    await expect(diagram.locator("[data-apparatus-link]")).toHaveCount(1);
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    // In text mode the page routes a click on visible glass to the overlay.
    const glass = (await diagram.locator("[data-apparatus-part]").nth(1).boundingBox())!;
    await page.mouse.click(glass.x + 5, glass.y + 42);
    await expect(diagram).toHaveClass(/selected/);
    await diagram.dblclick();
    for (const name of ["titration", "electrolysis", "daniell", "distillation", "waterDisplacement"]) {
      await page.getByTestId("apparatus-preset-" + name).click();
      if (name === "titration") await expectGrippingGlass();
      else await expect(grip).toHaveCount(0);
      await stage.screenshot({ path: info.outputPath(name + "-preview.png"), animations: "disabled" });
    }
    await page.getByRole("dialog").getByRole("button", { name: "キャンセル", exact: true }).click();
    await expect(diagram).toContainText("NaOH (aq)");
  } finally {
    await close();
  }
});
