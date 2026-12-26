// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { publishLayoutSnapshot, type FragmentGeometrySnapshot } from "../page-canvas/layout-snapshot";
import { measuredText, shellText } from "../page-canvas/measured-text";
import { PageText, partsOnPages } from "./page-parts";

const STRIDE = 1100;
let room: HTMLElement, root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div class="page-canvas" style="width: 600px"></div><div id="room"></div>';
  room = document.querySelector("#room")!;
  root = createRoot(room);
});
afterEach(() => act(() => root.unmount()));

/** The pictures of a paper whose elements lie where `data-at` says: from the left, from the top of the first page, how wide and how high. */
function pictures(html: string, count: number, layout: Partial<FragmentGeometrySnapshot> = {}, prepare?: (canvas: HTMLElement) => void) {
  const canvas = document.querySelector<HTMLElement>(".page-canvas")!;
  canvas.dataset.pageStride = String(STRIDE);
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 600, STRIDE * count);
  canvas.innerHTML = `<div class="page-flow">${html}</div>`;
  for (const el of canvas.querySelectorAll<HTMLElement>("[data-at]")) {
    const [x, y, w, h] = el.dataset.at!.split(" ").map(Number);
    el.getBoundingClientRect = () => new DOMRect(x, y, w, h);
  }
  publishLayoutSnapshot(canvas, { revision: 1, unitPieces: {}, boxFragmentSourceLayouts: {}, boxBlockFragmentLayouts: {}, ...layout });
  prepare?.(canvas);
  act(() => root.render(partsOnPages(canvas, count).map((parts, i) => <div key={i}><PageText parts={parts}/></div>)));
  return [...room.children] as HTMLElement[];
}
const area = (id: string, at: string, more = "") => `<section class="problem-area-flow-unit with-frame" id="q" data-problem-area="lead" data-problem-id="q" data-flow-unit-id="${id}"
  style="--problem-font-family: Klee One; left: 5px" data-at="${at}">${more}<div class="problem-area-paper-content with-number"><span class="problem-number-marker">1</span>
  <div class="ProseMirror ProseMirror-focused text-flow-editor" contenteditable="true"><p data-sigma-doc-id="q_l" data-at="${at}">次の問いに答えよ。</p></div></div></section>`;
const text = (blocks: string) => `<div class="ProseMirror text-flow-editor" contenteditable="true">${blocks}</div>`;
/** Where the box around a copy is. */
const place = (copy: Element) => { const { left, top } = copy.closest<HTMLElement>("[style*='position: absolute']")!.style; return [left, top]; };

it("shows a problem with its number, its frame and its typeface, once", () => {
  const [page] = pictures(area("lead", "60 90 480 40"), 1), copy = page.querySelector<HTMLElement>("section")!;
  expect(page.querySelectorAll("section, .problem-number-marker, p")).toHaveLength(3);
  expect(copy.matches(".problem-area-flow-unit.with-frame")).toBe(true);
  expect(copy.style.getPropertyValue("--problem-font-family")).toBe("Klee One");
  expect(copy.querySelector(".problem-number-marker")!.textContent).toBe("1");
  expect(place(copy)).toEqual(["60px", "90px"]);
  expect([copy.style.width, copy.style.left]).toEqual(["480px", "auto"]);
});

it("shows what lies on two pages on both, with the pieces of its frame", () => {
  const pages = pictures(area("lead", "60 1000 480 300", '<div aria-hidden="true" class="first-frame-area"></div><div aria-hidden="true" class="last-frame-area"></div>'), 3,
    { unitPieces: { lead: [{ region: 0, x: 60, y: 1000, width: 480, height: 50 }, { region: 1, x: 60, y: 1190, width: 480, height: 110 }] } as never });
  expect(pages.map(page => page.querySelectorAll("section").length)).toEqual([1, 1, 0]);
  expect(pages.slice(0, 2).map(page => place(page.querySelector("section")!)[1])).toEqual(["1000px", "-100px"]);
  expect(pages[1].querySelectorAll("section > [aria-hidden]")).toHaveLength(2);
});

it("keeps a block in the text around it, on which the height of a line and the room before a list depend", () => {
  const [page] = pictures(`${text('<ol data-sigma-doc-id="l" data-at="60 90 480 60" style="margin-top: 30px; transform: translateY(4px)"><li><p>one</p></li></ol>')}
    <section data-sigma-doc-id="s" data-flow-unit-id="s" data-at="60 200 480 60">${text('<p data-sigma-doc-id="p">two</p>')}</section>`, 1);
  expect(page.querySelectorAll(".text-flow-editor > ol > li > p")).toHaveLength(1);
  expect(page.querySelector("section")!.closest(".text-flow-editor")).toBeNull();
  expect(page.querySelectorAll("section > .text-flow-editor > p")).toHaveLength(1);
  const list = page.querySelector("ol")!;
  // The text around it has no box: the place counts from the page.
  expect(list.parentElement!.style.display).toBe("contents");
  expect(place(list)).toEqual(["60px", "90px"]);
  // The margins around the copy cancel each other, whatever lies between them.
  expect(parseFloat(list.style.marginTop) + parseFloat(list.parentElement!.parentElement!.style.marginTop)).toBe(0);
  expect(list.style.transform).toBe("none");
});

it("shows the lines which go on from another page, and no line twice", () => {
  const split = { boxFragmentSourceLayouts: { p: { visibleHeight: 40, totalHeight: 100, origin: { x: 60, y: 1000, width: 480 } } },
    boxBlockFragmentLayouts: { p: [{ blockId: "p", fragmentIndex: 1, sourceOffsetY: 40, height: 60, totalHeight: 100, x: 60, y: STRIDE + 90, width: 480 }] } };
  const pages = pictures(text('<p class="text-flow-box-fragment-source" data-sigma-doc-id="p" data-box-fragment-source-id="p" data-at="60 1000 480 100" style="position: relative; top: 7px">long</p>'), 2, split);
  expect(pages.map(page => page.querySelectorAll("p").length)).toEqual([1, 1]);
  // On its own page the block is cut as on the paper.
  expect(pages[0].querySelector("p")!.matches(".text-flow-box-fragment-source")).toBe(true);
  const window = pages[1].querySelector<HTMLElement>(".editor-box-fragment-viewport")!, lines = window.querySelector("p")!;
  expect(["left", "top", "width", "height"].map(name => window.style.getPropertyValue(name))).toEqual(["60px", "90px", "480px", "60px"]);
  expect(window.querySelector<HTMLElement>(".editor-box-fragment-editor")!.style.top).toBe("-40px");
  expect(lines.matches(".text-flow-fragment-content > .text-flow-editor > p")).toBe(true);
  expect(lines.matches(".text-flow-box-fragment-source")).toBe(false);
  expect(lines.style.top).toBe("");
});

it("shows text which the paper has measured and not mounted, on the page it was moved to", () => {
  const blocks = [["last", "前のページの文"], ["moved", "送られた文"]].map(([id, text]) => ({ type: "paragraph" as const, id,
    children: [{ type: "text" as const, text }, { type: "mathInline" as const, id: "m_" + id, tex: "x^2", display: "inline" as const }] }));
  const pages = pictures('<div class="text-flow-shell" data-measured-text="" data-at="48 940 504 90"></div>', 2, { nodeDisplacements: { moved: { dx: 0, dy: 190 } } }, canvas => {
    const shell = canvas.querySelector("[data-measured-text]")!;
    // The measure counts from the top of the shell.
    const entries = blocks.map(({ id }, i) => ({ block: { id, left: 60, top: 20 + i * 40, width: 480, height: 30 }, isFlowUnit: true }));
    measuredText.set(shell, { height: "90px", top: 940, nodes: [], entries });
    shellText.set(shell, { blocks, mathFractionSizing: "uniform" });
  });
  expect(pages.map(page => page.querySelector("p")!.firstChild!.textContent)).toEqual(["前のページの文", "送られた文"]);
  // The measure leaves only room for a formula. Here it is written.
  expect(pages.map(page => page.querySelector("p .math-preview")?.textContent)).toEqual(["x2", "x2"]);
  expect(pages.map(page => page.querySelector<HTMLElement>(".editor-box-fragment-viewport")!.style.top)).toEqual(["960px", "90px"]);
});

it("cannot be written in, nor be found in place of the paper", () => {
  const [page] = pictures(area("lead", "60 90 480 40") + text('<div data-sigma-doc-id="table" data-id="table" contenteditable="false" data-at="60 200 480 60"><button tabindex="0"></button><svg><marker id="arrow"></marker></svg></div>'), 1);
  // What a drawing looks up by its id stays.
  expect(page.innerHTML.replace('id="arrow"', "")).not.toMatch(/contenteditable="true"|tabindex|\sid="|data-(sigma-doc-id|id|flow-unit-id|problem-id)=/);
  // A part of the editor which is not text keeps its own way to break a line.
  expect(page.querySelector('.text-flow-editor > div[contenteditable="false"]')).not.toBeNull();
});

it("leaves out what is on the paper for its editing alone, of which a list of problems would be full", () => {
  const editing = ["problem-action-button", "sigma-doc-block-action-button", "problem-area-side-note", "layout-section-side-note", "problem-area-resize-handle", "text-flow-side-selection-gutter"];
  const more = editing.map(name => `<div class="${name}"><svg></svg></div>`).join("");
  const pages = pictures(area("lead", "60 90 480 40", more) + text(`<div data-sigma-doc-id="s" class="text-flow-box-fragment-source" data-box-fragment-source-id="s" data-at="60 1000 480 100">${more}<p>one</p></div>`), 2,
    { boxBlockFragmentLayouts: { s: [{ blockId: "s", fragmentIndex: 1, sourceOffsetY: 40, height: 60, totalHeight: 100, x: 60, y: STRIDE + 90, width: 480 }] } });
  expect(pages.map(page => page.querySelectorAll("p").length)).toEqual([2, 1]);
  expect(room.querySelectorAll(editing.map(name => "." + name).join())).toHaveLength(0);
  expect(document.querySelectorAll(".page-canvas .problem-action-button")).toHaveLength(2);
});

it("is the one place at which the paper is copied for a picture", () => {
  const files = readdirSync(__dirname).filter(name => /(?<!\.test)\.tsx?$/.test(name));
  expect(files.filter(name => readFileSync(path.join(__dirname, name), "utf8").includes("sanitizePagedClone"))).toEqual(["page-parts.tsx"]);
});
