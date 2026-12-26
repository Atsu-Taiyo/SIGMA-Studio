/**
 * The values behind the Figma variables, read from the code, and the check that the two still agree.
 *
 *   node tests/figma-capture/tokens.mjs list                  the values in the code, as JSON
 *   node tests/figma-capture/tokens.mjs read-script           the script to run in Figma to write its values out
 *   node tests/figma-capture/tokens.mjs compare <figma.json>  what differs; exits 1 when anything does
 *
 * SIGMA_TOKENS_ROOT reads another checkout (read only).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";

const FILL = ["FRAME_FILL", "SHAPE_FILL"];
const INK = ["TEXT_FILL", "STROKE_COLOR"];
const BOTH = [...FILL, ...INK];

/** CSS custom properties, by the Figma group they sit in. The last part of a Figma name is the CSS name. */
const CSS = {
  面: [FILL, "surface surface-soft surface-muted surface-strong tooltip-surface"],
  "面と文字": [BOTH, "background"],
  枠: [["STROKE_COLOR", ...FILL], "border-subtle border border-strong"],
  文字: [INK, "text-secondary text-muted text-disabled tab-inactive"],
  "文字と面": [BOTH, "text-primary"],
  青: [BOTH, "primary-500 primary-600 primary-50 primary-100 primary-200 primary accent accent-soft primary-surface primary-surface-selected primary-surface-selected-hover"],
  知らせ: [BOTH, "danger danger-soft success warning"],
  Pro: [BOTH, "pro pro-soft pro-line pro-ink"],
  赤のポインタ: [[...FILL, "STROKE_COLOR"], "pointer-light pointer-core"],
  選択: [FILL, "editor-selection-background"],
  余白: [["GAP"], "space-none space-xs space-sm space-md space-lg space-xl space-2xl space-3xl space-4xl"],
  角丸: [["CORNER_RADIUS"], "radius-control radius-panel radius-dialog radius-round radius-tool radius-tool-sm radius-inner"],
  幅: [["WIDTH_HEIGHT"], "content-width-sm content-width-md content-width-lg content-width-xl"],
};

const ui = (name) => `src/components/ui/${name}.module.css`;
/** Values the components use that have no custom property: the text must still be in the file. */
const WRITTEN = [
  ["色", "button-primary-hover", FILL, ui("Button"), "color-mix(in srgb, var(--text-primary) 88%, var(--background))"],
  ["色", "button-danger-solid-hover", [...FILL, "STROKE_COLOR"], ui("Button"), "color-mix(in srgb, var(--danger) 82%, black)"],
  ["色", "button-danger-hover-border", ["STROKE_COLOR"], ui("Button"), "color-mix(in srgb, var(--danger) 34%, var(--border))"],
  ["色", "focus-outline", ["STROKE_COLOR"], "src/app/styles/controls.css", "--outline-focus: 2px solid var(--accent);", "var(--accent)"],
  ["色", "focus-ring", ["EFFECT_COLOR"], "src/app/styles/controls.css", "color-mix(in srgb, var(--accent) 22%, transparent)"],
  ["色", "choice-hover", FILL, ui("ChoiceGroup"), "color-mix(in srgb, var(--surface-muted) 35%, transparent)"],
  ["色", "tab-hover", FILL, ui("settings/Settings"), "color-mix(in srgb, var(--background) 60%, transparent)"],
  ["色", "backdrop", FILL, ui("Modal"), "rgb(17 17 17 / 32%)"],
  ["色", "backdrop-nested", FILL, ui("Modal"), "rgb(17 17 17 / 20%)"],
  ["高さ", "control-xs", ["WIDTH_HEIGHT"], ui("Button"), "min-height: 24px"],
  ["高さ", "control-sm", ["WIDTH_HEIGHT"], ui("Button"), "min-height: 30px"],
  ["高さ", "control-md", ["WIDTH_HEIGHT"], ui("Button"), "min-height: 34px"],
  ["高さ", "control-lg", ["WIDTH_HEIGHT"], ui("Button"), "min-height: 40px"],
  ["高さ", "search-md", ["WIDTH_HEIGHT"], ui("SearchField"), "--search-height: 36px"],
  ["高さ", "search-lg", ["WIDTH_HEIGHT"], ui("SearchField"), "--search-height: 42px"],
  ["アイコン", "icon-sm", ["WIDTH_HEIGHT"], "DESIGN.md", "`14px`: "],
  ["アイコン", "icon-md", ["WIDTH_HEIGHT"], "DESIGN.md", "`16px`: "],
  ["アイコン", "icon-lg", ["WIDTH_HEIGHT"], "DESIGN.md", "`18px`: "],
  ["アイコン", "icon-empty", ["WIDTH_HEIGHT"], "src/components/ui/EmptyState.tsx", "const ICON_SIZE = 24;"],
];

/** Figma has no copy of the system font the app uses, so Inter stands in for it. */
export const FONT = { ui: "Inter", document: "M PLUS 1p" };

const byte = (value) => Math.round(value).toString(16).padStart(2, "0");
const hex = ([r, g, b, a]) => `#${byte(r)}${byte(g)}${byte(b)}${a < 0.9995 ? byte(a * 255) : ""}`;

/** The part of CSS colour the tokens use: hex, rgb(r g b / a%), var(), and color-mix() in sRGB. */
export function colour(text, read) {
  const value = text.trim();
  if (value === "transparent") return [0, 0, 0, 0];
  if (value === "black") return [0, 0, 0, 1];
  if (value.startsWith("#")) return [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)).concat(1);
  const reference = /^var\(--([\w-]+)\)$/.exec(value);
  if (reference) return colour(read(reference[1]), read);
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+)%)?\)$/.exec(value);
  if (rgb) return [+rgb[1], +rgb[2], +rgb[3], rgb[4] ? rgb[4] / 100 : 1];
  const mix = /^color-mix\(in srgb, (.+?) ([\d.]+)%, (.+)\)$/.exec(value);
  if (!mix) throw new Error(`読めない色: ${value}`);
  const share = mix[2] / 100;
  const [a, b] = [colour(mix[1], read), colour(mix[3], read)];
  const alpha = a[3] * share + b[3] * (1 - share);
  return [0, 1, 2].map((at) => (a[at] * a[3] * share + b[at] * b[3] * (1 - share)) / (alpha || 1)).concat(alpha);
}

/** `file` reads a path under apps/desktop; DESIGN.md is read from the repository root. */
export function codeTokens(file) {
  const declared = new Map();
  for (const name of ["src/app/styles/controls.css", "src/app/palette.css"]) {
    const css = file(name).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const root of css.matchAll(/^:root \{([\s\S]*?)^\}/gm))
      for (const [, key, value] of root[1].matchAll(/--([\w-]+):\s*([^;]+);/g)) declared.set(key, value.replace(/\s+/g, " ").trim());
  }
  const read = (name) => {
    if (!declared.has(name)) throw new Error(`コードに無い変数: --${name}`);
    return declared.get(name);
  };
  const variables = Object.entries(CSS).flatMap(([group, [scopes, names]]) => names.split(" ").map((name) => {
    const text = read(name);
    const alias = /^var\(--([\w-]+)\)$/.exec(text)?.[1];
    const size = /^(\d+)px$/.exec(text);
    return { set: "CSS の変数", name: `${group}/${name}`, scopes, code: `var(--${name})`, value: size ? +size[1] : hex(colour(text, read)), ...(alias && { alias }) };
  }));
  for (const [group, name, scopes, from, text, paint = text] of WRITTEN) {
    if (!file(from).includes(text)) throw new Error(`${from} に ${text} がもう無い（${name}）`);
    const size = /(\d+)(?:px|;)/.exec(text);
    variables.push({ set: "部品に書かれた値", name: `${group}/${name}`, scopes, from: `${from}: ${text}`, value: group === "色" ? hex(colour(paint, read)) : +size[1] });
  }
  const { typography } = load(/^---\n([\s\S]*?)\n---/.exec(file("DESIGN.md"))[1]);
  const styles = Object.entries(typography).map(([name, { fontSize, fontWeight, lineHeight }]) =>
    ({ name, size: parseFloat(fontSize), weight: fontWeight, line: lineHeight ? Math.round(lineHeight * 100) : null, font: name === "document-body" ? FONT.document : FONT.ui }));
  const number = (a, b) => a - b;
  for (const size of [...new Set([16, 22, ...styles.map((style) => style.size)])].sort(number)) variables.push({ set: "文字", name: `大きさ/font-size-${size}`, scopes: ["FONT_SIZE"], from: "DESIGN.md: typography", value: size });
  for (const weight of [...new Set(styles.map((style) => style.weight))].sort(number)) variables.push({ set: "文字", name: `太さ/font-weight-${weight}`, scopes: ["FONT_WEIGHT"], from: "DESIGN.md: typography", value: weight });
  const shadows = { "shadow-floating": read("shadow-floating"), "shadow-focus-ring": read("shadow-focus-ring") };
  return { variables, styles, shadows };
}

/** Run in Figma (read only): its variables, text styles and shadows in the shape `compare` reads. */
export const READ_SCRIPT = `
const byte = (v) => Math.round(v * 255).toString(16).padStart(2, "0");
const hex = ({ r, g, b, a = 1 }) => "#" + byte(r) + byte(g) + byte(b) + (a < 0.9995 ? byte(a) : "");
const all = await figma.variables.getLocalVariablesAsync();
const sets = await figma.variables.getLocalVariableCollectionsAsync();
const by = new Map(all.map((v) => [v.id, v]));
const raw = (v) => v.valuesByMode[sets.find((s) => s.id === v.variableCollectionId).defaultModeId];
const solve = (v) => { const value = raw(v); return value?.type === "VARIABLE_ALIAS" ? solve(by.get(value.id)) : value; };
return {
  variables: all.map((v) => ({
    set: sets.find((s) => s.id === v.variableCollectionId).name, name: v.name, scopes: v.scopes, code: v.codeSyntax.WEB,
    value: v.resolvedType === "COLOR" ? hex(solve(v)) : solve(v),
    alias: raw(v)?.type === "VARIABLE_ALIAS" ? by.get(raw(v).id).name.split("/").pop() : undefined,
  })),
  styles: (await figma.getLocalTextStylesAsync()).map((s) => ({ name: s.name, size: s.fontSize, line: s.lineHeight.unit === "PERCENT" ? Math.round(s.lineHeight.value) : null, font: s.fontName.family, weight: s.fontName.variationSettings?.wght })),
  shadows: Object.fromEntries((await figma.getLocalEffectStylesAsync()).map((s) => [s.name, s.effects.map((e) => [e.offset.x, e.offset.y, e.radius, e.spread ?? 0, hex(e.color)].join(" ")).join(", ")])),
};`.trim();

/** A CSS box-shadow as the same "x y blur spread #colour" list the Figma script writes. */
export function shadowLayers(text, ring) {
  return text.split(/,\s*(?=-?\d)/).map((layer) => {
    const [, lengths, paint] = /^\s*((?:-?\d+(?:px)?\s+)+)(.+)$/.exec(layer);
    const [x, y, blur, spread = 0] = lengths.trim().split(/\s+/).map(parseFloat);
    return [x, y, blur, spread, paint.startsWith("rgb") ? hex(colour(paint, () => "")) : ring].join(" ");
  }).join(", ");
}

/** Every difference, one sentence each. A font without a weight axis (M PLUS 1p) reports no weight to compare. */
export function compare(code, figma) {
  const found = [];
  const there = new Map(figma.variables.map((item) => [item.name, item]));
  for (const item of code.variables) {
    const other = there.get(item.name);
    there.delete(item.name);
    if (!other) { found.push(`Figma に無い: ${item.name}（コードは ${item.value}）`); continue; }
    if (other.value !== item.value) found.push(`値が違う: ${item.name} コード ${item.value} / Figma ${other.value}`);
    if ((other.alias ?? "") !== (item.alias ?? "")) found.push(`別名の先が違う: ${item.name} コード ${item.alias ?? "なし"} / Figma ${other.alias ?? "なし"}`);
    if (item.code && other.code !== item.code) found.push(`対応するCSSの名前が違う: ${item.name} コード ${item.code} / Figma ${other.code ?? "なし"}`);
    if ([...other.scopes].sort().join() !== [...item.scopes].sort().join()) found.push(`使える場面が違う: ${item.name}`);
  }
  for (const name of there.keys()) found.push(`コードに無い: ${name}`);
  const styles = new Map(figma.styles.map((style) => [style.name, style]));
  for (const { name, size, weight, line, font } of code.styles) {
    const other = styles.get(name);
    if (!other) found.push(`Figma に無い文字スタイル: ${name}`);
    else if (other.size !== size || other.line !== line || other.font !== font || (other.weight ?? weight) !== weight) found.push(`文字スタイルが違う: ${name} コード ${font} ${size}/${weight}/${line ?? "自動"} / Figma ${other.font} ${other.size}/${other.weight ?? "?"}/${other.line ?? "自動"}`);
  }
  const ring = code.variables.find((item) => item.name === "色/focus-ring").value;
  for (const [name, text] of Object.entries(code.shadows)) {
    const want = shadowLayers(text, ring);
    if (figma.shadows[name] !== want) found.push(`影が違う: ${name} コード ${want} / Figma ${figma.shadows[name] ?? "なし"}`);
  }
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.env.SIGMA_TOKENS_ROOT ?? fileURLToPath(new URL("../../../../", import.meta.url));
  const file = (name) => readFileSync(path.join(root, name === "DESIGN.md" ? "" : "apps/desktop", name), "utf8");
  const [command, input] = process.argv.slice(2);
  if (command === "list") console.log(JSON.stringify(codeTokens(file), null, 1));
  else if (command === "read-script") console.log(READ_SCRIPT);
  else if (command === "compare" && input) {
    const found = compare(codeTokens(file), JSON.parse(readFileSync(input, "utf8")));
    console.log(found.length ? found.join("\n") : "Figma とコードの値は一致しています。");
    process.exitCode = found.length ? 1 : 0;
  } else {
    console.error("使い方: node tests/figma-capture/tokens.mjs list | read-script | compare <figma.json>");
    process.exitCode = 2;
  }
}
