import { useId, type Ref } from "react";
import { CircleDashed, Funnel, Highlighter, Pencil, PenLine, ScanLine, Shapes, Slash, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Radio } from "@/components/ui/Checkable";
import { SettingsRow, SettingsSection, Switch } from "@/components/ui/settings";
import { useT } from "@/lib/i18n/react";
import { ERASABLE, ERASER_SIZES, erasesOf, type Erasable, type EraserMode, type InkPreferences } from "./ink-preferences";

/** The parts of the eraser. The bar of the PC, the island, the arc beside the tip and the settings of the app have the same ones, and all of them read and change the same preferences. */
interface EraserProps { preferences: InkPreferences; change(next: Partial<InkPreferences>): void }

export const ERASER_MODE_ICONS: Record<EraserMode, LucideIcon> = { stroke: Slash, partial: CircleDashed };
export const ERASABLE_ICONS: Record<Erasable, LucideIcon> = { pen: PenLine, pencil: Pencil, highlighter: Highlighter, tape: ScanLine, shape: Shapes };
export function useErasableNames(): Record<Erasable, string> {
  const t = useT("editor");
  return { pen: t("notebook.pen"), pencil: t("notebook.pencil"), highlighter: t("notebook.highlighter"), tape: t("notebook.tape"), shape: t("notebook.shape") };
}

/** The size of the eraser, drawn as large as it is. With every kind off no size erases anything: a line goes through it, as through all that is off. */
export function EraserSize({ size, erases }: { size: number } & Pick<InkPreferences, "erases">) {
  return <span className="notebook-eraser-face" data-off={erasesOf(erases).takes === "none" ? "" : undefined} style={{ width: 4 + size * .75, height: 4 + size * .75 }}/>;
}
export function EraserSizes({ preferences, change }: EraserProps) {
  const t = useT("editor");
  return <>
    {ERASER_SIZES.map(size => <Button key={size} tone="ghost" iconOnly className="notebook-eraser-size" aria-label={t("notebook.eraserSize", { value: size })}
      title={t("notebook.eraserSize", { value: size })} aria-pressed={size === preferences.eraserSize} onClick={() => change({ eraserSize: size })}>
      <EraserSize size={size} erases={preferences.erases}/></Button>)}
  </>;
}

/** What the button of the settings is called: with kinds off, also what stays. */
export function useEraserSettingsName({ erases }: Pick<InkPreferences, "erases">): string {
  const t = useT("editor"), names = useErasableNames(), { off, takes } = erasesOf(erases);
  return takes === "all" ? t("notebook.eraserSettings") : takes === "none" ? t("notebook.eraserSettingsNone")
    : t("notebook.eraserSettingsSome", { names: off.map(kind => names[kind]).join(t("notebook.listComma")) });
}
/** Its picture: a funnel while the eraser passes some kinds by, so that the button alone tells it. */
export function EraserSettingsFace({ erases }: Pick<InkPreferences, "erases">) {
  return erasesOf(erases).takes === "all" ? <SlidersHorizontal size={18}/> : <Funnel size={18} fill="currentColor" style={{ color: "var(--text-primary)" }}/>;
}
export interface EraserSettingsControl { anchor: Ref<HTMLButtonElement>; open: boolean; toggle(): void }
/** Opens all that can be set of the eraser, beside its sizes. */
export function EraserSettingsButton({ preferences, control: { anchor, open, toggle } }: Pick<EraserProps, "preferences"> & { control: EraserSettingsControl }) {
  const name = useEraserSettingsName(preferences);
  return <Button ref={anchor} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={name} title={name}
    aria-haspopup="dialog" aria-expanded={open} onClick={toggle}><EraserSettingsFace erases={preferences.erases}/></Button>;
}

/** Everything of a page at once: the button for it, and in words what goes and what stays. */
export interface PageEraser { name: string; says: string[]; disabled: boolean; erase(): void }

/** How the eraser works and what it takes, each choice kept at once. `page`: what it can take of the page in sight, where there is one. */
export function EraserOptions({ preferences, change, page }: EraserProps & { page?: PageEraser }) {
  const t = useT("editor"), id = useId(), names = useErasableNames();
  const { eraser, erases, eraserReturns } = preferences, { takes } = erasesOf(erases);
  return <div className="notebook-eraser">
    <SettingsSection title={t("notebook.eraserMode")}>
      <div role="radiogroup" aria-label={t("notebook.eraserMode")}>
        {([["partial", t("notebook.erasePart"), t("notebook.erasePartHint")], ["stroke", t("notebook.eraseWhole"), t("notebook.eraseWholeHint")]] as const).map(([mode, name, says]) => { const Icon = ERASER_MODE_ICONS[mode];
          return <SettingsRow key={mode} icon={<Icon size={18}/>} label={<label htmlFor={id + mode}>{name}</label>} description={says}
            control={<Radio id={id + mode} name={id} checked={eraser === mode} onChange={() => change({ eraser: mode })}/>}/>; })}
      </div>
    </SettingsSection>
    <SettingsSection title={t("notebook.whatToErase")} actions={<Button tone="ghost" size="sm" disabled={takes === "all"}
      onClick={() => change({ erases: Object.fromEntries(ERASABLE.map(kind => [kind, true])) as Record<Erasable, boolean> })}>{t("notebook.eraseAll")}</Button>}>
      <div role="group" aria-label={t("notebook.whatToErase")}>
        {ERASABLE.map(kind => { const Icon = ERASABLE_ICONS[kind];
          return <SettingsRow key={kind} icon={<Icon size={18}/>} label={<label htmlFor={id + kind}>{names[kind]}</label>}
            control={<Switch id={id + kind} label={names[kind]} checked={erases[kind]} onCheckedChange={on => change({ erases: { ...erases, [kind]: on } })}/>}/>; })}
      </div>
      <p data-takes={takes}>{t(takes === "none" ? "notebook.erasesNothingHint" : "notebook.erasesHint")}</p>
    </SettingsSection>
    <SettingsSection>
      <SettingsRow label={<label htmlFor={id + "returns"}>{t("notebook.eraserReturns")}</label>}
        control={<Switch id={id + "returns"} label={t("notebook.eraserReturns")} checked={eraserReturns} onCheckedChange={eraserReturns => change({ eraserReturns })}/>}/>
    </SettingsSection>
    {page && <SettingsSection>
      <p>{page.says.map(sentence => <span key={sentence}>{sentence}</span>)}</p>
      <Button tone="danger" size="lg" disabled={page.disabled} onClick={page.erase}>{page.name}</Button>
    </SettingsSection>}
  </div>;
}
