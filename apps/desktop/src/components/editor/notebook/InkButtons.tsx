import type { Ref } from "react";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useT } from "@/lib/i18n/react";
import type { DrawingTool } from "./ink-preferences";

export function ColorButton({ value, label, selected, disabled, choose }: { value: string; label: string; selected: boolean; disabled?: boolean; choose(): void }) {
  return <Button tone="ghost" iconOnly className="notebook-color" disabled={disabled} aria-label={label} title={label}
    aria-pressed={selected} onClick={choose}><span style={{ background: value }}/></Button>;
}

export function WidthButton({ palette, value, selected, choose, expanded, ref }: {
  palette: DrawingTool; value: number; selected: boolean; choose(): void;
  /** Whether its fine setting is open, where a second press opens that. */
  expanded?: boolean; ref?: Ref<HTMLButtonElement>;
}) {
  const t = useT("editor");
  const height = palette === "pen" ? Math.max(1, value) : Math.max(3, value / 3);
  return <Button tone="ghost" iconOnly ref={ref} className="notebook-size" aria-label={t("notebook.width", { value })}
    aria-pressed={selected} aria-expanded={expanded} onClick={choose}><span style={{ height: Math.min(8, height) }}/></Button>;
}

/** "＋" in a dotted ring, after the colors: the place of one more. */
export function AddColorButton({ label, ...props }: Omit<ButtonProps, "children" | "tone" | "className"> & { label: string; ref?: Ref<HTMLButtonElement> }) {
  return <Button {...props} tone="ghost" iconOnly className="notebook-add-color" aria-label={label} title={label}><span><Icon name="plus" size={14}/></span></Button>;
}
