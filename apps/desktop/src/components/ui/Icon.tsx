"use client";

import { useCallback, type SVGAttributes } from "react";
import type { LucideIcon } from "lucide-react";
import { useAppLocale } from "@/lib/i18n/react";
import { iconName, ICONS, type IconName, type NamedIcon } from "./icons";

/** 14: 小さい操作、16: ふつう・メニューの項目、18: 道具の行 (DESIGN.md > Shapes)。線の太さは Lucide の既定の 2 で、変えられない。 */
export type IconSize = 14 | 16 | 18;

export type IconProps = Pick<SVGAttributes<SVGSVGElement>, "className" | "color" | "aria-label"> & {
  size?: IconSize;
  /** 中を塗る。ブックマークのように、付いている印にする。 */
  filled?: boolean;
} & (
  /** 何の操作、何の物か (`icons.ts`)。 */
  | { name: IconName; picture?: never }
  /** 図形の種類の一覧 (`shape-gallery.tsx`) のように、一覧が自分で持つ絵。大きさと線の太さだけをここでそろえる。 */
  | { name?: never; picture: LucideIcon }
);

/** 操作や物の絵。どの絵にするかは `icons.ts` の1つの表が決め、大きさは3段階から選ぶ。`aria-label` を渡さなければ、読み上げない飾りになる。 */
export function Icon({ name, picture, size = 16, filled = name !== undefined && "filled" in ICONS[name], ...rest }: IconProps) {
  const Picture = picture ?? ICONS[name].picture;
  return <Picture size={size} {...(filled && { fill: "currentColor" })} {...rest} />;
}

/** 絵の名前を引く。文字を付けないボタンの `aria-label`・`title` と、メニューの項目の言葉に使う。 */
export function useIconName(): (name: NamedIcon) => string {
  const locale = useAppLocale();
  return useCallback((name) => iconName(name, locale), [locale]);
}
