import type { InkStyle } from "@/features/document";
import type { InkPoint } from "@/features/drawing";
import { inkCorner, inkMarkup } from "@/features/rendering/adapters/react";
import { exportOverlaySvg } from "@/features/rendering/adapters/svg";
import { createInkLine } from "@/lib/notebook-ink";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OverlayShapeReadOnlyView } from "./shape-renderer";

const points: InkPoint[] = Array.from({ length: 24 }, (_, i) =>
  ({ x: 80 + i * 6, y: 90 + 12 * Math.sin(i / 3), pressure: .3 + i / 60, altitude: i < 12 ? 1.2 : .45, azimuth: .8, time: i * 8 }));
const stroke = (brush: InkStyle["brush"], width = 4) => createInkLine(points, brush, "#1e263b", width);

describe("handwriting on the page, in print and in exported pictures", () => {
  it.each(["pen", "fountain", "pencil", "highlighter", "tape"] as const)("draws a %s the same everywhere", (brush) => {
    const shape = stroke(brush);
    const expected = inkMarkup(shape.props.ink, shape.props.points, { id: shape.id, color: shape.props.color, opacity: shape.props.strokeOpacity, x: shape.x, y: shape.y });
    expect(expected).toContain("<path");
    expect(renderToStaticMarkup(<OverlayShapeReadOnlyView shape={shape} assets={{}} />)).toContain(expected);
    const svg = exportOverlaySvg([shape], {}, { width: 400, height: 300 })!;
    expect(svg).toContain(expected);
    expect(svg.includes("mix-blend-mode:multiply")).toBe(brush === "highlighter");
  });
  // Each drawing is moved to whole pixels of the screen. From a corner between two of them it would jump as the pencil is lifted (`live-ink.test.ts`).
  it("draws in the coordinates of the page, from a corner whole steps away from that of the page", () => {
    const html = renderToStaticMarkup(<OverlayShapeReadOnlyView shape={stroke("pen")} assets={{}} />);
    const [box, drawing] = [/<div[^>]*style="left:([-\d.]+)px;top:([-\d.]+)px/, /<svg[^>]*left:([-\d.]+)px;top:([-\d.]+)px/].map(style => style.exec(html)!.slice(1).map(Number));
    // The box of the stroke, with its width, begins at about (70, 68).
    expect([box[0] + drawing[0], box[1] + drawing[1]]).toEqual([60, 60]);
    expect(html).toContain('viewBox="60 60 1 1"');
    expect(html).toContain('translate(80 90)');
  });
  it("has that corner close to the line, on every side of the page", () => {
    expect(inkCorner({ x: 80, y: 90 })).toEqual({ x: 80, y: 80 });
    expect(inkCorner({ x: 19.99, y: 1234.5 })).toEqual({ x: 0, y: 1220 });
    // Never the other zero, which would be written as "-0".
    expect(inkCorner({ x: -35.5, y: -3 })).toEqual({ x: -20, y: 0 });
  });
  it("keeps an arrow head somebody gave to handwriting", () => {
    const shape = stroke("fountain");
    shape.props.arrowheadEnd = "arrow";
    expect(renderToStaticMarkup(<OverlayShapeReadOnlyView shape={shape} assets={{}} />)).toContain("<marker");
    expect(exportOverlaySvg([shape], {}, { width: 400, height: 300 })).toContain("<marker");
  });
  it("lets nothing out of its attributes", () => {
    const evil = `"><script>alert(1)</script>`;
    const markup = inkMarkup({ brush: "pencil", width: 4, samples: points.flatMap(() => [.5, .4, 0, 0]) }, points, { id: evil, color: evil, x: 0, y: 0 });
    expect(markup).toContain("<pattern");
    expect(markup).not.toContain("<script");
    expect(markup).not.toMatch(/="[^"]*"[^\s/>]/);
  });
  it("lays a tape over what was written after it", () => {
    const tape = stroke("tape", 21), pen = stroke("pen");
    pen.props.color = "#ce4751";
    const svg = exportOverlaySvg([tape, pen], {}, { width: 400, height: 300 })!;
    expect(svg.indexOf('stroke-width="21"')).toBeGreaterThan(svg.indexOf("#ce4751"));
  });
  it("frames the broad side of a pencil", async () => {
    const { getShapeVisualBounds } = await import("@/features/drawing");
    const lying = points.map(p => ({ ...p, altitude: .4, azimuth: Math.PI / 2 }));
    const [thin, broad] = [points.map(p => ({ ...p, altitude: 1.3 })), lying].map(p => getShapeVisualBounds(createInkLine(p, "pencil", "#1e263b", 4)).h);
    expect(broad - thin).toBeGreaterThan(12);
  });
});
