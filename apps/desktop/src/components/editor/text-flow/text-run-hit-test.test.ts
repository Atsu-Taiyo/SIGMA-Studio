// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { textRunTargetAtPoint } from "./text-run-hit-test";
import type { TextRunEditorHandle } from "./text-run-span";

const asked = vi.hoisted(() => ({ x: 0, y: 0 }));
vi.mock("./pos-at-client-point", () => ({
  posAtClientPoint: (_view: unknown, x: number, y: number) => {
    Object.assign(asked, { x, y });
    return 1;
  },
}));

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

  it("2 欄の題は、どちらの欄を押しても、枠の本文ではなくその欄を指す", () => {
    const surface = document.createElement("div");
    const box = place(document.createElement("section"), [100, 100, 700, 180]);
    const part = (tag: string, edges: Edges, region?: string) => {
      const element = place(document.createElement(tag), edges);
      if (region) element.dataset[region] = "true";
      return element;
    };
    box.append(part("div", [220, 100, 700, 130], "boxTitleRegion"), part("div", [100, 100, 220, 130], "boxSubtitleRegion"), part("p", [114, 142, 686, 166]));
    surface.append(box);
    document.body.append(surface);
    const handle = { unitId: "body", editor: { view: { dom: surface } } } as unknown as TextRunEditorHandle;
    for (const [x, y] of [[300, 115], [140, 115], [140, 154]]) {
      textRunTargetAtPoint([handle], x!, y!);
      expect(asked).toEqual({ x, y });
    }
  });

  // ブラウザは、段落の丸い角の外を、段落とは数えない。そこを指すと、段組みでは何も選べない。
  it.each([1, 2])("用紙の余白の点は、段落の丸い角の内側を指す (表示倍率 %i)", (zoom) => {
    const [left, top, right, bottom] = [600, 300, 1300, 300 + 24 * zoom];
    const handle = unit("line", [left, top, right, bottom]);
    const paragraph = handle.editor.view.dom.querySelector("p")!;
    paragraph.style.borderRadius = "4px";
    Object.defineProperty(paragraph, "offsetHeight", { value: 24 });
    const radius = 4 * zoom;
    for (const x of [left - 80, left + 1, 900, right - 1, right + 80]) {
      for (const y of [top - 30, top + 1, bottom - 1, bottom + 30]) {
        textRunTargetAtPoint([handle], x, y);
        const beyondX = Math.max(left + radius - asked.x, asked.x - (right - radius), 0);
        const beyondY = Math.max(top + radius - asked.y, asked.y - (bottom - radius), 0);
        expect(Math.hypot(beyondX, beyondY), `(${x}, ${y}) → (${asked.x}, ${asked.y})`).toBeLessThan(radius);
        expect(asked.x).toBe(Math.min(Math.max(x, left + 1), right - 1));
      }
    }
  });
});
