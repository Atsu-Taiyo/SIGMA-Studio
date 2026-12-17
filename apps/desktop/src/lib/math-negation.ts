/**
 * Both engines draw `\ne` as a private KaTeX_Main slash over an ordinary "=".
 * In a user-selected font the slash can disappear; even when visible, copying
 * the PDF gives an equals sign and a separate private-use character.
 *
 * Match only the engines' generated overlay and its single relation, never
 * user TeX. NFC composes "=" + U+0338 → "≠", "∈" + U+0338 → "∉", etc.
 * Unknown overlays retain the original boxes (and the math font for the slash).
 */
const mathLiveOverlay = /<span class="ML__rlap"><span class="ML__inner"><span class="ML__cmr">\uE020<\/span><\/span><span class="ML__fix"><\/span><\/span>(<span class="ML__(?:cmr|mathbf|ams)">)(&lt;|&gt;|[^<>&])<\/span>/gu;
const katexOverlay = /<span class="mrel"><span class="mord katex-vbox"><span class="katex-thinbox"><span class="rlap"><span class="katex-strut" style="[^"]*"><\/span><span class="katex-inner"><span class="mord"><span class="mrel">\uE020<\/span><\/span><\/span><span class="katex-fix"><\/span><\/span><\/span><\/span><\/span><span class="mspace nobreak"><\/span>(<span class="mrel">)(&lt;|&gt;|[^<>&])<\/span>/gu;

export function composeMathNegations(markup: string): string {
  if (!markup.includes("\uE020")) return markup;
  const pattern = markup.startsWith('<span class="katex">') ? katexOverlay : mathLiveOverlay;
  return markup.replace(pattern, (original, opening: string, value: string) => {
    const base = value === "&lt;" ? "<" : value === "&gt;" ? ">" : value;
    const relation = (base + "\u0338").normalize("NFC");
    if (relation.length !== 1) return original;
    // STIX covers the composed operators even on a host with no math fonts.
    return `${opening}<span style="font-family:'STIX Two Math',serif">${relation}</span></span>`;
  });
}
