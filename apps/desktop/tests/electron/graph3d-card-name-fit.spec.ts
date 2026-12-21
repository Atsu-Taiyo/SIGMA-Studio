import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { OverlayShape } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { scrollToTop } from "../docs-shots/harness";
import { shortDocument } from "../docs-shots/library";
import { clipping } from "./control-fit-measure";
import { openForParity } from "./pdf-parity-session";
import { handleSessionPrompts } from "./session-prompts";

const APP_ROOT = path.resolve(__dirname, "../..");

/**
 * The name on a 3D figure's parameter card is one line that ends in "…" (DESIGN.md > Typography >
 * Overflow). The layout audit found it spilling past the card. Runs with the other 3D specs (macOS and
 * Windows); `control-fit.spec.ts` has the other controls.
 */
test.use({ trace: "off", screenshot: "off" });

const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));
// Opened like the other 3D and PDF specs: closing waits at most 15s, then the app is stopped.
let close: (() => Promise<void>) | undefined;

test.afterEach(async () => {
  await close?.();
  close = undefined;
});

test("a 3D parameter's long name ends in an ellipsis inside its card", async () => {
  test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
  test.setTimeout(180_000);

  const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
  const longName = "回転体を切る平面の高さを動かしたときの断面の面積の変化を調べるための値";
  spec.parameters = spec.parameters.map((parameter) => ({ ...parameter, label: longName }));
  const material = shortDocument("3D教材", "回転体の断面を動かします。");
  const shape: OverlayShape = {
    id: "fit_graph3d", type: "graph3dShape", x: 0, y: 0,
    anchor: { type: "block", blockId: "p_body", dx: 40, dy: 24 },
    props: { w: 260, h: 200, spec },
  } as OverlayShape;
  material.pageLayout = { ...material.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [shape] } } };
  const session = await openForParity(material, "p_body");
  close = session.close;
  const { page } = session;
  await handleSessionPrompts(page);
  await scrollToTop(page);
  const figure = page.locator(".overlay-shape-graph3dShape").first();
  await expect(figure).toBeVisible();
  const box = (await figure.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const name = page.getByRole("dialog").last().locator("strong").filter({ hasText: longName.slice(0, 6) }).first();
  await expect(name).toBeVisible();
  const measured = await clipping(name);
  expect(measured.overflowing, "the name is longer than the card").toBe(true);
  expect(measured.ellipsis).toBe(true);
  expect(measured.clientHeight).toBeGreaterThan(0);
  expect(measured.cut).toBeLessThanOrEqual(0.5);
  expect(measured.right).toBeLessThanOrEqual(measured.parentRight + 0.5);

  // Opening the figure takes its picture. Quitting while that is still going kept the app from closing on
  // the Linux and Windows CI runners (it closed when the test had waited 15s), so the settings are closed and
  // the picture is waited for in the saved material, as the other 3D specs do, before the app is closed.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "3D教材の設定" })).toHaveCount(0);
  const title = (await page.locator('.page-flow [data-sigma-doc-id="h_title"]').first().boundingBox())!;
  await page.mouse.click(title.x + 20, title.y + title.height / 2);
  await expect.poll(() => page.evaluate(async (docTitle) => {
    const { storage } = window.desktopAPI!;
    const file = (await storage.listFiles()).find((candidate) => candidate.title === docTitle)!;
    const { shapes, assets } = (await storage.loadDocument(file.fileId))!.pageLayout!.overlay!.overlaySnapshot!;
    const figure = shapes.find((candidate) => candidate.id === "fit_graph3d");
    if (figure?.type !== "graph3dShape") return false;
    const src = (assets[figure.props.previewAssetId ?? ""]?.props as { src?: string } | undefined)?.src;
    return Boolean(src?.startsWith("data:image/") && figure.props.previewSourceHash?.startsWith("v2:"));
  }, material.metadata.title), { timeout: 120_000 }).toBe(true);
});
