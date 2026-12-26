import { describe, expect, it } from "vitest";
import { inspectAiSvgDiagnostics } from "./svg-diagnostics";

const wrap = (body: string, vb = "0 0 320 220") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;

describe("inspectAiSvgDiagnostics", () => {
  it("returns no warnings for a clean textbook triangle SVG", () => {
    const clean = wrap(`
      <polygon points="40,180 280,180 40,40" fill="none" stroke="#111111" stroke-width="2"/>
      <polyline points="40,160 60,160 60,180" fill="none" stroke="#111111" stroke-width="1.25"/>
      <g font-family="serif" font-size="15" fill="#111111" text-anchor="middle">
        <text x="26" y="196">A</text>
        <text x="294" y="196">B</text>
        <text x="26" y="36">C</text>
        <text x="160" y="204">4 cm</text>
      </g>
    `);
    expect(inspectAiSvgDiagnostics(clean, { displayWidth: 320, displayHeight: 220 })).toEqual([]);
  });

  it("detects raw TeX delimiters and commands inside <text>", () => {
    const svg = wrap(`
      <text x="60" y="60" font-size="14">$mg\\sin\\theta$</text>
      <text x="60" y="100" font-size="14">\\frac{1}{2}</text>
    `);
    const codes = inspectAiSvgDiagnostics(svg).map((issue) => issue.code);
    expect(codes.filter((code) => code === "svg_raw_tex")).toHaveLength(2);
  });

  it("detects open polyline and unclosed path missing fill='none'", () => {
    const poly = wrap(`<polyline points="20,40 80,120 140,40" stroke="#111"/>`);
    expect(inspectAiSvgDiagnostics(poly).map((i) => i.code)).toContain("svg_open_path_default_fill");

    const openPath = wrap(`<path d="M20,40 L80,120 L140,40" stroke="#111"/>`);
    expect(inspectAiSvgDiagnostics(openPath).map((i) => i.code)).toContain("svg_open_path_default_fill");

    const closedPath = wrap(`<path d="M20,40 L80,120 L140,40 Z" stroke="#111"/>`);
    expect(inspectAiSvgDiagnostics(closedPath).map((i) => i.code)).not.toContain("svg_open_path_default_fill");
  });

  it("detects text and geometry overflowing viewBox", () => {
    const svg = wrap(`
      <circle cx="315" cy="100" r="20" fill="none" stroke="#111"/>
      <text x="310" y="50" font-size="15">OverflowLabel</text>
    `);
    const codes = inspectAiSvgDiagnostics(svg).map((i) => i.code);
    expect(codes).toContain("svg_geometry_outside_viewbox");
    expect(codes).toContain("svg_text_outside_viewbox");
  });

  it("detects tiny text after display scaling and text-text overlap", () => {
    const svg = wrap(`
      <text x="80" y="80" font-size="14">LabelA</text>
      <text x="82" y="81" font-size="14">LabelB</text>
    `, "0 0 640 440");
    const issues = inspectAiSvgDiagnostics(svg, { displayWidth: 320, displayHeight: 220 });
    const codes = issues.map((i) => i.code);
    // 14 * (320 / 640) = 7px < 9px
    expect(codes).toContain("svg_tiny_text");
    expect(codes).toContain("svg_text_overlap");
  });

  it("detects stroke inherited onto <text>, unsupported dominant-baseline, and full white background rect", () => {
    const svg = wrap(`
      <rect x="0" y="0" width="320" height="220" fill="#ffffff"/>
      <g stroke="#111111" stroke-width="2">
        <text x="100" y="100" font-size="14" dominant-baseline="central">A</text>
      </g>
    `);
    const codes = inspectAiSvgDiagnostics(svg).map((i) => i.code);
    expect(codes).toContain("svg_white_background_rect");
    expect(codes).toContain("svg_text_stroke_inherited");
    expect(codes).toContain("svg_text_baseline_unsupported");
  });

  it("does not report geometry overflow for elements clipped by a clip-path", () => {
    const svg = wrap(`
      <defs><clipPath id="c"><rect x="40" y="40" width="100" height="100"/></clipPath></defs>
      <g clip-path="url(#c)">
        <line x1="-20" y1="0" x2="400" y2="300" stroke="#111" stroke-width="1"/>
      </g>
    `);
    expect(inspectAiSvgDiagnostics(svg)).toEqual([]);
  });
});
