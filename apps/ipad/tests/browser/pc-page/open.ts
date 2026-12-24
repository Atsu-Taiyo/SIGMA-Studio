import { devices, expect, type Browser, type Page, type TestInfo } from "@playwright/test";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

/** The editor of the material in the browser of the tests, with `doc` open. `build.mjs` makes its page anew for each worker. */
export async function openEditor(browser: Browser, { project, workerIndex }: TestInfo, doc: object): Promise<Page> {
  const dir = join(project.outputDir, `pc-page-${workerIndex}`);
  await promisify(execFile)(process.execPath, [join(__dirname, "build.mjs"), dir]);
  const page = await browser.newPage({ ...devices["Desktop Safari"], viewport: { width: 1500, height: 1400 }, locale: "ja-JP" });
  await page.route("http://editor.test/**", route => route.fulfill({ path: join(dir, new URL(route.request().url()).pathname) }));
  await page.goto("http://editor.test/index.html");
  await page.waitForFunction(() => "openMaterial" in window);
  await page.evaluate(doc => (window as unknown as { openMaterial(doc: object): void }).openMaterial(doc), JSON.parse(JSON.stringify(doc)));
  await expect(page.locator(".sigma-studio-editor-loading-cover")).toHaveCount(0, { timeout: 20_000 });
  return page;
}
/** Where a figure is pressed to be chosen, in the editor and in a note: on its line, or in the middle of one which is a whole. `edge`: on that line of a solid. */
export const placeOf = (page: Page, id: string, edge?: number) => page.locator(`.page-canvas [data-overlay-shape-id="${id}"]`).first().evaluate((el, [id, of]): [number, number] => {
  const box = el.getBoundingClientRect(), line = ["image", "table", "graph", "scene", "text", "structure", "chart"].includes(id) ? undefined : el.querySelector<SVGGeometryElement>(of);
  if (!line) return [box.left + box.width / 2, box.top + box.height / 2];
  const at = line.getPointAtLength(line.getTotalLength() * .3).matrixTransform(line.getScreenCTM()!);
  return [at.x, at.y];
}, [id, edge === undefined ? "svg :is(path, polygon, polyline, line, rect, ellipse)" : `[data-solid-edge="${edge}"]`]);
