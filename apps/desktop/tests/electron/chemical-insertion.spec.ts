import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, test, type Locator, type Page } from "@playwright/test";
import JSZip from "jszip";
import { chemicalTemplates } from "@/features/chemistry/catalog";
import { checkMolecule } from "@/features/chemistry/check-molecule";
import { hydride } from "@/features/chemistry/structures";
import { isValidOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { exportFile } from "./export-file";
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

test("chemistry picker insertion and whole-diagram editing", async ({}, info) => {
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

test("build phenol and ammonium on screen and preserve the edited diagrams in Sigma, PDF and TeX", async ({}, info) => {
  test.setTimeout(180_000);
  const doc = chemistryParityMaterial();
  doc.metadata.title = "構造式の編集";
  doc.content = [{ type: "paragraph", id: "intro", children: [{ type: "text", text: "構造式と電子式" }] }];
  const ammonia = hydride("N", 3);
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
    type: "chemicalStructureShape", id: "ammonia", x: 100, y: 140, props: { w: 210, h: 160, spec: ammonia },
  }] } };
  const { app, page, close } = await openForParity(doc, "intro");
  try {
    const shot = async (name: string) => {
      await page.mouse.move(5, 5);
      await page.screenshot({ path: info.outputPath(`chemistry-${name}.png`), animations: "disabled" });
    };
    await page.getByRole("button", { name: "挿入", exact: true }).click();
    await page.getByRole("menuitem", { name: "構造式", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "化学構造式を挿入" });
    await picker.getByRole("searchbox").fill("ベンゼン");
    await picker.getByRole("button", { name: "ベンゼン", exact: true }).click();
    const shapes = page.locator(".overlay-shape-chemicalStructureShape");
    await expect(shapes).toHaveCount(2);
    const ring = shapes.filter({ hasNotText: "N" });
    const editor = page.getByRole("dialog", { name: "構造式を編集" });
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    const diagram = editor.locator(".chemical-structure-svg");
    const field = editor.getByRole("textbox", { name: "元素・原子団" });
    await ring.dblclick();
    await button("頂点 1").click();
    await expect(field).toBeFocused();
    // A vertical SVG line has a zero-width bounding box. Check the endpoint and the painted guide.
    const guide = editor.locator("line[stroke-dasharray]");
    await expect(editor.locator("line[stroke-dasharray] + circle")).toBeVisible();
    expect(await guide.evaluate(line => Number(line.getAttribute("y2")) - Number(line.getAttribute("y1")))).toBeLessThan(0);
    await page.keyboard.type("OH");
    await shot("01-direction");
    await page.keyboard.press("Enter");
    await expect(diagram).toHaveText("OH");
    await expect(diagram.locator("line")).toHaveCount(10);
    await shot("02-phenol");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(diagram).toHaveText("");
    await button("頂点 1").click();
    await button("OH").click();
    await expect(diagram).toHaveText("OH");
    // Change the new bond with the double bond tool. Undo the deletion and the order change separately.
    await button("二重結合").click();
    await button("結合 7（1 本）").click();
    await expect(button("結合 7（2 本）")).toBeVisible();
    await page.keyboard.press("Delete");
    await expect(diagram.locator("line")).toHaveCount(9);
    await button("元に戻す").click();
    await expect(diagram.locator("line")).toHaveCount(11);
    await button("元に戻す").click();
    await button("適用").click();
    await expect(ring.locator(".chemical-structure-svg")).toHaveText("OH");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(ring.locator(".chemical-structure-svg")).toHaveText("");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(ring.locator(".chemical-structure-svg")).toHaveText("OH");

    const nitrogen = shapes.filter({ hasText: "N" });
    await grabShapeFromBody(page, nitrogen);
    await nitrogen.click({ button: "right" });
    await page.getByRole("menuitem", { name: "構造式を編集" }).click();
    await button("原子 1 N").click();
    await page.keyboard.type("H");
    await page.keyboard.press("Enter");
    await expect(diagram).toHaveText("NHHHH");
    await button("原子 1 N").click();
    await button("電荷と電子").click();
    await button("括弧の外の電荷を増やす").click();
    await expect(diagram).toHaveText("NHHHH+");
    await shot("03-ammonium");
    await button("括弧の外の電荷を増やす").click();
    await expect(diagram).toHaveText("NHHHH2+");
    await button("括弧の外の電荷を減らす").click();
    await button("適用").click();
    await expect(nitrogen.locator(".chemical-structure-svg")).toHaveText("NHHHH+");
    await shot("04-applied");

    const file = info.outputPath("chemistry-edited.sigma");
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "エクスポート" }).hover();
    await page.getByRole("menuitem", { name: "sigmaファイルをエクスポート", exact: true }).click();
    await expect(page.getByText(/^保存しました: /)).toBeVisible();
    const saved = JSON.parse(readFileSync(file, "utf8")) as SigmaDocument;
    expect(isValidOverlaySnapshot(saved.pageLayout?.overlay?.overlaySnapshot)).toBe(true);
    const edited = saved.pageLayout!.overlay!.overlaySnapshot!.shapes;
    expect(edited).toHaveLength(2);
    for (const shape of edited) {
      if (shape.type !== "chemicalStructureShape") throw new Error("Expected a chemical structure");
      const ion = shape.id === "ammonia";
      expect(checkMolecule(shape.props.spec, ion ? "NH4" : "C6H6O", ion ? 1 : 0)).toEqual([]);
      if (ion) expect(shape.props).toMatchObject({ w: 210, h: 160, spec: { brackets: [{ kind: "ion", charge: 1 }] } });
    }
    const pdf = info.outputPath("chemistry-edited.pdf");
    const tex = info.outputPath("chemistry-edited.zip");
    await exportFile(app, page, "PDF", pdf);
    await exportFile(app, page, "TeX", tex);
    const project = await JSZip.loadAsync(readFileSync(tex));
    const printed = (await inspectPdf(readFileSync(pdf))).pages[0];
    const artwork = (await inspectPdf(await project.file("artwork.pdf")!.async("nodebuffer"))).pages[0];
    for (const output of [printed, artwork]) {
      const text = output.fullText.replace(/\s/gu, "");
      expect(text).toContain("OH");
      expect(text).toContain("NHHHH+");
    }
    // Only the paragraph at the top is rebuilt as editable TeX.
    const pixels = (image: NonNullable<typeof printed.image>) =>
      Buffer.from(image.rgba.buffer, image.rgba.byteOffset, image.rgba.byteLength).subarray(image.width * 4 * 125);
    expect(pixels(printed.image!).equals(pixels(artwork.image!))).toBe(true);
  } finally {
    await close();
  }
});

test("a CLI-created material prints the chemical diagrams shown in the editor", async ({}, info) => {
  test.skip(process.platform !== "darwin", "CLI on macOS");
  test.setTimeout(180_000);
  const cli = path.resolve(__dirname, "../../dist-cli/sigma.cjs");
  const file = info.outputPath("chemistry-cli.sigma");
  const output = info.outputPath("chemistry-cli.pdf");
  const run = (...args: string[]) => {
    const stdout = execFileSync(process.execPath, [cli, "local", ...args], {
      encoding: "utf8",
      timeout: 90_000, maxBuffer: 8 * 1024 * 1024,
    });
    const response = JSON.parse(stdout);
    expect(response.ok, stdout).toBe(true);
    return response.data;
  };
  const seed = chemistryParityMaterial();
  seed.metadata.title = "構造式と電子式";
  seed.content = [{ id: "molecules", type: "paragraph", children: [{ type: "text", text: "フェノール・アンモニウムイオン・水の電子式・臭素・イオンの電子式" }] }];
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
    { templateId: "ammoniumDots", x: 120, y: 650 }, { templateId: "hydroxideDots", x: 420, y: 650 },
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

    // Exercise the same editor on a CLI/MCP figure after it has crossed the file boundary.
    const page = session.page;
    const water = page.locator(".overlay-shape-chemicalStructureShape").filter({ hasText: /^OHH$/u });
    const waterId = await water.getAttribute("data-overlay-shape-id");
    await grabShapeFromBody(page, water);
    await water.dblclick();
    const editor = page.getByRole("dialog", { name: "構造式を編集" });
    const part = (name: string) => editor.getByRole("button", { name, exact: true });
    await part("原子 1 O").click();
    await part("電荷と電子").click();
    const dots = editor.locator(".chemical-structure-svg circle");
    for (const count of [6, 7, 8]) {
      await part("上の電子点").click();
      await expect(dots).toHaveCount(count);
    }
    // Remove one hydrogen and bracket the remaining OH as the hydroxide ion.
    await part("原子 3 H").click();
    await part("削除").click();
    await part("原子 1 O").click();
    await part("括弧の外の電荷を減らす").click();
    await expect(editor.locator(".chemical-structure-svg")).toHaveText("OH−");
    await page.mouse.move(5, 5);
    await page.screenshot({ path: info.outputPath("chemistry-05-hydroxide.png"), animations: "disabled" });
    await part("適用").click();
    const hydroxide = page.locator(`.overlay-shape-chemicalStructureShape[data-overlay-shape-id="${waterId}"]`);
    await expect(hydroxide.locator(".chemical-structure-svg")).toHaveText("OH−");
    await expect(hydroxide.locator("circle")).toHaveCount(8);
  } finally {
    await session.close();
  }
});

test("draw textbook molecules from a carbon, including both alanine configurations", async ({}, info) => {
  test.setTimeout(180_000);
  const doc = chemistryParityMaterial();
  doc.content = [{ type: "paragraph", id: "intro", children: [{ type: "text", text: "立体構造" }] }];
  const { page, close } = await openForParity(doc, "intro");
  try {
    await page.getByRole("button", { name: "挿入", exact: true }).click();
    await page.getByRole("menuitem", { name: "構造式", exact: true }).click();
    await page.getByRole("button", { name: "新しく描く", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "構造式を編集" });
    const svg = editor.locator(".chemical-structure-svg");
    let steps = 0;
    async function click(name: string) {
      await editor.getByRole("button", { name, exact: true }).click();
      steps++;
    }
    async function rename(label: string) {
      await click("ラベルを変更");
      await click(label);
    }
    async function add(label: string, angle: number) {
      await editor.getByRole("textbox", { name: "元素・原子団" }).fill(label);
      steps++;
      await click(`右から時計回りに${angle}°へ追加`);
    }
    async function progressShot(name: string) {
      await page.mouse.move(5, 5);
      await editor.screenshot({ path: info.outputPath(`chemistry-progress-${name}.png`), animations: "disabled" });
    }
    async function capture(name: string) {
      await expect(editor.locator('[role="status"]').filter({ hasText: "原子価" })).toHaveCount(0);
      await editor.screenshot({ path: info.outputPath(`chemistry-${name}-${steps}.png`), animations: "disabled" });
      await click("新しく描く");
      steps = 0;
    }
    await editor.screenshot({ path: info.outputPath("chemistry-start.png") });
    await rename("CH3");
    await add("CH2", 0);
    await editor.getByRole("textbox", { name: "元素・原子団" }).fill("OH");
    steps++;
    await editor.getByRole("button", { name: "右から時計回りに0°へ追加" }).hover();
    const ghost = editor.locator('svg > g[opacity="0.5"] text');
    await expect(ghost).toHaveCount(1);
    await expect(ghost).toHaveText("OH");
    expect(await ghost.evaluate(el => getComputedStyle(el).fontFamily))
      .toBe(await svg.locator("text").first().evaluate(el => getComputedStyle(el).fontFamily));
    await editor.screenshot({ path: info.outputPath("chemistry-drawing.png") });
    await click("右から時計回りに0°へ追加");
    await expect(svg).toHaveText("CH3CH2OH");
    await capture("ethanol");
    await add("CH3", 180);
    await click("原子 1 C");
    await add("OH", 0);
    await click("原子 1 C");
    await progressShot("acetic-acid");
    await click("二重結合");
    await add("O", 270);
    await expect(svg.locator("line")).toHaveCount(4);
    await capture("acetic-acid");
    for (const l of [true, false]) {
      await add("CH3", 180);
      await click("原子 1 C");
      await add("COOH", 0);
      await click("原子 1 C");
      await click(l ? "手前" : "奥");
      await add("NH2", 90);
      await click("原子 1 C");
      await progressShot(l ? "alanine-L" : "alanine-D");
      await click(l ? "奥" : "手前");
      await add("H", 270);
      await expect(svg.locator("polygon")).toHaveCount(1);
      await capture(l ? "alanine-L" : "alanine-D");
    }
    await click("6員環");
    for (let i = 1; i <= 6; i++) {
      await click(`原子 ${i} CH2`);
      await rename(i === 3 ? "O" : "CH");
    }
    for (const [i, label, angle] of [[1, "OH", 90], [2, "CH2OH", 270], [4, "OH", 270], [5, "OH", 90], [6, "OH", 270]] as const) {
      await click(`原子 ${i} CH`);
      await add(label, angle);
      if (i === 4) await progressShot("beta-glucose");
    }
    await click("太線");
    await click("結合 5（1 本）");
    await expect(svg.locator('line[stroke-width="5"]')).toHaveCount(1);
    await capture("manual-glucose");
    await click("ハース式");
    await expect(svg.locator('line[stroke-width="5"]')).toHaveCount(1);
    await capture("beta-glucose");
    await click("ベンゼン環");
    await click("原子 4 CH");
    await rename("C");
    await progressShot("toluene");
    await add("CH3", 0);
    await expect(svg.locator("line")).toHaveCount(10);
    await capture("toluene");
    await rename("CH3");
    await editor.getByRole("button", { name: "原子 1 CH3", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "表記の左右を入れ替える" }).click();
    await expect(svg).toHaveText("H3C");
    await click("新しく描く");
    await click("いす形");
    await click("原子 7 OH");
    await click("OHを上下に反転");
    await click("OHを上下に反転");
    await editor.screenshot({ path: info.outputPath("chemistry-chair.png") });
    await click("選択・移動");
    await click("結合 1（1 本）");
    await editor.screenshot({ path: info.outputPath("chemistry-bond.png") });
    await editor.getByRole("button", { name: "原子 1 CH", exact: true }).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "複製" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("chemistry-context.png") });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 650, height: 780 });
    await click("拡大");
    await editor.screenshot({ path: info.outputPath("chemistry-narrow.png") });
  } finally {
    await close();
  }
});
