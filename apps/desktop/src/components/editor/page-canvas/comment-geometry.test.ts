// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { blockElementFinder, commentMarkRects, findBlockElement, measureElementTopInCanvas } from "./comment-geometry";

function place(element: Element, top: number, height: number): void {
  element.getBoundingClientRect = () => new DOMRect(0, top, 400, height);
  element.getClientRects = () => [new DOMRect(0, top, 400, height)] as unknown as DOMRectList;
}

/** display: none で畳んだ要素 (と、その中の要素): 外接矩形は 0、描画矩形は 1 つも無い。 */
function fold(element: Element): void {
  element.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  element.getClientRects = () => [] as unknown as DOMRectList;
}

function surface() {
  const canvas = document.createElement("div");
  canvas.innerHTML = `
    <div class="ProseMirror">
      <p data-sigma-doc-id="a">前の段落</p>
      <p data-sigma-doc-id="x">畳む段落<span class="comment-mark" data-comment-thread-id="t1">注</span></p>
      <div data-flow-extension-node-id="card">カード</div>
      <p data-sigma-doc-id="b">後の段落</p>
    </div>`;
  document.body.append(canvas);
  const find = (selector: string) => canvas.querySelector<HTMLElement>(selector)!;
  place(canvas, 40, 1000);
  place(find(".ProseMirror"), 40, 1000);
  place(find('[data-sigma-doc-id="a"]'), 140, 20);
  place(find('[data-sigma-doc-id="x"]'), 160, 20);
  place(find(".comment-mark"), 160, 20);
  place(find('[data-flow-extension-node-id="card"]'), 180, 60);
  place(find('[data-sigma-doc-id="b"]'), 240, 20);
  return { canvas, find };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("commentMarkRects", () => {
  it("collects the marks of all comments in one walk through the page, copies left out", () => {
    const canvas = document.createElement("div");
    canvas.innerHTML = `
      <p><span data-comment-thread-id="t1" data-comment-thread-ids="t1">一</span><span data-comment-thread-id="t2" data-comment-thread-ids="t1 t2">二</span></p>
      <button data-comment-thread-id="t3"></button>
      <div class="page-box-fragment-layer"><span data-comment-thread-id="t1" data-comment-thread-ids="t1">一</span></div>`;
    canvas.querySelectorAll("[data-comment-thread-id]").forEach((mark, index) => place(mark, 100 * (index + 1), 20));
    const walk = vi.spyOn(canvas, "querySelectorAll");

    const tops = [...commentMarkRects(canvas)].map(([threadId, rects]) => [threadId, rects.map((rect) => rect.top)]);

    expect(tops).toEqual([["t1", [100, 200]], ["t2", [200]], ["t3", [300]]]);
    // コメントが増えても、本文を辿るのは1回。スクロールの間は毎フレーム測る。
    expect(walk).toHaveBeenCalledTimes(1);
  });
});

describe("measureElementTopInCanvas", () => {
  it("measures a drawn element from the canvas top (unzoomed)", () => {
    const { canvas, find } = surface();
    expect(measureElementTopInCanvas(canvas, find('[data-sigma-doc-id="x"]'), 200)).toBe(60);
  });

  it("places what sits in a folded block where the block was: at the next drawn element, not at the top of page 1", () => {
    // 「適用後だけ」で畳んだ段落 x とその中のコメント。0 の矩形を読むと 1 ページ目の先頭へ飛ぶ。
    const { canvas, find } = surface();
    fold(find('[data-sigma-doc-id="x"]'));
    fold(find(".comment-mark"));
    place(find('[data-flow-extension-node-id="card"]'), 160, 60);
    place(find('[data-sigma-doc-id="b"]'), 220, 20);

    expect(measureElementTopInCanvas(canvas, find('[data-sigma-doc-id="x"]'), 100)).toBe(120);
    expect(measureElementTopInCanvas(canvas, find(".comment-mark"), 100)).toBe(120);
  });

  it("falls back to the bottom of the drawn element before a folded block at the end", () => {
    const { canvas, find } = surface();
    find('[data-flow-extension-node-id="card"]').remove();
    find('[data-sigma-doc-id="b"]').remove();
    fold(find('[data-sigma-doc-id="x"]'));

    expect(measureElementTopInCanvas(canvas, find('[data-sigma-doc-id="x"]'), 100)).toBe(120);
  });
});

describe("blockElementFinder", () => {
  it("finds what findBlockElement finds, walking the flow once", () => {
    const flow = document.createElement("div");
    // A split paragraph's continuation shares its id and comes later; an element may carry the id as `id` instead.
    flow.innerHTML = `
      <p data-sigma-doc-id="a">前半</p>
      <div id="card"><p data-sigma-doc-id="b">中</p></div>
      <p data-sigma-doc-id="a">後半</p>
      <p id="c" data-sigma-doc-id="d">両方</p>
      <p id="b">後の id</p>`;
    let walks = 0;
    const querySelectorAll = flow.querySelectorAll.bind(flow);
    flow.querySelectorAll = ((selectors: string) => { walks += 1; return querySelectorAll(selectors); }) as typeof flow.querySelectorAll;
    const find = blockElementFinder(flow);
    for (const id of ["a", "b", "card", "c", "d", "missing", "a"]) expect(find(id), id).toBe(findBlockElement(flow, id));
    expect(walks).toBe(1);
  });
});
