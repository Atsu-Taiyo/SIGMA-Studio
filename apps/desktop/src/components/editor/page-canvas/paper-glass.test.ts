// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { glassOver, withGlass } from "./paper-glass";

const paper = '<div class="page-stack"><div class="page-canvas"></div></div>', board = '<div class="whiteboard-canvas"></div>';
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
afterEach(() => document.body.replaceChildren());

describe("the glass over the paper", () => {
  it("is found from the canvas of the paper and from a board", () => {
    document.body.innerHTML = `<div>${paper}<div class="page-glass"><div id="glass"></div></div></div>`;
    expect(glassOver(find(".page-canvas"))).toBe(find("#glass"));
    document.body.innerHTML = `<div>${board}<div class="whiteboard-glass"></div></div>`;
    expect(glassOver(find(".whiteboard-canvas"))).toBe(find(".whiteboard-glass"));
  });

  it("goes with what is scaled under it", () => {
    document.body.innerHTML = `<div>${paper}<div class="page-glass"></div></div><div>${board}<div class="whiteboard-glass"></div></div>`;
    expect(withGlass(find(".page-stack"))).toEqual([find(".page-stack"), find(".page-glass")]);
    expect(withGlass(find(".whiteboard-canvas"))).toEqual([find(".whiteboard-canvas"), find(".whiteboard-glass")]);
  });

  it("is the paper itself where there is none, as for print", () => {
    document.body.innerHTML = `<div>${paper}<div class="page-comments"></div></div>`;
    expect(glassOver(find(".page-canvas"))).toBe(find(".page-canvas"));
    expect(withGlass(find(".page-stack"))).toEqual([find(".page-stack")]);
  });
});
