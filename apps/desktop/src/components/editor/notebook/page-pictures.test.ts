// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine } from "@/lib/notebook-ink";
import { publishLayoutSnapshot } from "../page-canvas/layout-snapshot";
import { keepLook, PagePictures, type PageLook, type PageMark } from "./page-pictures";

const stroke = (x: number): PageMark => ({ shape: createInkLine([{ x, y: 10 }, { x: x + 20, y: 12 }], "pen", "#111111", 2), table: null });
const block = { source: {} as HTMLElement, version: "0", x: 10, y: 20, w: 300 };
const look = (more: Partial<PageLook> = {}): PageLook => ({ page: 2, text: [block], under: [], over: [], assets: {}, ...more });

describe("the small picture of a page", () => {
  it("stays the same one while nothing on the page changes: it is not drawn again after a stroke on another page", () => {
    const written = stroke(0), before = look({ over: [written] });
    expect(keepLook(undefined, before)).toBe(before);
    // Everything is measured anew then, and comes out a hair beside where it was.
    expect(keepLook(before, look({ text: [{ ...block, x: 10.2 }], over: [{ ...written }] }))).toBe(before);
  });

  it("keeps what did not change on a page which did", () => {
    const written = stroke(0), before = look({ over: [written] });
    const after = keepLook(before, look({ text: [{ ...block }], over: [{ ...written }, stroke(40)] }));
    expect(after.over).toHaveLength(2);
    expect(after.text).toBe(before.text);
    expect(after.under).toBe(before.under);
  });

  it("is a new one when the text, its place, a picture or the number of the page changes", () => {
    const photo = { shape: { id: "photo", type: "image", props: { assetId: "a" } }, table: null } as unknown as PageMark;
    const assets = (src: string) => ({ a: { src } }) as unknown as PageLook["assets"];
    const before = look({ under: [photo], assets: assets("one") });
    expect(keepLook(before, look({ under: [photo], assets: before.assets }))).toBe(before);
    expect(keepLook(before, look({ under: [photo], assets: assets("two") })).under).not.toBe(before.under);
    expect(keepLook(before, look({ under: [photo], assets: before.assets, text: [{ ...block, version: "1" }] })).text).not.toBe(before.text);
    expect(keepLook(before, look({ under: [photo], assets: before.assets, text: [{ ...block, y: 40 }] })).text[0].y).toBe(40);
    expect(keepLook(before, look({ under: [photo], assets: before.assets, page: 3 })).page).toBe(3);
  });
});

describe("the pictures of a paper", () => {
  const STRIDE = 1100;
  let canvas: HTMLElement, pictures: PagePictures, stop: (() => void)[];
  const at = (selector: string, x: number, y: number, w: number, h: number) => { canvas.querySelector<HTMLElement>(selector)!.getBoundingClientRect = () => new DOMRect(x, y, w, h); };
  /** The paper has come to rest, and the pictures in sight are drawn. */
  const rest = async () => { for (let i = 0; i < 80; i++) await vi.advanceTimersByTimeAsync(16); return ["0", "1"].map(key => pictures.picture(key)!); };
  beforeEach(async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `<div class="page-canvas" data-page-stride="${STRIDE}" data-page-height="1060" data-page-count="2" style="width: 600px"><div class="page-flow">
      <div class="ProseMirror text-flow-editor"><p data-sigma-doc-id="a" style="position: relative; top: 0px" data-flow-dy="0">one</p><p data-sigma-doc-id="b" data-box-fragment-source-id="b" class="text-flow-box-fragment-source">two</p></div>
      <section data-problem-area="prompt" data-flow-unit-id="q:prompt"><span class="problem-number-marker">1</span><div class="ProseMirror text-flow-editor"><p data-sigma-doc-id="q" data-flow-dy="0">three</p></div></section></div></div>`;
    canvas = document.querySelector<HTMLElement>(".page-canvas")!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 600, STRIDE * 2);
    Object.defineProperty(canvas, "clientWidth", { value: 600 });
    at("[data-sigma-doc-id=a]", 60, 90, 480, 30); at("[data-sigma-doc-id=b]", 60, 130, 480, 60); at("section", 60, STRIDE + 90, 480, 40); at("[data-sigma-doc-id=q]", 60, STRIDE + 90, 480, 40);
    publishLayoutSnapshot(canvas, { revision: 1, unitPieces: {}, boxFragmentSourceLayouts: {}, boxBlockFragmentLayouts: {} });
    const doc = createBlankDocument("一覧");
    pictures = new PagePictures(canvas, { doc, paged: { ...doc, content: [] }, count: 2 });
    stop = [pictures.watch(), pictures.start()];
    pictures.want(new Set(["0", "1"]));
    await rest();
  });
  afterEach(() => { for (const end of stop) end(); vi.useRealTimers(); });

  it("only wakes the requested cells, including eviction and a jump past the cache", async () => {
    const grid = vi.fn(), first = vi.fn(), far = vi.fn();
    pictures.update({ doc: createBlankDocument(), paged: { ...createBlankDocument(), content: [] }, count: 300 }, 0);
    await rest();
    stop.push(pictures.subscribe(grid), pictures.subscribePicture("0", first), pictures.subscribePicture("299", far));
    pictures.want(new Set(["299", "missing"]));
    await rest();
    expect(pictures.picture("299")?.page).toBe(299);
    expect(far).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    pictures.want(new Set(Array.from({ length: 24 }, (_, i) => String(i + 10))));
    await rest();
    expect(first).toHaveBeenCalledTimes(1);
    expect(far).toHaveBeenCalledTimes(2);
    expect(pictures.picture("0")).toBeUndefined();
    expect(pictures.picture("299")).toBeUndefined();
    expect(grid).not.toHaveBeenCalled();
  });

  it("stay the same ones after a stroke, for which the paper writes the place of every block anew", async () => {
    const before = await rest();
    expect(before.map(({ text }) => text.length)).toEqual([2, 1]);
    for (const block of canvas.querySelectorAll<HTMLElement>("[data-sigma-doc-id]")) { block.style.top = "0px"; block.dataset.flowDy = "0"; block.setAttribute("style", block.getAttribute("style")! + " "); }
    expect((await rest()).map((look, i) => look === before[i])).toEqual([true, true]);
  });

  describe("while the paper glides, which WebKit moves on between two looks of one frame", () => {
    let scale = 1, gliding = false;
    const place = () => pictures.picture("1")!.text[0].y;
    beforeEach(() => {
      scale = 1; gliding = true;
      for (const el of [canvas, ...canvas.querySelectorAll("[data-sigma-doc-id], section")]) {
        const { x, y, width, height } = el.getBoundingClientRect();
        el.getBoundingClientRect = () => { if (gliding) scale += .002; return new DOMRect(x * scale, y * scale, width * scale, height * scale); };
      }
    });

    it("are drawn at once for a list which opens, and again once it rests", async () => {
      stop.push(pictures.start());
      await vi.advanceTimersByTimeAsync(48);
      expect(Math.abs(place() - 90)).toBeGreaterThan(1);
      gliding = false;
      await rest();
      expect(place()).toBeCloseTo(90, 1);
    });

    it("stay as they are after a change until it rests", async () => {
      const before = await rest(), looked = vi.fn();
      stop.push(pictures.subscribePicture("1", looked));
      canvas.querySelector("[data-sigma-doc-id=q]")!.firstChild!.textContent = "drei";
      await rest();
      expect(looked).not.toHaveBeenCalled();
      gliding = false;
      const after = await rest();
      expect(after.map((look, i) => look === before[i])).toEqual([true, false]);
      expect(place()).toBeCloseTo(90, 1);
      // A paper which rests is looked at only once.
      const reads = vi.spyOn(canvas.querySelector("section")!, "getBoundingClientRect");
      await rest();
      expect(reads).not.toHaveBeenCalled();
    });
  });

  it.each<[string, number, () => void]>([
    ["a word", 0, () => { canvas.querySelector("[data-sigma-doc-id=a]")!.firstChild!.textContent = "uno"; }],
    ["the lines at which a block is cut", 0, () => { canvas.querySelector<HTMLElement>("[data-sigma-doc-id=b]")!.style.setProperty("--text-flow-box-fragment-visible-height", "30px"); }],
    ["a word of a problem", 1, () => { canvas.querySelector("[data-sigma-doc-id=q]")!.firstChild!.textContent = "drei"; }],
    ["the number of a problem", 1, () => { canvas.querySelector(".problem-number-marker")!.textContent = "2"; }],
    ["the frame or the typeface of a problem", 1, () => { canvas.querySelector("section")!.setAttribute("style", "--problem-font-family: Klee One"); }],
    ["the place of a line within a problem", 1, () => { canvas.querySelector<HTMLElement>("[data-sigma-doc-id=q]")!.dataset.flowDy = "24"; }],
  ])("are new ones where %s changed, and no others", async (_, page, change) => {
    const before = await rest();
    change();
    expect((await rest()).map((look, i) => look === before[i])).toEqual([page !== 0, page !== 1]);
  });
});
