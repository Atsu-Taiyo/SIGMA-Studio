import { CircleDashed, Highlighter, Lasso, Pencil, PenLine, PenTool, Slash, SquareDashed, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { chooseColor, chooseWidth, INK_COLORS, INK_WIDTHS, type DrawingTool, type InkChoices, type InkPreferences } from "./ink-preferences";

type Change = (next: Partial<InkPreferences>) => void;

export function ColorButton({ value, index, selected, choose }: { value: string; index: number; selected: boolean; choose(): void }) {
  const t = useT("editor");
  return <Button tone="ghost" iconOnly className="notebook-color" aria-label={t("notebook.color", { value: index + 1 })}
    aria-pressed={selected} onClick={choose}><span style={{ background: value, "--ink-color": value } as React.CSSProperties}/></Button>;
}
export function WidthButton({ tool, value, selected, choose }: { tool: DrawingTool; value: number; selected: boolean; choose(): void }) {
  const t = useT("editor");
  const height = tool === "pen" ? Math.max(1, value) : Math.max(3, value / 3);
  return <Button tone="ghost" iconOnly className="notebook-size" aria-label={t("notebook.width", { value })}
    aria-pressed={selected} onClick={choose}><span style={{ height, width: 22 }}/></Button>;
}

/** The three colors and widths beside the tool. */
export function QuickChoices({ tool, preferences, change }: { tool: DrawingTool; preferences: InkPreferences; change: Change }) {
  const current = preferences[tool];
  const set = (next: InkChoices) => change({ [tool]: next });
  return <>
    {current.colors.map((value, i) => <ColorButton key={value} value={value} index={INK_COLORS[tool].indexOf(value)}
      selected={i === current.color} choose={() => set({ ...current, color: i })}/>)}
    <i/>
    {current.widths.map((value, i) => <WidthButton key={value} tool={tool} value={value}
      selected={i === current.width} choose={() => set({ ...current, width: i })}/>)}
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

/** Everything about the selected tool. It opens when that tool is tapped again, and each choice applies at once. */
export function ToolOptions({ tool, preferences, change, tapes }: {
  tool: DrawingTool | "lasso"; preferences: InkPreferences; change: Change;
  tapes?: { open: boolean; toggle(): void };
}) {
  const t = useT("editor");
  if (tool === "lasso") return <div className="notebook-kinds"><Kinds items={[[false, t("notebook.freehand"), Lasso],
    [true, t("notebook.rectangle"), SquareDashed]] as const} value={preferences.rectangle} choose={rectangle => change({ rectangle })}/></div>;
  const current = preferences[tool];
  return <>
    {tool === "pen" && <div className="notebook-kinds"><Kinds items={[["pen", t("notebook.ballpoint"), PenLine], ["fountain", t("notebook.fountain"), PenTool],
      ["pencil", t("notebook.pencil"), Pencil]] as const} value={preferences.kind} choose={kind => change({ kind })}/></div>}
    <div className="notebook-swatches" data-count={INK_COLORS[tool].length}>{INK_COLORS[tool].map((value, i) => <ColorButton key={value} value={value} index={i}
      selected={value === current.colors[current.color]} choose={() => change({ [tool]: chooseColor(current, value) })}/>)}</div>
    <div className="notebook-swatches">{INK_WIDTHS[tool].map(value => <WidthButton key={value} tool={tool} value={value}
      selected={value === current.widths[current.width]} choose={() => change({ [tool]: chooseWidth(current, value) })}/>)}</div>
    {tapes && <Button tone="ghost" onClick={tapes.toggle}>{tapes.open ? t("notebook.cover") : t("notebook.reveal")}</Button>}
  </>;
}
