import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { chemicalTemplates } from "@/features/chemistry/catalog";
import { chemistryParityMaterial } from "./pdf-parity-fixtures";
import { openForParity } from "./pdf-parity-session";
import { captureEditorPages, chemistryComparison, comparePageImages, comparePageTextPositions, evaluatePageParity, inspectPdf, PAGE_PARITY_THRESHOLDS, waitForEditorSettled } from "./pdf-parity-metrics";

// Stitch actual rows from the scrollable picker, including the real fonts,
// captions and previews. No second rendering of the catalogue for review.
async function captureCatalogue(page: Page, grid: Locator, output: string) {
  const rows = await grid.evaluate(el => {
    const top = el.getBoundingClientRect().top;
    const byRow = new Map<number, number>();
    for (const child of el.children) {
      const rect = child.getBoundingClientRect();
      byRow.set(rect.top - top, rect.height);
    }
    return Array.from(byRow, ([y, height]) => ({ y, height }));
  });
  const width = Math.floor((await grid.boundingBox())!.width);
  const last = rows[rows.length - 1];
  const canvas = createCanvas(width, Math.ceil(last.y + last.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const { y, height } of rows) {
    const clip = await grid.evaluate((el, row) => {
      const scroller = el.parentElement!;
      scroller.scrollTop += el.getBoundingClientRect().top + row - scroller.getBoundingClientRect().top - 10;
      const rect = el.getBoundingClientRect();
      return { x: Math.floor(rect.left), y: Math.floor(rect.top + row) };
    }, y);
    const png = await page.screenshot({ clip: { ...clip, width, height: Math.ceil(height) }, animations: "disabled" });
    ctx.drawImage(await loadImage(png), 0, Math.round(y));
  }
  writeFileSync(output, canvas.toBuffer("image/png"));
}

async function drag(page: Page, target: Locator, dx: number, dy: number) {
  // Wait for a stable target that actually receives pointer events.
  await target.hover();
  const rect = (await target.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}

function diagramMetrics(diagram: Locator) {
  return diagram.evaluate(el => {
    const label = el.querySelector("text")!.getBoundingClientRect();
    const bond = el.querySelector("line")!.getBoundingClientRect();
    return { label: label.height, bond: Math.hypot(bond.width, bond.height) };
  });
}

test("chemistry picker release gate, insertion and whole-diagram editing", async ({}, info) => {
  test.setTimeout(150_000);
  const doc = chemistryParityMaterial();
  doc.metadata.title = "化学構造式";
  doc.content = [{ type: "paragraph", id: "intro", children: [{ type: "text", text: "芳香族化合物の構造式" }] }];
  const { page, close } = await openForParity(doc, "intro");
  try {
    await page.getByRole("button", { name: "挿入", exact: true }).click();
    const menu = page.getByRole("menu", { name: "挿入", exact: true });
    await expect(menu).toBeVisible();
    const entry = menu.getByRole("menuitem", { name: "構造式", exact: true });
    if (process.env.NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW !== "1") {
      await expect(entry).toHaveCount(0);
      await expect(page.getByRole("button", { name: "構造式", exact: true })).toHaveCount(0);
      return;
    }
    await entry.click();
    const picker = page.getByRole("dialog", { name: "化学構造式を挿入" });
    const grid = picker.locator("[data-chemical-templates]");
    const search = picker.getByRole("searchbox");
    await expect(grid.getByRole("button")).toHaveCount(chemicalTemplates.length);
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(5, 5);
    await page.screenshot({ path: info.outputPath("chemistry-templates.png"), animations: "disabled" });
    await captureCatalogue(page, grid, info.outputPath("chemistry-catalogue.png"));
    await search.fill("フェノール");
    await expect(grid.getByRole("button", { name: "フェノール", exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("chemistry-search.png"), animations: "disabled" });
    await search.press("Enter");
    await expect(picker).toHaveCount(0);
    const diagrams = page.locator(".overlay-shape-chemicalStructureShape");
    await expect(diagrams).toHaveCount(1);
    await expect(diagrams.locator(".chemical-structure-svg")).toHaveText("OH");
    await expect(diagrams.locator("line")).toHaveCount(10);
    await page.screenshot({ path: info.outputPath("chemistry-inserted.png"), animations: "disabled" });

    const start = (await diagrams.boundingBox())!;
    await drag(page, diagrams, 80, 40);
    await expect.poll(async () => (await diagrams.boundingBox())!.x).toBeGreaterThan(start.x + 30);
    // The selection toolbar opens below and right of the move's release
    // point, covering the lower-right handle on this small diagram.
    const before = await diagramMetrics(diagrams);
    await drag(page, page.locator(".overlay-resize-handle.ne"), 48, -62);
    await expect.poll(async () => (await diagrams.boundingBox())!.width).toBeGreaterThan(start.width + 15);
    const after = await diagramMetrics(diagrams);
    expect(after.label).toBeGreaterThan(before.label * 1.1);
    expect(after.bond).toBeGreaterThan(before.bond * 1.1);
    expect(after.label / before.label).toBeCloseTo(after.bond / before.bond, 1);
    const context = page.locator(".overlay-shape-context-menu");
    await diagrams.click({ button: "right" });
    await context.getByRole("menuitem", { name: "複製", exact: true }).click();
    await expect(diagrams).toHaveCount(2);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-studio:flush-overlay-changes")));
    await page.locator(".overlay-shape.selected").click({ button: "right" });
    await context.getByRole("menuitem", { name: "削除", exact: true }).click();
    await expect(diagrams).toHaveCount(1);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-studio:flush-overlay-changes")));
    await page.keyboard.press("ControlOrMeta+z");
    await expect(diagrams).toHaveCount(2);
  } finally {
    await close();
  }
});

test("a CLI-created material prints the chemical diagrams shown in the editor", async ({}, info) => {
  test.skip(process.platform !== "darwin" || process.env.NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW !== "1", "Preview CLI on macOS");
  test.setTimeout(180_000);
  const cli = path.resolve(__dirname, "../../dist-cli/sigma.cjs");
  const file = info.outputPath("chemistry-cli.sigma");
  const output = info.outputPath("chemistry-cli.pdf");
  const run = (...args: string[]) => {
    const stdout = execFileSync(process.execPath, [cli, "local", ...args], {
      encoding: "utf8", env: { ...process.env, NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW: undefined },
      timeout: 90_000, maxBuffer: 8 * 1024 * 1024,
    });
    const response = JSON.parse(stdout);
    expect(response.ok, stdout).toBe(true);
    return response.data;
  };
  const seed = chemistryParityMaterial();
  seed.metadata.title = "構造式と電子式";
  seed.content = [{ id: "molecules", type: "paragraph", children: [{ type: "text", text: "フェノール・アンモニウムイオン・水の電子式・臭素" }] }];
  const source = info.outputPath("seed.json");
  writeFileSync(source, JSON.stringify(seed));
  let expectedRevision = run("create", file, "--input-file", source).file.revision;
  const inputs = [
    { query: "石炭酸", x: 120, y: 160 }, { templateId: "ammonium", x: 420, y: 160 },
    { templateId: "waterDots", x: 120, y: 420 },
    { formula: "Br2", x: 420, y: 420, spec: {
      version: 1, width: 150, height: 60,
      nodes: [{ key: "a", label: "Br", x: 30, y: 30 }, { key: "b", label: "Br", x: 120, y: 30 }],
      bonds: [{ key: "ab", from: "a", to: "b", order: 1 }],
    } },
  ];
  for (const input of inputs) {
    expectedRevision = run("call", file, "insert_chemical_structure", "--input",
      JSON.stringify({ ...input, targetId: "molecules", expectedRevision })).revision;
  }
  run("pdf", file, output);
  const pdf = await inspectPdf(readFileSync(output));
  expect(pdf.pageCount).toBe(1);
  const session = await openForParity(JSON.parse(readFileSync(file, "utf8")), "molecules");
  try {
    expect(await waitForEditorSettled(session.page)).toBe(1);
    await expect(session.page.locator(".editor-canvas .page-canvas .chemical-structure-svg")).toHaveCount(inputs.length);
    const capture = await captureEditorPages(session.page, [0], { captureImages: true });
    const screen = capture.images.get(0)!;
    const printed = pdf.pages[0];
    const diff = comparePageImages(screen, printed.image!);
    const text = comparePageTextPositions(0, capture.textRuns.get(0) ?? [], printed.textItems);
    writeFileSync(info.outputPath("chemistry-cli-editor-pdf.png"), await chemistryComparison(screen, printed.image!, "Sigma CLI PDF"));
    writeFileSync(info.outputPath("chemistry-cli-diff.png"), diff.diffPng);
    expect(printed.fullText.replace(/\s/gu, "")).toContain("Br");
    expect(evaluatePageParity(diff, text, PAGE_PARITY_THRESHOLDS).failures).toEqual([]);
  } finally {
    await session.close();
  }
});
