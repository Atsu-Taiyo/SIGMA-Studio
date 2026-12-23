"use client";

import { Code, List, ListOrdered, Minus, PlusCircle, Quote, SeparatorHorizontal, Square, type LucideIcon } from "lucide-react";

import { BoxedTextStylePreview } from "@/components/editor/editor-shell/formatting-icons";
import type { Translate } from "@/lib/i18n";
import { useT } from "@/lib/i18n/react";

import {
  BOXED_TEXT_ROUNDNESS_STEP,
  BOXED_TEXT_STYLE_OPTIONS,
  MAX_BOXED_TEXT_PADDING_Y,
  MAX_BOXED_TEXT_ROUNDNESS,
  MIN_BOXED_TEXT_PADDING_Y,
  MIN_BOXED_TEXT_ROUNDNESS,
  type BlockStructureOptionValue,
} from "../constants";
import type { SelectionToolbarTextBinding } from "./binding";

/**
 * 文字の書式のうち、選択カード (`TextSelectionTools`) と iPad の「書式」のパネル (`notebook/TextFormatRows`) が
 * 同じものを並べる部分。値の読み方と書き方は `SelectionToolbarTextBinding` が持つ。
 */

/** 囲み文字の種類・上下の余白・角の丸み。 */
export function BoxedTextOptions({ text }: { text: SelectionToolbarTextBinding }) {
  const t = useT("chrome");
  return <>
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
        <Minus size={14} />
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
          <Minus size={14} />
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
  </>;
}

export interface TextBlockItem {
  id: BlockStructureOptionValue | "divider" | "fancybox";
  icon: LucideIcon;
  label: string;
  /** キャレットがその中にある。もう一度選ぶと解除になる。 */
  on: boolean;
  run: () => void;
}

/** 文字を入れるブロック。上部ツールバーの「その他のブロック」と同じ集合。 */
export function textBlockItems(text: SelectionToolbarTextBinding, t: Translate<"chrome">): TextBlockItem[] {
  const { blockStructure: at, applyBlockStructure: apply } = text;
  return [
    { id: "bulletList", icon: List, label: t("format.blockStructure.bulletList"), on: at.listType === "bullet", run: () => apply("bulletList") },
    { id: "orderedList", icon: ListOrdered, label: t("format.blockStructure.orderedList"), on: at.listType === "ordered", run: () => apply("orderedList") },
    { id: "quote", icon: Quote, label: at.inQuoteBlock ? t("format.blockStructure.removeQuote") : t("format.blockStructure.quote"), on: at.inQuoteBlock, run: () => apply("quote") },
    { id: "code", icon: Code, label: at.inCodeBlock ? t("format.blockStructure.removeCode") : t("format.blockStructure.code"), on: at.inCodeBlock, run: () => apply("code") },
    { id: "divider", icon: SeparatorHorizontal, label: at.onDivider ? t("format.blockStructure.removeDivider") : t("format.blockStructure.divider"), on: at.onDivider, run: () => apply("divider") },
    { id: "fancybox", icon: Square, label: t("format.blockStructure.fancybox"), on: false, run: () => text.insertBoxBlock() },
  ];
}
