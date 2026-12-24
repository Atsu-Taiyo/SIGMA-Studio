import { expect, test, type Page } from "@playwright/test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { createInkLine } from "@/lib/notebook-ink";
import { readPdf } from "../helpers/pdf-file";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { pressOutput, waitForPagedSurfaceSettled } from "./paged-surface";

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
  await page.evaluate(() => {
    window.desktopAPI!.file.saveSigmaDoc = async ({ data }) => {
      localStorage.setItem("sigma-studio:e2e-sigma-file", data);
      return { filePath: "用紙.sigma" };
    };
  });
  await page.getByRole("button", { name: "出力する…", exact: true }).click();
  const output = page.getByRole("dialog", { name: "出力する", exact: true });
  await output.getByRole("radio", { name: "sigmaファイル", exact: true }).click();
  await pressOutput(output);
  await expect(output).toHaveCount(0);
  // The menu is about the page in front: its paper goes on that page, and the material keeps the one of Page setup.
  const saved = JSON.parse(await page.evaluate(() => localStorage.getItem("sigma-studio:e2e-sigma-file")!)) as SigmaDocument;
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

const LONG = "数列の極限を調べるときは、まず単調性と有界性を確かめる。次に収束する値を式から求め、最後に元の条件へ戻して正しいかを確かめる。";
const p = (id: string, text: string) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text }] });
/** Problems with lists, formulas, frames and a typeface of their own. Text and frames go on from page to page. */
const problems = (count: number) => Array.from({ length: count }, (_, i) => ({
  type: "problem", id: `q${i}`, tags: [], lead: [p(`l${i}`, "次の問いに答えよ。")], hints: [p(`h${i}`, "はさみうちの原理を使う。")], solution: [p(`s${i}`, "答えは 1 である。")],
  prompt: i % 3 === 0 ? [{ type: "list", id: `p${i}`, listType: "ordered", items: Array.from({ length: 4 }, (_, k) => ({ type: "listItem", id: `i${i}_${k}`, children: [{ type: "text", text: LONG }] })) }]
    : i % 3 === 1 ? [p(`p${i}`, LONG), p(`r${i}`, LONG), p(`t${i}`, LONG)]
    : [{ ...p(`p${i}`, LONG), children: [{ type: "text", text: "関数 " }, { type: "mathInline", id: `m${i}`, tex: "\\frac{3x+2}{x^{2}+1}", display: "inline" }, { type: "text", text: " について、" + LONG }] }],
  ...i % 2 && { frame: { enabled: true, styleId: "itembox" } }, ...i % 5 === 1 && { fontFamily: "Klee One" },
})) as SigmaDocument["content"];

/** The list has these of its pages as they are on the paper. */
async function samePictures(page: Page, doc: SigmaDocument, which: (last: number) => number[], drawn: string) {
  await page.setViewportSize({ width: 1500, height: 1300 });
  await installDesktopRuntimeMock(page, doc);
  await page.goto("/");
  await page.locator(".notebook-activate").click();
  await expect(page.locator(drawn).first()).toBeAttached();
  await page.locator(".notebook-count").click();
  const pictures = page.locator(".notebook-side .notebook-thumb");
  // The paper alone: without what is there to edit it.
  await page.addStyleTag({ content: `.page-flow button, .problem-area-side-note *, [class^=notebook-]:not(.notebook-whole, .notebook-whole *), .notebook-side * { visibility: hidden !important; }
    .notebook-whole { position: fixed; z-index: 99999; overflow: hidden; background: white; }` });
  for (const i of which(await pictures.count() - 1)) {
    await pictures.nth(i).scrollIntoViewIfNeeded();
    await expect(pictures.nth(i).locator(".notebook-thumb-page")).toBeAttached();
    const clip = await page.evaluate(i => {
      const canvas = document.querySelector<HTMLElement>(".page-canvas")!, view = canvas.closest<HTMLElement>(".editor-canvas")!;
      const { pageStride, pageHeight } = canvas.dataset, scale = canvas.getBoundingClientRect().width / parseFloat(getComputedStyle(canvas).width);
      view.scrollTop += canvas.getBoundingClientRect().top + i * Number(pageStride) * scale - 120;
      const { left, top, width } = canvas.getBoundingClientRect();
      return { x: left, y: top + i * Number(pageStride) * scale, width, height: Number(pageHeight) * scale };
    }, i);
    await expect(page.locator(".page-flow [data-sigma-doc-id]", { hasText: "答えは" }).filter({ visible: true }).first()).toBeAttached();
    await page.waitForTimeout(500);
    const paper = await page.screenshot({ clip });
    await pictures.nth(i).evaluate((picture, { x, y, width, height }) => {
      const whole = document.body.appendChild(document.createElement("div")), copy = picture.querySelector(".notebook-thumb-page")!.cloneNode(true) as HTMLElement;
      whole.className = "notebook-thumb notebook-whole";
      whole.style.cssText = `left: ${x}px; top: ${y}px; width: ${width}px; height: ${height}px`;
      copy.style.transform = "none";
      whole.append(copy);
    }, clip);
    const picture = await page.screenshot({ clip });
    await page.locator(".notebook-whole").evaluate(whole => whole.remove());
    const [{ width, data: a }, { data: b }] = await Promise.all([paper, picture].map(grey));
    let ink = 0, different = 0;
    // Rounding puts a line of a far page a pixel above or below its place now and then.
    for (let k = 0; k < a.length; k++) { if (a[k] < 200) ink++; if ([0, -width, width].every(beside => Math.abs(a[k] - (b[k + beside] ?? 255)) > 60)) different++; }
    expect(ink, `page ${i + 1} has text`).toBeGreaterThan(5000);
    expect(different / ink, `page ${i + 1} is as on the paper`).toBeLessThan(.03);
  }
}

test("the list of pages shows each page as it is on the paper, near the view and far from it", async ({ page }) => {
  const doc = seed();
  // So many that the paper has only the measure of what is far from the view.
  doc.content = problems(70);
  // Figures hang on the text. Where they were stored last says nothing.
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: Array.from({ length: 35 }, (_, i): OverlayShape => ({ id: `f${i}`, type: "geo", x: 0, y: 0,
    anchor: { type: "block", blockId: `l${i * 2}`, dx: 180, dy: -6 }, stackLayer: i % 2 ? "background" : "foreground",
    props: { w: 160, h: 50, geo: "ellipse", fill: "solid", color: "blue", labelColor: "black", dash: "solid", size: "m" } })) } };
  await samePictures(page, doc, last => [0, 1, last - 5, last - 4, last - 3, last - 2], ".page-flow [data-measured-text]");
});

test("the list of pages shows handwriting as it is on the paper", async ({ page }) => {
  const doc = seed(), wave = Array.from({ length: 40 }, (_, k) => ({ x: k * 6, y: 14 * Math.sin(k / 4), pressure: .3 + k / 80, altitude: k < 20 ? 1.2 : .45, azimuth: .8, time: k * 8 }));
  doc.content = problems(8);
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: doc.content.flatMap((_, i) => (["pen", "pencil", "highlighter", "fountain", "tape"] as const)
    .map((brush, k) => createInkLine(wave, brush, "#1e263b", 6, { type: "text", blockId: `l${i}`, offset: 2, dx: 60 * k, dy: 12 }))) } };
  await samePictures(page, doc, () => [0, 1], ".page-canvas [data-ink-brush]");
});

async function grey(png: Buffer) {
  const image = await loadImage(png), { width, height } = image, context = createCanvas(width, height).getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  return { width, data: Array.from({ length: data.length / 4 }, (_, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3) };
}
