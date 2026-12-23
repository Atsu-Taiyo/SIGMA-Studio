// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { textRunTargetAtPoint } from "./text-run-hit-test";
import type { TextRunEditorHandle } from "./text-run-span";

vi.mock("./pos-at-client-point", () => ({ posAtClientPoint: () => 1 }));

type Edges = [left: number, top: number, right: number, bottom: number];

function place<T extends HTMLElement>(element: T, [left, top, right, bottom]: Edges): T {
  element.getBoundingClientRect = () => new DOMRect(left, top, right - left, bottom - top);
  return element;
}

/** 段落 1 つの編集面。`area` があれば、問題の領域 (枠の余白を含む矩形) の中に置く。 */
function unit(unitId: string, line: Edges, area?: Edges): TextRunEditorHandle {
  const surface = document.createElement("div");
  surface.append(place(document.createElement("p"), line));
  if (area) {
    const section = place(document.createElement("section"), area);
    section.dataset.problemArea = unitId;
    section.append(surface);
    document.body.append(section);
  } else {
    document.body.append(surface);
  }
  return { unitId, editor: { view: { dom: surface } } } as unknown as TextRunEditorHandle;
}

afterEach(() => document.body.replaceChildren());

describe("textRunTargetAtPoint", () => {
  // 導入文は用紙の幅いっぱい、問題文は枠の余白のぶん内側にある。
  const framedProblem = () => [
    unit("lead", [600, 300, 1300, 320], [600, 300, 1300, 324]),
    unit("prompt", [640, 350, 1260, 370], [600, 330, 1300, 390]),
    unit("after", [600, 400, 1300, 420]),
  ];

  it.each([
    ["枠の右の余白", 1290, 360, "prompt"],
    ["枠の左の余白", 610, 360, "prompt"],
    ["枠の上の余白 (導入文のほうが近い高さ)", 900, 332, "prompt"],
    ["枠の下の余白 (次の段落のほうが近い高さ)", 900, 388, "prompt"],
    ["枠の右下の角", 1298, 388, "prompt"],
    ["用紙の右の余白", 1400, 360, "prompt"],
    ["用紙の左の余白", 500, 360, "prompt"],
    ["枠と次の段落の間", 900, 398, "after"],
    ["枠の外の段落の上", 1290, 310, "lead"],
    ["用紙の右の余白、枠の外の段落の高さ", 1400, 310, "lead"],
  ])("%sの点は、同じ高さか一番近い行になる", (_, x, y, expected) => {
    expect(textRunTargetAtPoint(framedProblem(), x, y)?.unitId).toBe(expected);
  });
});
