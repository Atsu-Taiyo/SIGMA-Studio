// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { centerOf, holdPaper, releasePaper } from "./paper-zoom";

/** 紙を中央に寄せ、上に倍率で変わらない余白を置く、紙モードの画面と同じ並び。 */
function screen({ width = 1000, height = 700, paper = 794, long = 4000, gap = 40 } = {}) {
  let zoom = 1;
  const scroller = document.createElement("div"), page = document.createElement("div");
  page.className = "page-canvas";
  page.style.width = `${paper}px`;
  scroller.append(page);
  document.body.append(scroller);
  Object.defineProperties(scroller, { clientWidth: { value: width }, clientHeight: { value: height } });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
  page.getBoundingClientRect = () => new DOMRect(Math.max(0, (width - paper * zoom) / 2) - scroller.scrollLeft, gap - scroller.scrollTop, paper * zoom, long * zoom);
  return { scroller, set: (value: number) => { zoom = value; }, at: (x: number, y: number) => {
    const rect = page.getBoundingClientRect();
    return { x: (x - rect.left) / zoom, y: (y - rect.top) / zoom };
  } };
}

describe("紙の拡大の中心", () => {
  it.each([[300, 200], [820, 610], [500, 350]])("指の下 (%i, %i) にある紙の点が動かない", (x, y) => {
    const { scroller, set, at } = screen();
    set(1.5);
    scroller.scrollTop = 900;
    scroller.scrollLeft = 80;
    const before = at(x, y);
    const held = holdPaper(scroller, { clientX: x, clientY: y })!;
    set(2.4);
    releasePaper(scroller, held);
    releasePaper(scroller, held);
    expect(at(x, y).x).toBeCloseTo(before.x, 1);
    expect(at(x, y).y).toBeCloseTo(before.y, 1);
  });

  it("場所の指定が無ければ、見えている範囲の中央を保つ", () => {
    const { scroller, set, at } = screen();
    scroller.scrollTop = 1200;
    expect(centerOf(scroller)).toEqual({ clientX: 500, clientY: 350 });
    const before = at(500, 350), held = holdPaper(scroller)!;
    set(3);
    releasePaper(scroller, held);
    expect(at(500, 350).y).toBeCloseTo(before.y, 1);
    expect(at(500, 350).x).toBeCloseTo(before.x, 1);
  });

  it("紙がまだ無いときは何もしない", () => {
    expect(holdPaper(document.createElement("div"))).toBeNull();
  });
});
