import { expect, test, type Page } from "@playwright/test";
import { handwriting, play } from "./handwriting";
import { filledNote, inkInApp, openAgain, openInApp, savedInApp, type InkMessage } from "./fixtures";
import { button, givePen, line, pencil, ready, stylus, text } from "./notebook";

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

test("読み直しの間に前の画面から離した線は新しい画面へ1回ずつ入り、外からの変更も残る。取り消した線と別のノートへは入らない", async ({ page }) => {
  await openInApp(page, filledNote(1, 0));
  await play(page, handwriting(4, { seed: 21 }).steps);
  const [a, b, c, d] = (await inkSent(page)).filter(m => m.operation === "add");
  expect(d).toBeDefined();
  expect(new Set([a, b, c, d].map(m => m.session))).toEqual(new Set(["app"]));

  // Another device changed the file before the page took the strokes in. The app shows the file again with what it
  // kept by then; the next stroke is on its way from the old screen and comes before the new one is there.
  const changed = filledNote(1, 0);
  changed.content.push(text("outside", "外の変更"));
  await openAgain(page, changed, "app2", [a.json!], { event: "sigma-ink-late", detail: { session: "app2", strokes: [b.json] } });
  // The other two come after it opened; one of them was undone on the old screen, and one comes twice.
  await page.evaluate(([c, d, a]) => {
    window.dispatchEvent(new CustomEvent("sigma-ink-late", { detail: { session: "app2", strokes: [c, d] } }));
    window.dispatchEvent(new CustomEvent("sigma-ink-dropped", { detail: { session: "app2", ids: [JSON.parse(d).id] } }));
    window.dispatchEvent(new CustomEvent("sigma-ink-late", { detail: { session: "app2", strokes: [a] } }));
  }, [c.json!, d.json!, a.json!] as const);
  await play(page, handwriting(1, { seed: 22, top: 600 }).steps);
  const [e] = (await inkSent(page)).filter(m => m.operation === "add" && m.session === "app2");
  await signal(page, "sigma-flush");
  await expect.poll(async () => (await inkInApp(page)).map(s => s.id).sort()).toEqual([a.id, b.id, c.id, e.id].sort());
  expect(JSON.stringify((await savedInApp(page)).content)).toContain("外の変更");

  // Another note opened: what still comes for the one before does not go into it.
  await openAgain(page, filledNote(2, 0), "app3");
  await page.evaluate(([d]) => {
    window.dispatchEvent(new CustomEvent("sigma-ink-late", { detail: { session: "app2", strokes: [d] } }));
  }, [d.json!] as const);
  await signal(page, "sigma-flush");
  await page.waitForTimeout(500);
  expect((await inkInApp(page)).map(s => s.id)).toEqual([]);
});

test("線を書いている途中や、読み直して画面が替わる間に書き始めた線も、新しい画面で書き終わって1回ずつ残る", async ({ page }) => {
  await openInApp(page, filledNote(1, 0));
  await givePen(page);
  const box = (await page.locator(".editor-canvas .page-canvas").boundingBox())!;
  const first = line(box.x + 120, box.y + 200, box.x + 420, box.y + 240, 40), second = line(box.x + 120, box.y + 320, box.x + 360, box.y + 300, 20);
  const changed = filledNote(1, 0);
  changed.content.push(text("outside", "外の変更"));
  await page.evaluate(async ([json, first, second]) => {
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    const app = (writes: boolean) => window.dispatchEvent(new CustomEvent("sigma-writing", { detail: writes }));
    app(true);
    window.pen("pointerdown", first[0]);
    for (const p of first.slice(1, 10)) { window.pen("pointermove", p); await wait(4); }
    // The file changed elsewhere and is read again while the pencil is on the glass.
    window.tablet.session = "app2";
    window.dispatchEvent(new CustomEvent("sigma-open", { detail: { json, session: "app2", name: "速さ", ink: [] } }));
    for (const p of first.slice(10)) { window.pen("pointermove", p); await wait(4); }
    app(false);
    window.pen("pointerup", first.at(-1)!);
    // The next one begins before the new screen is there.
    app(true);
    window.pen("pointerdown", second[0]);
    for (const p of second.slice(1)) { window.pen("pointermove", p); await wait(4); }
    app(false);
    window.pen("pointerup", second.at(-1)!);
  }, [JSON.stringify(changed), first, second] as const);
  await ready(page);
  await signal(page, "sigma-flush");
  await expect.poll(async () => (await inkInApp(page)).length).toBe(2);
  type Line = { x: number; props: { points: { x: number }[] } };
  const kept = (await inkInApp(page)) as unknown as Line[];
  // Each is whole: from where it began to where it ended.
  const width = (s: Line) => Math.max(...s.props.points.map(p => p.x)) - Math.min(...s.props.points.map(p => p.x));
  expect(kept.map(width).map(Math.round)).toEqual([300, 240].map(w => expect.closeTo(w, -1.5)));
  const added = (await inkSent(page)).filter(m => m.operation === "add");
  expect(added.map(m => m.session)).toEqual(["app2", "app2"]);
  expect(JSON.stringify((await savedInApp(page)).content)).toContain("外の変更");
});

const changedNote = (shapes: object[] = []) => {
  const changed = filledNote(1, 0);
  changed.content.push(text("outside", "外の変更"));
  changed.pageLayout.overlay.overlaySnapshot.shapes.push(...shapes as never[]);
  return changed;
};
const drawFigure = async (page: Page, name: string, points: [number, number][]) => {
  if (await button(page, "図形").getAttribute("aria-pressed") !== "true") await button(page, "図形").click();
  await button(page, name).click();
  await stylus(page, points);
};
const kinds = async (page: Page) => ((await inkInApp(page)) as unknown as { type: string }[]).map(s => s.type);

test("図形は控えに入らず、線として扱われない。読み直しの前にファイルへ入っていなかった図形は、新しい画面へ1回だけ引き継ぐ", async ({ page }) => {
  await openInApp(page, filledNote(1, 0));
  await drawFigure(page, "四角形", line(200, 420, 360, 520));
  await expect.poll(() => kinds(page)).toEqual(["geo"]);
  const first = (await savedInApp(page)).pageLayout.overlay.overlaySnapshot.shapes;
  // The app wrote it to the file. Another device took it away again, and the file is read again.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-saved", { detail: "保存済み" })));
  await drawFigure(page, "円", line(480, 420, 560, 480));
  await expect.poll(() => kinds(page)).toEqual(["geo", "geo"]);
  await openAgain(page, changedNote(), "app2", [], undefined, true);
  const second = (await inkInApp(page)) as unknown as { id: string }[];
  // The one no file had is saved with the change from outside; the one taken away there stays away.
  expect(second.map(s => s.id)).not.toContain(first[0].id);
  expect(second).toHaveLength(1);
  expect(JSON.stringify((await savedInApp(page)).content)).toContain("外の変更");
  await expect(page.locator(`.editor-canvas [data-overlay-shape-id="${second[0].id}"]`)).toHaveCount(1);
  await expect(page.locator("[data-toast]:not([data-toast=empty])")).toHaveCount(0);
  // Read again when the file has it: it is there once.
  await openAgain(page, changedNote(second), "app3", [], undefined, true);
  await pencil(page, line(200, 640, 300, 640));
  await signal(page, "sigma-flush");
  expect((await inkInApp(page)).filter(s => s.id === second[0].id)).toHaveLength(1);
  // Another note is opened: nothing of this one goes into it.
  await drawFigure(page, "円", line(480, 620, 560, 680));
  await openAgain(page, filledNote(2, 0), "app4");
  await page.waitForTimeout(300);
  expect(await inkInApp(page)).toEqual([]);

  expect((await inkSent(page)).filter(m => m.operation === "add" && !JSON.parse(m.json!).props.ink)).toEqual([]);
});

test("動かした図形が外からの変更とぶつかったときは、外からの変更を残して知らせる", async ({ page }) => {
  await openInApp(page, filledNote(1, 0));
  await drawFigure(page, "四角形", line(200, 420, 360, 520));
  await expect.poll(() => kinds(page)).toEqual(["geo"]);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-saved", { detail: "保存済み" })));
  const file = await inkInApp(page) as unknown as { x: number }[];
  await stylus(page, [[200, 470]]);
  await page.locator(".notebook-actions").getByRole("button", { name: "複製" }).waitFor();
  await stylus(page, line(280, 470, 340, 600));
  await expect.poll(async () => ((await inkInApp(page)) as unknown as { x: number }[])[0].x).not.toBeCloseTo(file[0].x, 0);
  await openAgain(page, changedNote(file), "app2", [], undefined, true);
  await expect(page.locator("[data-toast]:not([data-toast=empty])")).toContainText("ほかの端末での変更を読み込みました");
  // A save in between does not take the message away before it is read.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-saved", { detail: "" })));
  await expect(page.locator("[data-toast]:not([data-toast=empty])")).toHaveCount(1);
});

test("止めて整えた図形は、控えからも整えた形で戻る", async ({ page, browser }) => {
  await openInApp(page, filledNote(1, 0));
  await givePen(page);
  await button(page, "書く").click();
  // A line by hand, a little bent, whose end rests.
  const bent = line(200, 420, 460, 440, 30).map(([x, y], i) => [x, y + Math.sin(i / 30 * Math.PI) * 5] as [number, number]);
  await stylus(page, bent, { lift: false });
  await page.waitForTimeout(700);
  await stylus(page, [bent.at(-1)!], { down: false });
  const kept = (await inkSent(page)).filter(m => m.operation === "add").map(m => m.json!);
  expect(kept).toHaveLength(1);
  await signal(page, "sigma-flush");
  await expect.poll(async () => (await inkInApp(page)).length).toBe(1);
  type Line = { id: string; props: { points: { x: number; y: number }[] } };
  const drawn = ((await inkInApp(page)) as unknown as Line[])[0];
  const flat = (s: Line) => { const [a, b] = [s.props.points[0], s.props.points.at(-1)!], w = Math.hypot(b.x - a.x, b.y - a.y);
    return Math.max(...s.props.points.map(p => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / w)); };
  expect(flat(drawn)).toBeLessThan(.5);

  const again = await browser.newPage({ viewport: page.viewportSize()! });
  await openInApp(again, filledNote(1, 0), kept);
  await expect.poll(async () => (await inkInApp(again)).length).toBe(1);
  const back = ((await inkInApp(again)) as unknown as Line[])[0];
  expect(back.id).toBe(drawn.id);
  expect(flat(back)).toBeLessThan(.5);
  await again.close();
});
