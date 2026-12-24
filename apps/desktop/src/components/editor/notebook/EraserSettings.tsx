import { useEffect, useId, useRef, useState, type Ref } from "react";
import { CircleDashed, Funnel, Highlighter, Pencil, PenLine, ScanLine, Shapes, Slash, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Radio } from "@/components/ui/Checkable";
import { SettingsRow, SettingsSection, Switch } from "@/components/ui/settings";
import { useT } from "@/lib/i18n/react";
import { FineSlider } from "./InkChoices";
import { ERASABLE, ERASER_RANGE, erasesOf, fineWidth, widthOf, type Erasable, type EraserMode, type InkPreferences } from "./ink-preferences";

/** The parts of the eraser. The bar of the PC, the island, the arc beside the tip and the settings of the app have the same ones, and all of them read and change the same preferences. */
interface EraserProps { preferences: InkPreferences; change(next: Partial<InkPreferences>): void }

export const ERASER_MODE_ICONS: Record<EraserMode, LucideIcon> = { stroke: Slash, partial: CircleDashed };
export const ERASABLE_ICONS: Record<Erasable, LucideIcon> = { pen: PenLine, pencil: Pencil, highlighter: Highlighter, tape: ScanLine, shape: Shapes };
export function useErasableNames(): Record<Erasable, string> {
  const t = useT("editor");
  return { pen: t("notebook.pen"), pencil: t("notebook.pencil"), highlighter: t("notebook.highlighter"), tape: t("notebook.tape"), shape: t("notebook.shape") };
}

/** The faces of the smallest and of the largest size. Twice the size is the same step larger everywhere between them, so that each can be told from the next. */
const FACE = { min: 8, max: 30 };
/** The face of a size. With every kind off no size erases anything: a line goes through it, as through all that is off. */
export function EraserSize({ size, erases }: { size: number } & Pick<InkPreferences, "erases">) {
  const { min, max } = ERASER_RANGE, across = FACE.min + (FACE.max - FACE.min) * Math.log(size / min) / Math.log(max / min);
  return <span className="notebook-eraser-face" data-off={erasesOf(erases).takes === "none" ? "" : undefined} style={{ width: across, height: across }}/>;
}
/** The three sizes, or only the one in hand (`folded`). Where `fine` can be opened, the one in hand does that, as the width of a pen does. */
export function EraserSizes({ preferences: { eraserSize, erases }, change, folded, fine }: EraserProps & { folded?: boolean; fine?: EraserFine }) {
  const t = useT("editor");
  return eraserSize.widths.map((size, at) => {
    const chosen = at === eraserSize.at, name = t("notebook.eraserSize", { value: size });
    return (chosen || !folded) && <Button key={at} tone="ghost" iconOnly className="notebook-eraser-size" aria-label={name} title={name} aria-pressed={chosen}
      {...(chosen && fine && { ref: fine.anchor, "aria-expanded": fine.open })} onClick={() => { if (!chosen) change({ eraserSize: { ...eraserSize, at } }); else fine?.toggle(); }}>
      <EraserSize size={size} erases={erases}/></Button>;
  });
}
/** What sets the size in hand finely. */
interface EraserFine { anchor: Ref<HTMLButtonElement>; open: boolean; toggle(): void }

/** The size stays on the paper for this long after the slider has been let go: a short press on it is seen as well. */
const LINGERS_MS = 700;
/** The slider of the size in hand. While it is held, `show` is told where it is, and the settings it is in give way to the paper, all but the slider. */
export function EraserSlider({ preferences: { eraserSize }, change, show }: EraserProps & { show: ShowEraser }) {
  const t = useT("editor"), size = widthOf(eraserSize), slider = useRef<HTMLInputElement>(null);
  /** Held, or let go a moment ago. */
  const [held, hold] = useState<boolean>(), seen = held !== undefined;
  /** The finger, the pencil or the mouse which holds it. A hand which rests beside it ends nothing. */
  const holds = useRef<number>(undefined);
  useEffect(() => {
    if (!seen) return;
    show(slider.current!.getBoundingClientRect());
    return () => show();
  }, [seen, show]);
  useEffect(() => {
    if (held !== false) return;
    const timer = window.setTimeout(() => hold(undefined), LINGERS_MS);
    return () => window.clearTimeout(timer);
  }, [held, size]);
  useEffect(() => {
    if (!held) return;
    // Whatever ends it, the settings come back. Another button loses the focus as this is pressed, which ends nothing.
    const own = slider.current!, ends = ["pointerup", "pointercancel", "touchend", "touchcancel", "keyup", "blur"];
    const letGo = (e: Event) => { if (e instanceof PointerEvent ? e.pointerId === holds.current : e.target === own || e.target === window) hold(false); };
    const around = own.closest(".notebook-eraser")?.closest("[data-modal-backdrop], [data-toolbar-popover]");
    around?.setAttribute("data-aside", "");
    for (const end of ends) window.addEventListener(end, letGo, true);
    return () => {
      around?.removeAttribute("data-aside");
      for (const end of ends) window.removeEventListener(end, letGo, true);
    };
  }, [held]);
  return <FineSlider ref={slider} range={ERASER_RANGE} value={size} says={size} aria-label={t("notebook.fineEraser")}
    onChange={e => change({ eraserSize: fineWidth(eraserSize, Number(e.currentTarget.value)) })}
    onPointerDown={e => { holds.current = e.pointerId; hold(true); }} onKeyDown={e => { if (/^(Arrow|Page|Home|End)/.test(e.key)) hold(true); }}/>;
}
/** Shows the size in hand on the paper, clear of the slider at this place on the screen, or no longer. */
export type ShowEraser = (slider?: DOMRect) => void;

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
export interface EraserSettingsControl { anchor: Ref<HTMLButtonElement>; open: boolean; toggle(): void; show: ShowEraser }
/** Opens all that can be set of the eraser, beside its sizes. */
export function EraserSettingsButton({ preferences, control: { anchor, open, toggle } }: Pick<EraserProps, "preferences"> & { control: EraserSettingsControl }) {
  const name = useEraserSettingsName(preferences);
  return <Button ref={anchor} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={name} title={name}
    aria-haspopup="dialog" aria-expanded={open} onClick={toggle}><EraserSettingsFace erases={preferences.erases}/></Button>;
}

/** Everything of a page at once: the button for it, and in words what goes and what stays. */
export interface PageEraser { name: string; says: string[]; disabled: boolean; erase(): void }

/** How large the eraser is, how it works and what it takes, each choice kept at once. `page`: what it can take of the page in sight, where there is one. */
export function EraserOptions({ preferences, change, show, page }: EraserProps & { show: ShowEraser; page?: PageEraser }) {
  const t = useT("editor"), id = useId(), names = useErasableNames();
  const { eraser, erases, eraserReturns } = preferences, { takes } = erasesOf(erases);
  return <div className="notebook-eraser">
    <SettingsSection title={t("notebook.eraserSizes")} actions={<EraserSizes preferences={preferences} change={change}/>}>
      <EraserSlider preferences={preferences} change={change} show={show}/>
    </SettingsSection>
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
