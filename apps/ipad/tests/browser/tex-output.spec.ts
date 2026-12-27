import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import { FALLBACK_FORMULAS, SAMPLE_TITLE, texExportSampleMaterial } from "../../../desktop/tests/electron/tex-export.fixture";
import { TEX_FONT_FILES } from "../../../desktop/src/lib/tex-project/source";
import { showSolutions } from "./material";
import { openTransfer, ready, transfer } from "./notebook";
import { TabletApp, type Account } from "./tablet-app";

/** A TeX project out of a note: what the desktop app writes as well, measured and printed on the iPad (`tex-output.ts`). */
const alice: Account = { actorId: "00000000-0000-4000-8000-0000000000a1", email: "alice@example.test", displayName: "alice" };
const preview = (page: Page) => transfer(page, "出力する");
const save = (page: Page) => preview(page).getByRole("button", { name: "出力する", exact: true });
const surface = (page: Page) => preview(page).locator("[data-paged-surface-state]");

async function start(page: Page) {
  const tablet = new TabletApp(page, new ShareService([alice.actorId]), alice);
  tablet.put(texExportSampleMaterial());
  await tablet.start();
  await page.getByRole("button", { name: new RegExp(`^${SAMPLE_TITLE}(?! の操作)`) }).click();
  await ready(page);
  // What is written out is what one sees.
  await showSolutions(page);
  await openTransfer(page, "出力する", "TeX");
  await expect(surface(page)).toHaveAttribute("data-paged-surface-state", "ready");
  return tablet;
}
async function exported(page: Page, tablet: TabletApp) {
  const before = tablet.tex.length;
  await save(page).tap();
  await expect.poll(() => tablet.tex.length > before && tablet.tex.at(-1)!.ended, { timeout: 40_000 }).toBe(true);
  // What was asked for is done.
  await expect(preview(page)).toHaveCount(0);
  const { sources, ...project } = tablet.tex.at(-1)!;
  return { ...project, sources: sources! };
}
/** The texts of a page with their places, in points of its paper. */
const placed = (tex: string) => tex.split("\n").flatMap(line => {
  const run = /^\\SigmaPlace\{([-\d.]+)\}\{([-\d.]+)\}\{([-\d.]+)\}\{([-\d.]+)\}\{\S*?\}\{(\w+)\}\{(.*)\}$/.exec(line);
  return run ? [{ x: +run[1], baseline: +run[2], width: +run[3], size: +run[4], color: run[5], tex: run[6] }] : [];
});
/** Nothing of the sheets is left on the screen. */
async function putAway(page: Page) {
  await expect(page.locator("#sigma-output-page")).toHaveCount(0);
  await expect(page.locator(".tablet-editor:not([hidden])")).toHaveCSS("opacity", "1");
}

test("TeX の出力は、本文と数式を直せる TeX と、元の紙面、図だけの紙面を、アプリに1枚ずつ渡す", async ({ page }) => {
  test.setTimeout(90_000);
  const tablet = await start(page), heading = preview(page).locator(".paged-surface-page h1").first();
  const at = await heading.evaluate(el => {
    const paper = el.closest<HTMLElement>(".paged-surface-page")!, box = paper.getBoundingClientRect(), own = el.getBoundingClientRect(), points = .75 * paper.offsetWidth / box.width;
    return { x: (own.x - box.x) * points, top: (own.y - box.y) * points, bottom: (own.bottom - box.y) * points };
  });
  await page.evaluate(() => {
    const counting = window as unknown as { fontLoads: number };
    counting.fontLoads = 0;
    document.fonts.addEventListener("loading", () => { counting.fontLoads++; });
  });
  let fontLoads: number | undefined;
  tablet.before = async method => { if (method === "texEnd") fontLoads = await page.evaluate(() => (window as unknown as { fontLoads: number }).fontLoads); };
  const { name, sources, sheets, width, height } = await exported(page, tablet);
  expect(name).toBe(`${SAMPLE_TITLE}.zip`);
  expect([width, height]).toEqual([expect.closeTo(210 / 25.4 * 72, 3), expect.closeTo(297 / 25.4 * 72, 3)]);
  const formulas = Object.keys(sources).filter(file => file.startsWith("formulas/"));
  expect(Object.keys(sources).filter(file => !formulas.includes(file)).sort()).toEqual(["README.txt", "main.tex", "page-list.tex", "pages/page-001.tex", "pages/page-002.tex"]);
  // The app adds the fonts of its bundle.
  for (const font of TEX_FONT_FILES) expect((await (await page.request.get(`/tex-fonts/${font}`)).body()).length, font).toBeGreaterThan(4_000);

  // Text and math can be edited, and lie where they are on the paper. What TeX cannot set keeps its look.
  const first = sources["pages/page-001.tex"], one = placed(first), two = placed(sources["pages/page-002.tex"]);
  expect(one.map(run => run.tex)).toEqual(expect.arrayContaining([SAMPLE_TITLE, "二次関数とベクトル", String.raw`面積は50\%で、`, "重要", "頂点の座標を求める。", "明朝体の行。"]));
  expect(first).toContain(String.raw`\frac{\SigmaUsersquared{x}+1}{2}`);
  expect(first).toContain(String.raw`\begin{pmatrix}`);
  expect(two.map(run => run.tex)).toEqual(expect.arrayContaining([SAMPLE_TITLE, "関数のグラフと立体"]));
  const title = one.find(run => run.tex === "二次関数とベクトル")!;
  expect(Math.abs(title.x - at.x)).toBeLessThan(1);
  expect(title.baseline).toBeGreaterThan(at.top);
  expect(title.baseline).toBeLessThan(at.bottom);
  expect(one.find(run => run.tex === "重要")!.color).toBe("b91c1c");
  expect(formulas).toHaveLength(Object.keys(FALLBACK_FORMULAS).length);
  for (const tex of Object.values(FALLBACK_FORMULAS)) expect(formulas.map(file => sources[file]).join("\n")).toContain(`% ${tex}`);

  // Each page was printed as it is, and once more without what TeX sets. Nothing else was to be seen.
  expect(sheets.map(sheet => sheet.sheets)).toEqual(["reference", "artwork", "reference", "artwork"]);
  const [whole, figures, wholeNext, figuresNext] = sheets;
  expect(sheets.flatMap(sheet => sheet.others)).toEqual([]);
  for (const sheet of sheets) expect([Math.round(sheet.width), Math.round(sheet.height), sheet.scale]).toEqual([794, 1123, 1]);
  expect(whole.words).toEqual(expect.arrayContaining(["二次関数とベクトル", "頂点の座標を求める。"]));
  expect(figures.words.join("")).toContain("注記");
  for (const word of ["二次関数", "頂点", "明朝体", "ページ", SAMPLE_TITLE]) expect(figures.words.join("")).not.toContain(word);
  expect(wholeNext.words).toContain("関数のグラフと立体");
  expect(figuresNext.words).not.toContain("関数のグラフと立体");
  await putAway(page);
  await expect(page.getByRole("alert")).toHaveCount(0);
  // The pages were not broken again while they were printed, as a font which loads does. A long note would not finish in time.
  expect(fontLoads).toBe(0);
});

test("画面より大きい紙も、横向きでも、文字は同じ所に入る", async ({ page }) => {
  test.setTimeout(120_000);
  const tablet = await start(page), upright = placed((await exported(page, tablet)).sources["pages/page-001.tex"]);
  await page.setViewportSize({ width: 1194, height: 834 });
  // It opens on what was used last.
  await expect((await openTransfer(page, "出力する")).getByRole("radio", { name: "TeX" })).toBeChecked();
  await expect(surface(page)).toHaveAttribute("data-paged-surface-state", "ready");
  const { sources, sheets } = await exported(page, tablet), across = placed(sources["pages/page-001.tex"]);
  for (const sheet of sheets) expect(sheet.scale).toBeCloseTo(834 / 1123, 2);
  // What keeps its look is cut out of the page by numbers, which are only nearly the same.
  const told = (all: typeof across) => all.map(run => run.tex.replace(/-?\d+\.\d+/g, "…"));
  expect(told(across)).toEqual(told(upright));
  for (const [i, run] of across.entries()) for (const key of ["x", "baseline", "width", "size"] as const) expect(Math.abs(run[key] - upright[i][key]), `${run.tex} ${key}`).toBeLessThan(.6);
  await putAway(page);
});

test("出力できなかったときは理由を言い、置き場所を選ばずにやめたときも開いたままで、もう一度出力できる", async ({ page }) => {
  test.setTimeout(90_000);
  const tablet = await start(page);
  let failing = true;
  tablet.before = method => { if (failing && method === "texSheet" && tablet.tex.at(-1)!.sheets.length === 2) throw new Error("PRINT_FAILED"); };
  await save(page).tap();
  await expect(preview(page).getByRole("alert")).toContainText("TeXを出力できませんでした");
  await expect(preview(page)).not.toContainText("PRINT_FAILED");
  expect(tablet.tex).toMatchObject([{ ended: true }]);
  expect(tablet.tex[0].name).toBeUndefined();
  await putAway(page);
  failing = false;
  // The files are made. The person calls it off where the app asks for their place, and is back at the choices, as on the PC.
  tablet.placed = false;
  for (const [row, made] of [["TeX", () => tablet.tex.at(-1)!.ended && tablet.tex.at(-1)!.name], ["PDF", () => tablet.pdfs.at(-1)]] as const) {
    await preview(page).getByRole("radio", { name: row, exact: true }).click();
    await save(page).tap();
    await expect.poll(made, { timeout: 40_000 }).toBe(`${SAMPLE_TITLE}.${row === "TeX" ? "zip" : "pdf"}`);
    await expect(save(page)).toBeEnabled();
    await expect(preview(page).getByRole("alert")).toHaveCount(0);
  }
  tablet.placed = true;
  await preview(page).getByRole("radio", { name: "TeX", exact: true }).click();
  expect((await exported(page, tablet)).name).toBe(`${SAMPLE_TITLE}.zip`);
  await putAway(page);
});
