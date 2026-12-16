import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { openMaterial } from "./open-material";

/**
 * With a figure selected, a click on the text gave the text its focus only two frames later, after the figure layer
 * had gone back to text mode. What was typed in those frames went to the layer and was lost (item 400): 0.07 to 0.2 s
 * with the CPU at a sixth of its speed, and on Windows CI a "Z" did not arrive. The text now has the focus and the
 * caret at the click at once. Here the keys are pressed right after the click, with the CPU slowed down six times.
 */
const ROOT = path.resolve(__dirname, "../..");
const RECT: OverlayShape = {
  id: "rect_on_page", type: "geo", x: 600, y: 300,
  props: { w: 120, h: 80, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
} as OverlayShape;
const DOCUMENT: SigmaDocument = {
  ...createBlankDocument("図から本文をクリックしてすぐ打つ"),
  content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "本文" }] }],
  pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [RECT] } } },
};
const TYPED = "Zxy";

test("keys pressed right after a click from a figure into the text are all kept", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-text-after-figure-click-"));
  await mkdir(path.join(profile, "data"), { recursive: true });
  await writeFile(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...env, SIGMA_STUDIO_USER_DATA_DIR: profile } });
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    });
    const fileId = (await page.evaluate((input) => window.desktopAPI!.storage.createFileFromDocument({ document: input }), DOCUMENT)).file.fileId;
    await openMaterial(page, fileId);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body).toHaveText("本文");
    const cpu = await page.context().newCDPSession(page);

    for (const round of [1, 2, 3]) {
      await test.step(`round ${round}`, async () => {
        await grabShapeFromBody(page, page.locator(`[data-overlay-shape-id="${RECT.id}"]`).first());
        await expect(page.locator(`.overlay-canvas-editor .overlay-shape.selected[data-overlay-shape-id="${RECT.id}"]`)).toBeVisible();
        const text = (await body.boundingBox())!;
        await cpu.send("Emulation.setCPUThrottlingRate", { rate: 6 });
        try {
          // Right of the words, on their line: the caret goes to the end. No wait between the click and the keys.
          await page.mouse.click(text.x + text.width - 4, text.y + text.height / 2);
          await page.keyboard.type(TYPED);
        } finally {
          await cpu.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        }
        await expect(body).toHaveText(`本文${TYPED.repeat(round)}`);
        await expect(page.locator(".overlay-selection-box .overlay-resize-handle")).toHaveCount(0);
      });
    }
    await page.screenshot({ path: testInfo.outputPath("text-after-figure-click.png") });
    const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);
    await expect.poll(async () => JSON.stringify((await saved())?.content), { timeout: 30_000 }).toContain(`本文${TYPED.repeat(3)}`);
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
