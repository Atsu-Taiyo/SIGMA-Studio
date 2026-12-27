import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayShape, ProblemNode, SigmaBlock, SigmaDocument } from "@/features/document";
import { FULL_PROBLEM_DISPLAY } from "@/features/rendering/core";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, withInkShapes } from "@/lib/notebook-ink";
import { ensurePageLayout, getDefaultPageLayout } from "@/lib/page-layout";
import { keepDisplay, openedDisplay, withAnswerSpaces } from "./problem-view";

const paragraph = (id: string, text = "") => ({ type: "paragraph" as const, id, children: text ? [{ type: "text" as const, text }] : [] });
const problem = (id: string, extra: Partial<ProblemNode> = {}): ProblemNode =>
  ({ type: "problem", id, tags: [], lead: [], prompt: [paragraph(id + "_ask", "解け。")], hints: [], solution: [], ...extra });
const written = problem("written", { solution: [paragraph("answer", "x=2")], hints: [paragraph("hint", "因数分解")] });
const reserved = problem("reserved", { areaLayout: { solution: { minHeightMm: 60 } } }), blank = problem("blank", { solution: [paragraph("room")] });
const material = (content: SigmaBlock[], shapes: object[] = []): SigmaDocument =>
  withInkShapes(ensurePageLayout({ ...createBlankDocument("教材"), docId: "material", content }), shapes as OverlayShape[]);
const inkOn = (id: string, blockId: string) => {
  const line = createInkLine([{ x: 0, y: 0 }, { x: 5, y: 5 }], "pen", "#111111", 2);
  return { ...line, id, props: { ...line.props, ink: { ...line.props.ink, pin: { type: "text" as const, blockId, dx: 0, dy: 0 } } } };
};
const figureOn = (blockId: string) => ({ id: "figure", type: "geo", x: 0, y: 0, anchor: { type: "block", blockId, dy: 0 }, props: { w: 9, h: 9, geo: "rectangle", color: "#111111", fill: "none", dash: "solid", size: "m", labelColor: "#111111" } });
const shown = ({ problem, solution, hints, answerSpaces }: ReturnType<typeof openedDisplay>) =>
  [problem && "問題", solution && "解答", hints && "コメント", ...answerSpaces ?? []].filter(Boolean).join(" ");

let store: Record<string, string>;
beforeEach(() => {
  store = {};
  vi.stubGlobal("localStorage", { getItem: (key: string) => store[key] ?? null, setItem: (key: string, value: string) => { store[key] = value; } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("教材を iPad で初めて開いたとき", () => {
  it("模範解答とコメントを隠し、空の解答欄は残す", () => {
    expect(shown(openedDisplay(material([written, reserved, blank, problem("without")])))).toBe("問題 reserved blank");
  });

  it("箱の中の問題と、図だけの模範解答も同じに扱う", () => {
    const boxed = { type: "boxBlock", id: "box", styleId: "frame", blocks: [written] } as unknown as SigmaBlock;
    expect(shown(openedDisplay(material([boxed, blank])))).toBe("問題 blank");
    expect(shown(openedDisplay(material([reserved, blank], [figureOn("room")])))).toBe("問題 reserved");
  });

  it("模範解答がどこにも無い教材とホワイトボードは、すべて見せる", () => {
    expect(openedDisplay(material([paragraph("text", "本文"), reserved, blank, problem("hinted", { hints: [paragraph("only_hint", "ヒント")] })]))).toBe(FULL_PROBLEM_DISPLAY);
    expect(openedDisplay({ ...material([written]), pageLayout: getDefaultPageLayout("whiteboard") })).toBe(FULL_PROBLEM_DISPLAY);
  });

  it("隠すと手書きも消える教材は、すべて見せる。解答欄と問題文の手書きは、隠れない", () => {
    expect(openedDisplay(material([written, blank], [inkOn("note", "answer")]))).toBe(FULL_PROBLEM_DISPLAY);
    expect(openedDisplay(material([written, blank], [inkOn("note", "hint")]))).toBe(FULL_PROBLEM_DISPLAY);
    expect(shown(openedDisplay(material([written, blank], [inkOn("mine", "room"), inkOn("line", "written_ask")])))).toBe("問題 blank");
  });
});

describe("次に開いたとき", () => {
  it("選んだ表示を教材ごとに覚えている", () => {
    keepDisplay("material", FULL_PROBLEM_DISPLAY);
    expect(shown(openedDisplay(material([written, blank])))).toBe("問題 解答 コメント");
    expect(shown(openedDisplay({ ...material([written, blank]), docId: "other" }))).toBe("問題 blank");
    keepDisplay("material", { problem: false, solution: true, hints: false });
    expect(shown(openedDisplay(material([written, blank])))).toBe("解答");
  });

  it("自分で答えを書いた解答欄は隠さず、増えた解答欄も残す", () => {
    keepDisplay("material", openedDisplay(material([written, blank])));
    const filled = problem("blank", { solution: [paragraph("room", "x=2 より")] });
    expect(shown(openedDisplay(material([written, filled, reserved])))).toBe("問題 blank reserved");
  });

  it("壊れた記録は無かったものとする", () => {
    for (const broken of ["{", "null", '{"material":{"problem":1}}', '{"material":{"problem":false,"solution":false,"hints":false}}']) {
      store["sigma-notebook-parts"] = broken;
      expect(shown(openedDisplay(material([written, blank])))).toBe("問題 blank");
    }
  });
});

it("解答を隠し直すと、そのときの解答欄を残す", () => {
  const doc = material([written, blank]);
  expect(shown(withAnswerSpaces({ problem: true, solution: false, hints: true }, doc))).toBe("問題 コメント blank");
  expect(withAnswerSpaces(FULL_PROBLEM_DISPLAY, doc)).toBe(FULL_PROBLEM_DISPLAY);
});
