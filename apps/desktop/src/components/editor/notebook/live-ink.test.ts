// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { inkCorner } from "@/features/rendering/adapters/react";
import { createInkLine } from "@/lib/notebook-ink";
import { LiveInk } from "./live-ink";

// The finished stroke is drawn from such a corner as well (`ink-parity.test.tsx`), so that nothing moves when the pencil is lifted.
it("draws the stroke under the pencil in the coordinates of the page, from a corner close to it", () => {
  const canvas = document.createElement("div"), live = new LiveInk(canvas);
  for (const at of [{ x: 80, y: 90 }, { x: 431.5, y: 2075.25 }]) {
    const stroke = createInkLine([at, { x: at.x + 30, y: at.y + 12 }], "pen", "#1e263b", 4), { x, y } = inkCorner(stroke);
    live.show(stroke);
    const svg = canvas.querySelector<SVGSVGElement>(".notebook-live")!;
    expect([svg.style.left, svg.style.top, svg.getAttribute("viewBox")]).toEqual([`${x}px`, `${y}px`, `${x} ${y} 1 1`]);
    expect([Math.abs(stroke.x - x) < 20, Math.abs(stroke.y - y) < 20]).toEqual([true, true]);
  }
  expect(canvas.querySelectorAll("svg")).toHaveLength(1);
});
