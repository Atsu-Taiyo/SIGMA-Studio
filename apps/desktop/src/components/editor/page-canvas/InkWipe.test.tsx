// @vitest-environment happy-dom
import type { OverlayShape } from "@/features/document";
import { createPageArrangement } from "@/features/rendering/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { InkWipe } from "./InkWipe";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const stroke = (id: string, x: number, y: number) => ({
  id, type: "line", x, y, props: { kind: "freehand", closed: false, size: "m", points: [{ x: 0, y: 0 }, { x: 40, y: 20 }], ink: { brush: "pen", width: 2 } },
}) as unknown as OverlayShape;
const ONE = createPageArrangement({ mode: "single", pageWidth: 794, pageHeight: 1123, pageGap: 36 });
let root: Root, host: HTMLElement;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const show = (shapes: OverlayShape[]) => act(async () => root.render(<InkWipe shapes={shapes} arrangement={ONE} />));
const boxes = () => [...host.querySelectorAll<HTMLElement>(".ink-wipe > div")];

it("puts nothing on the paper while strokes are only added", async () => {
  const a = stroke("a", 100, 100);
  await show([a]); await show([a, stroke("b", 300, 100)]);
  expect(boxes()).toEqual([]);
});

it("covers the whole of a stroke which went or moved, with room round it, each time anew", async () => {
  const a = stroke("a", 100, 100), b = stroke("b", 300, 100);
  await show([a, b]); await show([b]);
  const [first] = boxes(), px = (value: string) => parseFloat(value);
  expect(px(first.style.left)).toBeLessThan(97);
  expect(px(first.style.top)).toBeLessThan(97);
  expect(px(first.style.left) + px(first.style.width)).toBeGreaterThan(143);
  expect(px(first.style.top) + px(first.style.height)).toBeGreaterThan(123);
  expect(px(first.style.left) + px(first.style.width)).toBeLessThan(300);
  await show([a, b]); await show([b]);
  expect(boxes()).toHaveLength(1);
  expect(boxes()[0]).not.toBe(first);
  await show([{ ...b, x: 500 }]);
  expect(px(boxes()[0].style.left)).toBeLessThan(297);
});
