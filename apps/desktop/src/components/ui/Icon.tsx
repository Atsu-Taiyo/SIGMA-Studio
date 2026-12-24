import { ICONS, type IconName } from "./icons";

/** 14: 小さい操作、16: ふつう・メニューの項目、18: 道具の行 (DESIGN.md > Shapes)。線の太さは Lucide の既定の 2 で、変えられない。 */
export type IconSize = 14 | 16 | 18;

/** 操作や物の絵。どの絵にするかは `icons.ts` の1つの表が決め、大きさは3段階から選ぶ。読み上げない飾りなので、言葉はボタンや項目が持つ。 */
export function Icon({ name, size = 16 }: { name: IconName; size?: IconSize }) {
  const Picture = ICONS[name].picture;
  return <Picture size={size} {...("filled" in ICONS[name] && { fill: "currentColor" })} />;
}
