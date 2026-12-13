/** 透明に描かれる色。KaTeX と MathLive が受け付けるのは、色名と16進の値だけ。 */
const TRANSPARENT = "(?:transparent|#[0-9a-f]{3}0|#[0-9a-f]{6}00)";
const TRANSPARENT_COLOR = new RegExp(`^${TRANSPARENT}$`, "i");
const TRANSPARENT_DECLARATION = new RegExp(`[";\\s]color:\\s*${TRANSPARENT}\\s*[;"]`, "i");
const INHERITING_COLOR = /^(?:currentcolor|inherit|revert|revert-layer|unset)$/i;
const TAG_OR_TEXT = /<(\/?)(\w+)([^<>]*?)(\/?)>|[^<]+/g;

/**
 * 無害化を終えた数式の markup で、透明な色の文字を PDF に書かれない形にする。
 *
 * KaTeX は `\phantom` の中身を `color:transparent` の文字で出す (MathLive は `opacity:0`)。紙面では
 * 見えないが、Chromium は透明な色の文字も PDF に書くので、隠した解答を選択や検索で取り出せてしまう。
 * `\textcolor{transparent}{…}` の文字も、どちらで描いても同じように残る。
 *
 * 色は文字ごとに、いちばん近い指定で決める (`\textcolor{transparent}{a\textcolor{red}{b}}` の b は
 * 見える文字)。消すのは文字だけなので、要素の style は変えず、文字を `opacity:0` の要素で包む。枠・
 * 背景・寸法は変わらない。
 */
export function hideTransparentMathText(html: string): string {
  if (!TRANSPARENT_DECLARATION.test(html)) return html;
  const open: { transparent: boolean; svg: boolean }[] = [];
  return html.replace(TAG_OR_TEXT, (token: string, closing: string, name?: string, attributes = "", selfClosing = "") => {
    const parent = open.at(-1);
    if (name === undefined) {
      // svg の直下の文字は描かれない。中に span を置くと、HTML では svg がそこで閉じる。
      return parent?.transparent && !parent.svg ? `<span style="opacity:0">${token}</span>` : token;
    }
    if (closing) open.pop();
    else if (!selfClosing && name !== "br") {
      const color = ownColor(attributes);
      open.push({
        transparent: color === null ? parent?.transparent ?? false : TRANSPARENT_COLOR.test(color),
        svg: name === "svg" || (parent?.svg ?? false),
      });
    }
    return token;
  });
}

/** 要素自身の文字色。指定がない・親から継ぐ・CSS にない色名 (`\textcolor{foo}`) なら null。 */
function ownColor(attributes: string): string | null {
  const declarations = /\sstyle="([^"]*)"/.exec(attributes)?.[1]?.split(";") ?? [];
  for (const declaration of declarations.reverse()) {
    const [property, value = ""] = declaration.split(":").map((part) => part.trim());
    if (property!.toLowerCase() !== "color") continue;
    if (INHERITING_COLOR.test(value)) return null;
    if (isCssColor(value)) return value;
  }
  return null;
}

/** CSS にない色はブラウザが無視する。ブラウザの外 (PDF を作らない) では、あるものとして扱う。 */
function isCssColor(value: string): boolean {
  return typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports("color", value);
}
