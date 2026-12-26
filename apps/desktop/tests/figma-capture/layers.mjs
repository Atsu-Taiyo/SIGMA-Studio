/**
 * Adjusts recorded screens so Figma draws them as the app does, and puts several screens on one sheet
 * (one capture ID then carries them all). Works on the JSON of Figma's serializer, not on the app.
 *
 * What Figma's importer gets wrong, and what is done here instead:
 * - KaTeX / MathLive fonts do not exist in Figma: each formula becomes one vector drawing of its glyphs.
 * - A line that mixes text with an inline box (囲み文字, a formula) is laid out again from its start:
 *   each piece is pinned to where the app drew it.
 * - Our own list markers (`@counter-style sigma-doc-*`) become bullets: the marker is written as text.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const opentype = require("opentype.js");
const FONT_DIR = path.join(path.dirname(require.resolve("katex/package.json")), "dist/fonts");

const px = (value, fallback = 0) => { const number = Number.parseFloat(value); return Number.isFinite(number) ? number : fallback; };
const isText = (node) => node.nodeType === 3;
const isElement = (node) => node.nodeType === 1;
const children = (node) => node.childNodes ?? [];
const blank = (text) => !text || /^[\s\u200b\u2060\ufeff]*$/.test(text);
const transparent = (color) => !color || /^rgba\(.*,\s*0\)$/.test(color) || color === "transparent";
const family = (element) => (element?.styles?.fontFamily ?? "").split(",")[0].replace(/["']/g, "").trim();
const isMathFont = (name) => /^KaTeX_/.test(name);

let nextId = 0;
const newId = () => `h2d-node-${900_000_000 + (nextId += 1)}`;

// ── Formulas ────────────────────────────────────────────────────────────────────────────────────

const fonts = new Map();
function mathFont(name, styles) {
  const face = name.slice("KaTeX_".length);
  const bold = px(styles.fontWeight, 400) >= 600;
  const italic = styles.fontStyle === "italic";
  const wanted = bold && italic ? "BoldItalic" : bold ? "Bold" : italic ? "Italic" : "Regular";
  const files = readdirSync(FONT_DIR).filter((file) => file.startsWith(`KaTeX_${face}-`) && file.endsWith(".ttf"));
  const file = files.find((item) => item === `KaTeX_${face}-${wanted}.ttf`) ?? files.find((item) => item.includes("Regular")) ?? files[0];
  if (!file) throw new Error(`no font file for ${name}`);
  if (!fonts.has(file)) {
    const bytes = readFileSync(path.join(FONT_DIR, file));
    fonts.set(file, opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
  }
  return fonts.get(file);
}

/** A formula's outermost SPAN: it draws with the math fonts only, and is made of SPAN and SVG alone. */
function mathRoot(element) {
  if (element.tag !== "SPAN") return false;
  let glyphs = 0;
  const only = (node, parent) => {
    if (isText(node)) {
      if (blank(node.text)) return true;
      if (!isMathFont(family(parent))) return false;
      glyphs += 1;
      return true;
    }
    if (node.tag === "SVG") return true;
    return node.tag === "SPAN" && children(node).every((child) => only(child, node));
  };
  return only(element, null) && glyphs > 0;
}

/** opentype.js's own `toPathData` writes NaN for coordinates JavaScript prints with an exponent (1e-15), and Figma then refuses the whole sheet. */
function pathData(outline) {
  const n = (value) => {
    if (!Number.isFinite(value)) throw new Error("a glyph outline has no position");
    return String(Number(value.toFixed(3)));
  };
  return outline.commands.map(({ type, x, y, x1, y1, x2, y2 }) =>
    type === "Z" ? "Z" : type === "C" ? `C${n(x1)} ${n(y1)} ${n(x2)} ${n(y2)} ${n(x)} ${n(y)}` : type === "Q" ? `Q${n(x1)} ${n(y1)} ${n(x)} ${n(y)}` : `${type}${n(x)} ${n(y)}`).join("");
}

function drawFormula(root) {
  const parts = [];
  const box = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
  const grow = (x1, y1, x2, y2) => { box.x1 = Math.min(box.x1, x1); box.y1 = Math.min(box.y1, y1); box.x2 = Math.max(box.x2, x2); box.y2 = Math.max(box.y2, y2); };
  let clips = 0;
  const visit = (node, parent, clip) => {
    if (isText(node)) {
      if (blank(node.text) || !node.rect) return;
      const { styles } = parent;
      const size = px(styles.fontSize, 16);
      const font = mathFont(family(parent), styles);
      // Chromium rounds the ascent to whole pixels and puts the text box's top that far above the baseline.
      const baseline = node.rect.y + Math.round((font.ascender / font.unitsPerEm) * size);
      const outline = font.getPath(node.text.replace(/[\u200b\u2060]/g, ""), node.rect.x, baseline, size);
      const bounds = outline.getBoundingBox();
      if (bounds.x2 <= bounds.x1) return;
      grow(bounds.x1, bounds.y1, bounds.x2, bounds.y2);
      parts.push(`<path d="${pathData(outline)}" fill="${styles.color ?? "rgb(0, 0, 0)"}"/>`);
      return;
    }
    const { rect, styles } = node;
    if (styles.visibility === "hidden" || styles.opacity === "0") return;
    if (node.tag === "SVG" && node.content && rect.width && rect.height) {
      const seen = clip ?? rect;
      const left = Math.max(rect.x, seen.x), top = Math.max(rect.y, seen.y);
      const right = Math.min(rect.x + rect.width, seen.x + seen.width), bottom = Math.min(rect.y + rect.height, seen.y + seen.height);
      if (right <= left || bottom <= top) return;
      grow(left, top, right, bottom);
      const id = `formula-clip-${(clips += 1)}`;
      const inner = node.content.replace(/^<svg([^>]*)>/, (_tag, attributes) =>
        `<svg${attributes.replace(/\s(?:x|y|width|height)="[^"]*"/g, "")} x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}">`);
      parts.push(`<clipPath id="${id}"><rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}"/></clipPath><g clip-path="url(#${id})">${inner}</g>`);
      return;
    }
    if (rect?.width > 0) {
      if (!transparent(styles.backgroundColor) && rect.height > 0) {
        grow(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
        parts.push(`<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" fill="${styles.backgroundColor}"/>`);
      }
      for (const [side, style, color] of [["borderBottomWidth", "borderBottomStyle", "borderBottomColor"], ["borderTopWidth", "borderTopStyle", "borderTopColor"]]) {
        const width = px(styles[side]);
        if (!width || (styles[style] ?? "none") === "none" || (styles[color] && transparent(styles[color]))) continue;
        const y = side === "borderTopWidth" ? rect.y : rect.y + Math.max(rect.height, width) - width;
        grow(rect.x, y, rect.x + rect.width, y + width);
        parts.push(`<rect x="${rect.x}" y="${y}" width="${rect.width}" height="${width}" fill="${styles[color] ?? styles.color ?? "rgb(0, 0, 0)"}"/>`);
      }
    }
    const inside = styles.overflow === "hidden" || styles.overflowX === "hidden" ? rect : clip;
    for (const child of children(node)) visit(child, node, inside);
  };
  visit(root, null, undefined);
  if (!parts.length) return null;
  const x = Math.floor(box.x1) - 1, y = Math.floor(box.y1) - 1;
  const width = Math.ceil(box.x2) + 1 - x, height = Math.ceil(box.y2) + 1 - y;
  return pinned({
    nodeType: 1, id: newId(), tag: "SVG", attributes: { "aria-label": "数式" }, styles: { width: `${width}px`, height: `${height}px` }, rect: { x, y, width, height },
    childNodes: [], computedStyles: { width: `${width}px`, height: `${height}px` }, variableStyles: {},
    content: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}px" height="${height}px" viewBox="${x} ${y} ${width} ${height}">${parts.join("")}</svg>`,
  });
}

// ── Lines that mix text and boxes ───────────────────────────────────────────────────────────────

/** `node` placed by its own rectangle instead of by the line it sits in. */
function pinned(node) {
  const styles = { ...node.styles, position: "absolute", margin: "0px" };
  for (const side of ["marginTop", "marginRight", "marginBottom", "marginLeft", "top", "right", "bottom", "left"]) delete styles[side];
  if (!styles.display || styles.display === "inline") styles.display = "block";
  if (styles.display.startsWith("inline-")) styles.display = styles.display.slice("inline-".length);
  return { ...node, styles };
}

const isInline = (node) => isElement(node) && (node.styles.display ?? "inline") === "inline" && !["SVG", "IMG", "CANVAS", "INPUT", "TEXTAREA", "BR"].includes(node.tag);

/** The text and boxes of a block, in order, looking through inline elements. */
function* inlineContent(block, chain = []) {
  for (const child of children(block)) {
    if (isText(child)) { if (!blank(child.text)) yield { text: child, chain: [...chain, block] }; }
    else if (isInline(child)) yield* inlineContent(child, [...chain, block]);
    else yield { box: child };
  }
}

function pinLine(block, lines) {
  if (["flex", "grid", "inline-flex", "inline-grid"].includes(block.styles?.display)) return;
  const content = [...inlineContent(block)];
  const boxes = content.filter((item) => item.box && item.box.rect?.width > 0);
  if (!content.some((item) => item.text) || !boxes.length) return;
  if (boxes.some((item) => !/^inline|^$/.test(item.box.styles.display ?? "inline") && item.box.styles.position !== "absolute")) return;
  const pieces = [];
  for (const { text, box, chain } of content) {
    if (box) { pieces.push(pinned(box)); continue; }
    const parent = chain.at(-1);
    const merged = { ...parent.styles };
    for (const element of chain.slice(1)) {
      for (const name of ["textDecorationLine", "textDecoration", "textDecorationStyle", "backgroundColor"]) if (element.styles[name] && !transparent(element.styles[name])) merged[name] = element.styles[name];
    }
    const measured = lines.get(`${text.text}@${Math.round(text.rect.x)},${Math.round(text.rect.y)}`);
    for (const line of measured ?? [{ text: text.text, rect: text.rect }]) {
      const rect = { ...line.rect };
      pieces.push(pinned({
        nodeType: 1, id: newId(), tag: "SPAN", attributes: {}, rect,
        styles: {
          boxSizing: "border-box", display: "block", whiteSpace: "pre", lineHeight: `${rect.height}px`, width: `${rect.width}px`, height: `${rect.height}px`,
          ...Object.fromEntries(["color", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "textDecorationLine", "textDecorationStyle", "textDecorationColor", "backgroundColor"].filter((name) => merged[name]).map((name) => [name, merged[name]])),
        },
        ...(parent.variableStyles ? { variableStyles: parent.variableStyles } : {}),
        childNodes: [{ nodeType: 3, id: newId(), text: line.text, rect, lineCount: 1 }],
      }));
    }
  }
  block.childNodes = pieces;
  if (!block.styles.position || block.styles.position === "static") block.styles.position = "relative";
}

// ── List markers ────────────────────────────────────────────────────────────────────────────────

const roman = (value) => [[10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]].reduce(([text, rest], [step, sign]) => [text + sign.repeat(Math.floor(rest / step)), rest % step], ["", value])[0];
const alpha = (value) => String.fromCharCode(96 + ((value - 1) % 26) + 1);
const MARKERS = {
  "sigma-doc-paren-decimal": (value) => `(${value})`, "sigma-doc-paren-lower-alpha": (value) => `(${alpha(value)})`, "sigma-doc-paren-upper-alpha": (value) => `(${alpha(value).toUpperCase()})`,
  "sigma-doc-paren-lower-roman": (value) => `(${roman(value)})`, "sigma-doc-paren-upper-roman": (value) => `(${roman(value).toUpperCase()})`,
  "sigma-doc-circled-decimal": (value) => value <= 20 ? String.fromCodePoint(0x2460 + value - 1) : String(value),
};

const firstText = (node) => isText(node) ? (blank(node.text) ? null : node) : children(node).reduce((found, child) => found ?? firstText(child), null);

function writeMarkers(list) {
  const marker = MARKERS[list.styles?.listStyleType];
  if (!marker || list.tag !== "OL") return;
  let value = px(list.attributes?.start, 1) - 1;
  for (const item of children(list).filter((child) => child.tag === "LI")) {
    value += 1;
    const width = px(item.pseudoElementStyles?.marker?.width, 24);
    const at = firstText(item)?.rect ?? { y: item.rect.y, height: 22 };
    delete item.pseudoElementStyles;
    const rect = { x: item.rect.x - width, y: at.y, width, height: at.height };
    const { color, fontFamily, fontSize, fontWeight } = item.styles;
    item.childNodes = [pinned({
      nodeType: 1, id: newId(), tag: "SPAN", attributes: {}, rect,
      styles: { boxSizing: "border-box", display: "block", whiteSpace: "pre", lineHeight: `${rect.height}px`, width: `${width}px`, height: `${rect.height}px`, color, fontFamily, ...(fontSize ? { fontSize } : {}), ...(fontWeight ? { fontWeight } : {}) },
      childNodes: [{ nodeType: 3, id: newId(), text: marker(value), rect, lineCount: 1 }],
    }), ...children(item)];
    item.styles = { ...item.styles, display: "block", listStyleType: "none", position: item.styles.position ?? "relative" };
  }
  list.styles = { ...list.styles, listStyleType: "none" };
}

// ── Arrowheads ──────────────────────────────────────────────────────────────────────────────────

const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Figma refuses SVG markers: each arrowhead on a straight line is drawn in place as ordinary shapes. */
export function drawMarkers(svg) {
  if (!svg.includes("<marker")) return svg;
  const markers = new Map([...svg.matchAll(/<marker\b([^>]*)>([\s\S]*?)<\/marker>/g)].map(([, tag, body]) => [attribute(tag, "id"), { tag, body }]));
  const head = (line, end) => {
    const marker = markers.get(/#([^)"&]+)/.exec(attribute(line, `marker-${end}`) ?? "")?.[1]);
    if (!marker) return "";
    const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((name) => px(attribute(line, name)));
    const turn = Math.atan2(y2 - y1, x2 - x1) + (end === "start" && attribute(marker.tag, "orient") === "auto-start-reverse" ? Math.PI : 0);
    const scale = attribute(marker.tag, "markerUnits") === "userSpaceOnUse" ? 1 : px(attribute(line, "stroke-width"), 1);
    const [x, y] = end === "start" ? [x1, y1] : [x2, y2];
    const [refX, refY] = [px(attribute(marker.tag, "refX")), px(attribute(marker.tag, "refY"))];
    const at = (dx, dy) => {
      const [left, top] = [(dx - refX) * scale, (dy - refY) * scale];
      return `${(x + left * Math.cos(turn) - top * Math.sin(turn)).toFixed(3)} ${(y + left * Math.sin(turn) + top * Math.cos(turn)).toFixed(3)}`;
    };
    // The app's heads are outlines of straight lines (M, L, Z). Any other head is left off rather than drawn wrong.
    const heads = [...marker.body.matchAll(/<path\b[^>]*>/g)].map(([tag]) => {
      const d = attribute(tag, "d") ?? "";
      if (!/^[MLZ\d\s.,-]+$/.test(d)) return "";
      const open = attribute(tag, "fill") === "none";
      const color = open ? attribute(tag, "stroke") : attribute(tag, "fill");
      const path = d.replace(/([ML])\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/g, (_point, command, dx, dy) => `${command}${at(Number(dx), Number(dy))}`);
      return open ? `<path d="${path}" fill="none" stroke="${color}" stroke-width="${px(attribute(tag, "stroke-width"), 1) * scale}"/>` : `<path d="${path}" fill="${color}" stroke-width="0"/>`;
    });
    return heads.join("");
  };
  return svg.replace(/<marker\b[\s\S]*?<\/marker>/g, "").replace(/<defs\b[^>]*>\s*<\/defs>/g, "")
    .replace(/<line\b[^>]*>(?:<\/line>)?/g, (line) => `${line}${head(line, "start")}${head(line, "end")}`)
    .replace(/\smarker-(?:start|mid|end)="[^"]*"/g, "");
}

// ── Dotted ground ───────────────────────────────────────────────────────────────────────────────

/** `rgba()` as SVG 1.1 writes it. */
const fill = (color) => {
  const [r, g, b, a = "1"] = color.match(/[\d.]+/g);
  return `fill="rgb(${r}, ${g}, ${b})" fill-opacity="${a}"`;
};

/** The whiteboard's dots are a tiny repeated gradient, which Figma does not take: one drawing of small squares instead. */
function drawDots(node) {
  const dot = /^radial-gradient\(circle, (rgba?\([^)]*\)) 0px, \1 ([\d.]+)px/.exec(node.styles.backgroundImage ?? "");
  const step = px(node.styles.backgroundSize);
  if (!dot || !step) return;
  const { x, y, width, height } = node.rect;
  const r = px(dot[2]);
  const first = (offset) => (((px(offset) + step / 2) % step) + step) % step;
  let dots = "";
  for (let top = first(node.styles.backgroundPositionY); top < height; top += step) {
    for (let left = first(node.styles.backgroundPositionX); left < width; left += step) dots += `M${left - r} ${top - r}h${2 * r}v${2 * r}h${-2 * r}Z`;
  }
  for (const name of ["backgroundImage", "backgroundSize", "backgroundPositionX", "backgroundPositionY"]) delete node.styles[name];
  if (!node.styles.position || node.styles.position === "static") node.styles.position = "relative";
  node.childNodes = [pinned({
    nodeType: 1, id: newId(), tag: "SVG", attributes: { "aria-label": "背景の点" }, styles: { width: `${width}px`, height: `${height}px` }, rect: { x, y, width, height },
    childNodes: [], computedStyles: { width: `${width}px`, height: `${height}px` }, variableStyles: {},
    content: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}px" height="${height}px" viewBox="0 0 ${width} ${height}"><path d="${dots}" ${fill(dot[1])}/></svg>`,
  }), ...children(node)];
}

// ── Screens ─────────────────────────────────────────────────────────────────────────────────────

/** Adjusts one recorded screen in place. `lines` is the sidecar the recorder measured (`<name>.lines.json`). */
export function adjust(document, lines = []) {
  const measured = new Map(lines.map((entry) => [`${entry.text}@${Math.round(entry.rect.x)},${Math.round(entry.rect.y)}`, entry.lines]));
  const formulas = (node) => {
    if (!isElement(node)) return;
    node.childNodes = node.childNodes?.flatMap((child) => {
      if (isElement(child) && mathRoot(child)) {
        const drawn = drawFormula(child);
        return drawn ? [drawn] : [];
      }
      formulas(child);
      return [child];
    });
  };
  formulas(document.root);
  const walk = (node) => {
    if (!isElement(node)) return;
    if (node.tag === "OUTPUT") node.tag = "DIV";
    // Surfaces that blur what is behind them are 94% white: the blur does not show, and Figma refuses it.
    delete node.styles.backdropFilter;
    delete node.styles.willChange;
    if (isMathFont(family(node))) node.styles.fontFamily = "\"STIX Two Math\", serif";
    if (node.tag === "SVG" && node.content) node.content = drawMarkers(node.content);
    writeMarkers(node);
    drawDots(node);
    if (!isInline(node)) pinLine(node, measured);
    for (const child of children(node)) walk(child);
  };
  walk(document.root);
  // Every formula is a drawing now: the fonts Figma does not have are not asked for.
  document.fonts = Object.fromEntries(Object.entries(document.fonts ?? {}).filter(([name]) => !/^katex_/i.test(name)));
  return document;
}

/** Moves a screen to (dx, dy) and gives its nodes numbers no other screen of the sheet uses. */
function place(node, dx, dy, offset) {
  const move = (rect) => rect ? { ...rect, x: rect.x + dx, y: rect.y + dy } : rect;
  if (node.id) node.id = node.id.replace(/\d+$/, (number) => String(Number(number) + offset));
  if (node.rect) node.rect = move(node.rect);
  for (const child of children(node)) place(child, dx, dy, offset);
}

const caption = (value, x, y, width, { size, weight, color }) => {
  const rect = { x, y, width, height: Math.round(size * 1.5) };
  const styles = { boxSizing: "border-box", display: "block", position: "absolute", whiteSpace: "pre", width: `${width}px`, height: `${rect.height}px`, lineHeight: `${rect.height}px`, fontFamily: "Inter, sans-serif", fontSize: `${size}px`, fontWeight: weight, color };
  return { nodeType: 1, id: newId(), tag: "P", attributes: { "aria-label": value }, styles, rect, childNodes: [{ nodeType: 3, id: newId(), text: value, rect, lineCount: 1 }] };
};

/**
 * One sheet with every screen at its own place, `columns` to a row. Above each screen stand its title and
 * the files that draw it. Returns the payload and the places.
 */
export function sheet(screens, { title, columns = 3, gap = 200 }) {
  const cell = { width: Math.max(...screens.map(({ document }) => document.viewportRect.width)), height: Math.max(...screens.map(({ document }) => document.viewportRect.height)) };
  const rows = Math.ceil(screens.length / columns);
  const used = Math.min(columns, screens.length);
  const size = { x: 0, y: 0, width: used * (cell.width + gap) - gap, height: rows * (cell.height + gap) };
  const places = {};
  const assets = {};
  const sheetFonts = {};
  const frames = screens.flatMap(({ name, title: screenTitle = name, sources = [], document }, index) => {
    const x = (index % columns) * (cell.width + gap), y = gap + Math.floor(index / columns) * (cell.height + gap);
    places[name] = { x, y };
    const { width, height } = document.viewportRect;
    place(document.root, x, y, index * 1_000_000);
    Object.assign(assets, document.assets);
    for (const [family, font] of Object.entries(document.fonts ?? {})) {
      const known = sheetFonts[family];
      sheetFonts[family] = known ? { ...known, usages: [...known.usages, ...font.usages] } : font;
    }
    return [
      caption(screenTitle, x, y - 88, width, { size: 28, weight: "600", color: "rgb(17, 17, 17)" }),
      ...(sources.length ? [caption(sources.join("　"), x, y - 40, width, { size: 14, weight: "400", color: "rgb(85, 85, 85)" })] : []),
      {
        ...document.root, tag: "DIV", attributes: { ...document.root.attributes, id: name, "aria-label": screenTitle }, rect: { x, y, width, height },
        styles: { ...document.root.styles, display: "block", position: "absolute", overflow: "hidden", overflowX: "hidden", overflowY: "hidden", width: `${width}px`, height: `${height}px`, left: `${x}px`, top: `${y}px` },
      },
    ];
  });
  return {
    places,
    payload: {
      ...screens[0].document, documentTitle: title, documentRect: size, viewportRect: size, assets, fonts: sheetFonts,
      root: { nodeType: 1, id: "h2d-node-999999999", tag: "BODY", attributes: { "aria-label": title }, styles: { display: "block", position: "relative", width: `${size.width}px`, height: `${size.height}px`, backgroundColor: "rgb(245, 245, 245)" }, rect: size, childNodes: frames },
    },
  };
}
