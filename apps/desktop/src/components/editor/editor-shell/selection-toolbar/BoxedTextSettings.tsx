import { BoxedTextStylePreview } from "@/components/editor/editor-shell/formatting-icons";
import { Stepper } from "@/components/ui/Stepper";
import { useT } from "@/lib/i18n/react";

import {
  BOXED_TEXT_ROUNDNESS_STEP,
  BOXED_TEXT_STYLE_OPTIONS,
  MAX_BOXED_TEXT_PADDING_Y,
  MAX_BOXED_TEXT_ROUNDNESS,
  MIN_BOXED_TEXT_PADDING_Y,
  MIN_BOXED_TEXT_ROUNDNESS,
} from "../constants";
import type { SelectionToolbarTextBinding } from "./binding";
import styles from "./BoxedTextSettings.module.css";

/**
 * 囲み文字の種類・上下余白・角の丸み。上部ツールバー、選択の近くの帯、iPad の「書式」のパネルが、
 * どれも `shape-menu boxed-text-menu` の面にこれをそのまま出す。
 */
export function BoxedTextSettings({ text }: {
  text: Pick<SelectionToolbarTextBinding, "boxed" | "boxedVariant" | "boxedPaddingY" | "boxedRoundness" | "selectBoxedVariant" | "setBoxedPaddingY" | "setBoxedRoundness">;
}) {
  const t = useT("chrome");
  return (
    <>
      <div className="boxed-text-style-options" role="group" aria-label={t("format.boxedText.styles")}>
        {BOXED_TEXT_STYLE_OPTIONS.map(({ variant }) => {
          const selected = text.boxedVariant === variant;
          const applied = text.boxed && selected;
          const label = t(`format.boxedText.variant.${variant}`);
          return (
            <button
              key={variant}
              type="button"
              className={`boxed-text-style-option ${selected ? "selected" : ""} ${applied ? "applied" : ""}`}
              aria-pressed={applied}
              title={label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => text.selectBoxedVariant(variant)}
            >
              <BoxedTextStylePreview variant={variant} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
      <div className={styles.number}>
        <span>{t("format.boxedText.padding")}</span>
        <Stepper
          label={t("format.boxedText.padding")}
          less={t("format.boxedText.paddingDecrease")}
          more={t("format.boxedText.paddingIncrease")}
          atLeast={text.boxedPaddingY <= MIN_BOXED_TEXT_PADDING_Y}
          atMost={text.boxedPaddingY >= MAX_BOXED_TEXT_PADDING_Y}
          value={`${text.boxedPaddingY}px`}
          onStep={(by) => text.setBoxedPaddingY(text.boxedPaddingY + by)}
        />
      </div>
      {/* 丸み具合は角丸だけが読む。ほかの種類の角は尖っている。 */}
      {text.boxedVariant === "oval" ? (
        <div className={styles.number} data-boxed-text-stepper="roundness">
          <span>{t("format.boxedText.roundness")}</span>
          <Stepper
            label={t("format.boxedText.roundness")}
            less={t("format.boxedText.roundnessDecrease", { step: BOXED_TEXT_ROUNDNESS_STEP })}
            more={t("format.boxedText.roundnessIncrease", { step: BOXED_TEXT_ROUNDNESS_STEP })}
            atLeast={text.boxedRoundness <= MIN_BOXED_TEXT_ROUNDNESS}
            atMost={text.boxedRoundness >= MAX_BOXED_TEXT_ROUNDNESS}
            value={`${text.boxedRoundness}%`}
            onStep={(by) => text.setBoxedRoundness(text.boxedRoundness + by * BOXED_TEXT_ROUNDNESS_STEP)}
          />
        </div>
      ) : null}
    </>
  );
}
