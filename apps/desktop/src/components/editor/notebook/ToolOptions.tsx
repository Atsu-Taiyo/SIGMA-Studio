import { ChevronDown, Ellipsis, Minus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { createElement, useMemo } from "react";
import { firstFigures, moreFigures, type FigureChoice } from "./figure-tools";
import type { InkPreferences } from "./ink-preferences";

type Change = (next: Partial<InkPreferences>) => void;

function FigureButton({ figure: { command, label, icon }, preferences: { shape }, change }: { figure: FigureChoice; preferences: InkPreferences; change: Change }) {
  return <Button tone="ghost" iconOnly className="notebook-figure" aria-label={label} title={label} aria-pressed={command === shape.command}
    onClick={() => change({ shape: { ...shape, command } })}>{createElement(icon, { size: 20, strokeWidth: 1.8 })}</Button>;
}
function useFigures() {
  const t = useT("shape"), axes = useT("editor")("notebook.axes");
  return useMemo(() => ({ first: firstFigures(t, axes), more: moreFigures(t) }), [t, axes]);
}
/**
 * The figures needed most, and one button for the rest. A figure which was chosen there takes the place of its dots.
 * `folded`: only the figure in hand, which opens all of them.
 */
export function FigureChoices({ preferences, change, more, folded }: { preferences: InkPreferences; change: Change; more(): void; folded?: boolean }) {
  const t = useT("editor"), figures = useFigures(), { command } = preferences.shape;
  const other = figures.more.flatMap(group => group.items).find(item => item.command === command);
  if (folded) {
    const now = other ?? figures.first.find(item => item.command === command)!, label = t("notebook.figureKind", { name: now.label });
    return <Button tone="ghost" iconOnly className="notebook-folded" aria-label={label} title={label} onClick={more}>
      {createElement(now.icon, { size: 18, strokeWidth: 1.8 })}<ChevronDown size={14}/></Button>;
  }
  return <>
    {figures.first.map(figure => <FigureButton key={figure.command} figure={figure} preferences={preferences} change={change}/>)}
    <Button tone="ghost" iconOnly className="notebook-figure" aria-label={t("notebook.moreFigures")} title={other?.label ?? t("notebook.moreFigures")}
      aria-pressed={!!other} onClick={more}>{createElement(other?.icon ?? Ellipsis, { size: 20, strokeWidth: 1.8 })}</Button>
  </>;
}

/** The other figures, in the groups of the editor of the material, and solid or dashed lines. `all`: those needed most as well. */
export function FigureOptions({ preferences, change, all }: { preferences: InkPreferences; change: Change; all?: boolean }) {
  const t = useT("editor"), figures = useFigures(), { shape } = preferences;
  return <>
    {all && <div className="notebook-figures"><div>{figures.first.map(figure => <FigureButton key={figure.command} figure={figure} preferences={preferences} change={change}/>)}</div></div>}
    {figures.more.map(group => <div key={group.id} className="notebook-figures" role="group" aria-label={group.label || undefined}>
      {group.label && <span>{group.label}</span>}
      <div>{group.items.map(figure => <FigureButton key={figure.command} figure={figure} preferences={preferences} change={change}/>)}</div>
    </div>)}
    <hr/>
    <div className="notebook-kinds">{([["solid", t("notebook.solidLine"), Minus], ["dashed", t("notebook.dashedLine"), Ellipsis]] as const).map(([dash, label, Icon]) =>
      <Button key={dash} tone="ghost" className="notebook-kind" aria-pressed={shape.dash === dash} onClick={() => change({ shape: { ...shape, dash } })}>
        <Icon size={18}/>{label}</Button>)}</div>
  </>;
}
