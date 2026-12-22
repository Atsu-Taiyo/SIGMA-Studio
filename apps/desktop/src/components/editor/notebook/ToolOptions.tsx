import { CircleDashed, Ellipsis, Highlighter, Lasso, Pencil, PenLine, PenTool, Minus, Slash, SquareDashed, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { createElement, useMemo } from "react";
import { firstFigures, moreFigures, type FigureChoice } from "./figure-tools";
import { chooseColor, chooseWidth, INK_COLORS, INK_WIDTHS, type DrawingTool, type InkChoices, type InkPreferences } from "./ink-preferences";

type Change = (next: Partial<InkPreferences>) => void;

export function ColorButton({ value, index, selected, choose }: { value: string; index: number; selected: boolean; choose(): void }) {
  const t = useT("editor");
  return <Button tone="ghost" iconOnly className="notebook-color" aria-label={t("notebook.color", { value: index + 1 })}
    aria-pressed={selected} onClick={choose}><span style={{ background: value }}/></Button>;
}
export function WidthButton({ tool, value, selected, choose }: { tool: DrawingTool; value: number; selected: boolean; choose(): void }) {
  const t = useT("editor");
  const height = tool === "pen" ? Math.max(1, value) : Math.max(3, value / 3);
  return <Button tone="ghost" iconOnly className="notebook-size" aria-label={t("notebook.width", { value })}
    aria-pressed={selected} onClick={choose}><span style={{ height }}/></Button>;
}

/** The three colors and widths beside the tool. */
export function QuickChoices({ tool, preferences, change }: { tool: DrawingTool | "shape"; preferences: InkPreferences; change: Change }) {
  const current = preferences[tool], palette = tool === "shape" ? "pen" : tool;
  const set = (next: InkChoices) => change({ [tool]: { ...current, ...next } });
  return <>
    {current.colors.map((value, i) => <ColorButton key={value} value={value} index={INK_COLORS[palette].indexOf(value)}
      selected={i === current.color} choose={() => set({ ...current, color: i })}/>)}
    <i/>
    {current.widths.map((value, i) => <WidthButton key={value} tool={palette} value={value}
      selected={i === current.width} choose={() => set({ ...current, width: i })}/>)}
  </>;
}

function FigureButton({ figure: { command, label, icon }, preferences: { shape }, change }: { figure: FigureChoice; preferences: InkPreferences; change: Change }) {
  return <Button tone="ghost" iconOnly className="notebook-figure" aria-label={label} title={label} aria-pressed={command === shape.command}
    onClick={() => change({ shape: { ...shape, command } })}>{createElement(icon, { size: 18 })}</Button>;
}
function useFigures() {
  const t = useT("shape"), axes = useT("editor")("notebook.axes");
  return useMemo(() => ({ first: firstFigures(t, axes), more: moreFigures(t) }), [t, axes]);
}
/** The figures needed most, and one button for the rest. A figure which was chosen there takes the place of its dots. */
export function FigureChoices({ preferences, change, more }: { preferences: InkPreferences; change: Change; more(): void }) {
  const t = useT("editor"), figures = useFigures();
  const other = figures.more.flatMap(group => group.items).find(item => item.command === preferences.shape.command);
  return <>
    {figures.first.map(figure => <FigureButton key={figure.command} figure={figure} preferences={preferences} change={change}/>)}
    <Button tone="ghost" iconOnly className="notebook-figure" aria-label={t("notebook.moreFigures")} title={other?.label ?? t("notebook.moreFigures")}
      aria-pressed={!!other} onClick={more}>{createElement(other?.icon ?? Ellipsis, { size: 18 })}</Button>
    <i/>
    <QuickChoices tool="shape" preferences={preferences} change={change}/>
  </>;
}

function Kinds<T>({ items, value, choose }: { items: readonly (readonly [T, string, LucideIcon])[]; value: T; choose(value: T): void }) {
  return items.map(([id, label, Icon]) =>
    <Button key={label} tone="ghost" className="notebook-kind" aria-pressed={id === value} onClick={() => choose(id)}><Icon size={20} strokeWidth={1.8}/>{label}</Button>);
}

/** What the eraser takes. It stays in sight while the eraser is chosen: what disappears must not come as a surprise. */
export function EraserChoices({ preferences, change }: { preferences: InkPreferences; change: Change }) {
  const t = useT("editor");
  return <Kinds items={[["stroke", t("notebook.stroke"), Slash], ["partial", t("notebook.partial"), CircleDashed],
    ["highlight", t("notebook.lightOnly"), Highlighter]] as const} value={preferences.eraser} choose={eraser => change({ eraser })}/>;
}

/** The other figures, in the groups of the editor of the material, and all the colors, widths and dashes. */
function FigureOptions({ preferences, change }: { preferences: InkPreferences; change: Change }) {
  const t = useT("editor"), figures = useFigures(), { shape } = preferences;
  return <>
    {[{ id: "first", label: "", items: figures.first }, ...figures.more].map(group => <div key={group.id} className="notebook-figures" role="group" aria-label={group.label || undefined}>
      {group.label && <span>{group.label}</span>}
      <div>{group.items.map(figure => <FigureButton key={figure.command} figure={figure} preferences={preferences} change={change}/>)}</div>
    </div>)}
    <hr/>
    <Swatches tool="shape" preferences={preferences} change={change}/>
    <div className="notebook-kinds"><Kinds items={[["solid", t("notebook.solidLine"), Minus], ["dashed", t("notebook.dashedLine"), Ellipsis]] as const}
      value={shape.dash} choose={dash => change({ shape: { ...shape, dash } })}/></div>
  </>;
}
function Swatches({ tool, preferences, change }: { tool: DrawingTool | "shape"; preferences: InkPreferences; change: Change }) {
  const current = preferences[tool], palette = tool === "shape" ? "pen" : tool;
  const set = (next: InkChoices) => change({ [tool]: { ...current, ...next } });
  return <>
    <div className="notebook-swatches" data-count={INK_COLORS[palette].length}>{INK_COLORS[palette].map((value, i) => <ColorButton key={value} value={value} index={i}
      selected={value === current.colors[current.color]} choose={() => set(chooseColor(current, value))}/>)}</div>
    <div className="notebook-swatches">{INK_WIDTHS[palette].map(value => <WidthButton key={value} tool={palette} value={value}
      selected={value === current.widths[current.width]} choose={() => set(chooseWidth(current, value))}/>)}</div>
  </>;
}

/** Everything about the selected tool. It opens when that tool is tapped again, and each choice applies at once. */
export function ToolOptions({ tool, preferences, change, tapes }: {
  tool: DrawingTool | "lasso" | "shape"; preferences: InkPreferences; change: Change;
  tapes?: { open: boolean; toggle(): void };
}) {
  const t = useT("editor");
  if (tool === "lasso") return <div className="notebook-kinds"><Kinds items={[[false, t("notebook.freehand"), Lasso],
    [true, t("notebook.rectangle"), SquareDashed]] as const} value={preferences.rectangle} choose={rectangle => change({ rectangle })}/></div>;
  if (tool === "shape") return <FigureOptions preferences={preferences} change={change}/>;
  return <>
    {tool === "pen" && <div className="notebook-kinds"><Kinds items={[["pen", t("notebook.ballpoint"), PenLine], ["fountain", t("notebook.fountain"), PenTool],
      ["pencil", t("notebook.pencil"), Pencil]] as const} value={preferences.kind} choose={kind => change({ kind })}/></div>}
    <Swatches tool={tool} preferences={preferences} change={change}/>
    {tapes && <Button tone="ghost" onClick={tapes.toggle}>{tapes.open ? t("notebook.cover") : t("notebook.reveal")}</Button>}
  </>;
}
