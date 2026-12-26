import { describe, expect, it } from "vitest";
import { getSvgImageDimensions } from "./svg-image-source";
import { isValidOverlaySnapshot, normalizeOverlaySnapshot, type OverlayAsset, type OverlayShape, type OverlaySnapshot } from "@/features/document";
import { convertSvgImageToSigma, decodeSvgDataUrl, isSvgImageAsset, SvgConversionError } from "./svg-to-sigma";
import type { SvgFragmentNode } from "./svg-image-source";

function fixture(body: string, attrs = ""): OverlaySnapshot {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" ${attrs}>${body}</svg>`;
  const asset: OverlayAsset = { id: "svg_asset", type: "image", props: { w: 200, h: 120, name: "装置図", mimeType: "image/svg+xml",
    isAnimated: false, src: `data:image/svg+xml,${encodeURIComponent(svg)}`, fileSize: svg.length } };
  const shape: OverlayShape = { id: "image", type: "image", x: 30, y: 50, props: { assetId: asset.id, w: 200, h: 120 } };
  return { version: 1, shapes: [shape], assets: { [asset.id]: asset } };
}

describe("SVG to SigmaDoc shapes", () => {
  it("converts editable lines, rectangles, filled triangles and both dash styles, and survives JSON reload", () => {
    const before = fixture(`<g stroke="#123456" fill="none" stroke-width="2">
      <line x1="20" y1="20" x2="80" y2="20" stroke-dasharray="8 6"/>
      <rect x="30" y="35" width="50" height="30" fill="#abcdef" fill-opacity="0.4"/>
      <polygon points="100,30 140,70 80,70" fill="#ff0000"/>
      <line x1="20" y1="90" x2="80" y2="90" stroke-dasharray="1 6"/>
      </g>`);
    const copy = structuredClone(before);
    const result = convertSvgImageToSigma(before, "image");
    expect(before).toEqual(copy);
    expect(result).toMatchObject({ convertedCount: 4, preservedCount: 0, selectedIds: ["image"] });
    expect(result.snapshot.shapes).toMatchObject([
      { id: "image", type: "group" },
      { type: "line", x: 50, y: 70, props: { points: [{ x: 0, y: 0 }, { x: 60, y: 0 }], color: "#123456", dash: "dashed", size: "m" } },
      { type: "geo", x: 59, y: 84, props: { geo: "rectangle", w: 52, h: 32, fill: "solid", fillColor: "#abcdef", fillOpacity: 0.4 } },
      { type: "geo", props: { geo: "triangle", fill: "solid", fillColor: "#ff0000" } },
      { type: "line", props: { dash: "dotted" } },
    ]);
    expect(result.snapshot.assets).toEqual({});
    const reloaded = normalizeOverlaySnapshot(JSON.parse(JSON.stringify(result.snapshot)));
    expect(isValidOverlaySnapshot(reloaded)).toBe(true);
    expect(reloaded).toEqual(result.snapshot);
  });

  it("preserves nonzero viewBox origin, scale, inline style and nested transforms", () => {
    const before = fixture('<g transform="translate(15,10) scale(2)"><rect x="20" y="15" width="10" height="10" style="fill: #00ff00; stroke: none"/></g>');
    before.assets.svg_asset.props.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 10 100 60"><g transform="translate(15,10) scale(2)"><rect x="20" y="15" width="10" height="10" style="fill: #00ff00; stroke: none"/></g></svg>');
    const result = convertSvgImageToSigma(before, "image");
    expect(result.snapshot.shapes).toMatchObject([{ id: "image", type: "geo", x: 119, y: 109,
      props: { w: 42, h: 42, fillColor: "#00ff00", strokeOpacity: 0 } }]);
  });

  it("converts text while keeping cubic curves, unmatched markers and clipping in their original stack order", () => {
    const before = fixture(`<defs><clipPath id="clip"><rect width="100" height="100"/></clipPath>
      <marker id="arrow"><path d="M0 0 L5 3 L0 6 Z"/></marker></defs>
      <rect x="20" y="20" width="30" height="30"/>
      <g stroke="#333333"><path d="M30 50 C40 90 60 90 80 50" fill="none"/>
      <path clip-path="url(#clip)" d="M20 30 L150 30"/>
      <line x1="30" y1="50" x2="90" y2="50" marker-end="url(#arrow)"/></g>
      <circle cx="140" cy="60" r="15"/>
      <text x="80" y="100">文字 &amp; <tspan>ラベル</tspan></text>`);
    const result = convertSvgImageToSigma(before, "image");
    expect(result).toMatchObject({ convertedCount: 3, preservedCount: 1, textCount: 1, mathCount: 0 });
    expect(result.snapshot.shapes.map((shape) => shape.type)).toEqual(["group", "geo", "image", "geo", "text"]);
    const fragments = Object.values(result.snapshot.assets).map((asset) => decodeSvgDataUrl(asset.props.src));
    expect(fragments[0]).toContain('<g stroke="#333333">');
    expect(fragments[0]).toContain('clip-path="url(#clip)"');
    expect(fragments[0]).toContain('<clipPath id="clip">');
    expect(result.snapshot.shapes.at(-1)).toMatchObject({ props: { blocks: [{ children: [{ type: "text", text: "文字 & " }, { type: "text", text: "ラベル" }] }] } });
    expect(fragments.join(" ")).not.toContain('<circle cx="140"');
    expect(isValidOverlaySnapshot(result.snapshot)).toBe(true);
  });

  it("converts relative and repeated path commands and independent open subpaths", () => {
    const result = convertSvgImageToSigma(fixture('<path fill="none" stroke="black" d="M20 20h20v20l-20 0z M80 20 100 20 100 40"/>'), "image");
    expect(result.convertedCount).toBe(2);
    expect(result.snapshot.shapes[1]).toMatchObject({ type: "line", props: { closed: true,
      points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }] } });
    expect(result.snapshot.shapes[2]).toMatchObject({ type: "line", props: { closed: false,
      points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }] } });
  });

  it("resolves relative text sizes through root, groups and tspan, and persists native inline math", () => {
    const before = fixture('<g font-size="1.25em"><text x="20" y="50" font-size="150%">質量 <tspan font-style="italic">m</tspan><tspan font-size="80%"> kg</tspan></text></g>', 'font-size="12pt"');
    const result = convertSvgImageToSigma(before, "image");
    expect(result).toMatchObject({ convertedCount: 1, textCount: 1, mathCount: 1, preservedCount: 0 });
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "text", props: { fontSize: 22.5, blocks: [{ children: [
      { type: "text", text: "質量 " }, { type: "mathInline", tex: "m" }, { type: "text", text: " kg", fontSize: 18 },
    ] }] } });
    expect(normalizeOverlaySnapshot(JSON.parse(JSON.stringify(result.snapshot)))).toEqual(result.snapshot);
  });

  it("keeps group opacity compositing intact and never splits a compound fill with holes", () => {
    const result = convertSvgImageToSigma(fixture('<g opacity="0.5"><rect x="10" y="10" width="40" height="40"/><rect x="20" y="20" width="40" height="40"/></g><path d="M20 20h60v60h-60z M30 30h20v20h-20z" fill-rule="evenodd"/><circle cx="150" cy="60" r="10"/>'), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    expect(decodeSvgDataUrl(Object.values(result.snapshot.assets)[0].props.src)).toContain('opacity="0.5"');
  });

  it("keeps shared assets and extension references, and retains the original id and body anchor", () => {
    const before = fixture('<rect x="20" y="20" width="30" height="30"/><circle cx="140" cy="60" r="15"/>');
    before.shapes[0].anchor = { type: "block", blockId: "p", dx: 10, dy: 20, line: { index: 0, dy: 20 } };
    before.shapes.push({ ...before.shapes[0], id: "other", x: 300 });
    before.extensions = { "test.assets": { original: "svg_asset" } };
    const result = convertSvgImageToSigma(before, "image");
    expect(result.snapshot.shapes[1].anchor).toEqual({ type: "block", blockId: "p", dx: 29, dy: 39, line: { index: 0, dy: 39 } });
    expect(result.snapshot.assets.svg_asset).toBe(before.assets.svg_asset);
    expect(result.snapshot.extensions).toEqual(before.extensions);
    expect(result.snapshot.shapes.at(-1)?.id).toBe("other");
  });

  it("preserves image rotation, reflection and opacity", () => {
    const before = fixture('<rect x="20" y="20" width="30" height="20"/>');
    before.shapes[0] = { ...before.shapes[0], rotation: Math.PI / 2, flipX: true, opacity: 0.4 };
    const result = convertSvgImageToSigma(before, "image");
    expect(result.snapshot.shapes[0]).toMatchObject({ id: "image", type: "geo", rotation: Math.PI / 2, flipX: true, opacity: 0.4 });
  });

  it.each([
    '<script>alert(1)</script>', '<rect width="30" height="30" onclick="alert(1)"/>',
    '<use href="https://example.com/x.svg"/>', '<rect width="30" height="30" fill="url(https://example.com/x)"/>',
    '<style>rect { fill: red }</style>',
  ])("rejects active content or external references without changing the image: %s", (body) => {
    const before = fixture(body), copy = structuredClone(before);
    expect(() => convertSvgImageToSigma(before, "image")).toThrow(SvgConversionError);
    expect(before).toEqual(copy);
  });

  it("leaves unsupported, malformed or oversized images intact", () => {
    for (const before of [fixture('<text>文字だけ</text>'), fixture('<path d="M0 0Q20 20 30 0"/>')]) {
      expect(() => convertSvgImageToSigma(before, "image")).toThrow(SvgConversionError);
      expect(before.shapes[0].type).toBe("image");
    }
    expect(() => decodeSvgDataUrl('data:image/svg+xml;base64,!!!')).toThrow("source");
    expect(() => decodeSvgDataUrl('data:image/svg+xml,' + 'x'.repeat(1024 * 1024 + 1))).toThrow("source");
    expect(() => convertSvgImageToSigma(fixture('<rect'), "image")).toThrow("source");
  });

  it("converts a 500×460 SVG in a rounded 440×405 frame using the displayed cover scale", () => {
    const before = fixture('<rect x="100" y="100" width="40" height="30"/>', 'width="500" height="460"');
    before.assets.svg_asset.props = { ...before.assets.svg_asset.props, w: 500, h: 460,
      src: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 460"><rect x="100" y="100" width="40" height="30"/></svg>') };
    if (before.shapes[0].type !== "image") throw new Error("fixture");
    before.shapes[0].props = { ...before.shapes[0].props, w: 440, h: 405 };
    const result = convertSvgImageToSigma(before, "image");
    const scale = 405 / 460;
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(result.snapshot.shapes[0].x).toBeCloseTo(30 + (440 - 500 * scale) / 2 + 100 * scale - 1);
    expect(result.snapshot.shapes[0].y).toBeCloseTo(50 + 100 * scale - 1);
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "geo", props: { w: expect.closeTo(40 * scale + 2), h: expect.closeTo(30 * scale + 2) } });
  });

  it("recognizes base64 SVG with MIME parameters and preserves Unicode", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>図</text></svg>';
    const url = 'data:image/svg+xml;charset=utf-8;base64,' + btoa(Array.from(new TextEncoder().encode(svg), (n) => String.fromCharCode(n)).join(''));
    expect(decodeSvgDataUrl(url)).toBe(svg);
    const asset = fixture("").assets.svg_asset;
    expect(isSvgImageAsset({ ...asset, props: { ...asset.props, mimeType: null, src: url } })).toBe(true);
    expect(isSvgImageAsset(undefined)).toBe(false);
  });

  it("uses host-measured crops for residual SVG without covering every native part", () => {
    const before = fixture('<rect x="20" y="20" width="30" height="30"/><text x="100" y="90" stroke="red">ラベル</text>');
    const result = convertSvgImageToSigma(before, "image", undefined, (root) => {
      expect(root.tag).toBe("svg");
      expect(root.children).toEqual(expect.arrayContaining([expect.objectContaining({ tag: "text" })]));
      return { x: 90, y: 70, w: 60, h: 30 };
    });
    expect(result.snapshot.shapes[2]).toMatchObject({ type: "image", x: 120, y: 120, props: { w: 60, h: 30 } });
    expect(isValidOverlaySnapshot(result.snapshot)).toBe(true);
  });

  it("pads a subpixel residual's frame to document pixels without changing its SVG geometry", () => {
    const before = fixture('<ellipse cx="20" cy="30" rx="0.8" ry="8"/><circle cx="60" cy="30" r="5"/>');
    const image = before.shapes[0];
    if (image.type !== "image") throw new Error("fixture");
    image.props.w = 100; image.props.h = 60;
    const result = convertSvgImageToSigma(before, "image", undefined, () => ({ x: 16.2, y: 18, w: 7.6, h: 24 }));
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    expect(result.snapshot.shapes[1]).toMatchObject({ type: "image", x: 38, y: 59, props: { w: 4, h: 12 } });
    const source = decodeSvgDataUrl(Object.values(result.snapshot.assets)[0].props.src);
    expect(source).toContain('viewBox="16 18 8 24"');
    expect(source).toContain('<ellipse cx="20" cy="30" rx="0.8" ry="8"');
  });
});

const HEAD = '<defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#111111"/></marker></defs>';
/** The start half of a double-headed arrow written without `auto-start-reverse`: the head is drawn pointing back along -x. */
const START = '<marker id="start" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M10,0 L0,5 L10,10 z" fill="#111111"/></marker>';
const withStart = (defs: string, start = START) => defs.replace("</defs>", `${start}</defs>`);

describe("SVG markers become the line's own arrow heads", () => {
  it("converts a marker on a straight line, landing the head's tip where the marker's ink ends", () => {
    const result = convertSvgImageToSigma(fixture(`${HEAD}<g stroke="#111111" stroke-width="2" fill="none"><line x1="20" y1="60" x2="120" y2="60" marker-end="url(#head)"/></g>`), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(result.snapshot.assets).toEqual({});
    expect(result.snapshot.shapes).toMatchObject([{ id: "image", type: "line", x: 50, y: 110,
      props: { kind: "polyline", arrowheadEnd: "triangle", color: "#111111", closed: false, points: [{ x: 0, y: 0 }, { x: expect.closeTo(101.4, 5), y: 0 }] } }]);
    expect(result.snapshot.shapes[0]).not.toHaveProperty("props.arrowheadStart");
    expect(isValidOverlaySnapshot(result.snapshot)).toBe(true);
  });

  it("picks the small head when the marker is drawn small next to the line's width", () => {
    const small = HEAD.replace('markerWidth="7" markerHeight="7"', 'markerWidth="3" markerHeight="3"');
    const result = convertSvgImageToSigma(fixture(`${small}<line x1="20" y1="60" x2="120" y2="60" stroke="#111111" stroke-width="4" marker-end="url(#head)"/>`), "image");
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "line", props: { arrowheadEnd: "triangleSmall", size: "l" } });
  });

  it("converts a single quadratic curve with a head as a curve line, and a polyline with heads at both ends", () => {
    const curve = convertSvgImageToSigma(fixture(`${HEAD}<path d="M20 90 Q60 30 120 80" stroke="#111111" fill="none" stroke-width="2" marker-end="url(#head)"/>`), "image");
    expect(curve).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(curve.snapshot.shapes[0]).toMatchObject({ type: "line", props: { kind: "curve", arrowheadEnd: "triangle", closed: false, fill: "none" } });
    expect((curve.snapshot.shapes[0] as { props: { points: unknown[] } }).props.points).toHaveLength(3);
    const reverse = HEAD.replace('orient="auto"', 'orient="auto-start-reverse"');
    const both = convertSvgImageToSigma(fixture(`${reverse}<path d="M20 20 H100 V80" stroke="#111111" fill="none" stroke-width="2" marker-start="url(#head)" marker-end="url(#head)"/>`), "image");
    expect(both.snapshot.shapes[0]).toMatchObject({ type: "line", props: { kind: "polyline", arrowheadStart: "triangle", arrowheadEnd: "triangle",
      points: [{ x: 0, y: 0 }, { x: expect.closeTo(81.4, 5), y: 0 }, { x: expect.closeTo(81.4, 5), y: expect.closeTo(61.4, 5) }] } });
  });

  it("converts a double-headed arrow whose start marker is drawn pointing back under orient=\"auto\" (#234)", () => {
    const result = convertSvgImageToSigma(fixture(`${withStart(HEAD)}<line x1="20" y1="60" x2="120" y2="60" stroke="#111111" stroke-width="2" marker-start="url(#start)" marker-end="url(#head)"/>`), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(result.snapshot.assets).toEqual({});
    // Each tip is one marker unit (0.7 x the 2px stroke) out past its vertex, the start one to the left.
    expect(result.snapshot.shapes).toMatchObject([{ id: "image", type: "line", x: expect.closeTo(48.6, 5), y: 110,
      props: { kind: "polyline", arrowheadStart: "triangle", arrowheadEnd: "triangle", points: [{ x: 0, y: 0 }, { x: expect.closeTo(102.8, 5), y: 0 }] } }]);
    expect(isValidOverlaySnapshot(result.snapshot)).toBe(true);
  });

  const V = (id: string, orient: string, d: string, refX: number) =>
    `<marker id="${id}" viewBox="0 0 10 10" refX="${refX}" refY="5" markerWidth="8" markerHeight="8" orient="${orient}"><path d="${d}" fill="none" stroke="#111111"/></marker>`;
  it.each([
    ["one marker under auto-start-reverse", HEAD.replace('orient="auto"', 'orient="auto-start-reverse"'), "head", "triangle",
      '<line x1="20" y1="60" x2="180" y2="60"/>'],
    ["open V heads, the start one drawn pointing back", `<defs>${V("head", "auto", "M0,1 L10,5 L0,9", 10)}${V("start", "auto", "M10,1 L0,5 L10,9", 0)}</defs>`, "start", "arrow",
      '<line x1="20" y1="60" x2="180" y2="60"/>'],
    ["polygons in markers without a viewBox", '<defs><marker id="head" markerWidth="5" markerHeight="3.5" refX="5" refY="1.75" orient="auto"><polygon points="0 0, 5 1.75, 0 3.5" fill="#111111"/></marker>' +
      '<marker id="start" markerWidth="5" markerHeight="3.5" refX="0" refY="1.75" orient="auto"><polygon points="5 0, 0 1.75, 5 3.5" fill="#111111"/></marker></defs>', "start", "triangle",
      '<line x1="20" y1="60" x2="180" y2="60"/>'],
    ["numeric orients along the line", withStart(HEAD.replace('orient="auto"', 'orient="0"'), START.replace('orient="auto"', 'orient="0"')), "start", "triangle",
      '<line x1="20" y1="60" x2="180" y2="60"/>'],
    ["a quadratic curve, the start head drawn pointing back", withStart(HEAD), "start", "triangle", '<path d="M20 90 Q100 10 180 90"/>'],
    ["a polyline, the start head drawn pointing back", withStart(HEAD), "start", "triangle", '<polyline points="20,20 100,20 100,100"/>'],
  ])("converts a double-headed arrow written with %s", (_name, defs, start, head, element) => {
    const marked = element.replace("/>", ` fill="none" stroke="#111111" stroke-width="2" marker-start="url(#${start})" marker-end="url(#head)"/>`);
    const result = convertSvgImageToSigma(fixture(`${defs}${marked}`), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "line", props: { arrowheadStart: head, arrowheadEnd: head } });
  });

  it("follows a numeric orient where it lies along the line, including the default orient of 0", () => {
    const right = convertSvgImageToSigma(fixture(`${HEAD.replace(' orient="auto"', "")}<line x1="20" y1="60" x2="120" y2="60" stroke="#111111" stroke-width="2" marker-end="url(#head)"/>`), "image");
    expect(right.snapshot.shapes[0]).toMatchObject({ type: "line", props: { arrowheadEnd: "triangle", points: [{ x: 0, y: 0 }, { x: expect.closeTo(101.4, 5), y: 0 }] } });
    const down = convertSvgImageToSigma(fixture(`${HEAD.replace('orient="auto"', 'orient="90deg"')}<line x1="20" y1="20" x2="20" y2="100" stroke="#111111" stroke-width="2" marker-end="url(#head)"/>`), "image");
    expect(down.snapshot.shapes[0]).toMatchObject({ type: "line", props: { arrowheadEnd: "triangle", points: [{ x: 0, y: 0 }, { x: 0, y: expect.closeTo(81.4, 5) }] } });
  });

  it("puts a dot at a start where orient=\"auto\" draws it, which is into the line when the dot sits past refX", () => {
    const dot = '<defs><marker id="dot" viewBox="0 0 10 10" refX="3" refY="5" markerWidth="5" markerHeight="5" orient="auto"><circle cx="5" cy="5" r="4" fill="#111111"/></marker></defs>';
    const result = convertSvgImageToSigma(fixture(`${dot}<line x1="20" y1="60" x2="120" y2="60" stroke="#111111" stroke-width="2" marker-start="url(#dot)" marker-end="url(#dot)"/>`), "image");
    // One marker unit is 0.5 x the 2px stroke, so each dot's centre is 2px along the marker's +x: into the line at the start, out of it at the end.
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "line", x: expect.closeTo(52, 5),
      props: { arrowheadStart: expect.stringMatching(/^dot/), arrowheadEnd: expect.stringMatching(/^dot/), points: [{ x: 0, y: 0 }, { x: expect.closeTo(100, 5), y: 0 }] } });
  });

  it("converts curves without a head, but only a single quadratic one", () => {
    const result = convertSvgImageToSigma(fixture('<path d="M20 90 Q60 30 120 80 M20 20 q30 20 60 0" stroke="#000" fill="none"/>'), "image");
    expect(result).toMatchObject({ convertedCount: 2, preservedCount: 0 });
    expect(result.snapshot.shapes.slice(1)).toMatchObject([{ props: { kind: "curve", points: [{ x: 0, y: 60 }, { x: 40, y: 0 }, { x: 100, y: 50 }] } },
      { props: { kind: "curve", points: [{ x: 0, y: 0 }, { x: 30, y: 20 }, { x: 60, y: 0 }] } }]);
    const chained = convertSvgImageToSigma(fixture('<path d="M20 90 Q60 30 120 80 T 150 20" stroke="#000" fill="none"/><rect x="10" y="10" width="20" height="20"/>'), "image");
    expect(chained).toMatchObject({ convertedCount: 1, preservedCount: 1 });
  });

  it.each([
    ["thinArrow", '<polyline points="1,1.8 9,4 1,6.2" fill="none" stroke="#111111"/>', "0 0 11 8", 13.2, 9.6],
    ["arrow", '<polyline points="1.5,1.5 7,4 1.5,6.5" fill="none" stroke="#111111"/>', "0 0 9 8", 10.8, 9.6],
    ["openArrow", '<path d="M0.8,0.8 L7,5 L0.8,9.2" fill="none" stroke="#111111"/>', "0 0 9 10", 10.8, 12],
    ["dot", '<circle cx="5" cy="5" r="4" fill="#111111"/>', "0 0 10 10", 12, 12],
  ])("recognizes a %s marker by its outline and keeps it as the matching head", (head, drawing, viewBox, markerWidth, markerHeight) => {
    const marker = `<defs><marker id="m" viewBox="${viewBox}" refX="5" refY="5" markerWidth="${markerWidth}" markerHeight="${markerHeight}" orient="auto">${drawing}</marker></defs>`;
    const result = convertSvgImageToSigma(fixture(`${marker}<line x1="20" y1="60" x2="120" y2="60" stroke="#111111" stroke-width="2" marker-end="url(#m)"/>`), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "line", props: { arrowheadEnd: head } });
  });

  it.each([
    ["a color the head cannot take", HEAD.replace('fill="#111111"', 'fill="#ff0000"'), 'marker-end="url(#head)"'],
    ["a marker in the middle of a path", HEAD, 'marker-mid="url(#head)" marker-end="url(#head)"'],
    ["a head that points into the line at a start", HEAD, 'marker-start="url(#head)"'],
    ["a head drawn pointing back under auto-start-reverse, into the line at both ends",
      withStart(HEAD, START.replace('orient="auto"', 'orient="auto-start-reverse"')), 'marker-start="url(#start)" marker-end="url(#start)"'],
    ["a head drawn pointing back at an end", withStart(HEAD), 'marker-end="url(#start)"'],
    ["a numeric orient across the line", HEAD.replace('orient="auto"', 'orient="90"'), 'marker-end="url(#head)"'],
    ["a numeric orient that points into the line", HEAD.replace('orient="auto"', 'orient="180"'), 'marker-end="url(#head)"'],
    ["a marker that is not defined", HEAD, 'marker-end="url(#missing)"'],
  ])("keeps %s as SVG, with the marker definitions", (_name, defs, markers) => {
    const result = convertSvgImageToSigma(fixture(`${defs}<line x1="20" y1="60" x2="120" y2="60" stroke="#111111" stroke-width="2" ${markers}/><rect x="10" y="10" width="20" height="20"/>`), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    expect(decodeSvgDataUrl(Object.values(result.snapshot.assets)[0].props.src)).toContain("<marker");
  });
});

describe("a cropped image converts the part that shows", () => {
  function cropped(body: string, crop: NonNullable<Extract<OverlayShape, { type: "image" }>["props"]["crop"]>, frame: { w: number; h: number }) {
    const before = fixture(body);
    const image = before.shapes[0];
    if (image.type !== "image") throw new Error("fixture");
    image.props = { ...image.props, ...frame, crop };
    return before;
  }
  // Showing the right 80% of a 200x120 image in a 160x120 frame: the SVG is drawn 40px left of the frame.
  const window = { topLeft: { x: 0.2, y: 0 }, bottomRight: { x: 1, y: 1 } };

  it("places native shapes by what the crop shows and drops what it hides", () => {
    const before = cropped(`<rect x="100" y="20" width="40" height="40"/><rect x="10" y="20" width="20" height="20"/>`, window, { w: 160, h: 120 });
    const result = convertSvgImageToSigma(before, "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(result.snapshot.shapes).toMatchObject([{ id: "image", type: "geo", x: 89, y: 69, props: { w: 42, h: 42 } }]);
  });

  it("keeps a shape that crosses the crop edge as SVG, cropped to what shows, and removes the original image", () => {
    const before = cropped('<rect x="20" y="20" width="40" height="40"/><rect x="100" y="20" width="40" height="40"/>', window, { w: 160, h: 120 });
    const result = convertSvgImageToSigma(before, "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    const kept = result.snapshot.shapes.find((shape) => shape.type === "image");
    expect(kept).toMatchObject({ x: 30, y: 50, props: { w: 160, h: 120 } });
    expect(result.snapshot.assets).not.toHaveProperty("svg_asset");
    expect(isValidOverlaySnapshot(result.snapshot)).toBe(true);
  });

  it("clips a measured fragment to the crop and drops one that lies wholly outside it", () => {
    const body = '<defs><clipPath id="c"><rect width="200" height="120"/></clipPath></defs><rect x="100" y="20" width="40" height="40"/><path d="M30 30 L90 30" stroke="#000" clip-path="url(#c)"/><path d="M5 100 L20 100" stroke="#000" clip-path="url(#c)"/>';
    const measure = (root: SvgFragmentNode) => JSON.stringify(root).includes("M30 30") ? { x: 30, y: 20, w: 60, h: 20 } : { x: 0, y: 90, w: 30, h: 20 };
    const result = convertSvgImageToSigma(cropped(body, window, { w: 160, h: 120 }), "image", undefined, measure);
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    // Of x 30..90 only 40..90 is inside the crop, so the fragment starts at the frame's left edge.
    expect(result.snapshot.shapes.find((shape) => shape.type === "image")).toMatchObject({ x: 30, y: 70, props: { w: 50, h: 20 } });
  });

  it("converts an image whose frame has another aspect than the SVG, as the canvas shows it", () => {
    // A 100x120 frame shows the middle half of the 200x120 image.
    const before = cropped('<rect x="75" y="20" width="50" height="40"/><rect x="10" y="20" width="20" height="20"/>', { topLeft: { x: 0.25, y: 0 }, bottomRight: { x: 0.75, y: 1 } }, { w: 100, h: 120 });
    const result = convertSvgImageToSigma(before, "image");
    expect(result.snapshot.shapes).toMatchObject([{ id: "image", type: "geo", x: 54, y: 69, props: { w: 52, h: 42 } }]);
  });

  it("keeps rotation and reflection of a cropped frame", () => {
    const before = cropped('<rect x="100" y="20" width="40" height="40"/>', window, { w: 160, h: 120 });
    before.shapes[0] = { ...before.shapes[0], rotation: Math.PI / 2, flipX: true };
    expect(convertSvgImageToSigma(before, "image").snapshot.shapes[0]).toMatchObject({ id: "image", type: "geo", rotation: Math.PI / 2, flipX: true });
  });
});

describe("geo conversion follows each shape's rendered outline", () => {
  it("makes a circle's drawn centre line the SVG circle, at the same centre", () => {
    const result = convertSvgImageToSigma(fixture('<circle cx="100" cy="60" r="15" stroke="#000" fill="#fff"/><circle cx="50" cy="30" r="2.5" fill="#111"/>'), "image");
    expect(result.snapshot.shapes.slice(1)).toMatchObject([{ type: "geo", x: 115, y: 95, props: { geo: "ellipse", w: 30, h: 30 } },
      { type: "geo", x: 77.5, y: 77.5, props: { geo: "ellipse", w: 5, h: 5 } }]);
  });

  it.each([1, 0.5, 2])("keeps undersized circles and ellipses as SVG at display scale %s, in stack order and after reload", (scale) => {
    const before = fixture(`<circle cx="20" cy="20" r="${0.4 / scale}" fill="#123456"/>
      <circle cx="60" cy="20" r="${0.5 / scale}" fill="#123456"/>
      <g transform="translate(100,50) rotate(30) scale(0.5)"><ellipse rx="${4 / scale}" ry="${0.8 / scale}" fill="#abcdef"/></g>
      <ellipse cx="150" cy="70" rx="${0.5 / scale}" ry="${3 / scale}" fill="#123456"/>`);
    const image = before.shapes[0];
    if (image.type !== "image") throw new Error("fixture");
    image.props.w *= scale; image.props.h *= scale;
    const result = convertSvgImageToSigma(before, "image");
    expect(result).toMatchObject({ convertedCount: 2, preservedCount: 2 });
    expect(result.snapshot.shapes.map(shape => shape.type)).toEqual(["group", "image", "geo", "image", "geo"]);
    expect(result.snapshot.shapes[2]).toMatchObject({ x: 30 + 60 * scale - 0.5, y: 50 + 20 * scale - 0.5, props: { w: 1, h: 1 } });
    expect(result.snapshot.shapes[4]).toMatchObject({ props: { w: 1, h: 6 } });
    const fragments = Object.values(result.snapshot.assets).map(asset => decodeSvgDataUrl(asset.props.src));
    expect(fragments[0]).toContain(`r="${0.4 / scale}"`);
    expect(fragments[1]).toContain('rotate(30) scale(0.5)');
    expect(before.shapes[0].type).toBe("image");
    expect(isValidOverlaySnapshot(result.snapshot)).toBe(true);
    expect(normalizeOverlaySnapshot(JSON.parse(JSON.stringify(result.snapshot)))).toEqual(result.snapshot);
  });

  it("retains an image made entirely of undersized dots", () => {
    const before = fixture('<circle cx="20" cy="20" r="0.4"/><ellipse cx="60" cy="30" rx="0.4" ry="3"/>');
    const copy = structuredClone(before);
    expect(() => convertSvgImageToSigma(before, "image")).toThrow("unsupported");
    expect(before).toEqual(copy);
  });

  it("does not classify the minimum diameter as too small due to rotation rounding", () => {
    const result = convertSvgImageToSigma(fixture('<g transform="translate(60,50) rotate(4)"><circle r="0.5"/><circle cx="20" r="0.49999"/></g>'), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    expect(result.snapshot.shapes[1]).toMatchObject({ type: "geo", props: { w: expect.closeTo(1), h: expect.closeTo(1) } });
  });

  it("uses viewBox and nested transforms to decide the final circle size", () => {
    const before = fixture('<circle cx="60" cy="40" r="0.75"/><g transform="translate(180,80) rotate(30) scale(2)"><circle r="0.75"/></g>', 'preserveAspectRatio="none"');
    before.assets.svg_asset.props.src = before.assets.svg_asset.props.src.replace('200%20120', '400%20240');
    const result = convertSvgImageToSigma(before, "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    const circle = result.snapshot.shapes[2];
    expect(circle).toMatchObject({ type: "geo", x: 119.25, y: 89.25, props: { w: 1.5, h: 1.5 } });
    expect(circle.rotation).toBeCloseTo(Math.PI / 6);
  });

  it("insets a triangle's apex with the box", () => {
    const result = convertSvgImageToSigma(fixture('<polygon points="60,20 100,70 20,70" fill="#c00"/>'), "image");
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "geo", x: 49, y: 69, props: { geo: "triangle", w: 82, h: 52, apexX: 41 } });
  });

  it("converts lines and arrows close to the viewBox edge instead of tripping on hit-test padding", () => {
    const nearEdgeArrow = fixture(`
      <defs>
        <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" fill="#111111"/>
        </marker>
      </defs>
      <line x1="20" y1="3" x2="20" y2="117" stroke="#111111" stroke-width="1.5" marker-end="url(#arr)"/>
    `);
    const result = convertSvgImageToSigma(nearEdgeArrow, "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 0 });
    expect(result.snapshot.shapes[0]).toMatchObject({ type: "line", props: { arrowheadEnd: "triangle" } });
  });
});

describe("stroke widths are split across the editor's five line weights", () => {
  const width = (value: number, scale = 1) => {
    const before = fixture(`<line x1="20" y1="20" x2="120" y2="20" stroke="#000" stroke-width="${value}"/>`);
    const image = before.shapes[0];
    if (image.type === "image") image.props = { ...image.props, w: 200 * scale, h: 120 * scale };
    const result = convertSvgImageToSigma(before, "image");
    expect(isValidOverlaySnapshot(normalizeOverlaySnapshot(JSON.parse(JSON.stringify(result.snapshot))))).toBe(true);
    return (result.snapshot.shapes[0] as { props: { size: string } }).props.size;
  };

  it.each([[0.5, "xs"], [1, "xs"], [1.3, "s"], [1.5, "s"], [2, "m"], [3, "l"], [4.5, "xl"], [8, "xl"]])("maps a %spx stroke to %s", (value, size) => {
    expect(width(value)).toBe(size);
  });

  it("tells a hairline from a thin line after the image is scaled down", () => {
    // 1.0 and 1.1 units are hairlines and 1.4 to 1.6 are thin lines, once drawn at 540/640.
    expect([1.0, 1.1, 1.4, 1.5, 1.6].map((value) => width(value, 0.84375))).toEqual(["xs", "xs", "s", "s", "s"]);
  });
});

describe("SVG conversion uses the visible crop", () => {
  function cropped() {
    const before = fixture('<rect x="60" y="20" width="30" height="30"/><rect x="20" y="20" width="40" height="40"/><circle cx="180" cy="30" r="5"/>');
    if (before.shapes[0].type !== "image") throw new Error("fixture");
    before.shapes[0].props = { ...before.shapes[0].props, w: 100, h: 120,
      crop: { topLeft: { x: 0.25, y: 0 }, bottomRight: { x: 0.75, y: 1 } } };
    return before;
  }

  it("converts visible parts, clips crossing parts and omits hidden parts in stack order", () => {
    const before = cropped(), copy = structuredClone(before);
    const result = convertSvgImageToSigma(before, "image", undefined, (root) => {
      const rect = root.children.find((child) => typeof child !== "string" && child.tag === "rect");
      return rect ? { x: 19, y: 19, w: 42, h: 42 } : { x: 174, y: 24, w: 12, h: 12 };
    });
    expect(before).toEqual(copy);
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    expect(result.snapshot.shapes).toMatchObject([
      { id: "image", type: "group" },
      { type: "geo", x: 39, y: 69, props: { w: 32, h: 32 } },
      { type: "image", x: 30, y: 69, props: { w: 11, h: 42 } },
    ]);
    const residual = Object.values(result.snapshot.assets)[0];
    expect(residual.props).toMatchObject({ w: 11, h: 42 });
    expect(decodeSvgDataUrl(residual.props.src)).toContain('viewBox="50 19 11 42"');
    expect(normalizeOverlaySnapshot(JSON.parse(JSON.stringify(result.snapshot)))).toEqual(result.snapshot);
  });

  it("retains the visible window when host measurement is unavailable", () => {
    const result = convertSvgImageToSigma(cropped(), "image");
    expect(result).toMatchObject({ convertedCount: 1, preservedCount: 1 });
    expect(result.snapshot.shapes[2]).toMatchObject({ type: "image", x: 30, y: 50, props: { w: 100, h: 120 } });
    expect(decodeSvgDataUrl(Object.values(result.snapshot.assets)[0].props.src)).toContain('viewBox="50 0 100 120"');
  });

  it("keeps sub-minimum-width fragments cropped without revealing hidden pixels", () => {
    const result = convertSvgImageToSigma(cropped(), "image", undefined, () => ({ x: 49, y: 20, w: 2, h: 40 }));
    expect(result.snapshot.shapes[2]).toMatchObject({ type: "image", x: 30, y: 70, props: { w: 1, h: 40 } });
    expect(result.snapshot.shapes[2].props).not.toHaveProperty("crop");
    expect(decodeSvgDataUrl(Object.values(result.snapshot.assets)[0].props.src)).toContain('viewBox="50 20 1 40"');
  });

  it("preserves crop placement through rotation, reflection and body anchoring", () => {
    const before = cropped();
    before.shapes[0] = { ...before.shapes[0], rotation: Math.PI, flipX: true,
      anchor: { type: "block", blockId: "p", dx: 5, dy: 10, line: { index: 0, dy: 10 } } };
    const result = convertSvgImageToSigma(before, "image");
    const rect = result.snapshot.shapes.find((shape) => shape.type === "geo")!;
    expect(rect.x).toBeCloseTo(39);
    expect(rect.y).toBeCloseTo(119);
    expect(rect.anchor).toEqual({ type: "block", blockId: "p", dx: 14, dy: 79, line: { index: 0, dy: 79 } });
    expect(normalizeOverlaySnapshot(JSON.parse(JSON.stringify(result.snapshot)))).toEqual(result.snapshot);
  });

  it("retains viewBox and inherited styling in the cropped residual SVG", () => {
    const before = fixture("");
    before.assets.svg_asset.props.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 10 100 60" fill="blue"><g fill="red"><rect x="20" y="20" width="20" height="10"/><path d="M50 20 Q60 30 70 20"/></g></svg>');
    const result = convertSvgImageToSigma(before, "image");
    const residual = decodeSvgDataUrl(Object.values(result.snapshot.assets)[0].props.src);
    expect(residual).toContain('viewBox="10 10 100 60"');
    expect(residual).toContain('width="100" height="60" x="0" y="0"');
    expect(residual).toContain('fill="blue"');
    expect(residual).toContain('<g fill="red">');
    expect(isValidOverlaySnapshot(result.snapshot)).toBe(true);
  });

  it("preserves percentage-based residual geometry in its original nested viewport", () => {
    const before = fixture('<defs><linearGradient id="gradient" gradientUnits="userSpaceOnUse" x2="100%"><stop offset="0" stop-color="black"/><stop offset="1" stop-color="white"/></linearGradient></defs><rect x="60" y="20" width="30" height="30"/><rect x="10%" y="20" width="40%" height="40" fill="url(#gradient)"/>');
    if (before.shapes[0].type !== "image") throw new Error("fixture");
    before.shapes[0].props = { ...before.shapes[0].props, w: 100, h: 120,
      crop: { topLeft: { x: 0.25, y: 0 }, bottomRight: { x: 0.75, y: 1 } } };
    const result = convertSvgImageToSigma(before, "image", undefined, () => ({ x: 20, y: 20, w: 80, h: 40 }));
    const asset = Object.values(result.snapshot.assets)[0];
    const residual = decodeSvgDataUrl(asset.props.src);
    expect(residual).toContain('viewBox="50 20 50 40"');
    expect(residual).toContain('viewBox="0 0 200 120" width="200" height="120"');
    expect(residual).toContain('x2="100%"');
    expect(getSvgImageDimensions(asset.props.src)).toEqual({ width: 50, height: 40 });
  });

  it.each(['<script>alert(1)</script>', '<image href="https://example.com/image.png"/>'])
    ("validates nested viewport contents: %s", (body) => {
      const before = fixture(`<rect x="50" y="20" width="30" height="30"/><svg width="100" height="100">${body}</svg>`);
      expect(() => convertSvgImageToSigma(before, "image")).toThrow(SvgConversionError);
      expect(before.shapes).toHaveLength(1);
    });
});
