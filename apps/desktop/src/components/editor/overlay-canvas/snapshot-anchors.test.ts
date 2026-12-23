// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { measureBlockTops } from "./anchor";
import { reanchorShapesAgainstCanvas } from "./snapshot-anchors";
import type { OverlayAnchor, OverlayShape } from "./types";

const HEIGHT = 1000;
const WIDTH = 400;

function place(element: Element, top: number, height: number): void {
  element.getBoundingClientRect = () => new DOMRect(24, top, 352, height);
  element.getClientRects = () => [new DOMRect(24, top, 352, height)] as unknown as DOMRectList;
}

/** 段落 a (100) と b (150) の紙面。`save` は、図形の層が書くときの錨を返す。 */
function surface() {
  const canvas = document.createElement("div");
  canvas.innerHTML = `<p data-sigma-doc-id="a">前の段落</p><p data-sigma-doc-id="b">後の段落</p>`;
  document.body.append(canvas);
  const find = (id: string) => canvas.querySelector(`[data-sigma-doc-id="${id}"]`)!;
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, WIDTH, HEIGHT);
  place(find("a"), 100, 20);
  place(find("b"), 150, 20);
  const measured = measureBlockTops(canvas, canvas, HEIGHT, WIDTH).rects;
  const save = (base: OverlayShape[], shapes: OverlayShape[], linesAreSettled = true) => Object.fromEntries(
    reanchorShapesAgainstCanvas(shapes, canvas, HEIGHT, WIDTH, canvas, measured, undefined, { base, linesAreSettled })
      .map(({ id, anchor }) => [id, anchor]),
  );
  /** 図形を置いた後に、字体が載って a が 3 下がり、ページ割りが b を次のページへ送った。 */
  const moveLines = () => { place(find("a"), 103, 20); place(find("b"), 650, 20); };
  return { canvas, save, moveLines };
}

const on = (blockId: string, dy: number): OverlayAnchor => ({ type: "block", blockId, dx: 60, dy });
function box(id: string, y: number, anchor?: OverlayAnchor, rest: Partial<OverlayShape> = {}): OverlayShape {
  return {
    id, type: "geo", x: 84, y, ...(anchor ? { anchor } : {}),
    props: { w: 120, h: 60, geo: "rectangle", fill: "solid", color: "#111111", dash: "solid", size: "m" }, ...rest,
  } as OverlayShape;
}

beforeEach(() => {
  vi.spyOn(document, "createRange").mockImplementation(() => ({
    selectNodeContents: () => undefined, selectNode: () => undefined, setStart: () => undefined, setEnd: () => undefined,
    getClientRects: () => [], getBoundingClientRect: () => new DOMRect(), detach: () => undefined,
  }) as unknown as Range);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the anchors a save of the figure layer writes", () => {
  it("leaves the figures nobody touched as they are, also when the lines have moved since they were placed", () => {
    const { save, moveLines } = surface();
    const others = [box("on_a", 110, on("a", 10)), box("on_b", 160, on("b", 10)), box("loose", 400), box("fixed", 420, { type: "page" })];
    const base = [...others, box("dragged", 200, on("b", 50))];
    const dragged = [...others, box("dragged", 230, on("b", 50))];
    const kept = { on_a: on("a", 10), on_b: on("b", 10), loose: undefined, fixed: { type: "page" } };

    expect(save(base, dragged)).toMatchObject({ ...kept, dragged: { blockId: "b", dy: 80 } });
    expect(save(base, dragged)).toEqual({ ...kept, dragged: expect.anything() });
    moveLines();
    expect(save(base, dragged)).toEqual({ ...kept, dragged: expect.anything() });
  });

  it("connects the moved figure to where the lines are drawn now, not where they were when it was placed", () => {
    const { save, moveLines } = surface();
    moveLines();
    // 動かした図形の錨は、いったん前の計測の行から付く。
    expect(save([box("moved", 110, on("a", 10))], [box("moved", 130, on("a", 30))]).moved).toMatchObject({ blockId: "a", dy: 27 });
  });

  it("connects a new figure only once the lines are settled", () => {
    const { save } = surface();
    expect(save([], [box("new", 160)], false).new).toBeUndefined();
    expect(save([], [box("new", 160)], true).new).toMatchObject({ blockId: "b", dy: 10 });
    // 固定を外した図形も、置いた位置から繋ぐ。
    expect(save([box("freed", 160, { type: "page" })], [box("freed", 160)]).freed).toMatchObject({ blockId: "b", dy: 10 });
  });

  it("keeps a figure on the block it was pasted with, before that block is measured", () => {
    const { canvas, save } = surface();
    const pasted = document.createElement("p");
    pasted.dataset.sigmaDocId = "pasted";
    canvas.append(pasted);
    place(pasted, 300, 20);
    expect(save([], [box("figure", 310, on("pasted", 10))], false).figure).toMatchObject({ blockId: "pasted", dy: 10 });
  });

  it("still moves an untouched figure off a block that is gone", () => {
    const { save } = surface();
    const orphan = [box("orphan", 160, on("deleted", 10))];
    expect(save(orphan, orphan).orphan).toMatchObject({ blockId: "b", dy: 10 });
  });

  it("puts the members of a new group on one line, and leaves an old group whole", () => {
    const { save, moveLines } = surface();
    const group = (y: number, anchor?: OverlayAnchor) => ({ id: "group", type: "group", x: 84, y, ...(anchor ? { anchor } : {}), props: { w: 120, h: 110 } }) as OverlayShape;
    const apart = [box("one", 110, on("a", 10)), box("two", 160, on("b", 10))];
    const grouped = [group(110), ...apart.map((shape) => ({ ...shape, parentId: "group" }) as OverlayShape)];
    expect(save(apart, grouped)).toMatchObject({ group: { blockId: "a" }, one: { blockId: "a", dy: 10 }, two: { blockId: "a", dy: 60 } });

    const old = [group(110, on("a", 10)), box("one", 110, on("a", 10), { parentId: "group" }), box("two", 160, on("a", 60), { parentId: "group" })];
    moveLines();
    expect(save([...old, box("other", 300, on("b", 150))], [...old, box("other", 301, on("b", 150))]))
      .toEqual({ group: on("a", 10), one: on("a", 10), two: on("a", 60), other: expect.anything() });
  });
});
