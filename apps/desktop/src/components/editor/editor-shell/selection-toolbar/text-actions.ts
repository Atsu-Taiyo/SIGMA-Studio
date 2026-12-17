/** 本文・インライン数式・図中の文字に共通の書式。 */
const formats = [
  "bold", "italic", "underline", "boxed", "color", "highlight",
  "font", "size", "align", "blocks",
] as const;
type TextFormat = typeof formats[number];
const frequent = new Set<TextFormat>(["bold", "italic", "underline", "boxed", "color", "highlight", "font", "size"]);

export function textActions(scope: "body" | "shape") {
  const full = formats.filter(id => scope === "body" || id !== "blocks");
  return { full, quick: full.filter(id => frequent.has(id)) };
}
