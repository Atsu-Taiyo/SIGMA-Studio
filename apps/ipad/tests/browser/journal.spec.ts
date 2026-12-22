import { expect, test, type Page } from "@playwright/test";
import { handwriting, play } from "./handwriting";
import { filledNote, inkInApp, openInApp, savedInApp, type InkMessage } from "./fixtures";

type Shape = { id: string; x: number; y: number; props: { ink: { pin?: unknown } } };
const signal = (page: Page, name: string) => page.evaluate((name) => window.dispatchEvent(new CustomEvent(name, { detail: true })), name);
const inkSent = (page: Page) => page.evaluate(() => window.tablet.ink) as Promise<InkMessage[]>;
const settled = (page: Page) => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

test("離した線は1画ずつアプリに控えられ、取り込んだ後で取り消した線は控えから外れる", async ({ page }) => {
  await openInApp(page, filledNote(1, 0));
  const { steps } = handwriting(5, { seed: 11 });
  await play(page, steps);
  const added = (await inkSent(page)).filter(m => m.operation === "add");
  expect(added).toHaveLength(5);
  // Each one is the whole stroke, sent when the pencil left the glass and before it is in the note.
  expect(added.map(m => JSON.parse(m.json!).id)).toEqual(added.map(m => m.id));
  expect(await inkInApp(page)).toHaveLength(0);

  await signal(page, "sigma-flush");
  await settled(page);
  const ids = (await inkInApp(page)).map(s => s.id);
  expect(ids).toEqual(added.map(m => m.id));
  expect((await inkSent(page)).filter(m => m.operation === "taken").flatMap(m => m.ids)).toEqual(ids);

  await signal(page, "sigma-undo");
  await expect.poll(async () => (await inkSent(page)).filter(m => m.operation === "drop").flatMap(m => m.ids)).toEqual([ids[4]]);

  // Taken in and undone in the same moment, before the page has drawn it.
  await play(page, handwriting(2, { seed: 12, top: 520 }).steps);
  const more = (await inkSent(page)).filter(m => m.operation === "add").slice(5).map(m => m.id);
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("sigma-flush"));
    window.dispatchEvent(new CustomEvent("sigma-undo", { detail: true }));
  });
  await expect.poll(async () => (await inkSent(page)).filter(m => m.operation === "drop").flatMap(m => m.ids)).toEqual([ids[4], more[1]]);
  expect((await inkInApp(page)).map(s => s.id)).toEqual([...ids.slice(0, 4), more[0]]);
});

test("控えに残った線は、開き直すと書いた順に元の場所へ戻り、ファイルにある線は二重にならない", async ({ page, browser }) => {
  await openInApp(page, filledNote(3, 0));
  const { steps } = handwriting(8, { seed: 13 });
  await play(page, steps);
  const kept = (await inkSent(page)).filter(m => m.operation === "add").map(m => m.json!);
  await signal(page, "sigma-flush");
  await settled(page);
  const written = await savedInApp(page);
  const all: Shape[] = written.pageLayout.overlay.overlaySnapshot.shapes;
  expect(all).toHaveLength(8);

  // The app ended after the file had the first three strokes and before it let them go.
  const crashed = structuredClone(written);
  crashed.pageLayout.overlay.overlaySnapshot.shapes = all.slice(0, 3);
  const again = await browser.newPage({ viewport: page.viewportSize()! });
  await openInApp(again, crashed, kept);
  await expect.poll(async () => (await inkInApp(again)).length).toBe(8);
  const back: Shape[] = (await savedInApp(again)).pageLayout.overlay.overlaySnapshot.shapes;
  expect(back.map(s => s.id)).toEqual(all.map(s => s.id));
  expect(back.map(s => [Math.round(s.x), Math.round(s.y), s.props.ink.pin])).toEqual(all.map(s => [Math.round(s.x), Math.round(s.y), s.props.ink.pin]));
  // No word about it.
  await expect(again.locator("[role=status], .toast")).toHaveCount(0);
  await again.close();
});
