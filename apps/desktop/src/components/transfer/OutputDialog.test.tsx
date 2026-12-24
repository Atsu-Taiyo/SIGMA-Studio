// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PaperPreview } from "@/components/print/PaperPreview";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createEmptyEditorDocument } from "@/lib/blank-document";
import { createTranslator } from "@/lib/i18n";
import { setAppLocale } from "@/lib/i18n/react";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";

import { OutputDialog } from "./OutputDialog";
import { listOutputFormats, type OutputFormat } from "./output-formats";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 紙面を組む部品へ渡ったもの。組む所そのものは PagedRenderSurface の検査が持つ。 */
const paper = vi.hoisted(() => ({ props: null as Parameters<typeof PaperPreview>[0] | null }));
vi.mock("@/components/print/PaperPreview", () => ({
  PaperPreview: (props: Parameters<typeof PaperPreview>[0]) => { paper.props = props; return <div data-paper/>; },
}));

const formats = listOutputFormats({ isDesktopApp: true, isEmbedded: false, isNotebook: false }, createTranslator("ja", "chrome"));
const calls = { onFormatChange: vi.fn(), onWithoutTapeChange: vi.fn(), onRenderStateChange: vi.fn(), onOutput: vi.fn(), onClose: vi.fn() };
let root: Root;

beforeEach(() => {
  setAppLocale("ja");
  paper.props = null;
  Object.values(calls).forEach((call) => call.mockClear());
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const ready = { state: "ready" as const, pageCount: 3, problems: [] };
const plain = createEmptyEditorDocument();
const open = (format: OutputFormat, props: Partial<Parameters<typeof OutputDialog>[0]> = {}) => act(async () => root.render(
  <OutputDialog
    document={plain} fileName="二次関数.sigma" formats={formats} format={format} withoutTape={false}
    renderState={ready} busy={false} error={null} {...calls} {...props}
  />,
));

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (name: string) => [...dialog().querySelectorAll("button")].find((candidate) => candidate.textContent === name)!;
const parts = () => [...dialog().querySelectorAll<HTMLInputElement>('[role="group"][aria-label="載せるもの"] input')];

const text = (id: string) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text: id }] });
const withProblem = (over: Record<string, unknown>): SigmaDocument => ({
  ...plain,
  content: [{ type: "problem", id: "q1", tags: [], lead: [], prompt: [text("prompt")], hints: [], solution: [], ...over } as unknown as SigmaBlock],
});

describe("OutputDialog", () => {
  it("lets the paper be written only once it is laid out, and says how many pages come out", async () => {
    await open("pdf", { renderState: { state: "pending", pageCount: 0, problems: [] } });
    expect(button("出力する").disabled).toBe(true);
    expect(button("出力する").title).toBe("紙面の準備が終わると出力できます");
    await open("pdf");
    expect(dialog().textContent).toContain("全3ページ");
    expect(button("出力する").disabled).toBe(false);
    await act(async () => button("出力する").click());
    expect(calls.onOutput).toHaveBeenCalledOnce();
    await open("pdf", { busy: true });
    expect(button("出力しています").disabled).toBe(true);
  });

  it("outputs with Enter on the chosen format, where the dialog puts the first focus", async () => {
    await open("pdf");
    const chosen = dialog().querySelector<HTMLElement>("[data-modal-initial-focus]")!;
    expect(chosen.dataset.value).toBe("pdf");
    await act(async () => { chosen.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(calls.onOutput).toHaveBeenCalledOnce();
    await open("pdf", { renderState: { state: "pending", pageCount: 0, problems: [] } });
    await act(async () => { chosen.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(calls.onOutput).toHaveBeenCalledOnce();
  });

  it("lays out no paper for a file, and keeps the laid out paper while a file is looked at", async () => {
    await open("sigma");
    expect(dialog().querySelector("[data-paper]")).toBeNull();
    expect(dialog().textContent).toContain("二次関数.sigma");
    expect(button("出力する").disabled).toBe(false);
    await open("pdf");
    const sheet = dialog().querySelector("[data-paper]")!;
    expect(sheet.parentElement!.hasAttribute("inert")).toBe(false);
    await open("text");
    expect(dialog().querySelector("[data-paper]")).toBe(sheet);
    expect(sheet.parentElement!.hasAttribute("inert")).toBe(true);
    expect(dialog().textContent).toContain("チャットやメールにそのまま貼れます。");
  });

  it("starts from what the screen shows, and narrows the paper without touching the screen", async () => {
    const lesson = withProblem({ hints: [text("hint")], solution: [text("solution")] });
    await open("pdf", { document: lesson, problemDisplay: { problem: true, solution: false, hints: true } });
    expect(parts().map((part) => part.checked)).toEqual([true, false, true]);
    expect(paper.props!.problemDisplay).toEqual({ problem: true, solution: false, hints: true });
    await act(async () => parts()[1].click());
    // Nothing is left out any more: the paper is the same as an unfiltered one.
    expect(paper.props!.problemDisplay).toBeUndefined();
    await act(async () => parts()[0].click());
    await act(async () => parts()[1].click());
    expect(parts().map((part) => [part.checked, part.disabled])).toEqual([[false, false], [false, false], [true, true]]);
  });

  it("asks nothing where there is nothing to choose", async () => {
    await open("pdf");
    expect(parts()).toEqual([]);
    await open("pdf", { document: withProblem({}) });
    expect(parts()).toEqual([]);
    await open("sigma", { document: withProblem({ solution: [text("solution")] }) });
    expect(parts()).toEqual([]);
    expect(dialog().textContent).not.toContain("テープを外す");
  });

  it("takes the tape off the paper only", async () => {
    const points = [{ x: 0, y: 0 }, { x: 10, y: 10 }];
    const taped = addInkStrokes(plain, [createInkStroke(points, "tape", "#dddddd", 20), createInkStroke(points, "pen", "#111111", 2)]);
    const brushes = () => allInkStrokes(paper.props!.document).map((stroke) => stroke.brush);
    await open("pdf", { document: taped });
    expect(brushes()).toEqual(["tape", "pen"]);
    const tape = dialog().querySelector<HTMLElement>('[role="switch"]')!;
    await act(async () => tape.click());
    expect(calls.onWithoutTapeChange).toHaveBeenCalledExactlyOnceWith(true);
    await open("pdf", { document: taped, withoutTape: true });
    expect(brushes()).toEqual(["pen"]);
    expect(allInkStrokes(taped)).toHaveLength(2);
  });

  it("says why nothing came out right above the button that tries again, and lists the figures that need a look over the paper", async () => {
    await open("pdf", { error: "容量が足りません", renderState: { ...ready, problems: ["1ページの3D図: あ"] } });
    const reason = dialog().querySelector('[role="alert"]')!;
    expect(reason.textContent).toBe("容量が足りません");
    expect(reason.nextElementSibling).toBe(button("出力する"));
    await act(async () => button("出力する").click());
    expect(calls.onOutput).toHaveBeenCalledOnce();
    const figures = dialog().querySelector('[data-testid="figure-problems"]')!;
    expect(figures.textContent).toContain("1ページの3D図: あ");
    // In the pane of the paper, not over the column that holds the button.
    expect(figures.parentElement!.parentElement).toBe(dialog().querySelector("[data-paper]")!.parentElement!.parentElement);
    await open("sigma", { renderState: { ...ready, problems: ["1ページの3D図: あ"] } });
    expect(dialog().querySelector('[data-testid="figure-problems"]')).toBeNull();
  });
});
