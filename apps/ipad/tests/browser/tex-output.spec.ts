import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import JSZip from "jszip";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import { FALLBACK_FORMULAS, SAMPLE_TITLE, texExportSampleMaterial } from "../../../desktop/tests/electron/tex-export.fixture";
import { TEX_FONT_FILES } from "../../../desktop/src/lib/tex-project/source";
import { button, ready } from "./notebook";
import { TabletApp, type Account } from "./tablet-app";

/** A TeX project out of a note: what the desktop app writes as well, measured and printed on the iPad (`tex-output.ts`). */
const alice: Account = { actorId: "00000000-0000-4000-8000-0000000000a1", email: "alice@example.test", displayName: "alice" };
const preview = (page: Page) => page.getByRole("dialog", { name: "TeXプレビュー" });
const save = (page: Page) => preview(page).getByRole("button", { name: "TeXを保存（ZIP）" });

async function start(page: Page) {
  const tablet = new TabletApp(page, new ShareService([alice.actorId]), alice);
  tablet.put(texExportSampleMaterial());
  await tablet.start();
  await page.getByRole("button", { name: new RegExp(`^${SAMPLE_TITLE}(?!の操作)`) }).click();
  await ready(page);
  await button(page, "その他").tap();
  await button(page, "TeXを書き出す").tap();
  await expect(preview(page).locator("[data-paged-surface-state=ready]")).toHaveCount(1);
  return tablet;
}
async function exported(page: Page, tablet: TabletApp) {
  const before = tablet.saved.length;
  await save(page).tap();
  await expect.poll(() => tablet.saved.length, { timeout: 40_000 }).toBe(before + 1);
  const { name, data } = tablet.saved.at(-1)!, zip = await JSZip.loadAsync(data);
  const read = (file: string) => zip.file(file)!.async("string");
  return { name, zip, read, sheets: async (file: string) => JSON.parse(await read(file)) as { sheets: { pdf: string; scale: number }[]; width: number; height: number } };
}
/** The texts of a page with their places, in points of its paper. */
const placed = (tex: string) => tex.split("\n").flatMap(line => {
  const run = /^\\SigmaPlace\{([-\d.]+)\}\{([-\d.]+)\}\{([-\d.]+)\}\{([-\d.]+)\}\{\S*?\}\{(\w+)\}\{(.*)\}$/.exec(line);
  return run ? [{ x: +run[1], baseline: +run[2], width: +run[3], size: +run[4], color: run[5], tex: run[6] }] : [];
});
/** Nothing of the sheets is left on the screen. */
async function putAway(page: Page, tablet: TabletApp) {
  await expect(page.locator("#sigma-output-page")).toHaveCount(0);
  await expect(page.locator(".tablet-editor:not([hidden])")).toHaveCSS("opacity", "1");
  expect(tablet.held.length % 2).toBe(0);
  expect(tablet.held.at(-1)).toBe(false);
}

test("TeX の書き出しは、本文と数式を直せる TeX と、元の紙面、図だけの紙面、書体を1つの ZIP にして渡す", async ({ page }) => {
  test.setTimeout(90_000);
  const tablet = await start(page), heading = preview(page).locator(".paged-surface-page h1").first();
  const at = await heading.evaluate(el => {
    const paper = el.closest<HTMLElement>(".paged-surface-page")!, box = paper.getBoundingClientRect(), own = el.getBoundingClientRect(), points = .75 * paper.offsetWidth / box.width;
    return { x: (own.x - box.x) * points, top: (own.y - box.y) * points, bottom: (own.bottom - box.y) * points };
  });
  const { name, zip, read, sheets } = await exported(page, tablet);
  expect(name).toBe(`${SAMPLE_TITLE}.zip`);
  const files = Object.keys(zip.files).filter(file => !zip.files[file].dir), formulas = files.filter(file => file.startsWith("formulas/"));
  expect(files.filter(file => !formulas.includes(file)).sort()).toEqual(["README.txt", "artwork.pdf", "main.tex", "page-list.tex", "pages/page-001.tex", "pages/page-002.tex", "reference.pdf",
    ...TEX_FONT_FILES.map(font => `fonts/${font}`)].sort());
  for (const font of TEX_FONT_FILES) expect((await zip.file(`fonts/${font}`)!.async("uint8array")).length, font).toBeGreaterThan(4_000);

  // Text and math can be edited, and lie where they are on the paper. What TeX cannot set keeps its look.
  const first = await read("pages/page-001.tex"), one = placed(first), two = placed(await read("pages/page-002.tex"));
  expect(one.map(run => run.tex)).toEqual(expect.arrayContaining([SAMPLE_TITLE, "二次関数とベクトル", String.raw`面積は50\%で、`, "重要", "頂点の座標を求める。", "明朝体の行。"]));
  expect(first).toContain(String.raw`\frac{\SigmaUsersquared{x}+1}{2}`);
  expect(first).toContain(String.raw`\begin{pmatrix}`);
  expect(two.map(run => run.tex)).toEqual(expect.arrayContaining([SAMPLE_TITLE, "関数のグラフと立体"]));
  const title = one.find(run => run.tex === "二次関数とベクトル")!;
  expect(Math.abs(title.x - at.x)).toBeLessThan(1);
  expect(title.baseline).toBeGreaterThan(at.top);
  expect(title.baseline).toBeLessThan(at.bottom);
  expect(one.find(run => run.tex === "重要")!.color).toBe("b91c1c");
  const kept = await Promise.all(formulas.map(read));
  expect(kept).toHaveLength(Object.keys(FALLBACK_FORMULAS).length);
  for (const tex of Object.values(FALLBACK_FORMULAS)) expect(kept.join("\n")).toContain(`% ${tex}`);

  // Each page was printed as it is, and once more without what TeX sets. Nothing else was to be seen.
  expect(tablet.sheets).toHaveLength(4);
  const [whole, figures, wholeNext, figuresNext] = tablet.sheets;
  expect(tablet.sheets.flatMap(sheet => sheet.others)).toEqual([]);
  for (const sheet of tablet.sheets) expect([Math.round(sheet.width), Math.round(sheet.height)]).toEqual([794, 1123]);
  expect(whole.words).toEqual(expect.arrayContaining(["二次関数とベクトル", "頂点の座標を求める。"]));
  expect(figures.words.join("")).toContain("注記");
  for (const word of ["二次関数", "頂点", "明朝体", "ページ", SAMPLE_TITLE]) expect(figures.words.join("")).not.toContain(word);
  expect(wholeNext.words).toContain("関数のグラフと立体");
  expect(figuresNext.words).not.toContain("関数のグラフと立体");
  expect((await sheets("reference.pdf")).sheets.map(sheet => sheet.pdf)).toEqual(["sheet 1", "sheet 3"]);
  const artwork = await sheets("artwork.pdf");
  expect(artwork.sheets.map(sheet => sheet.pdf)).toEqual(["sheet 2", "sheet 4"]);
  expect([artwork.width, artwork.height]).toEqual([expect.closeTo(210 / 25.4 * 72, 3), expect.closeTo(297 / 25.4 * 72, 3)]);
  await putAway(page, tablet);
  // The preview stays, as on the desktop.
  await expect(save(page)).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("画面より大きい紙も、横向きでも、文字は同じ所に入る", async ({ page }) => {
  test.setTimeout(120_000);
  const tablet = await start(page), upright = placed(await (await exported(page, tablet)).read("pages/page-001.tex"));
  await page.setViewportSize({ width: 1194, height: 834 });
  await expect(preview(page).locator("[data-paged-surface-state=ready]")).toHaveCount(1);
  const { read, sheets } = await exported(page, tablet), across = placed(await read("pages/page-001.tex"));
  expect((await sheets("reference.pdf")).sheets[0].scale).toBeCloseTo(834 / 1123, 2);
  // What keeps its look is cut out of the page by numbers, which are only nearly the same.
  const told = (all: typeof across) => all.map(run => run.tex.replace(/-?\d+\.\d+/g, "…"));
  expect(told(across)).toEqual(told(upright));
  for (const [i, run] of across.entries()) for (const key of ["x", "baseline", "width", "size"] as const) expect(Math.abs(run[key] - upright[i][key]), `${run.tex} ${key}`).toBeLessThan(.6);
  await putAway(page, tablet);
});

test("書き出せなかったときは理由を言い、画面は元のままで、もう一度書き出せる", async ({ page }) => {
  test.setTimeout(90_000);
  const tablet = await start(page);
  let failing = true;
  tablet.before = method => { if (failing && method === "printPage" && tablet.sheets.length === 2) throw new Error("PRINT_FAILED"); };
  await save(page).tap();
  await expect(preview(page).getByRole("alert")).toContainText("TeXを書き出せませんでした");
  await expect(preview(page)).not.toContainText("PRINT_FAILED");
  expect(tablet.saved).toEqual([]);
  await putAway(page, tablet);
  failing = false;
  await exported(page, tablet);
  await expect(preview(page).getByRole("alert")).toHaveCount(0);
  await putAway(page, tablet);
});
