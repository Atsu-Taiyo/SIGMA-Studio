import { expect, test, type Page } from "@playwright/test";
import { filledNote, openAgain, openInApp } from "./fixtures";
import { looks, make } from "./material";
import { bodyOf, button, ERASED, erased, eraserButton, eraserSettings, geo, line, lined, LONG, onScreen, open, openEraser, pick, reopen, sample, saved, setEraser, shapesOf, sheetsOf, strokes, stylus, text, type At } from "./notebook";

/**
 * What the eraser takes: the kinds which are on, and nothing of the others, in both ways and with every size. And
 * everything of a page at once, which comes back as it was.
 */
type Kept = { id: string; type: string; x: number; y: number; props: { points?: { x: number; y: number }[]; ink?: { brush: string } } };
const kept = async (page: Page): Promise<Kept[]> => strokes(page);
const KIND_OF: Record<string, string> = { pen: "ペン", fountain: "ペン", pencil: "鉛筆", highlighter: "蛍光ペン", tape: "マスキングテープ" };
const kindOf = ({ props }: Kept) => props.ink ? KIND_OF[props.ink.brush] : "図形";
const but = (...kinds: string[]) => ERASED.filter(kind => !kinds.includes(kind));

/** A straight line of everything the eraser can take, each in a row of its own: the pen, its kind, and how far down. The figure is in the note already. */
const LEFT = 80, MIDDLE = 240, RIGHT = 400;
const ROWS = [["ボールペン", "ペン", 290], ["万年筆", "ペン", 340], ["鉛筆", "鉛筆", 390], ["蛍光ペン", "蛍光ペン", 440], ["マスキングテープ", "マスキングテープ", 490], [undefined, "図形", 540]] as const;
const figureAt = (y: number) => lined("figure", "polyline", [LEFT, y], [[0, 0], [RIGHT - LEFT, 0]]);
const note = (...shapes: object[]) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");
/** The pencil from one place of the paper to another. */
const draw = async (page: Page, from: At, to: At) => { const [a, b] = await onScreen(page, [from, to]); await stylus(page, line(...a, ...b)); };
const drawRows = async (page: Page, rowOf = (row: number) => row) => {
  for (const [pen, , row] of ROWS) if (pen) { await pick(page, pen); await draw(page, [LEFT, rowOf(row)], [RIGHT, rowOf(row)]); }
  await expect.poll(async () => (await kept(page)).length).toBe(ROWS.length);
};
/** What lies in a row, from left to right: where each piece begins and ends. */
const inRow = (all: Kept[], row: number) => all.filter(s => s.props.points && Math.abs(s.y + s.props.points[0].y - row) < 3)
  .map(s => s.props.points!.map(p => s.x + p.x)).map(xs => [Math.min(...xs), Math.max(...xs)]).sort(([a], [b]) => a - b);
const undo = (page: Page) => button(page, "取り消す").click();

for (const mode of ["部分", "線ごと"] as const) for (const size of [1, 4, 8, 16, 48]) {
  test(`${mode}、大きさ ${size}: 入れた種類だけが消え、切った種類は少しも変わらない`, async ({ page }) => {
    test.setTimeout(120_000);
    await open(page, note(figureAt(540)));
    await drawRows(page);
    const before = await kept(page);
    await setEraser(page, { mode, size });
    for (const kind of ERASED) for (const takes of [[kind], but(kind)]) {
      const what = "入: " + takes.join("、"), stays = (s: Kept) => !takes.includes(kindOf(s));
      await setEraser(page, { takes });
      await draw(page, [MIDDLE, 265], [MIDDLE, 565]);
      const left = mode === "部分" ? 2 : 0;
      await expect.poll(async () => { const all = await kept(page); return ROWS.map(([, , row]) => inRow(all, row).length); }, what)
        .toEqual(ROWS.map(([, kind]) => takes.includes(kind) ? left : 1));
      const after = await kept(page);
      expect(after.filter(stays), what).toEqual(before.filter(stays));
      // Of a line which is cut only as much is gone as the eraser is wide.
      if (left) for (const [, kind, row] of ROWS) if (takes.includes(kind)) {
        const [[from, end], [start, to]] = inRow(after, row);
        expect(Math.abs(from - LEFT) + Math.abs(to - RIGHT), `${what} (${row})`).toBeLessThan(1);
        expect(start - end, `${what} (${row})`).toBeGreaterThan(2 * size - 1.5);
        expect(start - end, `${what} (${row})`).toBeLessThan(2 * size + 6);
      }
      await undo(page);
      await expect.poll(() => kept(page), what).toEqual(before);
    }
  });
}

test("消しゴムの大きさは、線に届くかどうかを決める", async ({ page }) => {
  await open(page, note());
  await pick(page, "ボールペン");
  await draw(page, [LEFT, 400], [RIGHT, 400]);
  await expect.poll(async () => inRow(await kept(page), 400)).toHaveLength(1);
  const before = await kept(page);
  // Along the line, this far below it.
  for (const mode of ["部分", "線ごと"] as const) for (const [size, beside, reaches] of [[4, 7, false], [8, 7, true], [8, 12, false], [16, 12, true]] as const) {
    await setEraser(page, { mode, size });
    await draw(page, [MIDDLE - 60, 400 + beside], [MIDDLE + 60, 400 + beside]);
    if (!reaches) { expect(await kept(page), `${mode} ${size}`).toEqual(before); continue; }
    await expect.poll(async () => inRow(await kept(page), 400).length, `${mode} ${size}`).toBe(mode === "部分" ? 2 : 0);
    await undo(page);
    await expect.poll(() => kept(page)).toEqual(before);
  }
});

for (const mode of ["部分", "線ごと"] as const) {
  test(`${mode}: 重なった所をなぞっても、切った種類だけが残る`, async ({ page }) => {
    test.setTimeout(120_000);
    // Everything lies on one line, each on the one before.
    await open(page, note(figureAt(400)));
    await drawRows(page, () => 400);
    const before = await kept(page);
    await setEraser(page, { mode, size: 8 });
    for (const off of [...ERASED.map(kind => [kind]), ["ペン", "マスキングテープ"], ["蛍光ペン", "図形"], ["ペン", "鉛筆", "図形"]]) {
      const what = "切: " + off.join("、"), stays = (s: Kept) => off.includes(kindOf(s)), some = before.filter(stays);
      await setEraser(page, { takes: but(...off) });
      await draw(page, [MIDDLE, 375], [MIDDLE, 425]);
      await expect.poll(async () => (await kept(page)).length, what).toBe(some.length + (mode === "部分" ? 2 * (before.length - some.length) : 0));
      const after = await kept(page);
      expect(after.filter(stays), what).toEqual(some);
      for (const { id } of some) await expect(page.locator(`.editor-canvas .page-canvas [data-overlay-shape-id="${id}"]`).first(), what).toBeVisible();
      expect(inRow(after.filter(s => !stays(s)), 400).every(([from, to]) => to < MIDDLE || from > MIDDLE), what).toBe(true);
      await undo(page);
      await expect.poll(() => kept(page), what).toEqual(before);
    }
  });
}

/** What is chosen, as the settings show it. The sizes are in the island as well. */
const chosen = async (page: Page) => {
  const settings = await openEraser(page), sizes = await page.locator(".notebook-eraser-size[aria-pressed=true]").evaluateAll(all => all.map(el => el.getAttribute("aria-label")));
  expect(sizes).toEqual([sizes[0], sizes[0]]);
  const found = {
    mode: await settings.getByRole("radio", { checked: true }).evaluate((el: HTMLInputElement) => el.labels![0].textContent), takes: await erased(settings),
    returns: await settings.getByRole("switch", { name: "消したら前の道具に戻る" }).isChecked(), size: sizes[0],
  };
  await eraserButton(page).click();
  await expect(settings).toBeHidden();
  return found;
};

test("選んだ内容は、道具を替えた後も、開き直した後も、ほかのノートを開いても続く", async ({ page }) => {
  await openInApp(page, note(figureAt(540)));
  expect(await chosen(page)).toEqual({ mode: "線ごと", size: "消しゴムの大きさ 8", takes: ERASED, returns: false });
  await setEraser(page, { mode: "部分", size: 16, takes: ["鉛筆", "図形"] });
  await (await openEraser(page)).getByText("消したら前の道具に戻る", { exact: true }).click();
  const mine = { mode: "部分", size: "消しゴムの大きさ 16", takes: ["鉛筆", "図形"], returns: true };
  await expect.poll(() => chosen(page)).toEqual(mine);
  for (const tool of ["ボールペン", "なげなわ", "図形", "テキスト・数式"]) { await pick(page, tool); expect(await chosen(page), tool).toEqual(mine); }
  await openAgain(page, note(), "other");
  expect(await chosen(page)).toEqual(mine);
  await reopen(page);
  expect(await chosen(page)).toEqual(mine);
});

test("開き直した後も、選んだ種類だけが、選んだ大きさで消える", async ({ page }) => {
  await open(page, note(figureAt(540)));
  await drawRows(page);
  await setEraser(page, { mode: "部分", size: 16, takes: ["鉛筆", "図形"] });
  const before = await kept(page);
  await reopen(page);
  await pick(page, "消しゴム");
  await draw(page, [MIDDLE, 265], [MIDDLE, 565]);
  await expect.poll(async () => (await kept(page)).length).toBe(before.length + 2);
  const after = await kept(page), stays = (s: Kept) => !["鉛筆", "図形"].includes(kindOf(s));
  expect(after.filter(stays)).toEqual(before.filter(stays));
  for (const row of [390, 540]) { const [[, end], [start]] = inRow(after, row); expect(start - end).toBeGreaterThan(30.5); expect(start - end).toBeLessThan(38); }
});

/** How far one page lies below the page before. */
const PAGE = 1147;
const LOOKS = [["pen", "#1e263b", 2], ["pencil", "#7b8190", 3], ["highlighter", "#ffcb16", 21], ["tape", "#68b4ff", 24], ["fountain", "#ce4751", 3.5]] as const;
/** What the eraser never takes, all of it on the second page. */
const STAYS = ["words", "table", "graph", "photo", "locked"];
/** Three pages: strokes of every kind in several colors, with figures between them, and the second page also with what stays. */
function workbook() {
  const doc = filledNote(3, 10), { overlaySnapshot } = doc.pageLayout.overlay;
  const inks = overlaySnapshot.shapes.map((s, n) => { const [brush, color, width] = LOOKS[n % LOOKS.length], { ink } = s.props;
    return { ...s, props: { ...s.props, color, strokeOpacity: brush === "highlighter" ? .37 : 1, ink: { ...ink, brush, width, pin: { ...ink.pin, dy: s.y % PAGE } } } }; });
  const on = (page: number) => [geo("box" + page, "rectangle", [300, page * PAGE + 420], [120, 80], { color: "#ce4751" }), lined("line" + page, "polyline", [80, page * PAGE + 560], [[0, 0], [160, 40]], { color: "#255fd7" })];
  const shapes: object[] = [...inks.slice(0, 15), ...on(0), ...on(1), ...on(2), make("prism4", "solid", 480, PAGE + 420, 80, 70), ...inks.slice(15),
    geo("bare", "ellipse", [80, PAGE + 640], [90, 60], { fill: "solid", fillColor: "#ffcb16", strokeOpacity: 0 }),
    geo("locked", "ellipse", [600, PAGE + 420], [90, 90], {}, { locked: true }), make("text", "words", 80, PAGE + 760, 200, 60), make("table", "table", 340, PAGE + 640, 200, 90),
    make("graph", "graph", 340, PAGE + 760, 160, 160), { id: "photo", type: "image", x: 560, y: PAGE + 640, rotation: 0, stackLayer: "background", props: { assetId: "asset_a", w: 160, h: 120 } }];
  const asset = { id: "asset_a", type: "image", props: { w: 160, h: 120, name: "photo", isAnimated: false, fileSize: 200, mimeType: "image/svg+xml",
    src: "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" width="160" height="120"><rect width="160" height="120" fill="#ccd"/></svg>') } };
  return { ...doc, content: doc.content.map((block, i) => ({ ...block, ...text("p_" + i, `紙${i + 1}の文章`) })),
    pageLayout: { ...doc.pageLayout, overlay: { overlaySnapshot: { ...overlaySnapshot, assets: { asset_a: asset }, shapes } } } };
}
const pageOf = ({ y }: Kept) => Math.floor(y / PAGE);
const goTo = async (page: Page, number: number) => {
  await page.locator(".editor-canvas").evaluate((el, page) => { const paper = el.querySelector<HTMLElement>(".page-canvas")!; el.scrollTop = page * paper.getBoundingClientRect().height / 3; }, number - 1);
  await expect(page.locator(".notebook-count")).toHaveText(new RegExp(`^${number} / `));
};
const notice = (page: Page) => page.locator("[data-toast]:not([data-toast=empty])");
/** The names of everything on the paper, in the order in which it lies there. */
const piled = (page: Page) => page.locator(".editor-canvas .page-canvas [data-overlay-shape-id]:not(.notebook-preview *)").evaluateAll(all => all.map(el => el.getAttribute("data-overlay-shape-id")));

test("このページの書き込みを消すと、手書きと図形だけがこのページから消え、戻すと線も順番も色も元のまま", async ({ page }) => {
  await open(page, workbook());
  await goTo(page, 2);
  // Written just before: it goes and comes back with the rest.
  await pick(page, "ボールペン");
  await draw(page, [560, PAGE + 980], [700, PAGE + 990]);
  await expect.poll(async () => (await kept(page)).length).toBe(44);
  const before = await saved(page), all: Kept[] = shapesOf(before), pile = await piled(page), seen = await looks(page);

  const settings = await openEraser(page), erase = settings.getByRole("button", { name: "このページの書き込みを消す" });
  await expect(settings.locator("p", { hasText: "2ページ目" })).toHaveText("2ページ目の手書きと図形がすべて消えます。文字、写真、表、グラフなどは残ります。ロックした図形も残ります。");
  await erase.click();
  await expect(settings).toBeHidden();
  const cleared = all.filter(s => pageOf(s) !== 1 || STAYS.includes(s.id));
  expect(all.length - cleared.length).toBe(15);
  await expect.poll(() => kept(page)).toEqual(cleared);
  const after = await saved(page);
  expect([bodyOf(after), sheetsOf(after)]).toEqual([bodyOf(before), sheetsOf(before)]);
  await expect(notice(page)).toContainText("書き込みを消しました");
  // The button in the notice, and the arrow: each is one step.
  for (const back of ["消した書き込みを戻す", "取り消す"]) {
    await button(page, back).click();
    await expect.poll(() => saved(page), back).toEqual(before);
    await expect.poll(() => piled(page), back).toEqual(pile);
    await expect.poll(() => looks(page), back).toEqual(seen);
    await button(page, "やり直す").click();
    await expect.poll(() => kept(page), back).toEqual(cleared);
  }
  await reopen(page);
  expect(await kept(page)).toEqual(cleared);
});

test("種類を絞ると、その種類だけがこのページから消え、文と知らせも同じ種類を言う", async ({ page }) => {
  await open(page, workbook());
  await goTo(page, 3);
  await pick(page, "ボールペン");
  await draw(page, [80, 2 * PAGE + 800], [300, 2 * PAGE + 810]);
  await expect.poll(async () => (await kept(page)).length).toBe(44);
  const before = await saved(page), all: Kept[] = shapesOf(before);
  await setEraser(page, { takes: ["鉛筆", "図形"] });
  const settings = await openEraser(page);
  await expect(settings.locator("p", { hasText: "3ページ目" })).toHaveText("3ページ目の鉛筆、図形がすべて消えます。ほかは残ります。");
  await expect(settings.getByRole("button", { name: "このページの書き込みを消す" })).toHaveCount(0);
  await settings.getByRole("button", { name: "このページの選んだ種類を消す" }).click();
  const cleared = all.filter(s => pageOf(s) !== 2 || !["鉛筆", "図形"].includes(kindOf(s)));
  expect(all.length - cleared.length).toBe(4);
  await expect.poll(() => kept(page)).toEqual(cleared);
  await expect(notice(page)).toContainText("選んだ種類を消しました");
  await undo(page);
  await expect.poll(() => saved(page)).toEqual(before);
});

test("消せる物が無いページ、選んだ種類が無いページ、すべて切ったときは、押せず、理由が出る", async ({ page }) => {
  await open(page, { ...filledNote(2, 0), content: [text("p_0", "紙1の文章"), { ...text("p_1", "紙2の文章"), pagination: { break: true } }] });
  const settings = await openEraser(page), says = settings.locator("section").last().locator("p");
  await expect(settings.getByRole("button", { name: "このページの書き込みを消す" })).toBeDisabled();
  await expect(says).toHaveText("1ページ目に、消せる書き込みはありません。");
  await pick(page, "ボールペン");
  await draw(page, [LEFT, 400], [RIGHT, 400]);
  await openEraser(page);
  await expect(settings.getByRole("button", { name: "このページの書き込みを消す" })).toBeEnabled();
  await setEraser(page, { takes: ["蛍光ペン"] });
  await openEraser(page);
  await expect(settings.getByRole("button", { name: "このページの選んだ種類を消す" })).toBeDisabled();
  await expect(says).toHaveText("1ページ目に、選んだ種類の書き込みはありません。");
  await setEraser(page, { takes: [] });
  await openEraser(page);
  await expect(settings.getByRole("button", { name: "このページの選んだ種類を消す" })).toBeDisabled();
  await expect(says).toHaveText("消す種類がすべて切れています。");
  expect(await kept(page)).toHaveLength(1);
});

test("設定を開いたまま取り消しても、文とボタンはいまの紙に合う", async ({ page }) => {
  await open(page, note());
  await pick(page, "ボールペン");
  await draw(page, [LEFT, 400], [RIGHT, 400]);
  const settings = await openEraser(page), says = settings.locator("section").last().locator("p"), erase = settings.getByRole("button", { name: "このページの書き込みを消す" });
  const all = "1ページ目の手書きと図形がすべて消えます。文字、写真、表、グラフなどは残ります。";
  await expect(says).toHaveText(all);
  // As the app does it for two fingers on the glass.
  for (const [step, words, enabled] of [["sigma-undo", "1ページ目に、消せる書き込みはありません。", false], ["sigma-redo", all, true]] as const) {
    await page.evaluate(step => { window.dispatchEvent(new CustomEvent(step)); }, step);
    await expect(says).toHaveText(words);
    await expect(erase).toBeEnabled({ enabled });
  }
  await erase.click();
  await expect.poll(() => kept(page)).toEqual([]);
});

test("ホワイトボードでは、ボードの書き込みとして消え、戻せる", async ({ page }) => {
  await open(page, { ...sample([], [], "2.1"), pageLayout: { preset: "whiteboard", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
    canvas: { type: "whiteboard" }, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [geo("near", "rectangle", [240, 360], [200, 140]), geo("far", "ellipse", [900, 2600], [200, 140])] } } } });
  await pick(page, "ボールペン");
  await stylus(page, line(300, 700, 480, 720));
  await expect.poll(async () => (await kept(page)).length).toBe(3);
  const before = await kept(page), settings = await openEraser(page);
  await expect(settings.locator("section").last().locator("p")).toHaveText("ボードの手書きと図形がすべて消えます。文字、写真、表、グラフなどは残ります。");
  await settings.getByRole("button", { name: "ボードの書き込みを消す" }).click();
  // What lies far away goes as well: the board is one sheet.
  await expect.poll(() => kept(page)).toEqual([]);
  await expect(notice(page)).toContainText("書き込みを消しました");
  await button(page, "消した書き込みを戻す").click();
  await expect.poll(() => kept(page)).toEqual(before);
});

test("解答を隠しているとき、隠れた書き込みは消えず、そのことが文に出る", async ({ page }) => {
  const problem = { type: "problem", id: "q1", tags: [], lead: [], hints: [], prompt: [text("ask", "第1問を解け。"), text("ask_b", LONG)], solution: [text("answer", "答え1は次の通り。"), text("answer_b", LONG)] };
  await open(page, sample([text("top", "はじめに"), problem, text("last", "おわり")], [
    geo("by-ask", "rectangle", [560, 130], [70, 44], {}, { anchor: { type: "block", blockId: "ask", dy: 0 } }), geo("by-answer", "rectangle", [560, 210], [70, 44], {}, { anchor: { type: "block", blockId: "answer", dy: 0 } })], "2.1"));
  await button(page, "その他").tap();
  await button(page, "問題と解答の表示").tap();
  await page.getByRole("switch", { name: "解答", exact: true }).tap();
  await page.keyboard.press("Escape");
  await expect(page.locator(".editor-canvas .page-canvas").first()).not.toContainText("答え1");
  const settings = await openEraser(page);
  await expect(settings.locator("section").last().locator("p")).toHaveText("1ページ目の手書きと図形がすべて消えます。文字、写真、表、グラフなどは残ります。いま隠している部分の書き込みも残ります。");
  await settings.getByRole("button", { name: "このページの書き込みを消す" }).click();
  await expect.poll(async () => (await kept(page)).map(s => s.id)).toEqual(["by-answer"]);
  await button(page, "消した書き込みを戻す").click();
  await expect.poll(async () => (await kept(page)).map(s => s.id)).toEqual(["by-ask", "by-answer"]);
  await expect(eraserSettings(page)).toBeHidden();
});
