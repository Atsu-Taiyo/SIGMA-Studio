// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { copyBlock } from "./page-block";

/** The paper as the editor builds it: a text with its blocks, and a section with columns, which lies beside the text. */
function paper() {
  const flow = document.createElement("div");
  flow.innerHTML = `<div class="tiptap ProseMirror ProseMirror-focused text-flow-editor" contenteditable="true">
    <ol id="list" style="margin-top: 30px; transform: translateY(4px)"><li><p>one <span contenteditable="false" tabindex="0">x</span></p></li></ol>
    <div id="table" contenteditable="false"></div>
  </div><section id="columns"><div class="ProseMirror text-flow-editor"><p>two</p></div></section>`;
  return (id: string) => flow.querySelector<HTMLElement>("#" + id)!;
}
const at = { x: 60, y: 90, w: 300 };

it("copies a block of the text with the text around it, on which the height of a line and the room before a list depend", () => {
  const block = paper(), picture = document.createElement("div");
  picture.append(copyBlock(block("list"), at), copyBlock(block("columns"), at));
  const list = picture.querySelector("ol")!, columns = picture.querySelector("section")!;
  expect(list.matches(".ProseMirror.text-flow-editor > ol")).toBe(true);
  expect(picture.querySelector(".text-flow-editor > ol > li > p")).not.toBeNull();
  // What lies beside the text on the paper does so in the picture, and has the texts which are in it.
  expect(columns.parentElement).toBe(picture);
  expect(columns.querySelector(".text-flow-editor > p")).not.toBeNull();
});

it("puts the block where it was measured, whatever moved it on the paper", () => {
  const list = paper()("list"), copy = copyBlock(list, at).querySelector("ol")!;
  expect({ ...["position", "left", "top", "width", "margin", "transform"].map(name => copy.style.getPropertyValue(name)) })
    .toEqual({ ...["absolute", "60px", "90px", "300px", "0px", "none"] });
  // The text around it has no box: the place counts from the page.
  expect(copy.parentElement!.style.display).toBe("contents");
  expect(list.style.marginTop).toBe("30px");
});

it("shows neither a cursor nor what is selected, and takes no writing", () => {
  const block = paper(), list = copyBlock(block("list"), at), table = copyBlock(block("table"), at);
  expect(list.matches(".ProseMirror-focused")).toBe(false);
  for (const copy of [list, table]) expect(copy.outerHTML).not.toMatch(/contenteditable="true"|tabindex|id="/);
  // A part of the editor which is not text keeps its own way to break a line.
  expect(table.querySelector("div")!.getAttribute("contenteditable")).toBe("false");
});
