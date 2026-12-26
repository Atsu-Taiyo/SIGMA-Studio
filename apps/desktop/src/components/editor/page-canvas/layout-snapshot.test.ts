// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { MeasuredBlock } from "../overlay-canvas/anchor";
import { createPageArrangement } from "@/features/rendering/core";
import { publishLayoutSnapshot, readContinuations, readDrawnBands, readFragmentClientRect, shownBlockRects, shownClientRects, type FragmentGeometrySnapshot } from "./layout-snapshot";
import { visibleBlockClientRect } from "./visible-block-rect";

afterEach(() => document.body.replaceChildren());

describe("published fragment geometry", () => {
  it("uses the same source and continuation rectangles at zoom, including nested hit targets", () => {
    const canvas = document.createElement("div");
    canvas.className = "page-canvas";
    canvas.innerHTML = '<div class="editor-box-fragment-viewport" data-box-source-id="body" data-box-fragment-index="1"><p>visible</p></div>';
    document.body.append(canvas);
    canvas.getBoundingClientRect = () => new DOMRect(20, 30, 599.7, 1500);
    canvas.style.setProperty("--editor-zoom", "1.5");
    Object.defineProperty(canvas, "offsetWidth", { value: 400 });
    const child = canvas.querySelector("p")!;
    child.getBoundingClientRect = () => new DOMRect(35, 290, 300, 140);
    const snapshot: FragmentGeometrySnapshot = {
      revision: 1,
      unitPieces: {},
      boxFragmentSourceLayouts: { body: { visibleHeight: 50, totalHeight: 130, origin: { x: 10, y: 20, width: 200 } } },
      boxBlockFragmentLayouts: { body: [{ blockId: "body", fragmentIndex: 1, sourceOffsetY: 50, height: 80, totalHeight: 130, x: 10, y: 200, width: 200 }] },
    };
    const unpublish = publishLayoutSnapshot(canvas, snapshot);
    expect(readFragmentClientRect(child, "body", 0)).toMatchObject({ x: 35, y: 60, width: 300, height: 75 });
    expect(readFragmentClientRect(child, "body", 1)).toMatchObject({ x: 35, y: 330, width: 300, height: 120 });
    expect(visibleBlockClientRect(child)).toMatchObject({ top: 330, bottom: 430 });
    const next = { ...snapshot, revision: 2, boxBlockFragmentLayouts: {} };
    const releaseNext = publishLayoutSnapshot(canvas, next);
    unpublish();
    expect(readFragmentClientRect(child, "body", 0)).not.toBeNull();
    expect(readFragmentClientRect(child, "body", 1)).toBeNull();
    releaseNext();
    expect(readFragmentClientRect(child, "body", 0)).toBeNull();
  });

  it("reads a point hidden in the source from the band that displays it", () => {
    const canvas = document.createElement("div");
    canvas.className = "page-canvas";
    canvas.innerHTML = '<div data-box-fragment-source-id="body"><p>line</p></div><p class="plain">plain</p>';
    document.body.append(canvas);
    canvas.style.setProperty("--editor-zoom", "1.5");
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 600, 1500);
    canvas.querySelector<HTMLElement>("div")!.getBoundingClientRect = () => new DOMRect(0, 30, 300, 270);
    const line = canvas.querySelector<HTMLElement>("p")!;
    const release = publishLayoutSnapshot(canvas, {
      revision: 1,
      unitPieces: {},
      boxFragmentSourceLayouts: { body: { visibleHeight: 50, totalHeight: 180, origin: { x: 0, y: 20, width: 200 } } },
      boxBlockFragmentLayouts: { body: [
        { blockId: "body", fragmentIndex: 1, sourceOffsetY: 50, height: 80, totalHeight: 180, x: 300, y: 200, width: 200 },
        { blockId: "body", fragmentIndex: 2, sourceOffsetY: 130, height: 50, totalHeight: 180, x: 0, y: 400, width: 200 },
      ] },
    });
    const at = (top: number, height: number) => {
      line.getBoundingClientRect = () => new DOMRect(15, 30 + top * 1.5, 150, height * 1.5);
      return shownClientRects(line).map(({ x, y, height: shown }) => ({ x, y: y / 1.5, height: shown / 1.5 }));
    };
    expect(at(20, 20)).toEqual([{ x: 15, y: 40, height: 20 }]);
    // The second band is in the next column, so the line moves sideways too.
    expect(at(60, 20)).toEqual([{ x: 15 + 300 * 1.5, y: 210, height: 20 }]);
    // A mark that crosses the cut is one rectangle per band; a glyph overhang is not a band.
    expect(at(40, 110)).toEqual([
      { x: 15, y: 60, height: 10 },
      { x: 15 + 300 * 1.5, y: 200, height: 80 },
      { x: 15, y: 400, height: 20 },
    ]);
    expect(at(128, 22)).toEqual([{ x: 15, y: 400, height: 20 }]);
    const plain = canvas.querySelector<HTMLElement>(".plain")!;
    plain.getBoundingClientRect = () => new DOMRect(0, 900, 10, 10);
    expect(shownClientRects(plain)).toMatchObject([{ top: 900 }]);
    release();
  });

  it("tells where text is drawn which is only measured: split, moved to the next page, or in its place", () => {
    const canvas = document.createElement("div"), at = (y: number) => ({ x: 10, y, width: 200, height: 20 });
    const release = publishLayoutSnapshot(canvas, {
      revision: 1,
      unitPieces: {},
      boxFragmentSourceLayouts: { split: { visibleHeight: 50, totalHeight: 130, origin: { x: 10, y: 20, width: 200 } } },
      boxBlockFragmentLayouts: { split: [{ blockId: "split", fragmentIndex: 1, sourceOffsetY: 50, height: 80, totalHeight: 130, x: 10, y: 200, width: 200 }] },
      nodeDisplacements: { split: { dx: 0, dy: 0 }, moved: { dx: 0, dy: 110 } },
    });
    expect(readDrawnBands(canvas, "split", at(20))).toMatchObject([
      { x: 10, y: 20, width: 200, height: 50, sourceOffsetY: 0 },
      { x: 10, y: 200, width: 200, height: 80, sourceOffsetY: 50 },
    ]);
    expect(readContinuations(canvas, "split")).toMatchObject([{ y: 200, sourceOffsetY: 50 }]);
    expect(readDrawnBands(canvas, "moved", at(90))).toEqual([{ ...at(200), sourceOffsetY: 0 }]);
    expect(readDrawnBands(canvas, "still", at(300))).toEqual([{ ...at(300), sourceOffsetY: 0 }]);
    expect(readContinuations(canvas, "still")).toEqual([]);
    release();
    expect(readContinuations(canvas, "split")).toEqual([]);
  });

  it("places the measured lines of a split block in the bands that display them", () => {
    const layouts = {
      boxFragmentSourceLayouts: { box: { visibleHeight: 50, totalHeight: 100, origin: { x: 10, y: 20, width: 200 } } },
      boxBlockFragmentLayouts: { box: [{ blockId: "box", fragmentIndex: 1, sourceOffsetY: 50, height: 50, totalHeight: 100, x: 310, y: 5, width: 200 }] },
    };
    const line = (index: number, top: number) => ({ index, top, left: 20, width: 80, height: 20 });
    const blocks = new Map<string, MeasuredBlock>([
      ["box", { id: "box", top: 20, left: 10, width: 200, height: 100 }],
      ["inner", { id: "inner", containerId: "box", top: 50, left: 20, width: 180, height: 60, lines: [line(0, 50), line(1, 80)] }],
      ["after", { id: "after", top: 1100, left: 10, width: 200, height: 20, lines: [line(0, 1100)] }],
    ]);
    const shown = shownBlockRects(blocks, layouts, null);
    expect(shown.get("box")!.lines).toMatchObject([{ left: 10, top: 20, height: 50 }, { left: 310, top: 5, height: 50 }]);
    expect(shown.get("inner")!.lines).toEqual([
      { index: 0, left: 20, top: 50, width: 80, height: 20 },
      { index: 1, left: 320, top: 15, width: 80, height: 20 },
    ]);
    expect(shown.get("after")).toBe(blocks.get("after"));
    const spread = createPageArrangement({ mode: "spread", pageWidth: 600, pageHeight: 1000, pageGap: 20 });
    expect(shownBlockRects(blocks, layouts, spread).get("after")).toMatchObject({ left: 630, top: 80, lines: [{ left: 640, top: 80 }] });
  });
});
