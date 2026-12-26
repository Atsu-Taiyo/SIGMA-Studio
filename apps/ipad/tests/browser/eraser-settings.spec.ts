import { expect, test, type Locator, type Page } from "@playwright/test";
import { button, ERASED, erased, eraserButton, eraserSettings, finger, line, lined, LONG, named, onScreen, open, openEraser, openFineEraser, pick, reopen, sample, setEraser, strokes, stylus, stylusTap, text, type At } from "./notebook";

/**
 * The settings of the eraser, beside its sizes in the island and from the arc beside the tip: what they show, where they
 * lie, what closes them, and that no stroke is lost to them.
 */
const LEFT = 60, RIGHT = 240;
/** Lines beside the settings, in the part of the paper which is seen while they are open. */
const ROWS = [320, 380, 440, 500];
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], ROWS.map((y, i) => lined("line" + i, "polyline", [LEFT, y], [[0, 0], [RIGHT - LEFT, 0]])), "2.1");
const left = async (page: Page) => (await strokes(page)).map(s => s.id as string);
/** Up and down over a line. */
const over = (row: number): [At, At] => [[150, ROWS[row] - 18], [150, ROWS[row] + 18]];
const rub = async (page: Page, row: number) => { const [a, b] = await onScreen(page, over(row)); await stylus(page, line(...a, ...b)); };
const island = (page: Page) => page.locator("[data-island=tool]");
const inHand = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").getAttribute("aria-label");
const notice = (page: Page) => page.locator("[data-toast]:not([data-toast=empty])");
const box = async (at: Locator) => (await at.boundingBox())!;
const pencilAction = (page: Page, detail: object) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pencil-action", { detail })); }, detail);
/** The arc beside the tip, opened by a squeeze at a place of the screen. */
const arc = (page: Page) => page.getByRole("toolbar", { name: "ペンのそばの道具" });
const squeeze = async (page: Page, x: number, y: number) => {
  for (const phase of ["began", "ended"]) await pencilAction(page, { gesture: "squeeze", system: "palette", phase, x, y, azimuth: Math.PI / 4, at: Date.now() });
  await expect(arc(page)).toBeVisible();
};
/** The tip rests over the eraser of the arc, which opens its sizes and its settings, and lands on the settings. */
const fromArc = async (page: Page, [x, y]: At = [300, 640]) => {
  await squeeze(page, x, y);
  const at = await box(arc(page).getByRole("button", { name: "消しゴム", exact: true })), settings = arc(page).getByRole("button", { name: /^消しゴムの設定/ });
  await page.evaluate(([clientX, clientY]) => { document.elementFromPoint(clientX, clientY)!.dispatchEvent(new PointerEvent("pointermove",
    { pointerType: "pen", pointerId: 21, clientX, clientY, button: -1, buttons: 0, bubbles: true, composed: true })); }, [at.x + at.width / 2, at.y + at.height / 2]);
  await expect(settings).toBeVisible();
  await stylusTap(page, settings);
  await expect(eraserSettings(page)).toBeVisible();
};

test("消しゴムを選ぶと、島には大きさと設定のボタンだけが出て、ほかは設定の中にある", async ({ page }) => {
  await open(page, note());
  await pick(page, "消しゴム");
  expect(await named(island(page).locator("[data-row=eraser]"))).toEqual(["消しゴムの大きさ 4", "消しゴムの大きさ 8", "消しゴムの大きさ 16", "消しゴムの設定"]);
  await expect(eraserSettings(page)).toBeHidden();
  await eraserButton(page).click();
  const settings = page.getByRole("dialog", { name: "消しゴムの設定", exact: true });
  await expect(settings.getByRole("heading")).toHaveText(["消しゴムの設定", "大きさ", "消し方", "何を消すか"]);
  // Each way with a line which tells what happens.
  await expect(settings.getByRole("radiogroup", { name: "消し方" }).locator("[data-has-control]")).toHaveText(["部分なぞった所だけが消えます。", "線ごと触れた線や図形が、丸ごと消えます。"]);
  expect(await erased(settings)).toEqual(ERASED);
  await expect(settings).toContainText("切った種類は、消しゴムでなぞっても残ります。");
  await expect(settings.getByRole("switch", { name: "消したら前の道具に戻る" })).not.toBeChecked();
  // Nothing has to be confirmed, and nothing here is about the pencil itself.
  expect((await named(settings)).slice(0, 3)).toEqual(["消しゴムの大きさ 4", "消しゴムの大きさ 8", "消しゴムの大きさ 16"]);
  await expect(settings.getByRole("button")).toHaveText(["", "", "", "すべて選ぶ", "このページの書き込みを消す"]);
  await expect(settings).not.toContainText(/完了|接続/);
});

for (const [by, press] of [["ペン", stylusTap], ["指", async (page: Page, control: Locator) => control.tap()]] as const) {
  test(`${by}で押すとすぐに効き、開いている間も紙が見え、外を押すと閉じる`, async ({ page }) => {
    await open(page, note());
    await pick(page, "消しゴム");
    const settings = eraserSettings(page), control = eraserButton(page), row = (name: string) => settings.locator("[data-has-control]", { has: page.getByText(name, { exact: true }) });
    await press(page, control);
    await expect(settings).toBeVisible();
    await expect(control).toHaveAttribute("aria-expanded", "true");
    // A row is pressed anywhere, not only on its switch.
    await press(page, row("蛍光ペン"));
    await press(page, row("部分"));
    await press(page, settings.getByRole("switch", { name: "図形" }));
    await expect.poll(() => erased(settings)).toEqual(["ペン", "鉛筆", "マスキングテープ"]);
    await expect(settings.getByRole("radio", { name: "部分" })).toBeChecked();
    await press(page, settings.getByRole("button", { name: "すべて選ぶ" }));
    await expect.poll(() => erased(settings)).toEqual(ERASED);
    await expect(settings.getByRole("button", { name: "すべて選ぶ" })).toBeDisabled();
    // Nothing lies over the paper beside it.
    const [at] = await onScreen(page, [[40, 700]]);
    expect((await box(settings)).x).toBeGreaterThan(at[0]);
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)!.closest(".editor-canvas"), at)).toBe(true);
    // Its own button closes it, and so does a press on the paper, which changes nothing there.
    await press(page, control);
    await expect(settings).toBeHidden();
    await press(page, control);
    await expect(settings).toBeVisible();
    const before = await strokes(page);
    if (by === "ペン") await stylus(page, [at]);
    else await page.touchscreen.tap(...at);
    await expect(settings).toBeHidden();
    await expect(control).toHaveAttribute("aria-expanded", "false");
    expect(await inHand(page)).toBe("消しゴム");
    expect(await strokes(page)).toEqual(before);
    await reopen(page);
    await openEraser(page);
    await expect(settings.getByRole("radio", { name: "部分" })).toBeChecked();
  });
}

test.describe("開いたまま書き始める", () => {
  const gone = async (page: Page, row: number) => { await expect(page.locator(".notebook-pop")).toHaveCount(0); await expect.poll(() => left(page)).toEqual(ROWS.map((_, i) => "line" + i).filter((_, i) => i !== row)); };

  test("島から開いた設定は、ペンが紙に触れると閉じ、その1本目でもう消える", async ({ page }) => {
    await open(page, note());
    await openEraser(page);
    await rub(page, 1);
    await gone(page, 1);
  });
  test("ペンのそばに開いた設定も同じ", async ({ page }) => {
    await open(page, note());
    await fromArc(page);
    expect((await box(eraserSettings(page))).x).toBeGreaterThan((await onScreen(page, over(2)))[0][0] + 30);
    await rub(page, 2);
    await gone(page, 2);
  });
  test("「指で書く」を入れていれば、指の1本目でも消える", async ({ page }) => {
    await open(page, note());
    await button(page, "その他").click();
    await page.getByRole("switch", { name: "指で書く" }).click();
    await openEraser(page);
    await finger(page, ...over(0));
    await gone(page, 0);
  });
  for (const width of [834, 320]) test(`幅 ${width} で大きさのスライダーを開いたままでも同じ`, async ({ page }) => {
    await page.setViewportSize({ width, height: 834 });
    await open(page, note());
    const fine = await openFineEraser(page), own = island(page).locator(".notebook-eraser-size[aria-pressed=true]");
    // Where the island has no room for the three, only the one in hand is there, and the others open with the slider.
    await expect(island(page).locator(".notebook-eraser-size")).toHaveCount(width === 320 ? 1 : 3);
    await expect(fine.locator(".notebook-eraser-size")).toHaveCount(width === 320 ? 3 : 0);
    if (width === 320) await fine.getByRole("button", { name: "消しゴムの大きさ 16" }).click();
    await fine.getByRole("slider").fill("12");
    await expect(own).toHaveAttribute("aria-label", "消しゴムの大きさ 12");
    await expect(fine).toBeVisible();
    await rub(page, 1);
    await gone(page, 1);
  });
  for (const [how, take] of [["バーの「書く」", (page: Page) => stylusTap(page, "書く")], ["ダブルタップ", (page: Page) => pencilAction(page, { gesture: "tap", system: "eraser" })]] as const) {
    test(`${how}でペンに替えて書いても、1本目が残る`, async ({ page }) => {
      await open(page, note());
      await openEraser(page);
      await take(page);
      await rub(page, 1);
      await expect(eraserSettings(page)).toBeHidden();
      await expect.poll(async () => (await strokes(page)).filter(s => s.props.ink).length).toBe(1);
      expect((await left(page)).filter(id => id.startsWith("line"))).toHaveLength(ROWS.length);
    });
  }
});

test.describe("絞っていること", () => {
  /** What the button of the settings and the sizes show, without opening anything. */
  const signs = async (page: Page) => ({
    name: await eraserButton(page).getAttribute("aria-label"), funnel: await eraserButton(page).locator("svg.lucide-funnel").count(),
    crossed: await island(page).locator(".notebook-eraser-face[data-off]").count(),
  });

  test("設定のボタンだけで分かり、すべて切ると大きさにも斜線が付く", async ({ page }) => {
    await open(page, note());
    await setEraser(page, { takes: ERASED });
    expect(await signs(page)).toEqual({ name: "消しゴムの設定", funnel: 0, crossed: 0 });
    await setEraser(page, { takes: ["ペン", "鉛筆", "図形"] });
    expect(await signs(page)).toEqual({ name: "消しゴムの設定（蛍光ペン、マスキングテープは残る）", funnel: 1, crossed: 0 });
    await setEraser(page, { takes: [] });
    expect(await signs(page)).toEqual({ name: "消しゴムの設定（何も消さない）", funnel: 1, crossed: 3 });
    await expect((await openEraser(page)).getByText("すべて切れているので、なぞっても何も消えません。")).toBeVisible();
    // The same signs on the arc beside the tip.
    await page.keyboard.press("Escape");
    await fromArc(page);
    await expect(eraserSettings(page).getByText("すべて切れているので、なぞっても何も消えません。")).toBeVisible();
    await eraserSettings(page).getByRole("button", { name: "すべて選ぶ" }).click();
    expect(await signs(page)).toEqual({ name: "消しゴムの設定", funnel: 0, crossed: 0 });
  });

  test("すべて切ったままなぞると知らせが出て、そこから設定を開ける。1つ入れると知らせは消える", async ({ page }) => {
    await open(page, note());
    await setEraser(page, { takes: [] });
    await rub(page, 0);
    await expect(notice(page)).toContainText("何も消えない設定です");
    expect(await left(page)).toHaveLength(ROWS.length);
    await button(page, "何を消すかを選ぶ").click();
    await expect(eraserSettings(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    await eraserSettings(page).getByText("図形", { exact: true }).click();
    await rub(page, 0);
    await expect.poll(() => left(page)).toEqual(["line1", "line2", "line3"]);
    await expect(notice(page)).toHaveCount(0);
  });

  test("島を畳んでいても、知らせから設定を開ける", async ({ page }) => {
    await open(page, note());
    await setEraser(page, { takes: [] });
    await button(page, "設定を閉じる").click();
    await expect(island(page).getByRole("button")).toHaveCount(1);
    await rub(page, 0);
    await button(page, "何を消すかを選ぶ").click();
    await expect(eraserSettings(page)).toBeVisible();
    await expect(eraserButton(page)).toHaveAttribute("aria-expanded", "true");
  });

  test("ほかの道具に替えると、知らせも消える", async ({ page }) => {
    await open(page, note());
    await setEraser(page, { takes: [] });
    await rub(page, 0);
    await expect(notice(page)).toBeVisible();
    await pick(page, "ボールペン");
    await expect(notice(page)).toHaveCount(0);
  });
});

test.describe("消したら前の道具に戻る", () => {
  const returns = async (page: Page) => {
    const settings = await openEraser(page), control = settings.getByRole("switch", { name: "消したら前の道具に戻る" });
    await settings.getByText("消したら前の道具に戻る", { exact: true }).click();
    await expect(control).toBeChecked();
    await eraserButton(page).click();
    await expect(settings).toBeHidden();
  };

  test("初めは切れていて、消しても消しゴムのまま", async ({ page }) => {
    await open(page, note());
    await pick(page, "鉛筆");
    await pick(page, "消しゴム");
    for (const row of [0, 1]) await rub(page, row);
    await expect.poll(() => left(page)).toEqual(["line2", "line3"]);
    expect(await inHand(page)).toBe("消しゴム");
  });

  test("入れると、消し終わったときに、持っていた道具に戻る", async ({ page }) => {
    await open(page, note());
    await returns(page);
    for (const [row, tool, hand] of [[0, "なげなわ", "なげなわ"], [1, "図形", "図形"], [2, "テキスト・数式", "テキスト・数式"], [3, "鉛筆", "書く"]] as const) {
      await pick(page, tool);
      await pick(page, "消しゴム");
      // Nothing there: the eraser is still needed.
      const [a, b] = await onScreen(page, [[150, 600], [150, 640]]);
      await stylus(page, line(...a, ...b));
      expect(await inHand(page), tool).toBe("消しゴム");
      await rub(page, row);
      await expect.poll(() => inHand(page), tool).toBe(hand);
      expect(await left(page), tool).toEqual(["line0", "line1", "line2", "line3"].slice(row + 1));
    }
    // The pencil it was, not another pen, and it writes at once.
    await expect(button(page, "鉛筆")).toHaveAttribute("aria-pressed", "true");
    await rub(page, 0);
    await expect.poll(async () => (await strokes(page)).map(s => s.props.ink?.brush)).toEqual(["pencil"]);
    await button(page, "取り消す").click();
    await button(page, "取り消す").click();
    await expect.poll(() => left(page)).toEqual(["line3"]);
  });

  test("ダブルタップで借りた消しゴムも、ページの書き込みを消したときも戻る", async ({ page }) => {
    await open(page, note());
    await returns(page);
    await pick(page, "ボールペン");
    await pencilAction(page, { gesture: "tap", system: "eraser" });
    await expect.poll(() => inHand(page)).toBe("消しゴム");
    await rub(page, 0);
    await expect.poll(() => inHand(page)).toBe("書く");
    await (await openEraser(page)).getByRole("button", { name: "このページの書き込みを消す" }).click();
    await expect.poll(() => left(page)).toEqual([]);
    await expect.poll(() => inHand(page)).toBe("書く");
    await button(page, "消した書き込みを戻す").click();
    await expect.poll(() => left(page)).toEqual(["line1", "line2", "line3"]);
    expect(await inHand(page)).toBe("書く");
  });
});

/** Portrait and landscape of an 11 inch iPad, of the owner's and of the mini, and the narrow windows beside another app. */
const WINDOWS = [[834, 1194], [1194, 834], [820, 1180], [1133, 744], [744, 1133], [507, 834], [375, 834], [320, 834]] as const;
/** What is wrong with the settings as they lie there: beyond the window, wider than their place, a word which is cut, or a row too low to press. */
const faults = (page: Page) => eraserSettings(page).evaluate(pop => {
  const found: string[] = [], { left, top, right, bottom } = pop.getBoundingClientRect();
  if (left < 8 || top < 8 || right > innerWidth - 8 || bottom > innerHeight - 8) found.push(`${left}, ${top} – ${right}, ${bottom} in ${innerWidth}×${innerHeight}`);
  if (pop.scrollWidth > pop.clientWidth) found.push(`${pop.scrollWidth} wide in ${pop.clientWidth}`);
  for (const el of pop.querySelectorAll<HTMLElement>("*")) {
    const own = el.getBoundingClientRect();
    if (own.width && (own.left < left - .5 || own.right > right + .5)) found.push(`${el.tagName} ${el.textContent}: ${own.left}–${own.right}`);
    if (!el.childElementCount && el.textContent!.trim() && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline") found.push(`${el.textContent}: ${el.scrollWidth} in ${el.clientWidth}`);
  }
  const rows = pop.querySelectorAll<HTMLElement>("[data-has-control]");
  if (rows.length !== 8) found.push(`${rows.length} rows`);
  for (const row of rows) if (row.offsetHeight < 44) found.push(`${row.textContent}: ${row.offsetHeight} high`);
  if (document.documentElement.scrollWidth > innerWidth) found.push("the window goes sideways");
  return found;
});

/** What is wrong with the notice: it is read to its end, and all of it stays in the window. */
const said = (page: Page) => notice(page).evaluate(own => {
  const found: string[] = [], words = own.querySelector("[data-toast-message]")!;
  if (words.scrollWidth > words.clientWidth) found.push(`${words.textContent}: ${words.scrollWidth} in ${words.clientWidth}`);
  const boxes = [own, ...own.querySelectorAll("button")].map(el => el.getBoundingClientRect());
  if (boxes.some(({ left, right }) => left < 0 || right > innerWidth)) found.push(boxes.map(({ left, right }) => `${left}–${right}`).join(", "));
  return found;
});

for (const [width, height] of WINDOWS) test(`${width}×${height}: 設定が窓に収まり、終わりまで押せる`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await open(page, note());
  await openEraser(page);
  expect(await faults(page)).toEqual([]);
  // The name of the button which opens it stays in sight.
  const own = await box(eraserSettings(page)), control = await box(eraserButton(page));
  expect(own.y).toBeGreaterThanOrEqual(control.y + control.height);
  for (const control of await eraserSettings(page).locator("[data-has-control], button:enabled:not([role=switch])").all()) await control.click({ trial: true, timeout: 5_000 });
  // With few kinds on there are more words, in what stays and in what the button at the end takes.
  await setEraser(page, { takes: ["鉛筆", "蛍光ペン", "マスキングテープ", "図形"] });
  await openEraser(page);
  expect(await faults(page)).toEqual([]);
  await eraserSettings(page).getByRole("button", { name: "このページの選んだ種類を消す" }).click();
  await expect.poll(() => left(page)).toEqual([]);
  await expect.poll(() => said(page)).toEqual([]);
});

for (const [width, height] of [[834, 1194], [320, 834]] as const) test(`英語でも ${width}×${height} の窓に収まる`, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sigma-studio:ui-locale", "en"));
  await page.setViewportSize({ width, height });
  await open(page, note());
  await button(page, "Eraser").click();
  await eraserButton(page).click();
  await expect(eraserSettings(page).getByRole("heading")).toHaveText(["Eraser settings", "Size", "Mode", "What to erase"]);
  expect(await faults(page)).toEqual([]);
  await eraserSettings(page).getByText("Highlighter", { exact: true }).click();
  await expect(eraserButton(page)).toHaveAttribute("aria-label", "Eraser settings (Highlighter stay)");
  expect(await faults(page)).toEqual([]);
  await eraserSettings(page).getByRole("button", { name: "Erase the chosen kinds on this page" }).click();
  await expect.poll(() => said(page)).toEqual([]);
});

test("ペンのそばの弧からも同じ設定が開き、窓のどこで握っても収まる。選んだことは島と同じ", async ({ page }) => {
  await open(page, note());
  await pick(page, "ボールペン");
  for (const at of [[300, 640], [40, 260], [800, 300], [30, 1150], [800, 1160]] as At[]) {
    await fromArc(page, at);
    await expect(arc(page)).toBeHidden();
    expect(await inHand(page)).toBe("消しゴム");
    expect(await faults(page), at.join()).toEqual([]);
    // Closed by a press on the paper beside it, where nothing lies.
    const { x, width } = await box(eraserSettings(page));
    await stylus(page, [[x > 60 ? x - 30 : x + width + 30, 1100]]);
    await expect(eraserSettings(page)).toBeHidden();
  }
  await fromArc(page);
  await eraserSettings(page).getByText("鉛筆", { exact: true }).click();
  await eraserSettings(page).getByText("部分", { exact: true }).click();
  await expect(eraserButton(page)).toHaveAttribute("aria-label", "消しゴムの設定（鉛筆は残る）");
  // Its button in the island opens the same ones below itself.
  await eraserButton(page).click();
  await expect(eraserButton(page)).toHaveAttribute("aria-expanded", "true");
  const settings = eraserSettings(page), control = await box(eraserButton(page));
  await expect.poll(async () => (await box(settings)).y).toBeGreaterThanOrEqual(control.y + control.height);
  expect(await erased(settings)).toEqual(ERASED.filter(kind => kind !== "鉛筆"));
  await expect(settings.getByRole("radio", { name: "部分" })).toBeChecked();
});
