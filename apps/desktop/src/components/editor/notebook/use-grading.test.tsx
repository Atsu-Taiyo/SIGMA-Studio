// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import type { InkLine, MeasuredBlock } from "@/features/drawing";
import { FULL_PROBLEM_DISPLAY } from "@/features/rendering/core";
import { createInkLine } from "@/lib/notebook-ink";
import { inked, word } from "../../../../tests/helpers/hand";
import { pictureOfAnswer, type Pictured } from "./answer-picture";
import type { AnswerOnPaper, HandwrittenAnswer } from "./grading";
import { useGrading } from "./use-grading";

// The app takes pictures of the paper. `grading.spec.ts` has what is on them.
vi.mock("./answer-picture", () => ({ pictureOfAnswer: vi.fn(async () => picture) }));
vi.mock("./page-view", async original => ({ ...await original<object>(), pageViewOf: () => ({ shapes: figures }) }));

const STRIDE = 1155;
const words = (id: string, text: string) => ({ type: "paragraph", id, children: text ? [{ type: "text", text }] : [] });
const problem = (id: string, text: string) => ({ type: "problem", id, tags: [], lead: [], prompt: [words(`${id}_ask`, text)], solution: [], hints: [] });
/** Two problems below each other on a page, and room to write below each. */
const note = (...texts: string[]) => ({ content: texts.map((text, i) => problem(`q${i + 1}`, text)) }) as unknown as SigmaDocument;
const TWO = note("方程式を解け。", "最大値を求めよ。");
const block = (id: string, top: number): MeasuredBlock => ({ id, top, left: 66, width: 661, height: 40, lines: [{ index: 0, top, left: 66, width: 200, height: 22 }] });
const blocks = [block("q1", 100), block("q1_ask", 145), block("q2", 600), block("q2_ask", 645)];
const row = (letters: string, y: number): InkLine[] => inked(word(letters, 90, y, 28));
const figure = (id: string, y: number) => ({ id, type: "geo", x: 500, y, rotation: 0, props: { geo: "rectangle", w: 100, h: 80 } }) as unknown as OverlayShape;

let root: Root, ink: InkLine[], figures: OverlayShape[], picture: string | undefined, given: { answer: HandwrittenAnswer; paper: AnswerOnPaper }[], hook: ReturnType<typeof useGrading>;
const begin = vi.fn(), circle = vi.fn(), canvas = document.createElement("div");
const grader = { grade: (answer: HandwrittenAnswer, paper: AnswerOnPaper) => { given.push({ answer, paper }); } };
const tell = (next: typeof hook) => { hook = next; };
function Tools({ doc, tell }: { doc: SigmaDocument; tell(hook: ReturnType<typeof useGrading>): void }) {
  const grading = useGrading({ grader, canvas, doc, board: false, scale: 1, begin, circle, say() {}, ink: () => ink, takeIn: () => ink,
    parts: { filter: FULL_PROBLEM_DISPLAY, toggle() {}, hidden: new Set(["hidden"]), blocks: () => blocks } });
  useEffect(() => tell(grading));
  return grading.notice;
}
const open = (doc: SigmaDocument) => act(() => root.render(<Tools doc={doc} tell={tell}/>));
/** The button beside a problem, as `useHeldMenu` tells of it. */
const press = (id: string) => act(async () => {
  const sign = document.createElement("button");
  sign.dataset.grade = id;
  expect(hook.press(sign)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
});
const lasso = (strokes: InkLine[], region?: { left: number; top: number; width: number; height: number }) => act(async () => { hook.gradeLassoed!(new Set(strokes.map(({ id }) => id)), region); await vi.advanceTimersByTimeAsync(0); });
const again = async (to?: Parameters<AnswerOnPaper["again"]>[0]) => { const next = await given.at(-1)!.paper.again(to); if (typeof next === "string") throw new Error(next); return next; };
const rowsOf = ({ rows }: HandwrittenAnswer) => rows.map(({ strokes }) => strokes.map(({ id }) => id).sort()), idsOf = (...rows: InkLine[][]) => rows.map(strokes => strokes.map(({ id }) => id).sort());
const pictured = () => vi.mocked(pictureOfAnswer).mock.calls.at(-1)?.[1] as Pictured;
const message = () => document.querySelector("[data-toast-message]")?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  canvas.dataset.pageStride = String(STRIDE);
  ink = []; figures = []; picture = undefined; given = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
  open(TWO);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.clearAllMocks(); document.body.replaceChildren(); });

describe("the button beside a problem", () => {
  it("has all that is written there graded, row by row, with the problem it is an answer to", async () => {
    const first = row("x+y=5", 200), second = row("x=2", 260), other = row("y=3", 700);
    ink = [...second, ...other, ...first];
    await press("q1");
    expect(given.map(({ answer }) => rowsOf(answer))).toEqual([idsOf(first, second)]);
    expect(given[0].answer).toMatchObject({ problem: { name: "問1", node: { id: "q1" } }, rows: [{ below: "q1_ask" }, { below: "q1_ask" }] });
    // Its words say all there is to know: no picture leaves the device beside that of the answer.
    expect(pictureOfAnswer).not.toHaveBeenCalled();
    expect(given[0].answer).not.toHaveProperty("picture");
    expect(given[0].answer).not.toHaveProperty("problems");
    expect(begin).toHaveBeenCalledOnce();
  });
  it("takes no line of a marker for an answer, and says that there is none", async () => {
    ink = [createInkLine([{ x: 90, y: 220 }, { x: 300, y: 220 }], "highlighter", "#ffe066", 21), ...row("y=3", 700)];
    await press("q1");
    expect(given).toEqual([]);
    expect(message()).toBe("この問題の答案がまだ書かれていません");
    // One which was written in another place is gone around with the lasso.
    act(() => [...document.querySelectorAll("button")].find(({ textContent }) => textContent === "囲んで採点")!.click());
    expect(circle).toHaveBeenCalledOnce();
    expect(message()).toBeUndefined();
  });
  it("does not have more rows graded than can be looked at in one go", async () => {
    ink = Array.from({ length: 61 }, (_, i) => inked([[[90, 180 + i * 6], [600, 180 + i * 6]]])).flat();
    await press("q1");
    expect([given.length, message()]).toEqual([0, "答案が長いので、一度に採点できません"]);
    ink = ink.slice(0, 60);
    await press("q1");
    expect([given[0].answer.rows.length, message()]).toEqual([60, undefined]);
  });
  it("waits until the pencil is up", async () => {
    ink = row("x=2", 200);
    const live = canvas.appendChild(Object.assign(document.createElement("div"), { className: "notebook-live" }));
    await press("q1");
    expect(given).toEqual([]);
    live.remove();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(given).toHaveLength(1);
  });
  it("looks again at what is written there by then", async () => {
    const before = row("x=2", 200), after = row("x=3", 200), more = row("y=1", 260);
    ink = before;
    await press("q1");
    ink = [...after, ...more];
    expect(rowsOf(await again())).toEqual(idsOf(after, more));
    ink = [];
    expect(await given[0].paper.again()).toBe("この問題の答案がまだ書かれていません");
  });
});

describe("what the lasso went around", () => {
  it("is an answer to the problem at which it stands, unless somebody says another one", async () => {
    const first = row("x=2", 200), second = row("y=3", 700);
    ink = [...first, ...second];
    await lasso(first);
    expect(given[0].answer).toMatchObject({ problem: { name: "問1" }, problems: [{ name: "問1" }, { name: "問2" }] });
    const [, other] = given[0].answer.problems!;
    expect(await again(other)).toMatchObject({ problem: { name: "問2" } });
    // It holds from then on.
    expect(await again()).toMatchObject({ problem: { name: "問2" } });
    expect(await again("none")).not.toHaveProperty("problem");
  });
  it("is asked about where that is not clear, before any picture is taken", async () => {
    figures = [figure("graph", 760)];
    const first = row("x=2", 200), second = row("y=3", 700);
    ink = [...first, ...second];
    await lasso(ink, { left: 60, top: 180, width: 600, height: 600 });
    expect(given[0].answer).not.toHaveProperty("problem");
    expect(given[0].answer.problems).toHaveLength(2);
    expect(pictureOfAnswer).not.toHaveBeenCalled();
    picture = "taken";
    expect(await again(given[0].answer.problems![1])).toMatchObject({ problem: { name: "問2" }, picture: "taken" });
  });
  it("belongs to the only problem there is, wherever it stands", async () => {
    open(note("方程式を解け。"));
    ink = row("x=2", 40);
    await lasso(ink);
    expect(given[0].answer).toMatchObject({ problem: { name: "問1" } });
  });
  it("goes on with what was written there since then, and not with what was there before", async () => {
    const chosen = row("x+y=5", 200), beside = row("x=2", 260), there = row("y=3", 700);
    ink = [...chosen, ...beside, ...there];
    await lasso(chosen);
    const more = row("x=3", 320), elsewhere = row("y=1", 760);
    ink = [...ink, ...more, ...elsewhere];
    expect(rowsOf(await again())).toEqual(idsOf(chosen, more));
    // Rubbed out and written anew.
    ink = [...beside, ...there, ...more, ...elsewhere];
    expect(rowsOf(await again())).toEqual(idsOf(more));
  });
  it("is seen as it stands on the paper where the note has no problem, along the line of the lasso until something is added", async () => {
    open({ content: [words("free", "メモ")] } as unknown as SigmaDocument);
    ink = row("x=2", 300);
    picture = "taken";
    const polygon = [{ x: 60, y: 280 }, { x: 400, y: 280 }, { x: 400, y: 340 }];
    await lasso(ink, { left: 60, top: 280, width: 340, height: 60, polygon } as never);
    expect(given[0].answer).toMatchObject({ picture: "taken" });
    expect(given[0].answer).not.toHaveProperty("problems");
    expect(pictured()).toMatchObject({ polygon, area: { left: 60, top: 280, width: 340, height: 60 } });
    ink = [...ink, ...row("y=1", 400)];
    await again();
    expect(pictured().polygon).toBeUndefined();
    expect(pictured().area.height).toBeGreaterThan(120);
  });
});

describe("the picture which goes with an answer", () => {
  beforeEach(() => { ink = row("y=3", 760); });

  it("has the figures of the problem, its words and what is written there", async () => {
    figures = [figure("graph", 660), figure("above", 200), figure("hidden", 700)];
    picture = "taken";
    await press("q2");
    expect(given[0].answer).toMatchObject({ picture: "taken" });
    expect(pictured()).toMatchObject({ figures: ["graph"], needs: { left: 500, top: 660, width: 100, height: 80 } });
    const { left, top, width, height } = pictured().area;
    expect([left, top, left + width]).toEqual([66, 600, 727]);
    expect(top + height).toBeGreaterThan(780);
  });
  it("is missed where no app takes one: the answer is graded without it, and that is told", async () => {
    figures = [figure("graph", 660)];
    await press("q2");
    expect(given[0].answer).toMatchObject({ unseen: true });
    expect(given[0].answer).not.toHaveProperty("picture");
  });
  it("shows what was written into the words of the problem, as into blanks to fill in", async () => {
    ink = row("3", 646);
    await press("q2");
    expect(pictured().figures).toEqual([]);
    expect(pictured().needs.top).toBeCloseTo(646, -1);
  });
  it("is taken where the problem has no words, as one on a photo", async () => {
    open(note("方程式を解け。", ""));
    await press("q2");
    expect(pictured()).toMatchObject({ area: { left: 66, top: 600 } });
  });
});
