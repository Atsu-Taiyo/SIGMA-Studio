import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
import { readPdf } from "../helpers/pdf-file";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { waitForPagedSurfaceSettled } from "./paged-surface";

const seed = (): SigmaDocument => ({
  version: "2.0", docId: "doc_papers", metadata: { title: "用紙" },
  content: [{ type: "paragraph", id: "body", children: [{ type: "text", text: "本文" }] }],
  pageLayout: getDefaultPageLayout("A4"),
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
});

/** The papers in the notebook's own menu. */
const papers = (page: Page) => page.locator(".notebook-pop").getByRole("radiogroup", { name: "用紙" });

test("choosing a notebook paper in Page setup saves a 2.2 material", async ({ page }) => {
  await installDesktopRuntimeMock(page, seed());
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "ページ設定" }).click();
  await page.locator("#page-background").click();
  await page.getByRole("option", { name: "五線譜" }).click();
  await page.getByRole("button", { name: "適用", exact: true }).click();
  await expect(page.locator(".page-backdrop .a4-page-sheet").first()).toHaveCSS("background-image", /data:image\/svg/);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!)))
    .toMatchObject({ version: "2.2", pageLayout: { background: "staff" } });
  await page.locator(".notebook-activate").click();
  await page.locator(".notebook-tools").getByRole("button", { name: "その他", exact: true }).click();
  await papers(page).getByRole("radio", { name: "左右2分割" }).click();
  await page.evaluate(() => { window.desktopAPI!.file.saveToDownloads = undefined; });
  const download = page.waitForEvent("download", { timeout: 10_000 });
  await page.getByRole("button", { name: "ファイルに保存", exact: true }).click();
  // The menu is about the page in front: its paper goes on that page, and the material keeps the one of Page setup.
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8")) as SigmaDocument;
  expect(saved).toMatchObject({ version: "2.2", pageLayout: { background: "staff" } });
  expect(saved.content[0]).toMatchObject({ type: "pageSection", background: "halves" });
});

test("the notebook menu only changes the current section", async ({ page }, info) => {
  const doc = seed();
  doc.version = "2.1";
  doc.content = [{ type: "pageSection", id: "first" }, ...doc.content, { type: "pageSection", id: "second", background: "staff" }];
  await installDesktopRuntimeMock(page, doc);
  await page.goto("/");
  await page.locator(".notebook-activate").click();
  await page.locator(".notebook-tools").getByRole("button", { name: "その他", exact: true }).click();
  await expect(papers(page).getByRole("radio")).toHaveCount(8);
  const checklist = papers(page).getByRole("radio", { name: "やること" });
  await checklist.click();
  await expect(checklist).toBeChecked();
  await papers(page).screenshot({ path: info.outputPath("menu.png") });
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!) as SigmaDocument;
    return saved?.content.filter(block => block.type === "pageSection").map(block => block.background);
  })).toEqual(["checklist", "staff"]);
});

test("each sheet has its own rules in the editor, print windows and rendered PDF", async ({ page }, info) => {
  const doc = seed();
  doc.version = "2.1";
  doc.pageLayout!.background = "cornell";
  // Keep all four sheets mounted in the virtualized editor.
  await page.setViewportSize({ width: 1200, height: 5000 });
  doc.content = ([undefined, "halves", "checklist", "staff"] as const).map((background, i) => ({
    type: "pageSection", id: "paper_" + i, background,
  }));
  await installDesktopRuntimeMock(page, doc);
  await page.goto("/");
  const sheets = page.locator(".page-backdrop .a4-page-sheet");
  await expect(sheets).toHaveCount(4);
  const images = () => sheets.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundImage));
  await expect.poll(async () => new Set(await images()).size).toBe(4);
  const editor = await images();
  await page.goto("/print?fileId=file_e2e_document&profile=teacher");
  await waitForPagedSurfaceSettled(page);
  const printed = page.locator(".paged-surface-page-slot .a4-page-sheet");
  expect(await printed.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundImage))).toEqual(editor);
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, path: info.outputPath("papers.pdf") });
  const result = await readPdf(pdf);
  expect(result.images).toHaveLength(4);
  // Sample the Cornell cue divider, centre divider, first check box and first staff.
  const points = [[222, 215], [397, 215], [56, 100], [300, 78]];
  for (const [index, bytes] of result.images.entries()) {
    const image = await loadImage(bytes);
    const ctx = createCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const marks = points.map(([x, y]) => {
      const pixels = ctx.getImageData(Math.round(x * image.width / 794) - 2, Math.round(y * image.height / 1123) - 2, 5, 5);
      return pixels.data.some((value, offset) => offset % 4 === 0 && value < 235);
    });
    expect(marks, "page " + (index + 1)).toEqual(points.map((_, i) => i === index));
  }
});
