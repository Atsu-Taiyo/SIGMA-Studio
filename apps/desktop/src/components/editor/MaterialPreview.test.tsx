// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import type { MaterialContent } from "@/types/material";
import { MaterialContentPreview } from "./MaterialPreview";

const box = (id: string, x: number, y: number): OverlayShape => ({
  id, type: "geo", x, y,
  props: { geo: "rectangle", w: 40, h: 30, color: "#111111", labelColor: "#111111", fill: "none", dash: "solid", size: "m" },
});
const preview = (shapes: OverlayShape[], blocks: MaterialContent["blocks"] = []) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<MaterialContentPreview title="素材" content={{ blocks, overlaySnapshot: { version: 1, shapes, assets: {} } }}/>);
  return host.firstElementChild!;
};

// WebKit は foreignObject の中の層に viewBox のずらしも縮小も当てない。図は (0,0) から実寸で描き、縮めるのは外の CSS。
it("draws the figures from the corner of the picture, at their own size", () => {
  const near = preview([box("a", 0, 0), box("b", 60, 50)]), far = preview([box("a", 500, 900), box("b", 560, 950)]);
  const holder = far.querySelector<HTMLElement>(".material-library-preview-svg")!, svg = holder.querySelector("svg")!;
  const width = parseFloat(holder.style.getPropertyValue("--material-preview-figure-width"));
  const height = parseFloat(holder.style.getPropertyValue("--material-preview-figure-height"));
  expect(width).toBeGreaterThanOrEqual(100);
  expect(height).toBeGreaterThanOrEqual(80);
  expect(svg.getAttribute("viewBox")).toBe(`0 0 ${width} ${height}`);
  expect([svg.getAttribute("width"), svg.getAttribute("height")].map(Number)).toEqual([width, height]);
  // Where the figures lie on their page makes no difference to the picture.
  expect(holder.innerHTML).toBe(near.querySelector(".material-library-preview-svg")!.innerHTML);
});

it("shows the text of a material without figures, and says when there is nothing in it", () => {
  const text = preview([], [{ id: "p", type: "paragraph", children: [{ type: "text", text: "例題" }] }]);
  expect(text.classList.contains("text-only")).toBe(true);
  expect(text.querySelector(".material-library-preview-svg")).toBeNull();
  expect(text.textContent).toBe("例題");
  expect(preview([]).classList.contains("empty")).toBe(true);
});
