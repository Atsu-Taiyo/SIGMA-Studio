// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { holdPaper, releasePaper, viewAnchor } from "./paper-zoom";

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
    expect(viewAnchor(scroller)).toEqual({ clientX: 500, clientY: 350 });
    const before = at(500, 350), held = holdPaper(scroller)!;
    set(3);
    releasePaper(scroller, held);
    expect(at(500, 350).y).toBeCloseTo(before.y, 1);
    expect(at(500, 350).x).toBeCloseTo(before.x, 1);
  });

  /** 倍率を順に変えたあとの、送った量。 */
  function scrolledAfter(from: number, zooms: number[]) {
    const { scroller, set } = screen();
    scroller.scrollTop = from;
    return zooms.map((zoom) => {
      const held = holdPaper(scroller)!;
      set(zoom);
      releasePaper(scroller, held);
      return scroller.scrollTop;
    });
  }

  it("教材の始まりでは、大きくしても小さくしても、最初の行が上の端に残る", () => {
    expect(scrolledAfter(0, [1.5, 3, .75, .5, .25, 1])).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("どこにいても、倍率を変えて戻せば元の所に戻る", () => {
    for (const from of [10, 60, 200, 390, 500, 1200]) for (const zooms of [[1.5, 1], [1.1, 1.2, 1.1, 1], [3, .75, 1]]) {
      expect(scrolledAfter(from, zooms).at(-1), `${from} ${zooms}`).toBeCloseTo(from, 3);
    }
  });

  it("始まりから送るにつれて、錨は上の端から中央へ途切れずに移る", () => {
    const { scroller } = screen(), at = (top: number) => { scroller.scrollTop = top; return viewAnchor(scroller).clientY; };
    expect([0, 20, 40, 60, 240, 390, 391, 2000].map(at)).toEqual([40, 20, 0, 20, 200, 350, 350, 350]);
  });

  it("紙がまだ無いときは何もしない", () => {
    expect(holdPaper(document.createElement("div"))).toBeNull();
  });
});
