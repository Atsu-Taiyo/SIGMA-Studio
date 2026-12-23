import type { PageTemplate } from "@/features/document";

/**
 * 用紙 1 枚ごとに引く紙面。**純関数のみ・DOM 非依存**。
 *
 * くり返しの模様 (罫線・方眼・ドット) と違い、線の場所が用紙の大きさで決まる。1 枚の SVG にして
 * 用紙の背景に敷くので、編集画面・ページ一覧・PDF・作成画面の見本が同じ 1 つの絵になる。
 */
export interface TemplateSheet {
  width: number;
  height: number;
  /** 小さな見本では、細い線が消えないように太くする。 */
  stroke?: number;
}

/** 横罫の間隔 (約8.5mm)。マス目より広く、手書きの1行に合わせる。 */
export const RULED_SPACING_PX = 32;

const TEMPLATES: Record<PageTemplate, (sheet: TemplateSheet) => Lines> = { cornell, halves, checklist, staff };

export { isPageTemplate } from "@/features/document";

/** 書くための薄い線と、区切りの濃い線。どちらも SVG の path。 */
interface Lines { light: string; dark: string }

const across = (y: number, from: number, to: number) => `M${from} ${round(y)}H${round(to)}`;
const down = (x: number, from: number, to: number) => `M${round(x)} ${round(from)}V${round(to)}`;
/** 線の中心を画素の中心へ置く。境目に置くと 2 画素に薄くにじむ。 */
const round = (value: number) => Math.floor(value) + .5;

function rules(from: number, to: number, left: number, right: number, spacing = RULED_SPACING_PX) {
  const lines: string[] = [];
  for (let y = from + spacing; y < to - spacing / 3; y += spacing) lines.push(across(y, left, right));
  return lines.join("");
}

/** 左に見出し、右に本文、下にまとめ。コーネル大学式の 3 つの欄。 */
function cornell({ width, height }: TemplateSheet): Lines {
  const top = 72, bottom = height * .8, cue = width * .28;
  return {
    light: rules(top, bottom, cue, width) + rules(bottom, height, 0, width),
    dark: across(top, 0, width) + across(bottom, 0, width) + down(cue, top, bottom),
  };
}

function halves({ width, height }: TemplateSheet): Lines {
  const top = 72;
  return { light: rules(top, height, 0, width), dark: across(top, 0, width) + down(width / 2, top, height) };
}

function checklist({ width, height }: TemplateSheet): Lines {
  const top = 72, row = 42, box = 17, left = 56;
  let light = "", dark = across(top, 0, width);
  for (let y = top + row; y < height - row / 2; y += row) {
    light += across(y, left + box + 16, width - left);
    dark += `M${left}.5 ${round(y - box - 6)}h${box}v${box}h-${box}z`;
  }
  return { light, dark };
}

/** 五線を 1 段ずつ、書き込みの余白をはさんで並べる。 */
function staff({ width, height }: TemplateSheet): Lines {
  const gap = 9, part = gap * 4, step = part + 58, side = 48;
  let dark = "";
  for (let y = 78; y + part < height - 40; y += step) for (let i = 0; i < 5; i++) dark += across(y + i * gap, side, width - side);
  return { light: "", dark };
}

export function paperTemplateUrl(template: PageTemplate, sheet: TemplateSheet): string {
  return 'url("' + paperTemplateImage(template, sheet) + '")';
}

export function paperTemplateImage(template: PageTemplate, sheet: TemplateSheet): string {
  // Custom pages have no upper limit. Bound the number of rules even for an oversized imported sheet.
  if (sheet.height > 32768) sheet = { ...sheet, height: 32768 };
  const { light, dark } = TEMPLATES[template](sheet);
  const { width, height, stroke = 1 } = sheet;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" stroke="#555" stroke-width="${stroke}">`
    + `<path stroke-opacity=".24" d="${light}"/><path stroke-opacity=".5" d="${dark}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
