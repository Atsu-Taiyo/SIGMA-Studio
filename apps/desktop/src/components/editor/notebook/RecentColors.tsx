import { useState } from "react";
import { useT } from "@/lib/i18n/react";
import { DEFAULT_SIMPLE_COLORS } from "../ColorPalette";
import styles from "./FormatPanel.module.css";
import { ColorButton } from "./InkButtons";

const SIMPLE: readonly string[] = DEFAULT_SIMPLE_COLORS;

/** The colors chosen last, in a panel. They keep their places while they are seen, so that no button moves away under the finger. */
export function Recent({ colors, current, choose }: { colors: readonly string[]; current: string | null; choose(color: string): void }) {
  const t = useT("editor"), name = t("notebook.recentColors");
  const [shown] = useState(() => {
    const own = current?.toLowerCase();
    return own && /^#[0-9a-f]{6}$/.test(own) && !colors.includes(own) && !SIMPLE.includes(own) ? [own, ...colors] : colors;
  });
  if (!colors.length) return null;
  return <div className={styles.recent}><span>{name}</span><div role="group" aria-label={name}>{shown.map((value, i) =>
    <ColorButton key={value} value={value} label={`${name} ${i + 1}`} selected={value === current?.toLowerCase()} choose={() => choose(value)}/>)}</div></div>;
}
