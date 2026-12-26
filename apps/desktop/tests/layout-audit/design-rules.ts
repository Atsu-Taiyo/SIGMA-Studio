import { readFileSync } from "node:fs";
import path from "node:path";
import { load } from "js-yaml";
import { valueRules } from "../../eslint/design-system.mjs";

/**
 * The numbers the screen detector holds the app to. None are invented here: each comes from
 * `DESIGN.md` (its token front matter and the sentences of its body) or from the `design-system/*`
 * lint rules, so a change to either moves the detector with it. Spacing and radius tokens are read
 * again from the running app's `:root` (the CSS is the source of truth, DESIGN.md says).
 */
export interface ScreenRules {
  /** DESIGN.md > Typography, as the `font-size-scale` lint rule holds it. */
  fontSizes: number[];
  /** DESIGN.md > Layout > Spacing Scale tokens. Filled from `:root` in the page. */
  spacingTokens: Record<string, number>;
  /** Lengths written directly that `spacing-token` lets through (`-2px〜2px`). */
  spacingHairlinePx: number;
  /** DESIGN.md > Shapes tokens. Filled from `:root` in the page. */
  radiusTokens: Record<string, number>;
  /** `calc(var(--radius-…) - Npx)` with N up to this, for nested surfaces. */
  radiusInsetPx: number;
  /** Corner radii DESIGN.md gives single components (toolbar group 8px, toast 12px). */
  componentRadii: number[];
  /** Shared `Button` heights by `data-size` (DESIGN.md > Components > Buttons). */
  buttonHeights: Record<string, number>;
  /** Shared `SearchField` heights by `data-size` (DESIGN.md > Components > Search Fields). */
  searchFieldHeights: Record<string, number>;
  /** Dialog widths by `data-size` (DESIGN.md > Components > Dialogs, `content-width-*`). */
  dialogWidths: Record<string, number>;
  /** Every control height DESIGN.md names (buttons, tool buttons, search fields, rows, tabs). */
  controlHeights: number[];
  /** Lucide icon sizes (DESIGN.md > Checks: `icon-scale`). */
  iconSizes: number[];
  /** The one exception: the mark of an empty screen (`EmptyState`). */
  emptyStateIconPx: number;
  /** Optical correction DESIGN.md allows when aligning (2px). */
  opticalPx: number;
}

export const REPO_ROOT = path.resolve(__dirname, "../../../..");
const DESIGN_FILE = path.join(REPO_ROOT, "DESIGN.md");

type FrontMatter = {
  spacing: Record<string, string>;
  rounded: Record<string, string>;
  components: Record<string, { height?: string; size?: string; rounded?: string; width?: string }>;
};

const px = (value: string | undefined) => (value && /^-?\d+(\.\d+)?px$/.test(value) ? Number.parseFloat(value) : undefined);

function match(text: string, pattern: RegExp, what: string): RegExpExecArray {
  const found = pattern.exec(text);
  if (!found) throw new Error(`DESIGN.md no longer states ${what} (${pattern}); update the layout audit's reader`);
  return found;
}

export function readScreenRules(design = readFileSync(DESIGN_FILE, "utf8")): ScreenRules {
  const front = load(design.split(/^---$/m)[1]!) as FrontMatter;
  const body = design.slice(design.indexOf("---", 4) + 3);
  const fontSizeRule = valueRules["font-size-scale"] as { meta?: { defaultOptions?: [{ scale: number[] }] }; defaultOptions?: [{ scale: number[] }] };
  const fontSizes = (fontSizeRule.meta?.defaultOptions ?? fontSizeRule.defaultOptions)?.[0]?.scale;
  if (!fontSizes?.length) throw new Error("the font-size-scale lint rule has no scale");

  const spacingTokens = Object.fromEntries(Object.entries(front.spacing).filter(([name]) => !name.startsWith("content-width")).map(([name, value]) => [name, px(value)!]));
  const radiusTokens = Object.fromEntries(Object.entries(front.rounded).map(([name, value]) => [name, px(value)!]));
  const hairline = match(body, /`-(\d+)px〜(\d+)px` \(境界線と光学補正\)/, "the spacing hairline");
  const inset = match(body, /`calc\(var\(--…\) - Npx\)` \(N は 0〜(\d+)\)/, "the radius inset");
  const buttons = match(body, /高さは `sm` (\d+)px・`md` (\d+)px・`lg` (\d+)px/, "the Button heights");
  const xs = match(body, /アイコンだけのボタンには `xs` \((\d+)px\)/, "the xs icon button");
  const search = match(body, /`lg` \((\d+)px\)、ダイアログの道具列は `md` \((\d+)px、既定\)、メニュー・ポップオーバー・サイドバーは `sm` \((\d+)px\)/, "the SearchField heights");
  const icons = match(body, /`icon-scale` \| Lucide のアイコンの ([\d・]+) 以外の `size`/, "the icon sizes");
  const emptyIcon = match(body, /例外は空の画面の印 \((\d+)px\)/, "the empty-state icon");
  const optical = match(body, /`(\d+)px` はアイコンや文字の光学補正に使う/, "the optical correction");

  const componentRadii = Object.values(front.components).map((component) => px(component.rounded)).filter((value): value is number => value !== undefined);
  const dialogWidths = Object.fromEntries(["sm", "md", "lg", "xl"].map((size) => [size, px(front.spacing[`content-width-${size}`])!]));
  const buttonHeights = { xs: Number(xs[1]), sm: Number(buttons[1]), md: Number(buttons[2]), lg: Number(buttons[3]) };
  const searchFieldHeights = { lg: Number(search[1]), md: Number(search[2]), sm: Number(search[3]) };
  const named = Object.values(front.components).flatMap((component) => [px(component.height), px(component.size)]).filter((value): value is number => value !== undefined && value >= 20);
  const toolSmall = match(body, /小さいもの \((\d+)px\) は `tool-sm`/, "the small tool button");
  const controlHeights = [...new Set([...named, ...Object.values(buttonHeights), ...Object.values(searchFieldHeights), Number(toolSmall[1])])].sort((a, b) => a - b);
  const iconSizes = icons[1]!.split("・").map(Number);

  return {
    fontSizes,
    spacingTokens,
    spacingHairlinePx: Math.max(Number(hairline[1]), Number(hairline[2])),
    radiusTokens,
    radiusInsetPx: Number(inset[1]),
    componentRadii: [...new Set(componentRadii)].sort((a, b) => a - b),
    buttonHeights,
    searchFieldHeights,
    dialogWidths,
    controlHeights,
    iconSizes,
    emptyStateIconPx: Number(emptyIcon[1]),
    opticalPx: Number(optical[1]),
  };
}

/** Where each rule is written, for the report. */
export const RULE_SOURCES: Record<string, string> = {
  "font-size-scale": "DESIGN.md > Typography (lint: design-system/font-size-scale)",
  "spacing-scale": "DESIGN.md > Layout > Spacing Scale (lint: design-system/spacing-token)",
  "radius-scale": "DESIGN.md > Shapes (lint: design-system/radius-token)",
  "icon-size": "DESIGN.md > Shapes / Checks (lint: design-system/icon-scale, 14・16・18px)",
  "button-height": "DESIGN.md > Components > Buttons (sm 30 / md 34 / lg 40, xs 24)",
  "search-field-height": "DESIGN.md > Components > Search Fields (sm 34 / md 36 / lg 42)",
  "dialog-width": "DESIGN.md > Components > Dialogs (content-width-sm/md/lg/xl)",
  "control-height": "DESIGN.md front matter components (heights and sizes)",
  "row-align": "DESIGN.md > Overview 7 (同じ種類の…文字の位置を揃える) / Shapes (アイコンは文字と視覚的な中心を合わせる)",
  "row-size-mismatch": "DESIGN.md > Overview 7 (同じ種類のカード・行・ボタンは…揃える)",
  "text-clipped": "DESIGN.md > Typography > Overflow (はみ出させない / Overflow Fade)",
  "text-spill": "DESIGN.md > Typography > Overflow (ボタンやパネルからはみ出させない)",
  "outside-window": "DESIGN.md > Components > Menus And Popovers / Dialogs (面は画面に収める)",
  "overlap": "DESIGN.md > Overview 6・7 (開示しても周囲を動かさない / 整った面)",
  "frame-edge": "MISS.md (枠片は領域ごとに描き、切れ目の辺は描かない) / docs/design-rules.md 改ページ",
  "pagination": "MISS.md / docs/design-rules.md (自動改ページは溢れた行だけを送る、行は切れない・1回だけ見える)",
  "content-overflow": "docs/design-rules.md 改ページ (本文・枠の中身は段と枠の内側に収まる)",
  "content-overlap": "docs/pdf-parity-architecture.md (行・数式・図が重ならない)",
  "pdf-parity": "docs/pdf-parity-architecture.md / tests/electron/pdf-parity-metrics.ts PAGE_PARITY_THRESHOLDS",
  "pdf-page-count": "docs/pdf-parity-architecture.md (編集画面と PDF のページ数は同じ)",
};
