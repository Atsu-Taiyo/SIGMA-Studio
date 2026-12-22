/**
 * A colored sheet over the page, like the red sheet laid on a notebook to hide the answers.
 *
 * A real sheet lets through only the light of its own color. White paper and ink of the sheet's color then send the
 * same light, and the ink is gone; dark ink sends none and stays. Laying translucent red over the page is not the
 * same: red ink stays a little darker than the paper and can still be read.
 *
 * This file is the whole of the color: what one sheet passes, which layers of CSS `mix-blend-mode` make the screen
 * do the same, and the same blending done here, so that the contrast table and the tests see what the screen shows.
 * It knows nothing of the page or of React.
 *
 * Per pixel, with the backdrop B (sRGB, 0..1) and the channel c the sheet passes:
 *   v   = clamp((B_c - low) / (high - low))   how much light comes through, the bright end pushed to white
 *   out = tint × v                             painted with the sheet's color
 */

/** sRGB, each 0..1. */
export interface Color { r: number; g: number; b: number }
export type Channel = "r" | "g" | "b";
export type BlendMode = "multiply" | "color-burn" | "color-dodge" | "color";

/** One full-size layer with `mix-blend-mode: mode` and `background: color`. */
export interface SheetLayer { mode: BlendMode; color: Color }

export interface Sheet {
  /** The ink this sheet hides: a pen of this color disappears. */
  ink: string;
  /** 0..1. How deeply the sheet is colored. A lighter sheet is easier on the eyes; the ink is hidden either way. */
  density: number;
}

export interface SheetLook {
  channel: Channel;
  /** At or below this the light of `channel` is black. */
  low: number;
  /** At or above this it is as bright as the paper. */
  high: number;
  /** The paper's color through the sheet. */
  tint: Color;
}

const CHANNELS: readonly Channel[] = ["r", "g", "b"];
const LUM: Color = { r: 0.3, g: 0.59, b: 0.11 };
/** The ink of the sheet's color is hidden with this much to spare, for its soft edges and for printed colors near it. */
const MARGIN = 0.05;
/** Light below `high` by this much is black. Grey pencil stays readable through a red sheet. */
const RANGE = 0.3;
/** Black ink on the sheet's paper stays at least this far apart (WCAG 2 contrast). */
const DARK_CONTRAST = 5;
/**
 * A deep sheet is as dark as black ink allows (`DARK_CONTRAST`) and a little greyer than the ink, like a green sheet
 * of the shops. Full strength, the ink's own hue glares over a whole screen.
 */
const SHEET_SATURATION = 0.65;
const SHEET_LUMINANCE = 0.2;

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const map = (c: Color, f: (value: number, channel: Channel) => number): Color => ({ r: f(c.r, "r"), g: f(c.g, "g"), b: f(c.b, "b") });
const gray = (value: number): Color => ({ r: value, g: value, b: value });

export function parseColor(hex: string): Color {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw new Error("not a #rrggbb color: " + hex);
  const n = Number.parseInt(match[1], 16);
  return { r: (n >> 16 & 255) / 255, g: (n >> 8 & 255) / 255, b: (n & 255) / 255 };
}
export const formatColor = (c: Color) => "#" + CHANNELS.map(k => Math.round(clamp(c[k]) * 255).toString(16).padStart(2, "0")).join("");
export const cssColor = (c: Color) => "rgb(" + CHANNELS.map(k => +(clamp(c[k]) * 255).toFixed(2)).join(" ") + ")";

/** WCAG 2 relative luminance and contrast ratio. */
export function luminance(c: Color) {
  const linear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
}
export function contrast(a: Color, b: Color) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
export const over = (top: Color, alpha: number, under: Color) => map(top, (v, k) => v * alpha + under[k] * (1 - alpha));

/** What the sheet of `sheet.ink` passes, and how the paper looks through it. */
export function sheetLook(sheet: Sheet): SheetLook {
  const ink = parseColor(sheet.ink);
  const channel = CHANNELS.reduce((best, k) => ink[k] > ink[best] ? k : best, "r" as Channel);
  const high = clamp(ink[channel] - MARGIN, 0.2, 0.95);
  const low = Math.max(0.02, high - RANGE);
  // A deep sheet is the ink's hue, calmed and darkened; a light one goes towards white. Either is kept light enough
  // for black ink to read.
  const strongest = Math.max(ink.r, ink.g, ink.b);
  const pure = map(ink, v => v / strongest), mean = (pure.r + pure.g + pure.b) / 3;
  const calm = map(pure, v => mean + (v - mean) * SHEET_SATURATION);
  let [dark, bright] = [0, 1 / Math.max(calm.r, calm.g, calm.b)];
  for (let i = 0; i < 30; i++) {
    const k = (dark + bright) / 2;
    if (luminance(map(calm, v => v * k)) < SHEET_LUMINANCE) dark = k; else bright = k;
  }
  const deep = map(calm, v => clamp(v * bright));
  let tint = map(deep, v => 1 - clamp(sheet.density) * (1 - v));
  while (contrast(tint, gray(0)) < DARK_CONTRAST) tint = map(tint, v => v + (1 - v) * 0.05);
  return { channel, low, high, tint };
}

/**
 * The layers, bottom first. Each one blends with all below it, the page included:
 *  1–2. stretch every channel so that `low` is black and `high` is white (burn, then dodge),
 *  3.   keep only the sheet's channel,
 *  4–5. spread it over all three channels as grey (`color` takes the backdrop's luminosity; dodge undoes its weight),
 *  6.   paint it with the sheet's color.
 */
export function sheetLayers(look: SheetLook): SheetLayer[] {
  const { channel, low, high, tint } = look;
  const weight = LUM[channel];
  return [
    { mode: "color-burn", color: gray(1 - low) },
    { mode: "color-dodge", color: gray(1 - (high - low) / (1 - low)) },
    { mode: "multiply", color: map(gray(0), (_, k) => k === channel ? 1 : 0) },
    { mode: "color", color: gray(0.5) },
    { mode: "color-dodge", color: gray(1 - weight) },
    { mode: "multiply", color: tint },
  ];
}

// The blend modes of Compositing and Blending Level 1 (https://www.w3.org/TR/compositing-1/), for an opaque backdrop.
const lum = (c: Color) => LUM.r * c.r + LUM.g * c.g + LUM.b * c.b;
function clipColor(c: Color): Color {
  const l = lum(c), n = Math.min(c.r, c.g, c.b), x = Math.max(c.r, c.g, c.b);
  if (n < 0) c = map(c, v => l + (v - l) * l / (l - n));
  if (x > 1) c = map(c, v => l + (v - l) * (1 - l) / (x - l));
  return c;
}
const setLum = (c: Color, l: number) => clipColor(map(c, v => v + l - lum(c)));
const dodge = (b: number, s: number) => b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s));
const burn = (b: number, s: number) => b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s);

export function blend(mode: BlendMode, backdrop: Color, source: Color): Color {
  switch (mode) {
    case "multiply": return map(backdrop, (b, k) => b * source[k]);
    case "color-dodge": return map(backdrop, (b, k) => dodge(b, source[k]));
    case "color-burn": return map(backdrop, (b, k) => burn(b, source[k]));
    case "color": return setLum(source, lum(backdrop));
  }
}

/** The color on the screen where the page shows `color`, through the layers. Rounded to bytes after each layer, as a screen is. */
export function throughSheet(color: Color, layers: readonly SheetLayer[]): Color {
  const byte = (c: Color) => map(c, v => Math.round(clamp(v) * 255) / 255);
  return layers.reduce((c, layer) => byte(blend(layer.mode, c, byte(layer.color))), byte(color));
}

/** The same in closed form, for the table: what the sheet is meant to do. */
export function seenThrough(color: Color, look: SheetLook): Color {
  const v = clamp((color[look.channel] - look.low) / (look.high - look.low));
  return map(look.tint, t => t * v);
}
