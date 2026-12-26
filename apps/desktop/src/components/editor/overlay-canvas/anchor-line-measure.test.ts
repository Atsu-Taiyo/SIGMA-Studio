// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { measureElementLineBoxes } from "./anchor";

afterEach(() => vi.restoreAllMocks());

const rect = (top: number, height: number) => new DOMRect(10, top, 180, height);

describe("container line measurement", () => {
  for (const html of [
    "<blockquote><p>first<br>second<br>third</p></blockquote>",
    "<ol><li><p>first<br>second<br>third</p></li></ol>",
  ]) {
    it(`keeps visual lines separate inside ${html.split(">")[0].slice(1)}`, () => {
      const host = document.createElement("div");
      host.innerHTML = html;
      const glyphs = [rect(2, 16), rect(26, 16), rect(50, 16)];
      // Browser ranges over block containers include both their children's
      // bounding boxes and the glyph boxes. Over the paragraph itself, they
      // contain only inline boxes (including the taller math atom on line 2).
      const math = new DOMRect(50, 22, 25, 24);
      vi.spyOn(document, "createRange").mockImplementation(() => {
        let selected: Node;
        return {
          selectNodeContents: (node: Node) => { selected = node; },
          getClientRects: () => selected instanceof Element && selected.tagName === "P"
            ? [...glyphs, math]
            : [rect(0, 70), ...glyphs, math],
          detach: () => {},
        } as unknown as Range;
      });
      const lines = measureElementLineBoxes(host.firstElementChild!, { top: 0, left: 0 }, 1, 1);
      expect(lines.map(({ top, height }) => ({ top, height }))).toEqual([
        { top: 2, height: 16 }, { top: 22, height: 24 }, { top: 50, height: 16 },
      ]);
    });
  }

  it("does not read a floating editor control at the start of a block as a line", () => {
    const paragraph = document.createElement("p");
    paragraph.innerHTML = '<span class="ProseMirror-widget editor-control-anchor" contenteditable="false"><button>AIを停止して編集</button></span>first<br>second';
    const glyphs = [rect(20, 16), rect(44, 16)];
    vi.spyOn(document, "createRange").mockImplementation(() => {
      let skipsControl = false;
      return {
        selectNodeContents: () => {},
        setStartAfter: (node: Node) => { skipsControl = node === paragraph.firstChild; },
        getClientRects: () => skipsControl ? glyphs : [new DOMRect(400, 0, 120, 14), ...glyphs],
        detach: () => {},
      } as unknown as Range;
    });
    expect(measureElementLineBoxes(paragraph, { top: 0, left: 0 }, 1, 1).map(({ top, left }) => ({ top, left }))).toEqual([
      { top: 20, left: 10 }, { top: 44, left: 10 },
    ]);
  });
});
