import { expect, test, type Page } from "@playwright/test";
import { addPage, bodyOf, button, glyph, line, LONG, open, pencil, pick, reopen, sample, saved, shape, sheetsOf, strokes, text, writingSettings } from "./notebook";

const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
const tablet = (page: Page) => page.locator(".editor-canvas");
const pages = async (page: Page) => (await button(page, "ページ一覧").innerText()).replaceAll(" ", "");
const end = (page: Page) => tablet(page).evaluate(el => { el.scrollTop = el.scrollHeight; });

/** What WebKit sends for a finger, a palm, a mouse or a pencil. */
async function touch(page: Page, type: "touch" | "pen", points: [number, number][], { id = 11, first = true, last = "pointerup", hold = 0 } = {}) {
  await page.evaluate(async ([kind, list, pointerId, begins, finalEvent, wait]) => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId, pointerType: kind, clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1, pressure: .5 }));
    // A made-up pointer cannot be captured.
    Element.prototype.setPointerCapture = () => {};
    if (begins) send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    if (wait) await new Promise(r => setTimeout(r, wait));
    if (finalEvent) send(finalEvent, list[list.length - 1]);
  }, [type, points, id, first, last, hold] as const);
  await page.waitForTimeout(150);
}
test("指の書き始めの点が2度届いても、線は1度だけ引かれる", async ({ page }) => {
  await open(page, note());
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  await page.evaluate(() => {
    const target = document.elementFromPoint(200, 500)!;
    const make = (name: string, x: number) => new PointerEvent(name, { pointerId: 11, pointerType: "touch", clientX: 200 + x, clientY: 500 + x / 2,
      bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 });
    Element.prototype.setPointerCapture = () => {};
    // This is what an iPad sends: the second event starts over from the first point.
    const move = (...xs: number[]) => {
      const e = make("pointermove", xs[xs.length - 1]);
      e.getCoalescedEvents = () => xs.map(x => make("pointermove", x));
      target.dispatchEvent(e);
    };
    target.dispatchEvent(make("pointerdown", 0));
    move(10, 20, 30);
    move(10, 20, 30, 40, 50);
    move(60);
    move(60, 70);
    // Going back over the line is still drawn.
    move(60, 50);
    target.dispatchEvent(make("pointerup", 50));
  });
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  const [{ props }] = await strokes(page);
  const xs = props.points.map((p: { x: number }) => p.x);
  expect(xs.map((x: number) => Math.round(x / xs[1]))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 6, 5]);
});

const emit = (page: Page, name: string, detail: unknown) =>
  page.evaluate(([type, value]) => { window.dispatchEvent(new CustomEvent(type as string, { detail: value })); }, [name, detail]);

/** What the iPad app sends while a finger pulls the end of the last page up, then lets go. */
async function pull(page: Page, distances: number[], { lift = true } = {}) {
  for (const distance of distances) { await emit(page, "sigma-pull", { phase: "changed", distance }); await page.waitForTimeout(16); }
  if (lift) await emit(page, "sigma-pull", { phase: "ended" });
  await page.waitForTimeout(lift ? 400 : 60);
}
/** What the page tells the iPad app, from the moment this is called. */
const listen = (page: Page) => page.evaluate(() => {
  const told: unknown[] = [];
  Object.assign(window, { told, webkit: { messageHandlers: { notebook: { postMessage: (m: unknown) => told.push(m) } } } });
});
const told = (page: Page, action: string) =>
  page.evaluate(name => (window as unknown as { told: { action: string }[] }).told.filter(m => m.action === name), action);

test("最後のページの下を決めた長さより引いて離すと、同じ紙のページが1枚だけ増えてそこへ移る", async ({ page }) => {
  await open(page, note());
  await button(page, "その他").click();
  await page.getByRole("radio", { name: "横罫" }).click();
  await button(page, "その他").click();
  await end(page);
  await pull(page, [10, 40, 70], { lift: false });
  const mark = page.locator(".notebook-pull");
  await expect(mark).toBeVisible();
  await expect(mark).not.toHaveAttribute("data-armed");
  // Far past the length it is still one page.
  await pull(page, [85, 160, 240, 200], { lift: false });
  await expect(mark).toHaveAttribute("data-armed", "");
  await pull(page, []);
  await expect(mark).toHaveCount(0);
  await expect.poll(() => pages(page)).toBe("2/2");
  await page.waitForTimeout(600);
  expect(await pages(page)).toBe("2/2");
  const doc = await saved(page);
  expect(sheetsOf(doc).map(sheet => sheet.background)).toEqual(["lines", "lines"]);
  // One step of undo takes it away again.
  await button(page, "取り消す").click();
  await expect.poll(async () => (await pages(page)).split("/")[1]).toBe("1");
  await button(page, "やり直す").click();
  await expect.poll(async () => (await pages(page)).split("/")[1]).toBe("2");
  await reopen(page);
  expect((await pages(page)).split("/")[1]).toBe("2");
});

test("決めた長さに届かずに離すと何も起きず、戻してから離しても増えない", async ({ page }) => {
  await open(page, note());
  await end(page);
  await pull(page, [20, 50, 79]);
  await pull(page, [60, 100, 120, 70, 30]);
  await page.waitForTimeout(300);
  expect(await pages(page)).toBe("1/1");
  expect(sheetsOf(await saved(page))).toHaveLength(0);
  // Sending the page down to its end makes no page either.
  await end(page);
  await page.waitForTimeout(300);
  expect(await pages(page)).toBe("1/1");
});

test("速く送った指が下の端を大きく越えても増えず、遅くなってから離すと増える", async ({ page }) => {
  await open(page, note());
  await end(page);
  await listen(page);
  for (const distance of [40, 130, 190]) await emit(page, "sigma-pull", { phase: "changed", distance, fast: true });
  await emit(page, "sigma-pull", { phase: "ended" });
  await page.waitForTimeout(400);
  expect(await pages(page)).toBe("1/1");
  expect(await told(page, "pull")).toEqual([]);
  await emit(page, "sigma-pull", { phase: "changed", distance: 150, fast: true });
  await emit(page, "sigma-pull", { phase: "changed", distance: 170, fast: false });
  await emit(page, "sigma-pull", { phase: "ended" });
  await expect.poll(() => pages(page)).toBe("2/2");
});

test("引いて決めた長さを越えたときと戻したときに、アプリへ知らせる", async ({ page }) => {
  await open(page, note());
  await listen(page);
  await pull(page, [30, 90, 120, 40]);
  expect(await told(page, "pull")).toEqual([{ action: "pull", armed: true }, { action: "pull", armed: false }]);
  // The app lets the end of the pages bounce, and pulls it.
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  expect((await told(page, "tool")).at(-1)).toMatchObject({ pages: true });
});

test("ページを足すボタンは上のバーに無く、その他とページ一覧にある", async ({ page }) => {
  await open(page, note());
  await expect(page.locator(".notebook-tools").getByRole("button", { name: "ページを追加" })).toHaveCount(0);
  await addPage(page);
  await expect.poll(() => pages(page)).toBe("2/2");
  // In the list it goes in after the page which is held, or after the one which is seen. The list stays open and shows it.
  await button(page, "ページ一覧").click();
  await button(page, "1 ページ").click({ button: "right" });
  await page.getByRole("menuitem", { name: "次に追加", exact: true }).click();
  await expect(button(page, "3 ページ")).toBeVisible();
  await button(page, "ページを追加").click();
  await expect(button(page, "4 ページ")).toBeVisible();
  await button(page, "ページ一覧").click();
  await expect(button(page, "4 ページ")).toHaveCount(0);
  await expect.poll(async () => (await pages(page)).split("/")[1]).toBe("4");
});

test("足したページは、移る間も今のページのままになる", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(200, 500, 320, 500));
  await addPage(page);
  await expect.poll(() => pages(page)).toBe("2/2");
  await button(page, "ページ一覧").click();
  await button(page, "1 ページ").click();
  await expect.poll(() => pages(page)).toBe("1/2");
  await page.waitForTimeout(600);
  // Every page shown from the moment the next one is added. The page before it must not come back while the paper moves.
  await page.evaluate(() => {
    const seen: string[] = [], label = document.querySelector(".notebook-tools [aria-label='ページ一覧']")!;
    Object.assign(window, { seen });
    new MutationObserver(() => seen.push(label.textContent!.replaceAll(" ", ""))).observe(label, { childList: true, characterData: true, subtree: true });
  });
  await addPage(page);
  await expect.poll(() => pages(page)).toBe("2/3");
  await page.waitForTimeout(1200);
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  const arrived = seen.indexOf("2/3");
  expect(seen.slice(arrived).every(value => value === "2/3"), seen.join(" ")).toBe(true);
});

test("指1本では書かず、道具を選んだまま紙が動く", async ({ page }) => {
  await open(page, note());
  await touch(page, "touch", line(200, 500, 300, 620));
  expect(await strokes(page)).toHaveLength(0);
  // Nothing on the page stops the browser from scrolling with one finger.
  expect(await page.locator(".page-canvas").evaluate(el => getComputedStyle(el).touchAction)).not.toBe("none");
  for (const name of ["消しゴム", "なげなわ", "蛍光ペン"]) {
    await pick(page, name);
    await touch(page, "touch", line(200, 500, 300, 620));
  }
  expect(await strokes(page)).toHaveLength(0);
});

test("ペンで本文に触れても、書く道具のままなら選択もキーボードも出ない", async ({ page }) => {
  await open(page, note());
  const at = await glyph(page, "単調性");
  await emit(page, "sigma-writing", true);
  await page.touchscreen.tap(at.x + 4, at.y + 6);
  await emit(page, "sigma-writing", false);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.activeElement?.closest(".page-canvas") !== null && document.activeElement !== document.body)).toBe(false);
  await button(page, "テキスト・数式").click();
  await page.touchscreen.tap(at.x + 4, at.y + 6);
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest(".page-canvas"))).toBe(true);
});

test("「指で書く」を入れると指で書け、2本目の指で取りやめる", async ({ page }) => {
  await open(page, note());
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  await touch(page, "touch", line(200, 500, 300, 540));
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  // The first of two fingers has moved a little before the second one arrives.
  await touch(page, "touch", line(200, 600, 220, 610), { last: "" });
  await touch(page, "touch", [[400, 600]], { id: 12, last: "" });
  await touch(page, "touch", [[460, 600]], { id: 13, last: "" });
  for (const id of [11, 12, 13]) await touch(page, "touch", [[220, 610]], { id, first: false });
  expect(await strokes(page)).toHaveLength(1);
  await reopen(page);
  await touch(page, "touch", line(200, 640, 300, 660));
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
});

test("ペンで書いている間と直後は、手が触れても何も起きない", async ({ page }) => {
  await open(page, note());
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  await emit(page, "sigma-writing", true);
  await touch(page, "touch", line(400, 700, 440, 720));
  await emit(page, "sigma-writing", false);
  await touch(page, "touch", line(400, 700, 440, 720));
  expect(await strokes(page)).toHaveLength(0);
  // A palm that came first: its line goes away when the pencil touches the glass.
  await page.waitForTimeout(600);
  await touch(page, "touch", line(400, 700, 440, 720), { last: "" });
  await emit(page, "sigma-writing", true);
  await touch(page, "touch", [[440, 720]], { first: false });
  await emit(page, "sigma-writing", false);
  await pencil(page, line(200, 500, 300, 520));
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
});

test("蛍光ペンとテープは曲がった線のまま引け、終わりで止めると直線になる", async ({ page }) => {
  await open(page, note());
  const wave = Array.from({ length: 30 }, (_, i): [number, number] => [150 + i * 8, 420 + Math.sin(i / 4) * 24]);
  for (const name of ["蛍光ペン", "マスキングテープ"]) {
    await pick(page, name);
    await pencil(page, wave);
    const free = (await strokes(page)).at(-1);
    expect(free.props.points).toHaveLength(30);
    const ys = free.props.points.map((p: { y: number }) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(40);
    await pencil(page, wave.map(([x, y]) => [x, y + 120]), { held: true });
    expect((await strokes(page)).at(-1).props.points).toHaveLength(2);
  }
  // Almost level becomes level.
  await pick(page, "蛍光ペン");
  await touch(page, "pen", line(150, 700, 380, 706), { hold: 600 });
  const line2 = (await strokes(page)).at(-1);
  expect(line2.props.points).toHaveLength(2);
  expect(line2.props.points[1].y).toBe(0);
  await touch(page, "pen", line(150, 760, 380, 766));
  expect((await strokes(page)).at(-1).props.points.length).toBeGreaterThan(5);
});

test("ペンで書いた文字の終わりで止まっても、文字は直線にならない", async ({ page }) => {
  await open(page, note());
  const loop = Array.from({ length: 24 }, (_, i): [number, number] => [300 + 40 * Math.cos(i / 4), 500 + 40 * Math.sin(i / 4)]);
  await pencil(page, loop, { held: true });
  expect((await strokes(page)).at(-1).props.points).toHaveLength(24);
});

test("蛍光ペンは文字の下に入り、1本の中では濃さが変わらない", async ({ page }) => {
  await open(page, note());
  await pick(page, "蛍光ペン");
  const at = await glyph(page, "単調性");
  await pencil(page, line(at.x, at.y + 10, at.x + 120, at.y + 10));
  // Forth and back over the same place, beside the text.
  await pencil(page, [...line(200, 500, 400, 500), ...line(400, 500, 300, 500)]);
  const [marked] = await strokes(page);
  expect(marked.stackLayer).toBe("background");
  await expect(page.locator(`.page-overlay-background-layer [data-overlay-shape-id="${marked.id}"]`)).toBeAttached();
  const picture = (await page.screenshot({ scale: "css" })).toString("base64");
  const [once, twice, letters] = await page.evaluate(async ([png, x, y]) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const at = (px: number, py: number) => Array.from(context.getImageData(px, py, 1, 1).data.slice(0, 3));
    let darkest = 255;
    const { data } = context.getImageData(x as number, y as number, 60, 16);
    for (let i = 0; i < data.length; i += 4) darkest = Math.min(darkest, Math.max(data[i], data[i + 1], data[i + 2]));
    return [at(240, 500), at(350, 500), darkest] as const;
  }, [picture, Math.round(at.x), Math.round(at.y + 2)] as const);
  expect(once).toEqual(twice);
  expect(once[2]).toBeLessThan(220);
  // The letters keep their full black.
  expect(letters).toBeLessThan(45);
});

test("書くの種類は島で選ぶとすぐ効き、種類ごとの色と太さが開き直しても残る", async ({ page }) => {
  await open(page, note());
  await expect(button(page, "万年筆")).toBeVisible();
  await button(page, "万年筆").click();
  await button(page, "色 4").click();
  // The width in hand, pressed again, is set to any other.
  await button(page, "太さ 6").click();
  await button(page, "太さ 6").click();
  await page.getByRole("slider", { name: "太さを細かく変える" }).fill("9");
  await page.keyboard.press("Escape");
  // Writing goes on without closing the settings first.
  await pencil(page, line(200, 600, 300, 620));
  let [stroke] = await strokes(page);
  expect(stroke.props).toMatchObject({ color: "#22836c", ink: { brush: "fountain", width: 9 } });
  await pick(page, "蛍光ペン");
  await button(page, "色 2").click();
  await reopen(page);
  await expect(button(page, "蛍光ペン")).toHaveAttribute("aria-pressed", "true");
  await pencil(page, line(200, 660, 300, 680));
  expect((await strokes(page)).at(-1).props).toMatchObject({ color: "#5fddb4", ink: { brush: "highlighter" } });
  await button(page, "万年筆").click();
  await pencil(page, line(200, 700, 300, 720));
  [stroke] = (await strokes(page)).slice(-1);
  expect(stroke.props).toMatchObject({ color: "#22836c", ink: { brush: "fountain", width: 9 } });
});

test("2本指の合図で取り消し、3本指の合図でやり直す", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(200, 500, 300, 520));
  await pencil(page, line(200, 540, 300, 560));
  await emit(page, "sigma-undo", true);
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  await emit(page, "sigma-redo", true);
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
});

test("ペンのダブルタップで消しゴムと行き来し、パレットを出す動作にも応える", async ({ page }) => {
  await open(page, note());
  await emit(page, "sigma-pencil-action", { gesture: "tap", system: "eraser" });
  await expect(button(page, "消しゴム")).toHaveAttribute("aria-pressed", "true");
  await emit(page, "sigma-pencil-action", { gesture: "tap", system: "eraser" });
  await expect(button(page, "書く")).toHaveAttribute("aria-pressed", "true");
  await emit(page, "sigma-pencil-action", { gesture: "tap", system: "options" });
  await expect(page.getByRole("toolbar", { name: "ペンのそばの道具" })).toBeVisible();
});

test("消しゴムはなぞった線だけを消し、取り消し1回で戻る", async ({ page }) => {
  await open(page, note());
  for (const y of [500, 540, 580]) await pencil(page, line(200, y, 320, y));
  await button(page, "消しゴム").click();
  await touch(page, "pen", line(260, 480, 260, 555));
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await strokes(page)).length).toBe(3);
  for (const stroke of await strokes(page)) {
    await expect(page.locator(`[data-overlay-shape-id="${stroke.id}"]`)).toBeVisible();
  }
});

test("囲んだ線は、道具を替えずに指でもペンでも動かせる", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(200, 500, 320, 500));
  await button(page, "なげなわ").click();
  await touch(page, "pen", [[180, 470], [340, 470], [340, 530], [180, 530], [180, 472]]);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  const before = await shape(page, (await strokes(page))[0].id);
  await page.waitForTimeout(600);
  await touch(page, "touch", line(260, 500, 300, 640));
  const after = await shape(page, (await strokes(page))[0].id);
  expect(after.x - before.x).toBeCloseTo(40, 0);
  expect(after.y - before.y).toBeCloseTo(140, 0);
});

test("つまんだ所を中心に拡大し、続きから書ける", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(300, 500, 400, 500));
  const id = (await strokes(page))[0].id;
  const before = await shape(page, id);
  await emit(page, "sigma-pinch", { phase: "began", scale: 1, x: 350, y: 500 });
  await emit(page, "sigma-pinch", { phase: "changed", scale: 1.6, x: 350, y: 520 });
  await page.waitForTimeout(60);
  const during = await shape(page, id);
  await emit(page, "sigma-pinch", { phase: "ended", scale: 1.6, x: 350, y: 520 });
  await page.waitForTimeout(200);
  const after = await shape(page, id);
  expect(after.width / before.width).toBeCloseTo(1.6, 1);
  for (const box of [during, after]) {
    expect(Math.abs(box.x + box.width / 2 - 350)).toBeLessThan(4);
    expect(Math.abs(box.y + box.height / 2 - 520)).toBeLessThan(4);
  }
});

test("開き直すと、前に見ていたページの位置に戻る", async ({ page }) => {
  await open(page, note());
  await addPage(page);
  await expect.poll(() => pages(page)).toBe("2/2");
  await page.waitForTimeout(900);
  const top = await tablet(page).evaluate(el => el.scrollTop);
  expect(top).toBeGreaterThan(600);
  await reopen(page);
  await expect.poll(async () => Math.abs(await tablet(page).evaluate(el => el.scrollTop) - top)).toBeLessThan(3);
  expect(await pages(page)).toBe("2/2");
});

test("ページ一覧の絵を押すとそのページへ移り、削除は取り消しで戻る", async ({ page }) => {
  await open(page, note());
  await pencil(page, line(200, 500, 320, 500));
  await addPage(page);
  await expect.poll(() => pages(page)).toBe("2/2");
  await button(page, "ページ一覧").click();
  await expect(page.locator(".notebook-thumb [data-ink-brush]")).toHaveCount(1);
  await button(page, "1 ページ").click();
  await expect.poll(() => pages(page)).toBe("1/2");
  await button(page, "選ぶ").click();
  await button(page, "1 ページ").click();
  await button(page, "削除").click();
  await expect(button(page, "2 ページ")).toHaveCount(0);
  expect(await strokes(page)).toHaveLength(0);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  expect(sheetsOf(await saved(page))).toHaveLength(2);
});

test("紙面に固定した線は、上で改行しても動かない", async ({ page }) => {
  await open(page, note());
  await writingSettings(page);
  await page.getByRole("switch", { name: "書いた線を紙面に固定する" }).click();
  await page.getByRole("dialog", { name: "設定" }).getByRole("button", { name: "閉じる" }).click();
  const at = await glyph(page, "最後に", 0);
  await pencil(page, line(at.x, at.y + 20, at.x + 60, at.y + 20));
  const id = (await strokes(page))[0].id;
  const before = await shape(page, id);
  await button(page, "テキスト・数式").click();
  await page.locator('.editor-canvas [data-sigma-doc-id="p_a"]').click();
  await page.keyboard.press("Home");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  expect(await shape(page, id)).toEqual(before);
  await reopen(page);
  expect(Math.abs((await shape(page, id)).y - before.y)).toBeLessThan(1);
});

test("図は何本で描いてもばらばらにならず、上の文章と一緒に動く", async ({ page }) => {
  const room = { ...text("p_b", "グラフを描いて確かめよう"), spaceAfterPx: 320 };
  await open(page, sample([text("p_a", "まず問題を読む"), room, text("p_c", "終わりの段落")], [], "2.1"));
  const head = await glyph(page, "グラフ"), foot = await glyph(page, "終わりの");
  const x = head.x+40, y = head.y+200;
  await pencil(page, line(x, y, x+300, y));
  await pencil(page, line(x+60, y+60, x+60, y-130));
  await pencil(page, line(x+60, y, x+280, y-120));
  // Labels stand a little apart from the lines, and a marker fills the space between them.
  await page.waitForTimeout(1600);
  await pencil(page, line(x+305, y+16, x+318, y+30, 3));
  await pencil(page, line(x+318, y+16, x+305, y+30, 3));
  await pick(page, "蛍光ペン");
  await pencil(page, line(x+120, y-4, x+120, y-30));
  await expect.poll(async () => (await strokes(page)).length).toBe(6);
  const ids: string[] = (await strokes(page)).map((s: { id: string }) => s.id);
  const places = () => Promise.all(ids.map(id => shape(page, id)));
  const before = await places();

  await button(page, "テキスト・数式").click();
  const first = await glyph(page, "まず");
  await page.mouse.click(first.x+1, first.y+8);
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  const moved = (await glyph(page, "グラフ")).y-head.y;
  expect(moved).toBeGreaterThan(20);
  expect((await glyph(page, "終わりの")).y-foot.y).toBeCloseTo(moved, 0);
  const check = async () => (await places()).forEach((now, i) => {
    expect.soft(now.y-before[i].y, `${i+1}本目`).toBeCloseTo(moved, 0);
    expect.soft(now.x-before[i].x, `${i+1}本目`).toBeCloseTo(0, 0);
  });
  await check();
  await reopen(page);
  await check();
});

test("本文の後ろの空いた所に描いた図は、上の文章を直しても紙の同じ所に残る", async ({ page }) => {
  await open(page, sample([text("p_a", "まず問題を読む")], [], "2.1"));
  const head = await glyph(page, "まず");
  await pencil(page, line(200, head.y+300, 500, head.y+300));
  await pencil(page, line(300, head.y+200, 300, head.y+380));
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
  const ids: string[] = (await strokes(page)).map((s: { id: string }) => s.id);
  const before = await Promise.all(ids.map(id => shape(page, id)));
  await button(page, "テキスト・数式").click();
  await page.mouse.click(head.x+1, head.y+8);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  expect(await Promise.all(ids.map(id => shape(page, id)))).toEqual(before);
});

test("囲んで動かした図も、そのあと一緒に動く", async ({ page }) => {
  const room = { ...text("p_b", "グラフを描いて確かめよう"), spaceAfterPx: 320 };
  await open(page, sample([text("p_a", "まず問題を読む"), room, text("p_c", "終わりの段落")], [], "2.1"));
  const head = await glyph(page, "グラフ");
  const x = head.x+80, y = head.y+140;
  await pencil(page, line(x, y, x+200, y));
  await pencil(page, line(x+60, y-50, x+60, y+60));
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
  await button(page, "なげなわ").click();
  await page.mouse.move(x-20, y-70);
  await page.mouse.down();
  for (const [px, py] of [[x+220, y-70], [x+220, y+80], [x-20, y+80], [x-20, y-60]]) await page.mouse.move(px, py, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(x+100, y+20);
  await page.mouse.down();
  await page.mouse.move(x+140, y-60, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const ids: string[] = (await strokes(page)).map((s: { id: string }) => s.id);
  const before = await Promise.all(ids.map(id => shape(page, id)));
  await button(page, "テキスト・数式").click();
  const first = await glyph(page, "まず");
  await page.mouse.click(first.x+1, first.y+8);
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  const after = await Promise.all(ids.map(id => shape(page, id)));
  const moved = (await glyph(page, "グラフ")).y-head.y;
  expect(moved).toBeGreaterThan(10);
  after.forEach((now, i) => expect.soft(now.y-before[i].y).toBeCloseTo(moved, 0));
});
