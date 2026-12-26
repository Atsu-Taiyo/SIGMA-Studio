import { expect, test, type Page } from "@playwright/test";
import { hover, landOnce, pull, touch, zoomed } from "./fingers";
import { openAgain, openInApp, savedInApp } from "./fixtures";
import { atRest, button, line, named, openTransfer, pick, ready, settled, shape, shapesOf, slowPage, stylus, type At } from "./notebook";
import { everything, find, type Place } from "./one-finger";

/**
 * The red pointer lights up the paper where the pencil points. What stays of its light and for how long is in
 * `red-pointer.test.ts`, and what a hand is to it in `use-ink-gestures.test.tsx`. Here it is seen on the paper of a note, as
 * the app shows it. That one finger moves the paper with it as with any tool is in `one-finger.spec.ts`.
 */
const place = (page: Page, name: Place) => page.evaluate(find, name) as Promise<At>;
/** Takes the pointer, and what stays of its light. */
async function point(page: Page, way: "点" | "消える軌跡" | "残る軌跡") {
  await pick(page, "赤のポインタ");
  await button(page, way).click();
  await expect(button(page, way)).toHaveAttribute("aria-pressed", "true");
}
/** Where the light shines on the screen. */
const shines = (page: Page) => page.evaluate(() => {
  const light = document.querySelector(".notebook-light[data-lit]")?.getBoundingClientRect();
  return light && [light.x + light.width / 2, light.y + light.height / 2].map(Math.round);
});
/** How bright the point is. It comes and goes within a moment. */
const bright = (page: Page) => page.evaluate(() => getComputedStyle(document.querySelector(".notebook-light")!).opacity);
/** What of the point has a surface of its own, on which it is not painted anew while it moves. */
const surface = (page: Page) => page.evaluate(() => getComputedStyle(document.querySelector(".notebook-light")!).willChange);
/** Where the trails lie on the screen, by the middle of their lines. Those which fade are none any more. */
const trails = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll(".notebook-trails:not([data-gone]) > g:last-child > path"), path => path.getBoundingClientRect().toJSON() as DOMRect));
/** Red, green and blue at these places of the screen. */
async function colors(page: Page, places: readonly At[]) {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(async ([png, places]) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), context = canvas.getContext("2d")!, scale = image.width / innerWidth;
    context.drawImage(image, 0, 0);
    return places.map(([x, y]) => { const [red, green, blue] = context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data; return { red, green, blue, pale: Math.min(green, blue) }; });
  }, [png, places] as const);
}
/** On the pages iPadOS zooms, and the app tells of it. A board zooms itself, with the fingers alone. */
const tell = (page: Page, detail: object) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pinch", { detail })); }, detail);

test("点は、触れている間だけペン先で光り、離すと消える。近づけただけでも光り、何を指しても選ばない", async ({ page }) => {
  await openInApp(page, everything());
  // With another tool the paper is drawn as if there was no pointer.
  expect(await surface(page)).toBe("auto");
  await pick(page, "赤のポインタ");
  await expect(button(page, "点")).toHaveAttribute("aria-pressed", "true");
  expect(await surface(page)).toBe("transform, opacity");
  const [x, y] = await place(page, "空いた紙");
  // Without having moved: it is there at once.
  await stylus(page, [[x - 40, y]], { lift: false });
  expect(await shines(page)).toEqual([x - 40, y]);
  // It is at the tip in the moment the page hears of it, and not a frame later.
  expect(await page.evaluate(([x, y]) => {
    window.pen("pointermove", [x, y]);
    const light = document.querySelector(".notebook-light")!.getBoundingClientRect();
    return [light.x + light.width / 2, light.y + light.height / 2].map(Math.round);
  }, [x, y] as const)).toEqual([x, y]);
  await expect.poll(() => bright(page)).toBe("1");
  // Bright in the middle, then red, and a glow which runs out.
  const [core, red, near, far, paper] = await colors(page, [[x, y], [x + 8, y], [x + 13, y], [x + 18, y], [x + 32, y]]);
  expect(core.pale).toBeGreaterThan(230);
  expect([red.red, red.pale]).toEqual([expect.closeTo(255, -1), expect.closeTo(28, -1)]);
  expect(near.red).toBeGreaterThan(245);
  expect([near.pale > red.pale + 60, far.pale > near.pale + 25, paper.pale]).toEqual([true, true, 255]);
  await stylus(page, [[x, y]], { down: false });
  await expect.poll(() => shines(page)).toBeUndefined();
  expect(await trails(page)).toEqual([]);

  // Above the glass, for as long as the pencil is there. Nothing tells that it has gone away.
  await expect.poll(async () => { await hover(page, [x + 60, y - 30]); return shines(page); }).toEqual([x + 60, y - 30]);
  await expect.poll(() => shines(page)).toBeUndefined();
  // Whatever it points at is not taken, and nobody writes there.
  for (const name of ["塗った図形", "本文の文字", "文字の箱", "表"] as const) {
    const at = await place(page, name);
    await stylus(page, [at as [number, number]], { lift: false });
    expect(await shines(page), name).toEqual(at);
    await stylus(page, [at as [number, number]], { down: false });
  }
  await expect(page.locator(".notebook-selection")).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement!.matches("body, button"))).toBe(true);
});

test("消える軌跡は、書いている間は全部が残り、離して1秒ほどで、まとめてすっと消える", async ({ page }) => {
  await openInApp(page, everything());
  await point(page, "消える軌跡");
  const [x, y] = await place(page, "空いた紙");
  await stylus(page, line(x - 60, y, x + 60, y));
  // Another line begins before the first one goes, and takes longer than that one would have stayed.
  await stylus(page, line(x, y - 60, x, y + 60), { lift: false });
  await page.waitForTimeout(1600);
  expect(await trails(page)).toHaveLength(2);
  const watched = page.evaluate(async () => {
    const lifted = await new Promise<number>(done => window.addEventListener("sigma-writing", () => done(performance.now()), { once: true })), seen: number[][] = [];
    for (let all = document.querySelectorAll(".notebook-trails"); all.length; all = document.querySelectorAll(".notebook-trails")) {
      seen.push([performance.now() - lifted, ...Array.from(all, trail => Number(getComputedStyle(trail).opacity))]);
      await new Promise(requestAnimationFrame);
    }
    return { seen, gone: performance.now() - lifted };
  });
  await stylus(page, [[x, y + 60]], { down: false });
  const { seen, gone } = await watched;
  // They are one light from then on.
  expect(seen.filter(([, ...lights]) => lights.length !== 1)).toEqual([]);
  expect(seen.filter(([time, light]) => time < 1050 && light < 1)).toEqual([]);
  expect(gone).toBeGreaterThan(1450);
  const fading = seen.map(([, light]) => light);
  expect(fading.every((light, i) => !i || light <= fading[i - 1])).toBe(true);
  // The machines of the CI draw without a graphics card, and show few of its steps.
  if (!process.env.CI && !slowPage) expect(fading.filter(light => light > .05 && light < .95).length).toBeGreaterThan(2);
  await expect(button(page, "軌跡を消す")).toBeDisabled();
});

for (const [name, { board = false, sheet = false }] of Object.entries({ "ページ": {}, "ホワイトボード": { board: true }, "全体の赤シートが出ているページ": { sheet: true } }) as [string, { board?: boolean; sheet?: boolean }][])
  test(`${name}でも、残る軌跡は、紙を送っても拡大しても囲んだ図形から離れず、道具を替えても残り、1回で消せる`, async ({ page }) => {
    await openInApp(page, everything({ board }));
    if (sheet) await button(page, "赤シート").click();
    await point(page, "残る軌跡");
    await expect(button(page, "軌跡を消す")).toBeDisabled();
    const [x, y] = await place(page, "塗った図形"), { width, height } = await shape(page, "filled");
    await stylus(page, Array.from({ length: 37 }, (_, i) => [x + (width / 2 + 26) * Math.cos(i / 18 * Math.PI), y + (height / 2 + 26) * Math.sin(i / 18 * Math.PI)]));
    /** How large the paper is, and in its units how far the middle of the trail is from the middle of the figure, and how large it is. */
    const around = async () => {
      const [trail, ...others] = await trails(page), figure = await shape(page, "filled"), scale = figure.width / 140;
      expect(others).toEqual([]);
      return { scale, lies: [trail.x + trail.width / 2 - figure.x - figure.width / 2, trail.y + trail.height / 2 - figure.y - figure.height / 2, trail.width, trail.height].map(way => way / scale) };
    };
    const drawn = await around();
    const stays = async (after: string) => {
      // The point was where the trail is looked at.
      await expect.poll(() => bright(page), after).toBe("0");
      const { scale, lies } = await around();
      for (const [i, way] of lies.entries()) expect(Math.abs(way - drawn.lies[i]), after).toBeLessThan(1);
      // The line is as wide on the screen as it was, bright in the middle and red beside it, whatever lies below.
      const [trail] = await trails(page), at = trail.x + trail.width, middle = trail.y + trail.height / 2;
      const [core, red, glow, beyond] = await colors(page, [[at - .5, middle], [at + 2.5, middle], [at + 7, middle], [at + 20, middle]]);
      expect(core.pale, after).toBeGreaterThan(130);
      expect(red.red, after).toBeGreaterThan(235);
      expect(red.pale, after).toBeLessThan(70);
      expect(glow.pale, after).toBeGreaterThan(red.pale + (sheet ? 10 : 60));
      if (!sheet) expect(beyond.pale, after).toBeGreaterThan(245);
      return scale;
    };
    const before = await stays("drawn");
    await pull(page, await place(page, "空いた紙"), [0, -70]);
    await settled(page);
    await stays("scrolled");
    if (board) {
      const both = (by: number): At[] => [[417 - by, 600], [417 + by, 600]];
      await touch(page, "touchStart", ...both(80));
      for (let by = 85; by <= 120; by += 5) await touch(page, "touchMove", ...both(by));
      await touch(page, "touchEnd", ...both(120));
    } else await zoomed(page, 1.5);
    await settled(page);
    expect(await stays("zoomed")).toBeGreaterThan(before * 1.3);
    for (const tool of ["書く", "なげなわ"]) { await pick(page, tool); await stays(tool); }
    await point(page, "点");
    await stays("点");
    if (sheet) { await button(page, "赤シート").click(); await expect(page.locator("[data-color-sheet]")).toHaveCount(0); await stays("the sheet is away"); }
    await button(page, "軌跡を消す").click();
    await expect.poll(() => trails(page)).toEqual([]);
    await expect(page.locator(".notebook-trails")).toHaveCount(0);
    await expect(button(page, "軌跡を消す")).toBeDisabled();
  });

for (const board of [false, true]) test(`${board ? "ホワイトボードの" : ""}「指で書く」では1本の指で指せて、2本目の指が付くと、始まったばかりの軌跡だけが消えて紙が拡大される`, async ({ page }) => {
  await landOnce(page);
  await openInApp(page, everything({ board }));
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  for (const way of ["点", "消える軌跡", "残る軌跡"] as const) {
    await point(page, way);
    const [x, y] = await place(page, "空いた紙"), paper = await shape(page, "filled");
    // One finger alone points, and moves nothing.
    await pull(page, [x - 60, y], [60, 40]);
    expect(await shape(page, "filled"), way).toEqual(paper);
    const lies = way === "残る軌跡" ? 1 : 0, count = async () => (await trails(page)).length;
    await expect.poll(count, way).toBe(lies);
    // The second one lands a moment after the first one has begun.
    await touch(page, "touchStart", [x, y]);
    await touch(page, "touchMove", [x + 12, y + 8]);
    expect(await shines(page), way).toEqual([x + 12, y + 8]);
    expect(await count(), way).toBe(way === "点" ? 0 : lies + 1);
    const both = (by: number): At[] => [[x + 12 - by, y + 8], [x + 150 + by, y + 8]];
    await touch(page, "touchStart", ...both(0));
    await expect.poll(() => shines(page), way).toBeUndefined();
    expect(await count(), way).toBe(lies);
    if (!board) await tell(page, { phase: "began", scale: 1, x: x + 81, y: y + 8 });
    for (const by of [10, 20, 30, 40]) {
      await touch(page, "touchMove", ...both(by));
      if (!board) await tell(page, { phase: "changed", scale: 1 + by / 69, x: x + 81, y: y + 8 });
    }
    expect((await shape(page, "filled")).width, way).toBeGreaterThan(paper.width * 1.3);
    expect(await shines(page), way).toBeUndefined();
    for (const by of [30, 20, 10, 0]) {
      await touch(page, "touchMove", ...both(by));
      if (!board) await tell(page, { phase: "changed", scale: 1 + by / 69, x: x + 81, y: y + 8 });
    }
    await touch(page, "touchEnd", ...both(0));
    if (!board) await tell(page, { phase: "ended" });
    await settled(page);
    expect(await count(), way).toBe(lies);
  }
});

test("光も軌跡も、ノートにも取り消しにも入らず、画像にも PDF にも写らない", async ({ page }) => {
  const asked: unknown[] = [];
  await openInApp(page, everything(), [], message => message.method === "pdf" ? new Promise(() => { asked.push(message); }) : { configured: false, user: null });
  const [x, y] = await place(page, "空いた紙"), area = { x: x - 90, y: y - 50, width: 180, height: 100 };
  // What is written before is saved first.
  await stylus(page, line(x - 60, y - 90, x + 60, y - 90));
  const saves = () => page.evaluate(() => window.tablet.saves);
  await expect.poll(saves).toBeGreaterThan(0);
  await atRest(page, saves, 1500);
  const steps = () => named(page.locator("[data-island=history]")), before = { steps: await steps(), saves: await saves(), note: JSON.stringify(await savedInApp(page)) };
  for (const way of ["点", "消える軌跡", "残る軌跡"] as const) {
    await point(page, way);
    await stylus(page, line(x - 60, y, x + 60, y));
  }
  await expect.poll(async () => (await trails(page)).length).toBe(1);
  await page.waitForTimeout(1000);
  expect({ steps: await steps(), saves: await saves(), note: JSON.stringify(await savedInApp(page)) }).toEqual(before);

  /** The most colored point of that part of the screen. */
  const colored = async () => page.evaluate(async png => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let most = 0;
    for (let i = 0; i < data.length; i += 4) most = Math.max(most, Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]));
    return most;
  }, (await page.screenshot({ clip: area })).toString("base64"));
  expect(await colored()).toBeGreaterThan(200);
  // The app takes a picture of what the lasso went around: the page, as it is on the screen then.
  await pick(page, "なげなわ");
  await stylus(page, [[area.x, area.y], [area.x + 180, area.y], [area.x + 180, area.y + 100], [area.x, area.y + 100], [area.x, area.y + 2]]);
  await page.locator(".notebook-actions").getByRole("button", { name: "その他", exact: true }).click();
  await page.getByRole("menuitem", { name: "画像にする" }).click();
  await expect.poll(() => page.evaluate(() => window.tablet.sent.some(({ action }) => action === "picture"))).toBe(true);
  expect(await colored()).toBeLessThan(3);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-picture-taken", { detail: {} })));
  await expect.poll(colored).toBeGreaterThan(200);
  // The sheets of the PDF are laid out beside the paper. The app copies them, and nothing of the light is on them.
  const dialog = await openTransfer(page, "出力する");
  await dialog.getByRole("button", { name: "出力する", exact: true }).tap();
  await expect.poll(() => asked.length, { timeout: 15_000 }).toBe(1);
  const sheets = page.locator(".preview-drawer [data-paged-surface-state=ready] .paged-surface-page");
  expect(await sheets.count()).toBeGreaterThan(5);
  await expect(sheets.locator(".notebook-pointer, .notebook-trails, .notebook-light")).toHaveCount(0);
  // Undone is what was written, and not that somebody pointed.
  expect(before.steps[0]).toBe("書いた線を戻す");
  expect(shapesOf(await savedInApp(page)).filter(({ props }) => props.ink)).toHaveLength(2);
});

test("残り方は次に開いたときも同じ。軌跡は同じノートが読み直されても残り、別のノートへ移ると消える", async ({ page }) => {
  const doc = everything();
  await openInApp(page, doc);
  await point(page, "残る軌跡");
  const [x, y] = await place(page, "空いた紙");
  await stylus(page, line(x - 60, y, x + 60, y));
  const [lay] = await trails(page);
  await openAgain(page, doc, "read-again", [], undefined, true);
  expect(await trails(page)).toEqual([lay]);
  await openAgain(page, { ...doc, docId: "doc_other" }, "other");
  expect(await trails(page)).toEqual([]);
  await page.waitForTimeout(1100);
  await openAgain(page, doc, "back");
  expect(await trails(page)).toEqual([]);
  await page.reload();
  await ready(page);
  // A note opens with a pen in hand.
  await pick(page, "赤のポインタ");
  await expect(button(page, "残る軌跡")).toHaveAttribute("aria-pressed", "true");
});
