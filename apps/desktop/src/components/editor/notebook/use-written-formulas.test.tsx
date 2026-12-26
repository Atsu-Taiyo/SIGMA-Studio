// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { isInk, type InkLine } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, eraseInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import type { FormulaRead, FormulaReader, NotRead } from "./handwriting";
import { useWrittenFormulas } from "./use-written-formulas";

// Letters have no size here. `written-formula.test.ts` has how the box is made from it, and WebKit where it ends up.
vi.mock("@/features/rendering/adapters", async original => ({ ...await original<object>(), measureTexBoxEm: () => ({ ascentEm: .7, descentEm: .3, widthEm: 2 }) }));
vi.mock("../overlay-canvas/svg-text-measurement", async original => ({ ...await original<object>(), prepareSvgTextFonts: async () => {}, measureSvgOverlayText: () => ({ width: 60, height: 40, baseline: 28 }) }));

const line = (x: number) => createInkLine([{ x, y: 100, pressure: .5, time: 0 }, { x: x + 20, y: 140, pressure: .5, time: 9 }, { x: x + 40, y: 100, pressure: .5, time: 20 }], "pen", "#111111", 2);
const strokes = [line(100), line(150), line(400)], [first, second, third] = strokes;
const ids = (...lines: InkLine[]) => new Set(lines.map(({ id }) => id));

/** A note on the screen, and an app which is told by the test what it has read. */
let root: Root, note: SigmaDocument, hook: ReturnType<typeof useWrittenFormulas>, asked: { strokes: string[]; stop: AbortSignal; answer(read?: FormulaRead): Promise<void>; refuse(): Promise<void> }[];
const canvas = document.createElement("div"), said = vi.fn(), became = vi.fn(), commits = vi.fn();
let allowed: FormulaReader["allowed"];
/** Whether the note takes changes now. */
let takes: boolean;
const reader: FormulaReader = {
  allowed: () => allowed(),
  read: (written, stop) => new Promise((resolve, reject) => asked.push({ strokes: written.map(({ id }) => id), stop,
    answer: read => act(async () => { resolve(read); await vi.advanceTimersByTimeAsync(0); }), refuse: () => act(async () => { reject(new Error("gone")); await vi.advanceTimersByTimeAsync(0); }) })),
};
const tell = (next: typeof hook) => { hook = next; };
function Tools({ tell, reader }: { tell(hook: ReturnType<typeof useWrittenFormulas>): void; reader?: FormulaReader }) {
  const formulas = useWrittenFormulas({ reader, canvas, became, say: said, allInk: () => inkShapes(note).filter(isInk),
    commit(change) { commits(); if (takes) note = change(note); return takes; } });
  useEffect(() => tell(formulas));
  return formulas.notice;
}
const convert = (...lines: InkLine[]) => act(async () => { hook.convert!(ids(...lines)); await vi.advanceTimersByTimeAsync(0); });
const toast = () => document.querySelector("[data-toast]"), message = () => toast()?.querySelector("[data-toast-message]")?.textContent;
const button = (name: string) => [...document.querySelectorAll("button")].find(({ textContent }) => textContent === name);
const press = (name: string) => act(async () => { button(name)!.click(); await vi.advanceTimersByTimeAsync(0); });
const left = () => inkShapes(note).map(({ id }) => id);

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  note = withInkShapes(createBlankDocument("ノート"), strokes);
  asked = [];
  allowed = async () => true;
  takes = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<Tools tell={tell} reader={reader}/>));
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.clearAllMocks(); document.body.replaceChildren(); canvas.replaceChildren(); });

describe("handwriting which becomes a formula", () => {
  it("is read, and goes out of the note for the formula in one change", async () => {
    await convert(first, second);
    expect(asked.map(({ strokes }) => strokes)).toEqual([[first.id, second.id]]);
    expect(message()).toBe("数式に変換中…");
    expect([hook.reads([first]), hook.reads([third])]).toEqual([true, false]);
    expect(commits).not.toHaveBeenCalled();

    await asked[0].answer({ tex: "x^2" });
    expect(commits).toHaveBeenCalledOnce();
    const [other, box] = inkShapes(note);
    expect(other.id).toBe(third.id);
    expect(box).toMatchObject({ type: "text", props: { blocks: [{ children: [{ type: "mathInline", tex: "x^2" }] }] } });
    expect(became).toHaveBeenCalledExactlyOnceWith(box.id, ids(first, second));
    expect(toast()).toBeNull();
    expect(hook.reads([first])).toBe(false);
  });

  it("goes in only once the pencil is up, and nothing is being moved on the paper", async () => {
    const live = Object.assign(document.createElement("div"), { className: "notebook-live" }), frame = Object.assign(document.createElement("div"), { className: "notebook-selection" });
    canvas.append(live, frame);
    await convert(first);
    await asked[0].answer({ tex: "x" });
    const pass = () => act(() => vi.advanceTimersByTimeAsync(300));
    await pass();
    expect(commits).not.toHaveBeenCalled();
    live.remove();
    canvas.toggleAttribute("data-notebook-moving", true);
    await pass();
    expect(commits).not.toHaveBeenCalled();
    canvas.removeAttribute("data-notebook-moving");
    frame.toggleAttribute("data-changing", true);
    await pass();
    expect(commits).not.toHaveBeenCalled();
    frame.removeAttribute("data-changing");
    await pass();
    expect(commits).toHaveBeenCalledOnce();
  });

  it("stays when it is stopped, or when the note is left, whatever comes after that", async () => {
    await convert(first);
    await convert(third);
    await press("キャンセル");
    expect(asked.map(({ stop }) => stop.aborted)).toEqual([true, true]);
    expect(toast()).toBeNull();
    await asked[0].answer({ tex: "x" });
    await asked[1].answer({ problem: "圏外です" });
    expect(toast()).toBeNull();

    // The next one has nothing to do with those.
    await convert(second);
    expect(asked[2].stop.aborted).toBe(false);
    act(() => root.unmount());
    expect(asked[2].stop.aborted).toBe(true);
    await asked[2].answer({ tex: "x" });
    expect(commits).not.toHaveBeenCalled();
    root = createRoot(document.body.firstElementChild!);
  });

  it("is told apart from others which are read at the same time", async () => {
    await convert(first);
    await convert(third);
    await asked[1].answer({ tex: "b" });
    expect(message()).toBe("数式に変換中…");
    expect([hook.reads([first]), hook.reads([third])]).toEqual([true, false]);
    await asked[0].answer({ tex: "a" });
    expect(toast()).toBeNull();
    expect(left()).toHaveLength(3);
    expect(left()[0]).toBe(second.id);
  });

  it("stays when a part of it was erased meanwhile", async () => {
    await convert(first, second);
    note = withInkShapes(note, [first, ...eraseInkLine(second, { x: 170, y: 140 }, 3, false), third]);
    const before = note;
    await asked[0].answer({ tex: "x" });
    expect(note).toBe(before);
    expect(commits).not.toHaveBeenCalled();
    expect(said).toHaveBeenLastCalledWith("手書きが変わったので、変換をやめました");
    expect(toast()).toBeNull();
  });

  it("is not read without a word, where this may not be, and where no app reads", async () => {
    allowed = async () => false;
    await convert(first);
    expect([asked.length, toast()]).toEqual([0, null]);
    act(() => root.render(<Tools tell={tell}/>));
    expect(hook.convert).toBeUndefined();
  });
});

describe("handwriting which is not read", () => {
  it.each<[string, FormulaRead, string, string | undefined]>([
    ["no formula in it", { unreadable: true }, "数式を読み取れませんでした。数式だけを囲むと、読み取りやすくなります。", "もう一度変換"],
    ["a reason which passes", { problem: "インターネットにつながっていません" }, "インターネットにつながっていません", "もう一度変換"],
    ["a reason nobody knows", { problem: undefined }, "数式に変換できませんでした", "もう一度変換"],
    ["a reason which stays", { problem: "今週の利用枠を使い切りました", final: true }, "今週の利用枠を使い切りました", undefined],
  ])("stays, and one is told why: %s", async (_why, read, words, again) => {
    await convert(first);
    await asked[0].answer(read);
    expect(toast()?.getAttribute("role")).toBe("alert");
    expect(message()).toBe(words);
    expect([...toast()!.querySelectorAll("button")].map(({ textContent }) => textContent).filter(Boolean)).toEqual(again ? [again] : []);
    expect(commits).not.toHaveBeenCalled();
  });

  it("is read again from there, also after the app has failed", async () => {
    await convert(first);
    await asked[0].refuse();
    expect(message()).toBe("数式に変換できませんでした");
    await press("もう一度変換");
    expect(message()).toBe("数式に変換中…");
    expect(asked[1].strokes).toEqual([first.id]);
    await asked[1].answer({ tex: "x" });
    expect(commits).toHaveBeenCalledOnce();
    expect(toast()).toBeNull();
  });

  it("stays where the note took no change when the formula came, and one is told so", async () => {
    const before = note;
    takes = false;
    await convert(first);
    await asked[0].answer({ tex: "x" });
    expect(commits).toHaveBeenCalledOnce();
    expect(note).toBe(before);
    expect(became).not.toHaveBeenCalled();
    expect(message()).toBe("数式に変換できませんでした");
    takes = true;
    await press("もう一度変換");
    await asked[1].answer({ tex: "x" });
    expect(became).toHaveBeenCalledOnce();
    expect(toast()).toBeNull();
  });

  it("is read again once what was missing is there", async () => {
    const answers = ["ログインできませんでした", undefined];
    const signIn = (problem: string): NotRead => ({ problem, help: { label: "ログイン", act: async () => { const next = answers.shift(); return next ? signIn(next) : undefined; } } });
    await convert(first);
    await asked[0].answer(signIn("ログインすると、数式に変換できます"));
    await press("ログイン");
    expect([message(), asked.length]).toEqual(["ログインできませんでした", 1]);
    await press("ログイン");
    expect([message(), asked.length]).toEqual(["数式に変換中…", 2]);
  });
});
