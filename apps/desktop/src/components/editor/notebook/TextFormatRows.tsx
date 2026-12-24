import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import { Segmented } from "@/components/ui/Segmented";
import { Stepper } from "@/components/ui/Stepper";
import { MAX_LINE_HEIGHT, MIN_LINE_HEIGHT, normalizeLineHeight, stepLineHeight } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { ColorPalette } from "../ColorPalette";
import { BLOCK_STYLE_OPTIONS, LINE_HEIGHT_OPTIONS, TEXT_ALIGN_OPTIONS } from "../editor-shell/constants";
import { FontFamilyMenuContent } from "../editor-shell/FontFamilyMenuContent";
import { BoxedTextIcon } from "../editor-shell/formatting-icons";
import { FONT_SIZE_PRESETS, formatFontSize } from "../editor-shell/selection-toolbar/text-model";
import { BoxedTextSettings } from "../editor-shell/selection-toolbar/BoxedTextSettings";
import { textBlockItems } from "../editor-shell/selection-toolbar/TextSelectionTools";
import { Recent } from "./RecentColors";
import styles from "./FormatPanel.module.css";
import type { TextFormat } from "./text-format";

/** All settings of a text in rows, or one of them with many choices in the place of the rows. */
export type TextPage = "all" | "font" | "size" | "lineHeight" | "color" | "background" | "boxed";

/** Above a setting which stands in the place of the rows: its name, and the way back to them. */
export function FormatPageHeader({ title, back }: { title: string; back(): void }) {
  const common = useT("common");
  return <header><Button tone="ghost" onClick={back}><Icon name="previous" size={14}/>{common("actions.back")}</Button><strong>{title}</strong></header>;
}

/**
 * What the toolbar of the editor of the material has for a text, for a finger. A page stays open after a choice, so
 * that another can be tried at once.
 */
export function TextFormatRows({ format: { text, lineHeight, setLineHeight }, page, open, recent, paragraph }: {
  format: TextFormat; page: TextPage; open(page: TextPage): void; recent: readonly string[];
  /** What else can be done with the part of the body which is written in: columns, a new page, its frame, to delete it. */
  paragraph?: () => void;
}) {
  const nameOf = useIconName(), chrome = useT("chrome");
  const { fontFamily: font } = text, off = !text.enabled, size = text.fontSize === null || text.fontSizeMixed ? "–" : formatFontSize(text.fontSize);
  const names: Record<TextPage, string> = {
    all: nameOf("format"), font: chrome("format.font.aria"), size: chrome("format.fontSize.aria"), lineHeight: chrome("format.lineHeight.label"),
    color: chrome("format.textColor.label"), background: chrome("format.backgroundColor.label"), boxed: chrome("format.boxedText.menu"),
  };

  if (page !== "all") {
    const current = page === "background" ? text.textBackgroundColor : text.textColor;
    const choose = (color: string | null) => { if (page === "background") text.setTextBackgroundColor(color); else if (color) text.setTextColor(color); };
    return <section className={styles.page} aria-label={names[page]}>
      <FormatPageHeader title={names[page]} back={() => open("all")}/>
      {page === "font" && <div className={"shape-menu font-family-menu " + styles.menu}><FontFamilyMenuContent font={font} onClose={() => {}} tablet/></div>}
      {page === "boxed" && <div className={"shape-menu boxed-text-menu " + styles.menu}><BoxedTextSettings text={text}/></div>}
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

  const list = (name: "size" | "lineHeight", value: string) => <Button tone="ghost" className={styles.value} disabled={off} aria-label={`${names[name]}: ${value}`} onClick={() => open(name)}>{value}</Button>;
  const sizeless = off || text.fontSize === null;
  const well = (name: "color" | "background", color: string | null, picture: ReactNode) => <Button className={styles.well} disabled={off} aria-label={names[name]} title={names[name]} onClick={() => open(name)}>
    {picture}<i style={color ? { background: color } : undefined}/></Button>;
  return <>
    <Button className={styles.font} disabled={off} aria-label={font.mixed ? chrome("format.font.mixed") : chrome("format.font.current", { name: font.label })}
      onClick={() => { font.setQuery(""); open("font"); }}><span style={{ fontFamily: font.value }}>{font.mixed ? "–" : font.label}</span><Icon name="next" size={14}/></Button>
    <div className={styles.row}>
      <Stepper label={names.size} less={chrome("format.fontSize.decrease")} more={chrome("format.fontSize.increase")} atLeast={sizeless} atMost={sizeless}
        onStep={text.stepFontSize}>{list("size", size)}</Stepper>
      {well("color", text.textColor || null, <span aria-hidden="true">A</span>)}
      {well("background", text.textBackgroundColor, <Icon name="textBackground"/>)}
    </div>
    <div className={styles.row}>
      {(["bold", "italic", "underline"] as const).map(mark =>
        <Button key={mark} disabled={off} aria-label={nameOf(mark)} title={nameOf(mark)} aria-pressed={text[mark]} onClick={() => text.toggleInline(mark)}><Icon name={mark}/></Button>)}
      <Button disabled={off} aria-label={names.boxed} title={names.boxed} aria-pressed={text.boxed} onClick={text.toggleBoxed}><BoxedTextIcon/></Button>
      <Button tone="ghost" iconOnly disabled={off} aria-label={chrome("format.boxedText.styles")} title={chrome("format.boxedText.styles")} onClick={() => open("boxed")}><Icon name="openDown" size={14}/></Button>
    </div>
    <Segmented fill role="group" aria-label={chrome("format.align.label")}>{TEXT_ALIGN_OPTIONS.map(({ value, icon }) => { const label = chrome(`format.align.${value}`);
      // eslint-disable-next-line design-system/use-icon-button -- 形は Segmented が持ち、中の選択肢は素の button で書く
      return <button key={value} type="button" disabled={!text.canAlign} aria-label={label} title={label} aria-pressed={text.canAlign && value === text.textAlign} onClick={() => text.applyTextAlign(value)}><Icon name={icon} size={18}/></button>; })}</Segmented>
    {setLineHeight && <div className={styles.row}><span>{names.lineHeight}</span>
      <Stepper label={names.lineHeight} less={chrome("format.lineHeight.decrease")} more={chrome("format.lineHeight.increase")}
        atLeast={off || lineHeight === String(MIN_LINE_HEIGHT)} atMost={off || lineHeight === String(MAX_LINE_HEIGHT)}
        onStep={by => setLineHeight(stepLineHeight(normalizeLineHeight(lineHeight) ?? "1", by > 0 ? "increase" : "decrease"))}>{list("lineHeight", lineHeight)}</Stepper></div>}
    {text.canBlockStructure && <div className={styles.row}>{textBlockItems(text, chrome).filter(({ id }) => id !== "fancybox" || text.canBlockStyle).map(({ id, label, on, run }) =>
      <Button key={id} tone="ghost" iconOnly aria-label={label} title={label} aria-pressed={on} onClick={run}><Icon name={id} size={18}/></Button>)}</div>}
    {text.canBlockStyle && <Segmented fill role="group" aria-label={chrome("format.blockStyle.aria")}>{BLOCK_STYLE_OPTIONS.map(value =>
      <button key={value} type="button" aria-pressed={value === text.blockStyle} onClick={() => text.applyBlockStyle(value)}>{chrome(`format.blockStyle.${value}`)}</button>)}</Segmented>}
    {paragraph && <Button tone="ghost" className={styles.other} onClick={paragraph}><Icon name="paragraphActions" size={14}/>{nameOf("paragraphActions")}</Button>}
  </>;
}
