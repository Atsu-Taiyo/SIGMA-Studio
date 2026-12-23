// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { pickShapeAtPoint } from "@/features/drawing";
import { toolTakesPress } from "./pick-shape-at-point";
import type { OverlayShape } from "./types";

const text = (id: string, x: number, w: number): OverlayShape => ({
  id, type: "text", x, y: 570.66,
  props: { w, h: 16, color: "black", size: "s", blocks: [] },
} as OverlayShape);

describe("pickShapeAtPoint", () => {
  const label = text("label", 426.23, 23.34);
  const prose = text("prose", 445.13, 76.89);
  it("selects a small formula instead of the adjacent prose's eight-pixel margin", () => {
    expect(pickShapeAtPoint([prose, label], { x: 437.9, y: 578.66 })?.id).toBe("label");
  });
  it("preserves visual stacking for actual overlap and tolerance for near misses", () => {
    expect(pickShapeAtPoint([prose, label], { x: 447, y: 578.66 })?.id).toBe("prose");
    expect(pickShapeAtPoint([label], { x: 423, y: 578.66 })?.id).toBe("label");
    expect(pickShapeAtPoint([label], { x: 400, y: 578.66 })).toBeUndefined();
  });
  it("does not promote an ineligible direct hit", () => {
    expect(pickShapeAtPoint([prose, label], { x: 437.9, y: 578.66 }, { eligible: s => s.id !== "label" })?.id).toBe("prose");
  });
});

describe("toolTakesPress", () => {
  const page = (attributes: string) => {
    document.body.innerHTML = `<main data-notebook="true"><div class="editor-canvas" ${attributes}><div class="page-canvas"></div></div></main>`;
    return document.querySelector(".page-canvas")!;
  };
  it("gives the page every press outside a note, and with the text tool of one", () => {
    expect(toolTakesPress(page(""))).toBe(false);
    expect(toolTakesPress(page('data-notebook="true" data-notebook-tool="text"'))).toBe(false);
  });
  it("keeps them for the other tools of a note, so the page marks no figure under the pointer", () => {
    for (const tool of ["pen", "eraser", "lasso", "shape"]) {
      expect(toolTakesPress(page(`data-notebook="true" data-notebook-tool="${tool}"`))).toBe(true);
    }
  });
});
