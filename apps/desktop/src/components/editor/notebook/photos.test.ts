import { describe, expect, it } from "vitest";
import type { OverlayAsset } from "@/features/document";
import { getCroppedImageLayout, strokeBounds, turnedStrokeBounds, type OverlayImageShape } from "@/features/drawing";
import { createInkLine } from "@/lib/notebook-ink";
import { figureArea } from "./figures";
import { gripsOf } from "./grips";
import { cropped, onePhoto, photoShapes, placePhotos, sheetStarts, turnedInk, uncropped, wholePicture } from "./photos";

const paper = { left: 60, top: 80, width: 666, height: 960 };
const asset = { id: "asset_a", type: "image", props: { w: 1600, h: 1200, name: "photo", isAnimated: false, mimeType: "image/jpeg", src: "data:," } } as unknown as OverlayAsset;
const photo = (over: Partial<OverlayImageShape> = {}): OverlayImageShape => ({
  id: "overlay_shape_a", type: "image", x: 100, y: 300, rotation: 0, stackLayer: "background",
  props: { assetId: "asset_a", w: 640, h: 480 }, ...over,
} as OverlayImageShape);
const overlaps = (a: { left: number; top: number; width: number; height: number }, b: typeof a) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

describe("where photos go", () => {
  it("puts one photo in the middle of what is seen, half its pixels large", () => {
    const [at] = placePhotos([{ width: 800, height: 600 }], { seen: { left: 60, top: 300, width: 666, height: 500 }, paper });
    expect(at).toMatchObject({ width: 400, height: 300 });
    expect(at.left + at.width / 2).toBeCloseTo(393, 5);
    expect(at.top + at.height / 2).toBeCloseTo(550, 5);
  });
  it("makes a large photo as wide as the paper, and keeps it on the paper", () => {
    const [at] = placePhotos([{ width: 1600, height: 1200 }], { seen: { left: 0, top: 900, width: 834, height: 600 }, paper });
    expect(at.width).toBeCloseTo(paper.width, 5);
    expect(at.height).toBeCloseTo(paper.width * 0.75, 5);
    expect(at.top + at.height).toBeLessThanOrEqual(paper.top + paper.height + 1e-9);
    expect(at.left).toBeCloseTo(paper.left, 5);
  });
  it("lays several side by side without covering each other, all on the paper", () => {
    const places = placePhotos(Array.from({ length: 5 }, (_, i) => ({ width: 1600 - i * 100, height: 1200 })), { seen: paper, paper });
    expect(places).toHaveLength(5);
    places.forEach((a, i) => places.slice(i + 1).forEach(b => expect(overlaps(a, b)).toBe(false)));
    for (const a of places) {
      expect(a.left).toBeGreaterThanOrEqual(paper.left - 1e-9);
      expect(a.left + a.width).toBeLessThanOrEqual(paper.left + paper.width + 1e-9);
    }
  });
  it("makes an image figure under the ink, with the picture once among the assets", () => {
    const { shapes, assets } = photoShapes([{ src: "data:,", width: 800, height: 600, mimeType: "image/jpeg", bytes: 3 }], [{ left: 1, top: 2, width: 400, height: 300 }]);
    expect(shapes).toEqual([expect.objectContaining({ type: "image", x: 1, y: 2, rotation: 0, stackLayer: "background",
      props: { assetId: shapes[0].type === "image" ? shapes[0].props.assetId : "", w: 400, h: 300 } })]);
    expect(Object.values(assets)).toEqual([expect.objectContaining({ type: "image", props: expect.objectContaining({ w: 800, h: 600, mimeType: "image/jpeg" }) })]);
  });
  it("counts one page for each new sheet", () => {
    // "a" had pages 0 and 1, "b" page 2; two new sheets came after "a".
    const starts = sheetStarts([{ id: "a" }, { id: "n1" }, { id: "n2" }, { id: "b" }], { count: 3, pages: new Map([["a", 0], ["b", 2]]) });
    expect(Object.fromEntries(starts)).toEqual({ a: 0, n1: 2, n2: 3, b: 4 });
  });
});

describe("a photo once it is in", () => {
  it("turns lines written on it about its middle as well", () => {
    const line = createInkLine([{ x: 200, y: 400 }, { x: 300, y: 400 }], "pen", "#000000", 2);
    const box = strokeBounds([turnedInk(line, { x: 420, y: 540 })]);
    // A line along the photo stands across it afterwards, as far from the middle as before.
    expect(box.width).toBeLessThan(box.height);
    expect(box.left + box.width / 2).toBeCloseTo(420 - (400 - 540), 0);
  });
  it("turns lines by any angle, and back", () => {
    const line = createInkLine([{ x: 200, y: 400 }, { x: 300, y: 420 }], "pen", "#000000", 2), middle = { x: 420, y: 540 };
    const there = turnedInk(line, middle, Math.PI / 5), back = turnedInk(there, middle, -Math.PI / 5);
    expect(there.x).not.toBeCloseTo(line.x, 0);
    expect([back.x, back.y, ...back.props.points.flatMap(p => [p.x, p.y])].map(v => Math.round(v * 1e6) / 1e6)).toEqual([line.x, line.y, ...line.props.points.flatMap(p => [p.x, p.y])]);
  });
  it("knows the room of lines at every angle without turning them", () => {
    const wide = createInkLine([{ x: 200, y: 400 }, { x: 300, y: 420 }, { x: 260, y: 520 }], "highlighter", "#000000", 20), thin = createInkLine([{ x: 90, y: 380, pressure: .2 }, { x: 180, y: 300, pressure: .9 }], "pen", "#000000", 6);
    const middle = { x: 210, y: 410 }, room = turnedStrokeBounds([wide, thin]);
    for (const angle of [0, .3, Math.PI / 2, 2, -1.2, Math.PI]) {
      const there = strokeBounds([wide, thin].map(line => turnedInk(line, middle, angle))), here = room(middle, angle);
      for (const side of ["left", "top", "width", "height"] as const) expect(here[side], `${side} at ${angle}`).toBeCloseTo(there[side], 6);
    }
  });
  it("crops what the frame was made, and keeps the whole picture to crop again", () => {
    const shape = photo();
    const grip = gripsOf([shape], figureArea(shape), 1, { free: true }).find(g => g.id === "nw")!;
    const change = grip.drag({ from: grip.at, to: { x: grip.at.x + 160, y: grip.at.y + 120 } });
    if (!("shapes" in change)) throw new Error("a frame");
    const cut = cropped(shape, asset, change.shapes[0]);
    expect(cut).toMatchObject({ x: 260, y: 420, props: { w: 480, h: 360 } });
    expect(cut.props.crop!.topLeft.x).toBeCloseTo(0.25, 9);
    expect(cut.props.crop!.topLeft.y).toBeCloseTo(0.25, 9);
    expect(cut.props.crop!.bottomRight).toEqual({ x: 1, y: 1 });
    // The picture stays where it was, in the same size.
    expect(wholePicture(cut, asset)).toEqual({ left: 100, top: 300, width: 640, height: 480 });
    expect(getCroppedImageLayout(cut, asset)).toMatchObject({ width: 640, height: 480 });
    expect(uncropped(cut, asset)).toEqual(shape);
  });
  it("does not crop beyond the picture", () => {
    const shape = photo();
    const frame = { ...shape, x: 50, y: 250, props: { ...shape.props, w: 900, h: 700 } };
    const cut = cropped(shape, asset, frame);
    expect(cut.props.crop).toEqual({ topLeft: { x: 0, y: 0 }, bottomRight: { x: 1, y: 1 } });
    expect(cut).toMatchObject({ x: 100, y: 300, props: { w: 640, h: 480 } });
  });
  it("crops a turned photo in its own direction, about the same place", () => {
    const shape = photo({ rotation: Math.PI / 2 });
    const grip = gripsOf([shape], figureArea(shape), 1, { free: true }).find(g => g.id === "e")!;
    const change = grip.drag({ from: grip.at, to: { x: grip.at.x - 160 * Math.cos(Math.PI / 2), y: grip.at.y - 160 } });
    if (!("shapes" in change)) throw new Error("a frame");
    const cut = cropped(shape, asset, change.shapes[0]);
    expect(cut.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(cut.props.w).toBeCloseTo(480, 6);
    expect(cut.props.crop!.bottomRight.x).toBeCloseTo(0.75, 6);
    expect(wholePicture(cut, asset).width).toBeCloseTo(640, 6);
  });
  it("is chosen as itself with the lines on it, and not with lines beside it", () => {
    const on = createInkLine([{ x: 200, y: 400 }, { x: 300, y: 420 }], "pen", "#000000", 2);
    const beside = createInkLine([{ x: 800, y: 400 }, { x: 900, y: 420 }], "pen", "#000000", 2);
    expect(onePhoto([photo()])?.id).toBe("overlay_shape_a");
    expect(onePhoto([photo(), on])?.id).toBe("overlay_shape_a");
    expect(onePhoto([photo(), beside])).toBeUndefined();
    expect(onePhoto([photo(), photo({ id: "overlay_shape_b" })])).toBeUndefined();
    expect(onePhoto([photo({ locked: true })])).toBeUndefined();
  });
});
