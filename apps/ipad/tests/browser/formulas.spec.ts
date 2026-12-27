import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { InkRoom } from "../../../desktop/tests/helpers/ink-room";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { appendSheet } from "../../../desktop/src/lib/notebook";
import { quadratic, twoRows, withLines, word } from "../../../desktop/tests/helpers/hand";
import { button, finger, formula, geo, lasso, line, openTransfer, pencil, pick, ready, sample, setEraser, settled, shape, shapesOf, stored, stylus, text, type Lasso } from "./notebook";
import { TabletApp, type Account } from "./tablet-app";

/**
 * Handwriting which the lasso went around becomes a formula in its place, which can be written in like any other. SIGMA AI,
 * which reads it, is played by the test. How its answers are read is in `tests/unit/formula.test.ts`.
 */
const alice: Account = { actorId: "00000000-0000-4000-8000-0000000000a1", email: "alice@example.test", displayName: "alice" };
const QUADRATIC = String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`;
const NAME = "ノート";
const paper = (board = false, shapes: object[] = []) => {
  const doc = stored(sample([text("p_a", "二次方程式の解の公式を導く。")], shapes, "2.1")) as SigmaDocument;
  return { ...doc, metadata: { title: NAME }, ...(board && { content: [], pageLayout: { ...doc.pageLayout!, preset: "whiteboard", canvas: { type: "whiteboard" } } }) } as SigmaDocument;
};
/** The app with the note in front. `told`: it has asked before whether a picture may be sent. */
async function start(page: Page, note: SigmaDocument, { signedIn = true, told = true } = {}) {
  const tablet = new TabletApp(page, new ShareService([alice.actorId]), signedIn ? alice : null, alice);
  tablet.put(note);
  if (told) await page.addInitScript(() => localStorage.setItem("sigma-ai-picture-notice", "shown"));
  await tablet.start();
  await tablet.open(NAME);
  await ready(page);
  return tablet;
}
/** What is on the screen, to look at. A notice is there as it stays, not as it comes in. */
const shots = process.env.SIGMA_FORMULA_SHOTS;
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" }); };
const front = (page: Page) => page.locator(".tablet-editor:not([hidden])");
const actions = (page: Page) => front(page).locator(".notebook-actions");
const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });
const toMath = (page: Page) => action(page, "数式に変換");
const toast = (page: Page) => front(page).locator("[data-toast]:not([data-toast=empty])");
const ink = (page: Page) => front(page).locator(".page-canvas [data-ink-brush]");
const field = (page: Page) => page.locator(".notebook-shape-editor :is(math-field, textarea.inline-math-tex-field)");
/** Where some strokes lie together on the screen, as they are drawn: left, top, right, bottom. */
const inkArea = (page: Page, id = "hand") => ink(page).evaluateAll((all, id) => {
  const boxes = all.filter(el => el.getAttribute("data-overlay-shape-id")!.startsWith(id)).map(el => el.querySelector("path")!.getBoundingClientRect());
  return [Math.min(...boxes.map(b => b.left)), Math.min(...boxes.map(b => b.top)), Math.max(...boxes.map(b => b.right)), Math.max(...boxes.map(b => b.bottom))];
}, id);
/** The box begins where the handwriting in this area began and has its middle where that had it. Its letters are in the box, and go no further than the handwriting did. */
async function expectThere(page: Page, { id }: { id: string }, [left, top, right, bottom]: number[]) {
  const at = await shape(page, id), letters = await page.locator(`.editor-canvas [data-overlay-shape-id="${id}"]`).evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange(), all: DOMRect[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      range.selectNodeContents(node);
      const at = range.getBoundingClientRect();
      if (node.textContent!.trim() && at.width && node.parentElement!.checkVisibility({ visibilityProperty: true })) all.push(at);
    }
    return { left: Math.min(...all.map(at => at.left)), right: Math.max(...all.map(at => at.right)) };
  });
  expect(Math.abs(at.x - left)).toBeLessThan(4);
  expect(letters.left).toBeGreaterThan(at.x - 1);
  expect(letters.right).toBeLessThan(Math.min(at.x + at.width + 1, right + 4));
  expect(letters.right - letters.left).toBeGreaterThan((right - left) * .5);
  expect(Math.abs(at.y + at.height / 2 - (top + bottom) / 2)).toBeLessThan((bottom - top) * .15);
  return at;
}
async function circle(page: Page, kind: Lasso = "自由に囲む", id?: string) {
  const [l, t, r, b] = await inkArea(page, id);
  await lasso(page, kind, [l - 16, t - 16, r + 16, b + 16]);
}
/** The handwriting is chosen and on its way to SIGMA AI. */
async function ask(page: Page, tablet: TabletApp, kind?: Lasso, id?: string) {
  const before = tablet.asked.length;
  await circle(page, kind, id);
  await toMath(page).click();
  await expect(toast(page)).toContainText("数式に変換中…");
  await expect.poll(() => tablet.asked.length).toBe(before + 1);
}
/** SIGMA AI answers what it was asked last, in pieces. */
async function answer(tablet: TabletApp, tex: string) {
  const { request } = tablet.asked.at(-1)!;
  for (const text of [tex.slice(0, 7), tex.slice(7)]) await tablet.emit("sigma-ai", { request, text });
  await tablet.emit("sigma-ai", { request, end: "done" });
}
/** What lies on the paper of the note, as it is kept. */
const kept = (tablet: TabletApp) => shapesOf(tablet.note(NAME));
type Box = ReturnType<typeof kept>[number];
const texOf = (box: Box) => box?.props.blocks?.[0].children[0].tex;
/**
 * A box as it was kept. On a page it is hung on the text at its height (`anchor`), at times a moment after that. One which
 * was open is as high as its lines were drawn there, with some fonts a pixel more or less.
 */
const asKept = (box: Box) => ({ ...box, props: { ...box.props, h: expect.any(Number) } });

for (const board of [false, true]) for (const [kind, width, height] of [["自由に囲む", 834, 1194], ["四角で囲む", 1194, 834]] as const) {
  test(`${board ? "ホワイトボード" : "ノート"}の手書きを${kind}と、その場で数式に変えられ、1回で元に戻り、あとから直せる`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const tablet = await start(page, withLines(paper(board), quadratic(140, 260))), before = kept(tablet);
    const area = await inkArea(page), name = `${board ? "board" : "note"}-${width > height ? "landscape" : "portrait"}`;
    await circle(page, kind);
    await expect(toMath(page)).toBeEnabled();
    await shot(page, `${name}-1-chosen`);
    await toMath(page).click();
    await expect(toast(page)).toContainText("数式に変換中…");
    await expect.poll(() => tablet.asked.length).toBe(1);
    await expect(toMath(page)).toBeDisabled();
    await shot(page, `${name}-2-converting`);
    // The strokes go to the app and nothing else of the note. It is the app which makes the picture.
    const [{ writing, turns, ...asked }] = tablet.asked;
    expect(asked).toMatchObject({ actorId: alice.actorId });
    expect(JSON.parse(writing!).strokes).toHaveLength(before.length);
    expect(turns).toEqual([{ role: "user", text: expect.not.stringContaining("二次方程式") }]);
    // Nothing on the paper has changed so far.
    await expect(ink(page)).toHaveCount(before.length);

    await answer(tablet, QUADRATIC);
    await expect(toast(page)).toContainText("数式に変換しました");
    await expect(ink(page)).toHaveCount(0);
    await expect.poll(() => kept(tablet).map(texOf)).toEqual([QUADRATIC]);
    const [box] = kept(tablet), at = await expectThere(page, box, area);
    expect(box.props.color).toBe(before[0].props.color);
    await shot(page, `${name}-3-converted`);

    // It is chosen as the handwriting was, so that a tap opens it. The hand beside the pencil does nothing for half a second.
    await expect(action(page, "編集")).toBeVisible();
    await page.waitForTimeout(600);
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    await expect(field(page)).toBeFocused();
    await shot(page, `${name}-4-editing`);
    await formula(page, "+1", QUADRATIC + "+1");
    await button(page, "閉じる").click();
    await expect.poll(() => kept(tablet).map(texOf)).toEqual([QUADRATIC + "+1"]);

    // What was written in it goes back first, and then the handwriting comes back as it was.
    await button(page, "取り消す").click();
    await expect.poll(() => kept(tablet)).toMatchObject([asKept(box)]);
    await button(page, "取り消す").click();
    await expect(ink(page)).toHaveCount(before.length);
    await expect.poll(() => kept(tablet)).toEqual(before);
    await button(page, "やり直す").click();
    await expect(ink(page)).toHaveCount(0);
    await expect.poll(() => kept(tablet)).toMatchObject([asKept(box)]);

    await tablet.launch();
    await tablet.open(NAME);
    await ready(page);
    expect(await shape(page, box.id)).toEqual({ x: expect.closeTo(at.x, 0), y: expect.closeTo(at.y, 0), width: expect.closeTo(at.width, 0), height: expect.closeTo(at.height, 0) });
  });
}

test("読み取れないとき、つながらないとき、枠が無いときは、手書きを残して理由を言い、できることがあれば出す", async ({ page }) => {
  const tablet = await start(page, withLines(paper(), quadratic(140, 260))), before = kept(tablet);
  const again = toast(page).getByRole("button", { name: "もう一度変換" });
  /** The handwriting is as it was, still chosen, and can be converted from there again. */
  const told = async (why: string, helps = true) => {
    await expect(toast(page)).toContainText(why);
    await expect(again).toHaveCount(helps ? 1 : 0);
    await expect(toMath(page)).toBeEnabled();
    await expect(ink(page)).toHaveCount(before.length);
    expect(kept(tablet)).toEqual(before);
  };
  const retry = async () => { const { length } = tablet.asked; await again.click(); await expect.poll(() => tablet.asked.length).toBe(length + 1); };
  const ends = (how: object) => tablet.emit("sigma-ai", { request: tablet.asked.at(-1)!.request, ...how });

  await ask(page, tablet);
  await answer(tablet, "NONE");
  await told("数式を読み取れませんでした");
  await shot(page, "failed-unreadable");
  tablet.before = method => { if (method === "aiAsk") throw new Error("NETWORK_UNAVAILABLE"); };
  await again.click();
  await told("インターネットにつながっていないため、変換できませんでした");
  await shot(page, "failed-offline");
  tablet.before = () => {};
  // The answer breaks off in the middle.
  await retry();
  await ends({ text: QUADRATIC.slice(0, 9) });
  await ends({ end: "failed" });
  await told("数式に変換できませんでした");
  await retry();
  await ends({ end: "refused", code: "USAGE_LIMIT_REACHED", resetsAt: "2099-01-05T00:00:00Z" });
  await told("今週の SIGMA AI の利用枠を使い切ったため、変換できませんでした。", false);
  await shot(page, "failed-limit");
  await toast(page).getByRole("button", { name: "閉じる" }).click();
  await expect(toast(page)).toHaveCount(0);

  await toMath(page).click();
  await expect(toast(page)).toContainText("数式に変換中…");
  await expect.poll(() => tablet.asked.length).toBe(4);
  await answer(tablet, QUADRATIC);
  await expect.poll(() => kept(tablet).map(texOf)).toEqual([QUADRATIC]);
  await toast(page).getByRole("button", { name: "手書きに戻す" }).click();
  await expect(ink(page)).toHaveCount(before.length);
  await expect.poll(() => kept(tablet)).toEqual(before);
});

test("変換している間も書き続けられる。キャンセルすると手書きのまま残り、遅れて来た答えは使わない", async ({ page }) => {
  const tablet = await start(page, withLines(paper(), quadratic(140, 260))), { length } = kept(tablet);
  const write = async (y: number) => { await pick(page, "書く"); await stylus(page, line(200, y, 320, y)); };
  await ask(page, tablet);
  await write(700);
  await expect(ink(page)).toHaveCount(length + 1);
  await toast(page).getByRole("button", { name: "キャンセル" }).click();
  await expect(toast(page)).toHaveCount(0);
  await expect.poll(() => tablet.stopped).toEqual([tablet.asked[0].request]);
  await answer(tablet, QUADRATIC);

  // Once more, to the end. What was written meanwhile stays beside the formula, and nothing is chosen under the pen in hand.
  await ask(page, tablet);
  await expect(ink(page)).toHaveCount(length + 1);
  await write(760);
  await answer(tablet, QUADRATIC);
  await expect(toast(page)).toContainText("数式に変換しました");
  await expect(ink(page)).toHaveCount(2);
  await expect(actions(page)).toHaveCount(0);
  await expect.poll(() => kept(tablet).map(texOf).filter(Boolean)).toEqual([QUADRATIC]);
});

test("別のページを見ていても、囲んだ手書きがその場所で数式になる。別のノートへ移るか、ノートを閉じると取りやめて、手書きが残る", async ({ page }) => {
  const tablet = await start(page, withLines(appendSheet(paper()), quadratic(140, 260), { sheet: 1 })), before = kept(tablet), other = "もう1冊";
  tablet.put({ ...paper(), docId: "doc_other", metadata: { title: other } });
  const goTo = async (number: number) => {
    await button(page, "ページ一覧").click(); await button(page, `${number} ページ`).click(); await button(page, "ページ一覧").click();
    await settled(page);
  };
  await goTo(2);
  const area = await inkArea(page);
  await ask(page, tablet);
  await goTo(1);
  await answer(tablet, QUADRATIC);
  await expect(toast(page)).toContainText("数式に変換しました");
  await expect.poll(() => kept(tablet).map(texOf)).toEqual([QUADRATIC]);
  await goTo(2);
  await expectThere(page, kept(tablet)[0], area);
  await button(page, "取り消す").click();
  await expect.poll(() => kept(tablet)).toEqual(before);

  for (const leave of [async () => { await tablet.open(other); await ready(page); }, () => button(page, `${NAME} のタブを閉じる`).click()]) {
    await ask(page, tablet);
    await leave();
    await expect.poll(() => tablet.stopped.at(-1)).toBe(tablet.asked.at(-1)!.request);
    await answer(tablet, QUADRATIC);
    await tablet.open(NAME);
    await ready(page);
    await expect(toast(page)).toHaveCount(0);
    await expect(ink(page)).toHaveCount(before.length);
    expect(kept(tablet)).toEqual(before);
  }
});

test("待つ間に手書きを動かすと、動いた先で数式になる。線を消していたら、変換をやめて残りに触れない", async ({ page }) => {
  const tablet = await start(page, withLines(paper(), quadratic(140, 260))), { length } = kept(tablet), [, top] = await inkArea(page);
  await ask(page, tablet);
  await page.waitForTimeout(600);
  await finger(page, [300, 290], [360, 490]);
  const moved = await inkArea(page);
  expect(moved[1] - top).toBeGreaterThan(150);
  await answer(tablet, QUADRATIC);
  await expect.poll(() => kept(tablet).map(texOf)).toEqual([QUADRATIC]);
  await expectThere(page, kept(tablet)[0], moved);
  await button(page, "取り消す").click();
  await expect(ink(page)).toHaveCount(length);

  await ask(page, tablet);
  await setEraser(page, { mode: "線ごと" });
  const [l, t, , b] = await inkArea(page);
  await stylus(page, line(l - 6, (t + b) / 2, l + 14, (t + b) / 2));
  await expect.poll(() => ink(page).count()).toBeLessThan(length);
  const rest = await ink(page).count();
  await answer(tablet, QUADRATIC);
  await expect(toast(page)).toContainText("手書きが変わったので、変換をやめました");
  await expect(ink(page)).toHaveCount(rest);
  expect(kept(tablet).map(texOf).filter(Boolean)).toEqual([]);
});

test("手書きの字が無い選択には「数式に変換」を出さない。図形ごと囲んだときは、字だけが数式になる", async ({ page }) => {
  const shapes = [geo("frame", "rectangle", [110, 230], [400, 130]), geo("alone", "ellipse", [140, 420], [160, 90])];
  const doc = withLines(withLines(paper(false, shapes), quadratic(140, 260)), [[[400, 460], [520, 460]]], { id: "marker", color: "#ffe066", brush: "highlighter" });
  const tablet = await start(page, doc), { length } = quadratic(0, 0), row = page.getByRole("menuitem", { name: "数式に変換" });
  const choose = async (id: string) => {
    const { x, y, width, height } = await shape(page, id);
    await lasso(page, "四角で囲む", [x - 14, y - 14, x + width + 14, y + height + 14]);
    await action(page, "その他").click();
    await expect(page.getByRole("menuitem", { name: "SIGMA AI に質問" })).toBeVisible();
  };
  for (const id of ["alone", "marker-0"]) {
    await choose(id);
    await expect(row.or(toMath(page)), id).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await choose("frame");
  await expect(toMath(page)).toBeVisible();
  await row.click();
  await expect.poll(() => tablet.asked.length).toBe(1);
  expect(JSON.parse(tablet.asked[0].writing!).strokes).toHaveLength(length);
  await answer(tablet, QUADRATIC);
  await expect(ink(page)).toHaveCount(1);
  await expect.poll(() => kept(tablet).map(({ id, type }) => type === "text" ? type : id).sort()).toEqual(["alone", "frame", "marker-0", "text"]);

  await button(page, "取り消す").click();
  await expect(ink(page)).toHaveCount(length + 1);
  await circle(page);
  await expect(toMath(page)).toBeVisible();
  // An app which does not reach SIGMA AI has nothing which reads it.
  await tablet.emit("sigma-account", { configured: true, user: alice });
  await expect(toMath(page)).toHaveCount(0);
  await expect(action(page, "複製")).toBeVisible();
});

test("ログインしていなければその場でログインして続けられ、画像を送ることは初めてのときに1回だけ確かめる", async ({ page }) => {
  const tablet = await start(page, withLines(paper(), quadratic(140, 260)), { signedIn: false, told: false }), { length } = kept(tablet);
  const dialog = page.getByRole("dialog", { name: "数式に変換" });
  await circle(page);
  await toMath(page).click();
  await expect(toast(page)).toContainText("ログインすると、数式に変換できます");
  await shot(page, "signed-out");
  await toast(page).getByRole("button", { name: "SIGMAにログイン" }).click();
  await expect(dialog).toContainText("囲んだ手書きの画像を SIGMA AI に送り、数式を読み取ります。");
  await shot(page, "first-time");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast(page)).toHaveCount(0);
  await expect(ink(page)).toHaveCount(length);
  expect(tablet.asked).toEqual([]);

  await toMath(page).click();
  await dialog.getByRole("button", { name: "変換する" }).click();
  await expect.poll(() => tablet.asked.length).toBe(1);
  await answer(tablet, QUADRATIC);
  await toast(page).getByRole("button", { name: "手書きに戻す" }).click();
  await expect(ink(page)).toHaveCount(length);
  await ask(page, tablet);
  await expect(dialog).toHaveCount(0);
});

test("何行もの式、場合分け、化学式、ギリシャ文字も手書きの所に組まれ、開いて閉じても式は変わらない", async ({ page }) => {
  const kinds = [
    [twoRows(120, 170), String.raw`\begin{aligned}x+y&=5\\2x-y&=1\end{aligned}`],
    [[...twoRows(480, 170), [[466, 166], [456, 180], [458, 204], [446, 214], [458, 226], [456, 250], [466, 262]]], String.raw`\begin{cases}x+y=5\\2x-y=1\end{cases}`],
    [word("22+02-220", 120, 330, 36), String.raw`\ce{2H2 + O2 -> 2H2O}`],
    [quadratic(120, 450), String.raw`\alpha+\beta\leqq\frac{\sqrt{\pi}}{2}\sum_{k=1}^{n}k^2`],
    [word("5c2=10", 480, 480, 40), String.raw`_{5}\mathrm{C}_{2}=10`],
  ] as const;
  const id = (i: number) => `hand${i}`;
  const tablet = await start(page, kinds.reduce((doc, [lines], i) => withLines(doc, [...lines] as Parameters<typeof withLines>[1], { id: id(i) }), paper()));
  const all = () => kept(tablet).map(texOf).filter(Boolean).sort(), boxes: Record<string, string> = {};
  for (const [i, [, tex]] of kinds.entries()) {
    const area = await inkArea(page, id(i));
    await ask(page, tablet, "四角で囲む", id(i));
    await answer(tablet, tex);
    await expect.poll(all).toHaveLength(i + 1);
    const box = kept(tablet).find(box => texOf(box) === tex)!;
    boxes[tex] = box.id;
    await expectThere(page, box, area);
  }
  await expect(ink(page)).toHaveCount(0);
  await shot(page, "kinds");
  const written = kept(tablet), frame = page.locator(".notebook-selection");
  await page.waitForTimeout(600);
  for (const [tex, id] of Object.entries(boxes)) {
    // What is chosen goes first: its row of buttons may lie over the next one.
    await page.touchscreen.tap(600, 1100);
    await expect(frame).toHaveCount(0);
    const { x, y, width, height } = await shape(page, id), tap = () => page.touchscreen.tap(x + width / 2, y + height / 2);
    await tap();
    await expect(frame, tex).toBeVisible();
    await tap();
    // A chemical formula has a field of its own, with the arrows of a reaction.
    const own = page.locator("math-field:focus, textarea:focus");
    await expect(own).toBeVisible();
    await button(page, "閉じる").click();
    await expect(own).toHaveCount(0);
  }
  await tablet.emit("sigma-flush", true);
  expect(kept(tablet)).toMatchObject(written.map(asKept));
  // Having looked into them is no step of its own: the next one back is the last formula.
  await button(page, "取り消す").click();
  await expect(ink(page)).toHaveCount(kinds.at(-1)![0].length);
  await expect.poll(all).toEqual(kinds.slice(0, -1).map(([, tex]) => tex).sort());
});

test("PDFとページの画像では、手書きの代わりに数式が、見えているとおりの所に描かれる", async ({ page }) => {
  const tablet = await start(page, withLines(paper(), quadratic(140, 260)));
  await ask(page, tablet);
  await answer(tablet, QUADRATIC);
  await expect.poll(() => kept(tablet).map(texOf)).toEqual([QUADRATIC]);
  const [{ id }] = kept(tablet);
  /** Where the box and its formula are on a sheet, and how many strokes are there. */
  const seen = (sheet: string) => page.locator(sheet).first().evaluate((paper: HTMLElement, id) => {
    const { x, y, width } = paper.getBoundingClientRect(), scale = width / paper.offsetWidth, box = paper.querySelector(`[data-overlay-shape-id="${id}"]`)!;
    const place = (el: Element) => { const at = el.getBoundingClientRect(); return [at.x - x, at.y - y, at.width, at.height].map(n => n / scale); };
    return { box: place(box), formula: place(box.querySelector("[data-tex], .math-inline, .ML__latex, .katex")!), strokes: paper.querySelectorAll("[data-ink-brush]").length };
  }, id);
  const near = (places: number[]) => places.map(n => expect.closeTo(n, 0));
  const { box, formula: letters } = await seen(".editor-canvas .page-canvas");
  const same = { box: near(box), formula: near(letters), strokes: 0 };
  const dialog = await openTransfer(page, "出力する");
  await expect(page.locator(".paged-surface-page-slot .page-canvas").first()).toBeVisible();
  await expect.poll(() => seen(".paged-surface-page-slot .page-canvas")).toEqual(same);
  await shot(page, "pdf");
  await dialog.getByRole("button", { name: "閉じる" }).first().click();
  await button(page, "ページ一覧").click();
  await button(page, "選ぶ").click();
  await button(page, "1 ページ").click();
  await button(page, "画像").click();
  await expect(page.locator(".notebook-page-output [data-paged-surface-state=ready] .paged-surface-page")).toBeAttached();
  await expect.poll(() => seen(".notebook-page-output .page-canvas")).toEqual(same);
});

test("共有の教材でも数式に変わり、全員に届く。1回で、全員の手書きが戻る", async ({ page }) => {
  const id = crypto.randomUUID(), bob = "00000000-0000-4000-8000-0000000000b2", tablet = new TabletApp(page, new ShareService([alice.actorId, bob]), alice), { service } = tablet;
  const room = new InkRoom({ ...withLines(paper(), []), docId: "doc_shared" }, id, service.actors, service.people), there = () => shapesOf(room.document());
  service.materials.push({ id, node: crypto.randomUUID(), operationId: "theirs", owner: bob, state: "active", room });
  service.members.set(id, [{ userId: alice.actorId, role: "editor" }]);
  await page.addInitScript(() => localStorage.setItem("sigma-ai-picture-notice", "shown"));
  await tablet.start();
  await button(page, "共有アイテム").click();
  await page.getByRole("button", { name: new RegExp(`^${NAME}(?! の操作)`) }).click();
  await ready(page);
  await pick(page, "書く");
  const lines = word("x+y=5", 160, 420, 44);
  for (const line of lines) await pencil(page, line);
  await expect.poll(() => there().length).toBe(lines.length);
  // What a shared material has lost never comes back under its name, but as it was.
  const written = () => there().map(({ props }) => JSON.stringify(props.points)).sort(), before = written();
  await ask(page, tablet, undefined, "");
  await answer(tablet, "x+y=5");
  await expect(ink(page)).toHaveCount(0);
  await expect.poll(() => there().map(texOf)).toEqual(["x+y=5"]);
  await button(page, "取り消す").click();
  await expect(ink(page)).toHaveCount(lines.length);
  await expect.poll(written).toEqual(before);
  await button(page, "やり直す").click();
  await expect.poll(() => there().map(texOf)).toEqual(["x+y=5"]);
});
