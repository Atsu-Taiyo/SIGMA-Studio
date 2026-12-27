import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { withLines, word } from "../../../desktop/tests/helpers/hand";
import { InkRoom } from "../../../desktop/tests/helpers/ink-room";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { appendSheet } from "../../../desktop/src/lib/notebook";
import { apart, touch } from "./material";
import { atRest, button, geo, lasso, line, onScreen, pick, ready, sample, setEraser, settled, shapesOf, stored, stylus, type At } from "./notebook";
import { TabletApp, type Account } from "./tablet-app";

/**
 * An answer written by hand is graded, with the button beside its problem or after the lasso went around it. What comes of it stands
 * beside the paper, and the rows to look at again are marked on it. SIGMA AI is played by the test. What it is asked, how its replies
 * are read, and which row is an answer to what, is in the unit tests (`grade.test.ts`, `answers.test.ts`, `answer-rows.test.ts`).
 */
const alice: Account = { actorId: "00000000-0000-4000-8000-0000000000a1", email: "alice@example.test", displayName: "alice" };
const NAME = "確認テスト";
type Lines = ReturnType<typeof word>;
let maths = 0;
const math = (tex: string) => ({ type: "mathInline", id: `m_${maths++}`, display: "inline", tex });
const p = (id: string, ...children: (string | object)[]) => ({ type: "paragraph", id, children: children.map(child => typeof child === "string" ? { type: "text", text: child } : child) });
const problem = (id: string, prompt: object[], solution: object[]) => ({ type: "problem", id, tags: [], lead: [], prompt, hints: [], solution });
const space = (id: string, lines: number) => Array.from({ length: lines }, (_, i) => p(`${id}_${i}`, ""));
const named = (doc: object) => ({ ...stored(doc), metadata: { title: NAME } }) as SigmaDocument;
/** Two problems with their solutions, and room to write below each of them. The second one has a figure. */
const paper = () => named(sample([
  p("top", "2次方程式と長方形"),
  problem("q1", [p("q1_a", "2次方程式 ", math("2x^2-5x+2=0"), " を解け。")], [p("q1_s", "因数分解して ", math("(2x-1)(x-2)=0"), " より ", math(String.raw`x=\frac12,\ 2`))]),
  ...space("r1", 9),
  problem("q2", [p("q2_a", "図の長方形の面積が ", math("12"), " のとき、", math("x"), " の値を求めよ。")], [p("q2_s", "縦と横をかけて ", math("x=3"))]),
  ...space("r2", 14),
], [geo("figure", "rectangle", [470, 560], [180, 110])], "2.1"));
/** An answer to the first problem, as far as the last row, which is wrong. */
const ROWS = [word("2x2-5x+2=0", 110, 206, 26), word("(2x-1)(x-2)=0", 110, 256, 26)], LAST = [...word("x=-1", 110, 306, 26), ...word("x=2", 230, 306, 26)], RIGHT = [...word("x=1", 110, 306, 26), ...word("x=2", 230, 306, 26)];
const solved = () => withLines(paper(), [...ROWS.flat(), ...LAST]);

const WRONG = String.raw`READ
1: $2x^2-5x+2=0$
2: $(2x-1)(x-2)=0$
3: $x=-\frac12,\ 2$
SOLVE
$(2x-1)(x-2)=0$ より $x=\frac12,\ 2$
CHECK
1 OK
2 OK
3 NG
RESULT wrong
SUMMARY 因数分解まで正しくできています。最後に解を出すところで符号を間違えています。
FINDING 3 sign
WHAT $2x-1=0$ から $x=-\frac12$ としています。
WHY $2x-1=0$ を解くと $2x=1$ なので、$x$ は正の数になります。
HINT $2x-1=0$ の $-1$ を移項して、符号を確かめましょう。
FIX $x=\frac12,\ 2$
END
`;
const CORRECT = String.raw`READ
1: $2x^2-5x+2=0$
2: $(2x-1)(x-2)=0$
3: $x=\frac12,\ 2$
SOLVE
$x=\frac12,\ 2$
CHECK
1-3 OK
RESULT correct
SUMMARY 因数分解から解まで、正しくできています。
END
`;

/** The app with the note in front. `told`: it has asked before whether an answer may be sent. */
async function start(page: Page, note: SigmaDocument, { signedIn = true, told = true } = {}) {
  const tablet = new TabletApp(page, new ShareService([alice.actorId]), signedIn ? alice : null, alice);
  tablet.put(note);
  if (told) await page.addInitScript(() => localStorage.setItem("sigma-ai-grade-notice", "shown"));
  await tablet.start();
  await tablet.open(NAME);
  await ready(page);
  return tablet;
}
/** What is on the screen, to look at. */
const shots = process.env.SIGMA_GRADE_SHOTS;
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" }); };
const front = (page: Page) => page.locator(".tablet-editor:not([hidden])");
const view = (page: Page) => front(page).locator(".editor-canvas");
const canvas = (page: Page) => view(page).locator(".page-canvas").first();
const mark = (page: Page, name: string) => front(page).getByRole("button", { name: `${name}を採点`, exact: true });
const panel = (page: Page) => page.locator(".tablet-ask");
const press = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true }).click();
const verdict = (page: Page) => panel(page).locator(".tablet-grade-verdict");
const wrong = (page: Page) => front(page).locator(".notebook-wrong-row");
const toast = (page: Page) => front(page).locator("[data-toast]:not([data-toast=empty])");
const ink = (page: Page) => front(page).locator(".page-canvas [data-ink-brush]");
const lassoed = (page: Page, name: string) => front(page).locator(".notebook-actions").getByRole("button", { name, exact: true });
const kept = (tablet: TabletApp) => shapesOf(tablet.note(NAME));
const box = async (at: ReturnType<typeof front>) => (await at.boundingBox())!;
/** Where strokes lie together on the screen, as they are drawn. `hand`: those which were in the note, or those which were written since. */
const inkBox = (page: Page, hand?: boolean) => ink(page).evaluateAll((all, hand) => {
  const boxes = all.filter(el => hand === undefined || el.getAttribute("data-overlay-shape-id")!.startsWith("hand") === hand).map(el => el.querySelector("path")!.getBoundingClientRect());
  const x = Math.min(...boxes.map(b => b.left)), y = Math.min(...boxes.map(b => b.top));
  return { x, y, width: Math.max(...boxes.map(b => b.right)) - x, height: Math.max(...boxes.map(b => b.bottom)) - y };
}, hand);
/** The paper has come to rest. It glides to its place beside a panel and back, and to a row which is shown. */
async function paperAtRest(page: Page) {
  await atRest(page, () => canvas(page).evaluate(el => {
    const { x, y, width } = el.getBoundingClientRect();
    return [x, y, width, ...el.closest(".page-stack")!.getAnimations().map(({ currentTime }) => Number(currentTime))];
  }));
  await settled(page);
}
/** A finger taps the button beside a problem. */
async function tap(page: Page, name: string) {
  const { x, y, width, height } = await box(mark(page, name));
  await touch(page, x + width / 2, y + height / 2);
}
/** The pencil writes at places of the paper. */
async function write(page: Page, lines: Lines) {
  await pick(page, "書く");
  for (const stroke of lines) await stylus(page, await onScreen(page, stroke as At[]));
}
/** What was asked since then, once both who look at an answer have been asked. */
async function asked(tablet: TabletApp, since = 0) {
  await expect.poll(() => tablet.asked.length).toBe(since + 2);
  const [one, other] = tablet.asked.slice(since), about = { ...one, writing: JSON.parse(one.writing!) as { strokes: object[]; rows: number[] }, question: one.turns[0].text };
  // Both are asked the same.
  expect({ ...other, request: "" }).toEqual({ ...one, request: "" });
  return about;
}
/** SIGMA AI replies to what it was asked since then, in pieces. */
async function reply(tablet: TabletApp, answer: string, since = 0) {
  for (const { request } of tablet.asked.slice(since)) {
    for (const text of [answer.slice(0, 40), answer.slice(40)]) await tablet.emit("sigma-ai", { request, text });
    await tablet.emit("sigma-ai", { request, end: "done" });
  }
}

for (const [way, width, height] of [["縦", 834, 1194], ["横", 1194, 834]] as const) {
  test(`教材を開いて手書きで解き、採点すると、間違えた行が紙の上でも分かる。書き直してもう一度採点すると正解になる（${way}）`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const tablet = await start(page, withLines(paper(), ROWS.flat()), { told: false }), at = await box(canvas(page)), name = way === "縦" ? "portrait" : "landscape";
    // The solutions are not given away before one has solved it.
    await expect(canvas(page)).toContainText("を解け。");
    await expect(canvas(page)).not.toContainText(/因数分解して|縦と横をかけて/);
    // The last row is only just written as the finger presses the button.
    await write(page, LAST);
    await shot(page, `${name}-1-solved`);
    await tap(page, "問1");
    // What is sent is said before the first time, and only then.
    await expect(panel(page)).toContainText("答案の画像と、問題・解答の文を SIGMA AI に送って採点します。手書きはそのまま残ります。");
    await shot(page, `${name}-2-first-time`);
    expect(tablet.asked).toEqual([]);
    await press(page, "採点する");
    const { writing, question, ...rest } = await asked(tablet);
    // The strokes go to the app, row by row, with the problem and its solution. It is the app which makes the pictures.
    expect(writing.rows).toEqual([...ROWS, LAST].map(row => row.length));
    expect(writing.strokes).toHaveLength(ROWS.flat().length + LAST.length);
    expect(question).toMatch(/2次方程式 \$2x\^2-5x\+2=0\$ を解け。[^]*因数分解して \$\(2x-1\)\(x-2\)=0\$/);
    expect(question).not.toContain("長方形の面積");
    expect(rest).toMatchObject({ actorId: alice.actorId, long: true });
    expect(rest.selection).toBeUndefined();
    await expect(panel(page)).toContainText("答案を読んでいます…");
    await shot(page, `${name}-3-reading`);
    await expect.poll(() => kept(tablet).filter(({ type }) => type !== "geo")).toHaveLength(writing.strokes.length);
    const before = kept(tablet);

    await reply(tablet, WRONG);
    await expect(verdict(page)).toHaveText("3行目に間違いがあります");
    await expect(panel(page).locator(".tablet-grade-findings > li")).toHaveCount(1);
    await expect(panel(page)).toContainText("符号のミス");
    // The row has its line on the paper, right below what is written there. The panel does not lie over any of the answer.
    await expect(wrong(page)).toHaveText(["3行目"]);
    await paperAtRest(page);
    const row = await inkBox(page, false), under = await box(wrong(page));
    expect(under).toMatchObject({ x: expect.closeTo(row.x, -1), width: expect.closeTo(row.width, -1) });
    expect(under.y - row.y - row.height).toBeGreaterThan(-1);
    expect(under.y - row.y - row.height).toBeLessThan(9);
    expect(apart(await box(panel(page)), await inkBox(page))).toBe(true);
    if (way === "横") expect(apart(await box(panel(page)), await box(canvas(page)))).toBe(true);
    await shot(page, `${name}-4-wrong`);
    // The right formula is not given away either, and nothing in the note has changed.
    await expect(panel(page).getByRole("button", { name: "正しい式を見る" })).toHaveAttribute("aria-expanded", "false");
    await tablet.emit("sigma-flush", true);
    expect(kept(tablet)).toEqual(before);

    // The name of the row brings it back into sight.
    await view(page).evaluate(el => el.scrollTo(0, el.scrollHeight));
    await press(page, "3行目");
    await expect.poll(async () => { const { y, height: high } = await inkBox(page, false), below = way === "縦" ? (await box(panel(page))).y : height; return y > 60 && y + high < below; }).toBe(true);
    await paperAtRest(page);

    // It is put right there, beside what was said of it. The mark goes with the first stroke of the row.
    await setEraser(page, { mode: "線ごと" });
    const { x, y, width: wide, height: high } = await inkBox(page, false);
    for (const part of [.3, .55, .8]) await stylus(page, line(x - 8, y + high * part, x + wide + 8, y + high * part));
    await expect(wrong(page)).toHaveCount(0);
    await expect(ink(page)).toHaveCount(ROWS.flat().length);
    await expect(verdict(page)).toBeVisible();
    await write(page, RIGHT);
    await shot(page, `${name}-5-corrected`);
    await press(page, "もう一度採点");
    expect((await asked(tablet, 2)).writing.rows).toEqual([...ROWS, RIGHT].map(row => row.length));
    await reply(tablet, CORRECT, 2);
    await expect(verdict(page)).toHaveText("正解です");
    await expect(wrong(page)).toHaveCount(0);
    await press(page, "解答を見る");
    await expect(panel(page)).toContainText("因数分解して");
    await shot(page, `${name}-6-correct`);

    // The paper has its room back.
    await press(page, "閉じる");
    await expect(panel(page)).toHaveCount(0);
    await paperAtRest(page);
    expect(await box(canvas(page))).toMatchObject({ x: expect.closeTo(at.x, 0), width: expect.closeTo(at.width, 0) });
  });
}

test("まだ何も書いていない問題と、蛍光ペンで塗っただけの問題は、何も送らずにそう伝え、別の場所の答案を囲めるようにする", async ({ page }) => {
  const tablet = await start(page, withLines(solved(), [[[120, 620], [300, 620]]], { id: "marker", color: "#ffe066", brush: "highlighter" }));
  await tap(page, "問2");
  await expect(toast(page)).toContainText("この問題の答案がまだ書かれていません");
  expect(await toast(page).locator("[data-toast-message]").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await shot(page, "blank");
  await expect(panel(page)).toHaveCount(0);
  await toast(page).getByRole("button", { name: "囲んで採点" }).click();
  await expect(button(page, "なげなわ")).toHaveAttribute("aria-pressed", "true");
  await expect(toast(page)).toHaveCount(0);
  expect(tablet.asked).toEqual([]);
  // The notice goes as soon as there is something to grade.
  await tap(page, "問2");
  await expect(toast(page)).toHaveCount(1);
  await tap(page, "問1");
  await asked(tablet);
  await expect(toast(page)).toHaveCount(0);
});

test("採点はいつでもやめられ、できないときは理由と、次にできることを言う。手書きと前の結果は残る", async ({ page }) => {
  const tablet = await start(page, solved()), before = kept(tablet);
  const ends = async (how: object, since: number) => { for (const { request } of tablet.asked.slice(since)) await tablet.emit("sigma-ai", { request, ...how }); };
  await tap(page, "問1");
  await asked(tablet);
  // One of the two is further than the other: what is said is how far both are.
  const [{ request: one }, { request: other }] = tablet.asked, upTo = (word: string) => WRONG.slice(0, WRONG.indexOf(word) + word.length);
  await tablet.emit("sigma-ai", { request: one, text: upTo("CHECK") });
  await tablet.emit("sigma-ai", { request: other, text: upTo("SOLVE") });
  await expect(panel(page)).toContainText("問題を解いています…");
  await press(page, "キャンセル");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => [...tablet.stopped].sort()).toEqual([one, other].sort());
  await reply(tablet, WRONG);
  await expect(panel(page)).toHaveCount(0);
  await expect(wrong(page)).toHaveCount(0);

  tablet.before = method => { if (method === "aiAsk") throw new Error("NETWORK_UNAVAILABLE"); };
  await tap(page, "問1");
  await expect(panel(page)).toContainText("インターネットにつながっていないため、採点できませんでした");
  await shot(page, "offline");
  tablet.before = () => {};
  await press(page, "もう一度採点");
  await asked(tablet, 2);
  await reply(tablet, WRONG, 2);
  await expect(verdict(page)).toHaveText("3行目に間違いがあります");
  // What came of it before is still there when the next one is called off.
  await press(page, "もう一度採点");
  await asked(tablet, 4);
  await expect(wrong(page)).toHaveCount(0);
  await press(page, "キャンセル");
  await expect(verdict(page)).toHaveText("3行目に間違いがあります");
  await expect(wrong(page)).toHaveText(["3行目"]);
  // The answer breaks off, and at last there is no allowance any more.
  await press(page, "もう一度採点");
  await asked(tablet, 6);
  await ends({ text: upTo("CHECK") }, 6);
  await ends({ end: "failed" }, 6);
  await expect(panel(page)).toContainText("採点できませんでした。少し待ってから、もう一度採点してください。");
  await press(page, "もう一度採点");
  await asked(tablet, 8);
  await ends({ end: "refused", code: "USAGE_LIMIT_REACHED", resetsAt: "2099-01-05T00:00:00Z" }, 8);
  await expect(panel(page)).toContainText("今週の SIGMA AI の利用枠を使い切ったため、採点できませんでした。");
  await expect(panel(page).getByRole("button", { name: "もう一度採点" })).toHaveCount(0);
  await shot(page, "limit");
  await tablet.emit("sigma-flush", true);
  expect(kept(tablet)).toEqual(before);
});

test("ログインしていなければ、その場でログインして採点へ進める。別のノートへ移ると、採点をやめて結果を残さない", async ({ page }) => {
  const tablet = await start(page, solved(), { signedIn: false, told: false }), other = "もう1冊";
  tablet.put({ ...paper(), docId: "doc_other", metadata: { title: other } });
  await tap(page, "問1");
  await expect(panel(page)).toContainText("ログインすると、SIGMA AI に採点してもらえます");
  await shot(page, "signed-out");
  await press(page, "SIGMAにログイン");
  await expect(panel(page)).toContainText("SIGMA AI に送って採点します。");
  expect(tablet.asked).toEqual([]);
  await press(page, "採点する");
  await asked(tablet);
  await tablet.open(other);
  await ready(page);
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => [...tablet.stopped].sort()).toEqual(tablet.asked.map(({ request }) => request).sort());
  await tablet.open(NAME);
  await ready(page);
  await expect(panel(page)).toHaveCount(0);
  // It is told once what is sent.
  await tap(page, "問1");
  await asked(tablet, 2);
});

test("別の紙に書いた答案は、なげなわで囲んで採点できる。どの問題の答案かを聞き、あとから選び直せる。図のある問題は、図も見せる", async ({ page }) => {
  const tablet = await start(page, withLines(appendSheet(paper()), word("x=3", 120, 120, 40), { sheet: 1 }));
  const next = async () => { await button(page, "ページ一覧").click(); await button(page, "2 ページ").click(); await button(page, "ページ一覧").click(); await paperAtRest(page); };
  await next();
  const { x, y, width, height } = await inkBox(page);
  await lasso(page, "四角で囲む", [x - 16, y - 16, x + width + 16, y + height + 16]);
  await shot(page, "lasso-1-chosen");
  await lassoed(page, "採点").click();
  await expect(panel(page)).toContainText("どの問題の答案ですか");
  await expect(panel(page).locator(".tablet-grade-problems button")).toHaveText([/^問1.*を解け。$/, /^問2.*の値を求めよ。$/, "この中にない"]);
  await paperAtRest(page);
  await shot(page, "lasso-2-which");
  expect(tablet.asked).toEqual([]);

  // The figure of the problem is on the page before. The app sees it whole, with nothing over it, and the paper is where it was.
  const at = await view(page).evaluate(el => el.scrollTop);
  await panel(page).getByRole("button", { name: /^問2/ }).click();
  const second = await asked(tablet);
  expect(tablet.pictured).toEqual([{ id: second.selection, purpose: "grade", figures: ["figure"], over: [] }]);
  expect(second.question).toContain("長方形の面積");
  expect(await view(page).evaluate(el => el.scrollTop)).toBe(at);
  await expect(panel(page).getByRole("heading", { name: "問2の採点" })).toBeVisible();
  await reply(tablet, CORRECT.replace(/^[23]: .*\n/gm, "").replace("1-3", "1"));
  await expect(verdict(page)).toHaveText("正解です");

  await press(page, "そのほかの方法");
  await page.getByRole("menuitem", { name: "別の問題の答案として採点" }).click();
  await expect(panel(page).getByRole("button", { name: /^問2/ })).toHaveAttribute("aria-pressed", "true");
  await panel(page).getByRole("button", { name: /^問1/ }).click();
  const first = await asked(tablet, 2);
  expect(first.selection).toBeUndefined();
  expect(first.question).toContain("を解け。");
  expect(first.writing).toEqual(second.writing);
  await expect(panel(page).getByRole("heading", { name: "問1の採点" })).toBeVisible();
});

test("自由なノートに問題と答案を手で書いても、囲めば採点できる。紙のとおりの画像を渡し、読み取った問題も見せる。質問と採点は、一度に1つだけ開く", async ({ page }) => {
  const rows = ["x+y=5", "2x-y=1", "3x=6", "x=2"].map((letters, i) => word(letters, 120, 220 + i * 56, 30));
  const tablet = await start(page, withLines(named(sample([p("a", "")], [], "2.1")), rows.flat()));
  const circle = async () => { await paperAtRest(page); const { x, y, width, height } = await inkBox(page); await lasso(page, "自由に囲む", [x - 16, y - 16, x + width + 16, y + height + 16]); };
  await circle();
  await lassoed(page, "採点").click();
  const { selection, writing, question } = await asked(tablet);
  expect(tablet.pictured).toEqual([{ id: selection, purpose: "grade", figures: [], over: [] }]);
  expect(writing.rows).toEqual(rows.map(row => row.length));
  expect(question).toContain("1枚目は、紙面をそのまま写したもの。");
  await expect(panel(page).getByRole("heading", { name: "答案の採点" })).toBeVisible();
  await reply(tablet, "READ\n1: $x+y=5$\n2: $2x-y=1$\n3: $3x=6$\n4: $x=2$\nPROBLEM 連立方程式 $x+y=5,\\ 2x-y=1$ を解け。\nSOLVE\n$x=2,\\ y=3$\nCHECK\n1-4 OK\nRESULT unfinished\nSUMMARY $x$ の値まで正しく求めています。次に $y$ を求めましょう。\nEND");
  await expect(verdict(page)).toHaveText("ここまでは合っています");
  await expect(panel(page)).toContainText("読み取った問題");
  await expect(panel(page)).toContainText("連立方程式");
  await shot(page, "free");

  // A picture which was taken to grade something opens no question. A question takes the place of what was graded, and the other way round.
  await circle();
  await lassoed(page, "SIGMA AI に質問").click();
  await tablet.emit("sigma-picture-taken", null);
  await tablet.emit("sigma-question", { id: "asked", image: "", x: 100, y: 100, width: 300, height: 300 });
  await expect(panel(page)).toHaveCount(1);
  await expect(panel(page).getByRole("heading", { name: "SIGMA AI に質問" })).toBeVisible();
  await circle();
  await lassoed(page, "採点").click();
  await asked(tablet, 2);
  await expect(panel(page)).toHaveCount(1);
  await expect(panel(page).getByRole("heading", { name: "答案の採点" })).toBeVisible();
});

test("ペンは「採点」の上にも書ける。軽く触れるか、キーボードで押せば採点になる。SIGMA AI につながらないアプリには出さない", async ({ page }) => {
  const tablet = await start(page, solved()), { length } = kept(tablet).filter(({ type }) => type !== "geo");
  await pick(page, "書く");
  const { x, y, width, height } = await box(mark(page, "問1"));
  // It stands in one row with the number of the problem, and with its button when that comes.
  const number = front(page).locator(".problem-number-marker").first(), dots = front(page).locator(".problem-area-flow-unit:hover > .problem-action-button");
  await number.hover();
  await expect(dots).toHaveCSS("opacity", "1");
  for (const beside of [number, dots]) await expect.poll(async () => { const { y: top, height: high } = await box(beside); return Math.abs(top + high / 2 - y - height / 2); }).toBeLessThan(2);
  expect(apart(await box(dots), { x, y, width, height })).toBe(true);
  await stylus(page, line(x + 6, y + height / 2, x - 90, y + height / 2 + 4));
  await expect(ink(page)).toHaveCount(length + 1);
  await expect(panel(page)).toHaveCount(0);
  await stylus(page, [[x + width / 2, y + height / 2]]);
  await asked(tablet);
  await expect(ink(page)).toHaveCount(length + 1);
  await press(page, "キャンセル");
  await mark(page, "問1").focus();
  await page.keyboard.press("Enter");
  await asked(tablet, 2);
  await press(page, "キャンセル");
  await expect(panel(page)).toHaveCount(0);

  await tablet.emit("sigma-account", { configured: true, user: alice });
  await expect(mark(page, "問1")).toHaveCount(0);
  await paperAtRest(page);
  const area = await inkBox(page);
  await lasso(page, "四角で囲む", [area.x - 16, area.y - 16, area.x + area.width + 16, area.y + area.height + 16]);
  await expect(lassoed(page, "複製")).toBeVisible();
  await expect(lassoed(page, "採点")).toHaveCount(0);
});

test("共有の教材でも採点でき、結果と印は、ほかの人の紙には出ない", async ({ page }) => {
  const id = crypto.randomUUID(), bob = "00000000-0000-4000-8000-0000000000b2", tablet = new TabletApp(page, new ShareService([alice.actorId, bob]), alice), { service } = tablet;
  const room = new InkRoom({ ...paper(), docId: "doc_shared" }, id, service.actors, service.people), there = () => shapesOf(room.document());
  service.materials.push({ id, node: crypto.randomUUID(), operationId: "theirs", owner: bob, state: "active", room });
  service.members.set(id, [{ userId: alice.actorId, role: "editor" }]);
  await page.addInitScript(() => localStorage.setItem("sigma-ai-grade-notice", "shown"));
  await tablet.start();
  await button(page, "共有アイテム").click();
  await page.getByRole("button", { name: new RegExp(`^${NAME}(?! の操作)`) }).click();
  await ready(page);
  await write(page, LAST);
  await expect.poll(() => there().length).toBe(1 + LAST.length);
  const before = there();
  await tap(page, "問1");
  expect((await asked(tablet)).writing.rows).toEqual([LAST.length]);
  await reply(tablet, "READ\n1: $x=-1,\\ 2$\nSOLVE\n$x=\\frac12,\\ 2$\nCHECK\n1 NG\nRESULT wrong\nSUMMARY 片方の解が違います。\nFINDING 1 sign\nWHAT 符号が逆です。\nEND");
  await expect(verdict(page)).toHaveText("1行目に間違いがあります");
  await expect(wrong(page)).toHaveText(["1行目"]);
  await settled(page);
  expect(there()).toEqual(before);
});
