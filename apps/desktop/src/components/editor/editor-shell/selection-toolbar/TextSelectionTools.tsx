"use client";

import { Icon } from "@/components/ui/Icon";
import { MenuCheckboxItem, MenuItem, MenuRadioGroup, MenuRadioItem } from "@/components/ui/Menu";
import { textActions } from "./text-actions";

import { PlusCircle } from "lucide-react";
import { useContext, useRef, type ReactNode } from "react";

import { EditorToolbarIconButton, EditorToolbarMenuButton } from "@/components/editor/EditorToolbar";
import { FontFamilyMenuContent } from "@/components/editor/editor-shell/FontFamilyMenuContent";
import { BoxedTextIcon, BoxedTextStylePreview } from "@/components/editor/editor-shell/formatting-icons";
import type { Translate } from "@/lib/i18n";
import { useT } from "@/lib/i18n/react";

import {
  BOXED_TEXT_ROUNDNESS_STEP,
  BOXED_TEXT_STYLE_OPTIONS,
  MAX_BOXED_TEXT_PADDING_Y,
  MAX_BOXED_TEXT_ROUNDNESS,
  MIN_BOXED_TEXT_PADDING_Y,
  MIN_BOXED_TEXT_ROUNDNESS,
  TEXT_ALIGN_OPTIONS,
  type BlockStructureOptionValue,
} from "../constants";
import type { SelectionToolbarTextBinding } from "./binding";
import {
  ColorPalette,
  ToolColorMenu,
  ToolDivider,
  ToolIconButton,
  ToolMenu,
  ToolPopover,
  TOOLBAR_ICON_SIZE,
  TouchTools,
  useToolbarMenus,
} from "./controls";
import { FONT_SIZE_PRESETS, formatFontSize } from "./text-model";

type TextMenuId = "font" | "size" | "boxed" | "color" | "highlight" | "align" | "more";

/**
 * 本文の文字を選んだときの操作。2 段に分け、1 段目に「太字・斜体・下線 → 囲み文字 → 文字色・ハイライト」、
 * 2 段目に「書体 → フォントサイズ → 揃え → その他のブロック」を並べる。選択の近くの縦長のカード
 * (`selection-action-popover--card`) に出す。
 * 段落スタイル (本文・見出し) の切り替えは上部ツールバーに任せ、ここには置かない。
 * 上部ツールバーと同じ状態・同じ要求で動く (`SelectionToolbarTextBinding`)。
 * 図形の中の文字 (`scope="shape"`) ではブロックは出さない。
 */
export function TextSelectionTools({
  text,
  scope = "body",
  compact = false,
  more,
}: {
  text: SelectionToolbarTextBinding;
  /**
   * `body`: 本文。ブロック (リスト・引用など) も出す。
   * `shape`: 図形の中の文字。ブロックの入れ物を持たないので、文字書式と揃えだけ。
   */
  scope?: "body" | "shape";
  compact?: boolean;
  /** 2 段目の終わり。iPad では「その他のブロック」の代わりに、残りの書式を全部開くボタンを置く (`notebook/TextIsland`)。 */
  more?: ReactNode;
}) {
  const t = useT("chrome");
  const menus = useToolbarMenus<TextMenuId>();
  const fontRef = useRef<HTMLButtonElement>(null);
  const sizeRef = useRef<HTMLButtonElement>(null);
  const boxedRef = useRef<HTMLButtonElement>(null);
  const colorRef = useRef<HTMLButtonElement>(null);
  const highlightRef = useRef<HTMLButtonElement>(null);
  const alignRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const touch = useContext(TouchTools);

  const disabledReason = text.disabledReason;
  const font = text.fontFamily;
  const structuralReason = disabledReason ?? t("format.disabled.unsupportedBlock");
  const sizeReason = disabledReason ?? (text.fontSize === null ? t("format.disabled.fontSizeUnavailable") : undefined);
  const displayFontSize = text.fontSize === null ? null : formatFontSize(text.fontSize);
  const sizeLabel = text.fontSizeMixed ? "–" : displayFontSize ?? "";
  const activeAlign = TEXT_ALIGN_OPTIONS.find((option) => option.value === text.textAlign) ?? TEXT_ALIGN_OPTIONS[0];
  const actions = textActions(scope);
  const visible = compact ? actions.quick : actions.full;
  const openId = menus.openId;
  const onToggle = (id: string) => menus.toggle(id as TextMenuId);
  const onClose = (id: string) => menus.close(id as TextMenuId);

  return (
    <>
      {/* 1 段目: 文字の飾り (太字・斜体・下線・囲み・文字色・ハイライト)。 */}
      <div className="selection-toolbar-row">
        {visible.includes("bold") && <ToolIconButton
          label={text.bold ? t("format.bold.remove") : t("format.bold.apply")}
          active={text.bold}
          disabledReason={structuralReason}
          disabled={!text.enabled}
          onClick={() => text.toggleInline("bold")}
        >
          <Icon name="bold" size={TOOLBAR_ICON_SIZE} />
        </ToolIconButton>}
        {visible.includes("italic") && <ToolIconButton
          label={text.italic ? t("format.italic.remove") : t("format.italic.apply")}
          active={text.italic}
          disabledReason={structuralReason}
          disabled={!text.enabled}
          onClick={() => text.toggleInline("italic")}
        >
          <Icon name="italic" size={TOOLBAR_ICON_SIZE} />
        </ToolIconButton>}
        {visible.includes("underline") && <ToolIconButton
          label={text.underline ? t("format.underline.remove") : t("format.underline.apply")}
          active={text.underline}
          disabledReason={structuralReason}
          disabled={!text.enabled}
          onClick={() => text.toggleInline("underline")}
        >
          <Icon name="underline" size={TOOLBAR_ICON_SIZE} />
        </ToolIconButton>}

        {/* 囲み文字: 押すと囲む/外す、▾ で種類と上下の余白。 */}
        {visible.includes("boxed") && <div className="shape-menu-anchor boxed-text-toolbar-control">
          <ToolIconButton
            label={text.boxed ? t("format.boxedText.removeTooltip") : t("format.boxedText.applyTooltip")}
            active={text.boxed}
            disabledReason={structuralReason}
            disabled={!text.enabled}
            onClick={text.toggleBoxed}
          >
            <BoxedTextIcon />
          </ToolIconButton>
          <EditorToolbarMenuButton
            buttonRef={boxedRef}
            variant="boxedText"
            className="boxed-text-menu-trigger"
            active={openId === "boxed"}
            activeFormat={text.boxed}
            title={t("format.boxedText.settings", { padding: text.boxedPaddingY })}
            aria-label={t("format.boxedText.settings", { padding: text.boxedPaddingY })}
            aria-haspopup="dialog"
            aria-expanded={openId === "boxed"}
            disabledReason={structuralReason}
            disabled={!text.enabled}
            onClick={(event) => {
              event.stopPropagation();
              menus.toggle("boxed");
            }}
          >
            <Icon name="openDown" size={14} />
          </EditorToolbarMenuButton>
          <ToolPopover id="boxed" openId={openId} onClose={onClose} buttonRef={boxedRef} className="shape-menu boxed-text-menu" ariaLabel={t("format.boxedText.menu")}>
            <BoxedTextStyles text={text} />
            <div className="boxed-text-padding-stepper">
              <span className="boxed-text-padding-label">{t("format.boxedText.padding")}</span>
              <button
                type="button"
                title={t("format.boxedText.paddingDecrease")}
                aria-label={t("format.boxedText.paddingDecrease")}
                disabled={text.boxedPaddingY <= MIN_BOXED_TEXT_PADDING_Y}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => text.setBoxedPaddingY(text.boxedPaddingY - 1)}
              >
                <Icon name="less" size={14} />
              </button>
              <output aria-live="polite">{text.boxedPaddingY}px</output>
              <button
                type="button"
                title={t("format.boxedText.paddingIncrease")}
                aria-label={t("format.boxedText.paddingIncrease")}
                disabled={text.boxedPaddingY >= MAX_BOXED_TEXT_PADDING_Y}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => text.setBoxedPaddingY(text.boxedPaddingY + 1)}
              >
                <PlusCircle size={14} />
              </button>
            </div>
            {/* 丸め具合は角丸だけが読む。他の種類の角は尖っている。並びは上下余白と同じ。 */}
            {text.boxedVariant === "oval" ? (
              <div className="boxed-text-padding-stepper" data-boxed-text-stepper="roundness">
                <span className="boxed-text-padding-label">{t("format.boxedText.roundness")}</span>
                <button
                  type="button"
                  title={t("format.boxedText.roundnessDecrease", { step: BOXED_TEXT_ROUNDNESS_STEP })}
                  aria-label={t("format.boxedText.roundnessDecrease", { step: BOXED_TEXT_ROUNDNESS_STEP })}
                  disabled={text.boxedRoundness <= MIN_BOXED_TEXT_ROUNDNESS}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => text.setBoxedRoundness(text.boxedRoundness - BOXED_TEXT_ROUNDNESS_STEP)}
                >
                  <Icon name="less" size={14} />
                </button>
                <output aria-live="polite">{text.boxedRoundness}%</output>
                <button
                  type="button"
                  title={t("format.boxedText.roundnessIncrease", { step: BOXED_TEXT_ROUNDNESS_STEP })}
                  aria-label={t("format.boxedText.roundnessIncrease", { step: BOXED_TEXT_ROUNDNESS_STEP })}
                  disabled={text.boxedRoundness >= MAX_BOXED_TEXT_ROUNDNESS}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => text.setBoxedRoundness(text.boxedRoundness + BOXED_TEXT_ROUNDNESS_STEP)}
                >
                  <PlusCircle size={14} />
                </button>
              </div>
            ) : null}
          </ToolPopover>
        </div>}

        {visible.includes("color") && <ToolColorMenu
          id="color"
          openId={openId}
          onToggle={onToggle}
          onClose={onClose}
          buttonRef={colorRef}
          label={t("format.textColor.label")}
          icon={<span aria-hidden="true" className="toolbar-icon-color-glyph">A</span>}
          swatch={text.textColor}
          disabledReason={disabledReason}
          disabled={!text.enabled}
          palette={({ close }) => (
            <ColorPalette
              value={text.textColor}
              onChange={(color) => {
                if (color === null) return;
                text.setTextColor(color);
                close();
              }}
            />
          )}
        />}
        {visible.includes("highlight") && <ToolColorMenu
          id="highlight"
          openId={openId}
          onToggle={onToggle}
          onClose={onClose}
          buttonRef={highlightRef}
          label={t("format.backgroundColor.label")}
          icon={<Icon name="textBackground" size={TOOLBAR_ICON_SIZE} />}
          swatch={text.textBackgroundColor}
          disabledReason={disabledReason}
          disabled={!text.enabled}
          palette={({ close }) => (
            <ColorPalette
              value={text.textBackgroundColor}
              allowTransparent
              transparentLabel={t("format.backgroundColor.transparent")}
              onChange={(color) => {
                text.setTextBackgroundColor(color);
                close();
              }}
            />
          )}
        />}
      </div>

      <ToolDivider />

      {/* 2 段目: 書体・大きさ・揃え・その他のブロック。 */}
      <div className="selection-toolbar-row">
        {/* 書体: 上部ツールバーと同じメニュー。 */}
        {visible.includes("font") && <div className="shape-menu-anchor" title={disabledReason}>
          <button
            ref={fontRef}
            type="button"
            className="selection-toolbar-font"
            title={disabledReason ?? font.label}
            style={{ fontFamily: font.value }}
            aria-label={font.mixed ? t("format.font.mixed") : t("format.font.current", { name: font.label })}
            aria-haspopup="menu"
            aria-expanded={openId === "font"}
            disabled={!text.enabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              if (openId !== "font") font.setQuery("");
              menus.toggle("font");
            }}
          >
            <span className="selection-toolbar-font-label">{font.mixed ? "–" : font.label}</span>
            <Icon name="openDown" size={14} />
          </button>
          {/* eslint-disable-next-line design-system/use-menu -- 中に検索欄がある。共通の Menu は打った文字で項目へ焦点を移すので、検索欄に打てない */}
          <ToolPopover
            id="font"
            openId={openId}
            onClose={(id) => { onClose(id); font.setQuery(""); }}
            buttonRef={fontRef}
            className="shape-menu font-family-menu"
            role="menu"
            ariaLabel={t("format.font.aria")}
          >
            <FontFamilyMenuContent font={font} tablet={Boolean(touch)} onClose={() => menus.close("font")} />
          </ToolPopover>
        </div>}
        {/* フォントサイズ: − 12 ＋。数字を押すと候補の一覧。入力欄は置かない (フォーカスが移ると選択が外れる)。 */}
        {visible.includes("size") && <div className="selection-toolbar-size" title={sizeReason ?? (text.fontSizeMixed ? t("format.fontSize.mixedHelp") : text.fontSize === null ? t("format.fontSize.aria") : `${displayFontSize}pt`)}>
          <EditorToolbarIconButton
            className="selection-toolbar-step"
            aria-label={t("format.fontSize.decrease")}
            title={sizeReason ?? t("format.fontSize.decrease")}
            disabled={!text.enabled || text.fontSize === null}
            onClick={(event) => {
              event.stopPropagation();
              if (text.fontSize === null) return;
              text.stepFontSize(-1);
            }}
          >
            <Icon name="less" size={14} />
          </EditorToolbarIconButton>
          <button
            ref={sizeRef}
            type="button"
            className="selection-toolbar-size-value"
            aria-label={t("format.fontSize.aria")}
            aria-haspopup="menu"
            aria-expanded={openId === "size"}
            disabled={!text.enabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              menus.toggle("size");
            }}
          >
            {sizeLabel}
          </button>
          <EditorToolbarIconButton
            className="selection-toolbar-step"
            aria-label={t("format.fontSize.increase")}
            title={sizeReason ?? t("format.fontSize.increase")}
            disabled={!text.enabled || text.fontSize === null}
            onClick={(event) => {
              event.stopPropagation();
              if (text.fontSize === null) return;
              text.stepFontSize(1);
            }}
          >
            <Icon name="plus" size={14} />
          </EditorToolbarIconButton>
          <ToolMenu id="size" openId={openId} onClose={onClose} buttonRef={sizeRef} className="selection-toolbar-size-menu" ariaLabel={t("format.fontSize.aria")}>
            <MenuRadioGroup value={text.fontSizeMixed ? "" : displayFontSize ?? ""}>
              {FONT_SIZE_PRESETS.map((size) => (
                <MenuRadioItem key={size} value={formatFontSize(size)} onSelect={() => text.setFontSize(size)}>{size}</MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </ToolMenu>
        </div>}
        {/* 文字揃え */}
        {visible.includes("align") && <div className="shape-menu-anchor">
          <EditorToolbarMenuButton
            buttonRef={alignRef}
            variant="textAlign"
            className="selection-toolbar-button"
            active={openId === "align"}
            title={!text.canAlign ? structuralReason : t("format.align.label")}
            aria-label={t("format.align.current", { value: t(`format.align.${activeAlign.value}`) })}
            aria-haspopup="menu"
            aria-expanded={openId === "align"}
            disabledReason={structuralReason}
            disabled={!text.canAlign}
            onClick={(event) => {
              event.stopPropagation();
              menus.toggle("align");
            }}
          >
            <Icon name={activeAlign.icon} />
            <Icon name="openDown" size={14} />
          </EditorToolbarMenuButton>
          <ToolMenu id="align" openId={openId} onClose={onClose} buttonRef={alignRef} className="selection-toolbar-align-menu" ariaLabel={t("format.align.label")}>
            <MenuRadioGroup value={text.textAlign ?? ""}>
              {TEXT_ALIGN_OPTIONS.map(({ value, icon }) => (
                <MenuRadioItem key={value} value={value} icon={<Icon name={icon} />} onSelect={() => text.applyTextAlign(value)}>
                  {t(`format.align.${value}`)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </ToolMenu>
        </div>}

        {/* その他のブロック: 上部ツールバーの「その他のブロック」と同じ集合 */}
        {visible.includes("blocks") && <div className="shape-menu-anchor">
          <EditorToolbarMenuButton
            buttonRef={moreRef}
            className="selection-toolbar-button"
            active={openId === "more"}
            title={t("format.blockStructure.more")}
            aria-label={t("format.blockStructure.more")}
            aria-haspopup="menu"
            aria-expanded={openId === "more"}
            disabledReason={structuralReason}
            disabled={!text.canBlockStructure}
            onClick={(event) => {
              event.stopPropagation();
              menus.toggle("more");
            }}
          >
            <Icon name="more" size={TOOLBAR_ICON_SIZE} />
          </EditorToolbarMenuButton>
          <ToolMenu id="more" openId={openId} onClose={onClose} buttonRef={moreRef} ariaLabel={t("format.blockStructure.more")}>
            {textBlockItems(text, t).map(({ id, label, on, run }) => id === "bulletList" || id === "orderedList"
              ? <MenuCheckboxItem key={id} icon={<Icon name={id} />} checked={on} onSelect={run}>{label}</MenuCheckboxItem>
              : <MenuItem key={id} icon={<Icon name={id} />} onSelect={run}>{label}</MenuItem>)}
          </ToolMenu>
        </div>}
        {more}
      </div>
    </>
  );
}

/** 囲み文字の種類。iPad の「書式」のパネル (`notebook/TextFormatRows`) も同じものを並べる。 */
export function BoxedTextStyles({ text }: { text: SelectionToolbarTextBinding }) {
  const t = useT("chrome");
  return (
    <div className="boxed-text-style-options" role="group" aria-label={t("format.boxedText.styles")}>
      {BOXED_TEXT_STYLE_OPTIONS.map((option) => {
        const selected = text.boxedVariant === option.variant;
        const applied = text.boxed && selected;
        const label = t(`format.boxedText.variant.${option.variant}`);
        return (
          <button
            key={option.variant}
            type="button"
            className={`boxed-text-style-option ${selected ? "selected" : ""} ${applied ? "applied" : ""}`}
            aria-pressed={applied}
            title={label}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => text.selectBoxedVariant(option.variant)}
          >
            <BoxedTextStylePreview variant={option.variant} />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface TextBlockItem {
  /** 絵の名前にもなる (`ui/icons.ts`)。 */
  id: BlockStructureOptionValue | "divider" | "fancybox";
  label: string;
  /** キャレットがその中にある。もう一度選ぶと解除になる。 */
  on: boolean;
  run: () => void;
}

/** 文字を入れるブロック。上部ツールバーの「その他のブロック」と同じ集合で、iPad のパネルも同じものを並べる。 */
export function textBlockItems(text: SelectionToolbarTextBinding, t: Translate<"chrome">): TextBlockItem[] {
  const { blockStructure: at, applyBlockStructure: apply } = text;
  return [
    { id: "bulletList", label: t("format.blockStructure.bulletList"), on: at.listType === "bullet", run: () => apply("bulletList") },
    { id: "orderedList", label: t("format.blockStructure.orderedList"), on: at.listType === "ordered", run: () => apply("orderedList") },
    { id: "quote", label: at.inQuoteBlock ? t("format.blockStructure.removeQuote") : t("format.blockStructure.quote"), on: at.inQuoteBlock, run: () => apply("quote") },
    { id: "code", label: at.inCodeBlock ? t("format.blockStructure.removeCode") : t("format.blockStructure.code"), on: at.inCodeBlock, run: () => apply("code") },
    { id: "divider", label: at.onDivider ? t("format.blockStructure.removeDivider") : t("format.blockStructure.divider"), on: at.onDivider, run: () => apply("divider") },
    { id: "fancybox", label: t("format.blockStructure.fancybox"), on: false, run: () => text.insertBoxBlock() },
  ];
}
