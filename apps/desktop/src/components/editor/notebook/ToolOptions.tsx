import { useMemo, type ComponentProps, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import { useT } from "@/lib/i18n/react";
import { ShapeGalleryMenu } from "../shape-gallery-menu";
import { figureSections, figuresOf, firstFigures, isFigureCommand } from "./figure-tools";
import type { InkPreferences } from "./ink-preferences";

interface FigureProps { preferences: InkPreferences; change(next: Partial<InkPreferences>): void }
/** The button which opens the list of all figures, and whether the list is open. */
export interface FigureListControl { anchor: RefObject<HTMLButtonElement | null>; open: boolean; toggle(): void }

/** What the tool draws: `sections` for its list, `all` one after the other, and `first` the ones needed most. The graph is called what it is called where one is inserted. */
export function useFigures() {
  const t = useT("shape"), graph = useIconName()("graph");
  return useMemo(() => { const sections = figureSections(t, graph), all = figuresOf(sections); return { sections, all, first: firstFigures(all) }; }, [t, graph]);
}

/**
 * The figures needed most, and one button for all of them. One which was chosen there takes the place of its dots.
 * `folded`: only the figure in hand, which opens the list as well.
 */
export function FigureChoices({ preferences: { shape }, change, list, folded }: FigureProps & { list: FigureListControl; folded?: boolean }) {
  const t = useT("editor"), { all, first } = useFigures(), now = all.find(figure => figure.command === shape.command)!;
  const opens = { ref: list.anchor, "aria-haspopup": "menu", "aria-expanded": list.open, onClick: list.toggle } as const;
  if (folded) {
    const label = t("notebook.figureKind", { name: now.label });
    return <Button tone="ghost" iconOnly className="notebook-folded" aria-label={label} title={label} {...opens}>
      <Icon picture={now.icon} size={18}/><Icon name="openDown" size={14}/></Button>;
  }
  const other = first.includes(now) ? undefined : now;
  return <>
    {first.map(({ command, label, icon }) => <Button key={command} tone="ghost" iconOnly className="notebook-figure" aria-label={label} title={label}
      aria-pressed={command === shape.command} onClick={() => change({ shape: { ...shape, command } })}><Icon picture={icon} size={18}/></Button>)}
    <Button tone="ghost" iconOnly className="notebook-figure" aria-label={t("notebook.moreFigures")} title={other?.label ?? t("notebook.moreFigures")}
      aria-pressed={!!other} {...opens}>{other ? <Icon picture={other.icon} size={18}/> : <Icon name="more" size={18}/>}</Button>
  </>;
}

/** All figures the tool has, in the list of the editor of the material. It opens from `anchorRef`, to its `side`, and stays where the islands are (`islandsRoom`). */
export function FigureList({ preferences: { shape }, change, open, anchorRef, side, close }: FigureProps & Pick<ComponentProps<typeof ShapeGalleryMenu>, "open" | "anchorRef" | "side"> & { close(): void }) {
  const t = useT("editor"), { sections } = useFigures();
  return <ShapeGalleryMenu open={open} anchorRef={anchorRef} side={side} label={t("notebook.moreFigures")} sections={sections} current={shape.command} iconSize={18}
    within={open ? document.querySelector(".notebook-islands") : undefined}
    onSelect={({ command }) => { if (isFigureCommand(command)) change({ shape: { ...shape, command } }); }} onClose={close}/>;
}
