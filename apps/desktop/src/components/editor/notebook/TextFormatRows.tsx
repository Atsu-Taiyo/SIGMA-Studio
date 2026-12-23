import type { ReactNode } from "react";
import { Bold, ChevronDown, ChevronLeft, ChevronRight, Highlighter, Italic, Minus, PanelTop, Plus, Underline } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { normalizeLineHeight, stepLineHeight } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { ColorPalette } from "../ColorPalette";
import { BLOCK_STYLE_OPTIONS, LINE_HEIGHT_OPTIONS, TEXT_ALIGN_OPTIONS } from "../editor-shell/constants";
import { FontFamilyMenuContent } from "../editor-shell/FontFamilyMenuContent";
import { BoxedTextIcon } from "../editor-shell/formatting-icons";
import { FONT_SIZE_PRESETS, formatFontSize } from "../editor-shell/selection-toolbar/text-model";
import { BoxedTextOptions, textBlockItems } from "../editor-shell/selection-toolbar/TextSelectionTools";
import { Recent } from "./FigureColors";
import styles from "./FormatPanel.module.css";
import type { TextFormat } from "./text-format";

/** All settings of a text in rows, or one of them with many choices in the place of the rows. */
export type TextPage = "all" | "font" | "size" | "lineHeight" | "color" | "background" | "boxed";

/** Above a setting which stands in the place of the rows: its name, and the way back to them. */
export function FormatPageHeader({ title, back }: { title: string; back(): void }) {
  const common = useT("common");
  return <header><Button tone="ghost" onClick={back}><ChevronLeft size={18}/>{common("actions.back")}</Button><strong>{title}</strong></header>;
}

/**
 * What the toolbar of the editor of the material has for a text, for a finger. A page stays open after a choice, so
 * that another can be tried at once.
 */
export function TextFormatRows({ format: { text, lineHeight, setLineHeight }, page, open, recent, ribbon }: {
  format: TextFormat; page: TextPage; open(page: TextPage): void; recent: readonly string[];
  /** The whole ribbon of the editor, for everything else. Left out where it knows nothing of the text. */
  ribbon?: () => void;
}) {
  const t = useT("editor"), chrome = useT("chrome");
  const { fontFamily: font } = text, off = !text.enabled, size = text.fontSize === null || text.fontSizeMixed ? "–" : formatFontSize(text.fontSize);
  const names: Record<TextPage, string> = {
    all: t("notebook.format"), font: chrome("format.font.aria"), size: chrome("format.fontSize.aria"), lineHeight: chrome("format.lineHeight.label"),
    color: chrome("format.textColor.label"), background: chrome("format.backgroundColor.label"), boxed: chrome("format.boxedText.menu"),
  };

  if (page !== "all") {
    const current = page === "background" ? text.textBackgroundColor : text.textColor;
    const choose = (color: string | null) => { if (page === "background") text.setTextBackgroundColor(color); else if (color) text.setTextColor(color); };
    return <section className={styles.page} aria-label={names[page]}>
      <FormatPageHeader title={names[page]} back={() => open("all")}/>
      {page === "font" && <div className={"shape-menu font-family-menu " + styles.menu}><FontFamilyMenuContent font={font} onClose={() => {}} tablet/></div>}
      {page === "boxed" && <div className={"shape-menu boxed-text-menu " + styles.menu}><BoxedTextOptions text={text}/></div>}
      {page === "size" && <div className={styles.values}>{FONT_SIZE_PRESETS.map(value =>
        <Button key={value} tone="ghost" aria-pressed={size === formatFontSize(value)} onClick={() => text.setFontSize(value)}>{value}</Button>)}</div>}
      {page === "lineHeight" && <div className={styles.values}>{LINE_HEIGHT_OPTIONS.map(({ value }) =>
        <Button key={value} tone="ghost" aria-pressed={value === lineHeight} onClick={() => setLineHeight?.(value)}>{value}</Button>)}</div>}
      {(page === "color" || page === "background") && <>
        <Recent colors={recent} current={current} choose={choose}/>
        <ColorPalette value={current} className={styles.palette} allowTransparent={page === "background"} transparentLabel={chrome("format.backgroundColor.transparent")} onChange={choose}/>
      </>}
    </section>;
  }

  const stepper = (name: "size" | "lineHeight", value: string, step: (up: boolean) => void, fixed = off) => <div className={styles.stepper} role="group" aria-label={names[name]}>
    <Button tone="ghost" iconOnly disabled={fixed} aria-label={chrome(name === "size" ? "format.fontSize.decrease" : "format.lineHeight.decrease")} onClick={() => step(false)}><Minus size={18}/></Button>
    <Button tone="ghost" disabled={off} aria-label={`${names[name]}: ${value}`} onClick={() => open(name)}>{value}</Button>
    <Button tone="ghost" iconOnly disabled={fixed} aria-label={chrome(name === "size" ? "format.fontSize.increase" : "format.lineHeight.increase")} onClick={() => step(true)}><Plus size={18}/></Button>
  </div>;
  const well = (name: "color" | "background", color: string | null, picture: ReactNode) => <Button className={styles.well} disabled={off} aria-label={names[name]} title={names[name]} onClick={() => open(name)}>
    {picture}<i style={color ? { background: color } : undefined}/></Button>;
  return <>
    <Button className={styles.font} disabled={off} aria-label={font.mixed ? chrome("format.font.mixed") : chrome("format.font.current", { name: font.label })}
      onClick={() => { font.setQuery(""); open("font"); }}><span style={{ fontFamily: font.value }}>{font.mixed ? "–" : font.label}</span><ChevronRight size={16}/></Button>
    <div className={styles.row}>
      {stepper("size", size, up => text.stepFontSize(up ? 1 : -1), off || text.fontSize === null)}
      {well("color", text.textColor || null, <span aria-hidden="true">A</span>)}
      {well("background", text.textBackgroundColor, <Highlighter size={18}/>)}
    </div>
    <div className={styles.row}>
      {([["bold", Bold], ["italic", Italic], ["underline", Underline]] as const).map(([mark, Icon]) =>
        <Button key={mark} disabled={off} aria-label={t(`notebook.${mark}`)} title={t(`notebook.${mark}`)} aria-pressed={text[mark]} onClick={() => text.toggleInline(mark)}><Icon size={18}/></Button>)}
      <Button disabled={off} aria-label={names.boxed} title={names.boxed} aria-pressed={text.boxed} onClick={text.toggleBoxed}><BoxedTextIcon/></Button>
      <Button tone="ghost" iconOnly disabled={off} aria-label={chrome("format.boxedText.styles")} title={chrome("format.boxedText.styles")} onClick={() => open("boxed")}><ChevronDown size={18}/></Button>
    </div>
    <Segmented fill role="group" aria-label={chrome("format.align.label")}>{TEXT_ALIGN_OPTIONS.map(({ value, icon: Icon }) => { const label = chrome(`format.align.${value}`);
      return <button key={value} type="button" disabled={!text.canAlign} aria-label={label} title={label} aria-pressed={text.canAlign && value === text.textAlign} onClick={() => text.applyTextAlign(value)}><Icon size={18}/></button>; })}</Segmented>
    {setLineHeight && <div className={styles.row}><span>{names.lineHeight}</span>
      {stepper("lineHeight", lineHeight, up => setLineHeight(stepLineHeight(normalizeLineHeight(lineHeight) ?? "1", up ? "increase" : "decrease")))}</div>}
    {text.canBlockStructure && <div className={styles.row}>{textBlockItems(text, chrome).filter(({ id }) => id !== "fancybox" || text.canBlockStyle).map(({ id, icon: Icon, label, on, run }) =>
      <Button key={id} tone="ghost" iconOnly aria-label={label} title={label} aria-pressed={on} onClick={run}><Icon size={18}/></Button>)}</div>}
    {text.canBlockStyle && <Segmented fill role="group" aria-label={chrome("format.blockStyle.aria")}>{BLOCK_STYLE_OPTIONS.map(value =>
      <button key={value} type="button" aria-pressed={value === text.blockStyle} onClick={() => text.applyBlockStyle(value)}>{chrome(`format.blockStyle.${value}`)}</button>)}</Segmented>}
    {ribbon && <Button tone="ghost" className={styles.other} onClick={ribbon}><PanelTop size={18}/>{t("notebook.ribbon")}</Button>}
  </>;
}
