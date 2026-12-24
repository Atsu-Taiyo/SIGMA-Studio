"use client";

import type { RefObject } from "react";

import { EditorToolbarMenuButton } from "@/components/editor/EditorToolbar";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icons";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/components/ui/Menu";
import { useT } from "@/lib/i18n/react";
import type { OverlayDash, OverlayTextSize } from "@/components/editor/overlay-canvas/types";

/** 選んだ後に閉じるかは `onSelect` を渡した側が決める。`onToggle` は開閉を反転するだけなので、両方で閉じると開き直す。 */
export function keepOpen(select: () => void): (event: Event) => void {
  return (event) => {
    event.preventDefault();
    select();
  };
}

export type OverlayLineDashOption<T extends string> = {
  value: T;
  label: string;
  dasharray?: string;
  /** 線を描画しない選択肢。 */
  hidden?: boolean;
  /** CSS の二重線のように2本の平行線で表現するスタイル。 */
  double?: boolean;
};

/**
 * 既定の線種。**文言は持たない。**
 *
 * 表示名は `chrome.format.lineDash.*` が唯一の出典で、下のメニューが引き当てる
 * (実際、以前ここにあった日本語は常に上書きされて一度も画面に出ていなかった)。
 * ここに label を置くと同じ語の出典が 2 つになり、必ずドリフトする。
 */
export const OVERLAY_LINE_DASH_VALUES = [
  { value: "solid" },
  { value: "dashed", dasharray: "8 5" },
  { value: "dotted", dasharray: "1 5" },
] as const satisfies readonly (Omit<OverlayLineDashOption<OverlayDash>, "label">)[];

export type OverlayLineWidthOption<T extends string> = {
  value: T;
  label: string;
  strokeWidth: number;
};

/** 既定の線幅。文言を持たない理由は {@link OVERLAY_LINE_DASH_VALUES} と同じ。 */
export const OVERLAY_LINE_WIDTH_VALUES = [
  { value: "xs", strokeWidth: 0.75 },
  { value: "s", strokeWidth: 1.25 },
  { value: "m", strokeWidth: 2 },
  { value: "l", strokeWidth: 3 },
  { value: "xl", strokeWidth: 5 },
] as const satisfies readonly (Omit<OverlayLineWidthOption<OverlayTextSize>, "label">)[];

function DashSample({ option, y, selected }: { option: OverlayLineDashOption<string>; y: number; selected: boolean }) {
  const className = `line-dash-sample ${selected ? "selected" : ""}`;
  if (option.hidden) {
    return <line className={className} x1="8" y1={y + 3} x2="30" y2={y - 3} />;
  }
  if (option.double) {
    return (
      <>
        <line className={className} x1="5" y1={y - 1.4} x2="33" y2={y - 1.4} />
        <line className={className} x1="5" y1={y + 1.4} x2="33" y2={y + 1.4} />
      </>
    );
  }
  return <line className={className} x1="5" y1={y} x2="33" y2={y} strokeDasharray={option.dasharray} />;
}

function LineDashButtonPreview<T extends string>({
  options,
  value,
  mixed,
}: {
  options: OverlayLineDashOption<T>[];
  value: T | null;
  mixed: boolean;
}) {
  return (
    <svg className={`line-dash-preview line-dash-preview-button ${mixed ? "mixed" : ""}`} viewBox="0 0 38 24" aria-hidden="true">
      {options.map((option, index) => (
        <DashSample
          key={option.value}
          option={option}
          y={options.length === 1 ? 12 : 4 + index * (16 / (options.length - 1))}
          selected={value === option.value && !mixed}
        />
      ))}
    </svg>
  );
}

export function LineDashMenuPreview({ option }: { option: OverlayLineDashOption<string> }) {
  return (
    <svg className="line-dash-preview" viewBox="0 0 38 18" aria-hidden="true">
      <DashSample option={option} y={9} selected={false} />
    </svg>
  );
}

export function LineWidthPreview<T extends string = OverlayTextSize>({
  size,
  mixed = false,
  variant = "menu",
  options,
}: {
  size: T;
  mixed?: boolean;
  variant?: "button" | "menu";
  options?: OverlayLineWidthOption<T>[];
}) {
  const resolvedOptions = options ?? (OVERLAY_LINE_WIDTH_VALUES.map((item) => ({
    ...item,
    label: "",
  })) as unknown as OverlayLineWidthOption<T>[]);
  const option = resolvedOptions.find((item) => item.value === size) ?? { value: size, label: "", strokeWidth: 2 };

  if (variant === "button") {
    return (
      <svg className={`line-width-preview line-width-preview-button ${mixed ? "mixed" : ""}`} viewBox="0 0 38 24" aria-hidden="true">
        {resolvedOptions.map((item, index) => (
          <line
            key={item.value}
            className={`line-width-sample ${size === item.value && !mixed ? "selected" : ""}`}
            x1="5"
            y1={5 + index * 5}
            x2="33"
            y2={5 + index * 5}
            strokeWidth={item.strokeWidth}
          />
        ))}
      </svg>
    );
  }

  return (
    <svg className={`line-width-preview ${mixed ? "mixed" : ""}`} viewBox="0 0 36 18" aria-hidden="true">
      <line
        x1="5"
        y1="9"
        x2="31"
        y2="9"
        strokeWidth={option.strokeWidth}
        strokeDasharray={mixed ? "3 3" : undefined}
      />
    </svg>
  );
}

export function OverlayLineDashMenuButton<T extends string = OverlayDash>({
  buttonRef,
  options,
  currentValue,
  open,
  disabled = false,
  onToggle,
  onSelect,
  returnFocusToButton = false,
  touch,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  options?: OverlayLineDashOption<T>[];
  currentValue: T | null;
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onSelect: (value: T) => void;
  /** 閉じた焦点をこのボタンへ戻す。表の罫線は、セルの本文へ戻すと選択が外れる。 */
  returnFocusToButton?: boolean;
  /** 指で押す所での開く側。名前の吹き出しは、そこではほかの部品が出す (`selection-toolbar/controls` の `TouchTools`)。 */
  touch?: { side: "top" | "bottom" } | null;
}) {
  const t = useT("chrome");
  // 呼び出し側が選択肢を渡さないときは既定の3種。ラベルは chrome namespace から引くので、
  // 共有先 (表の枠線エディタ) でも英語ロケールで英語になる。
  const resolvedOptions = options ?? (OVERLAY_LINE_DASH_VALUES.map((option) => ({
    ...option,
    label: t(`format.lineDash.${option.value}`),
  })) as unknown as OverlayLineDashOption<T>[]);
  const currentOption = resolvedOptions.find((option) => option.value === currentValue);
  const currentLabel = currentOption?.label ?? t("format.mixed");
  const buttonLabel = t("format.currentValue", { label: t("format.lineDash.label"), value: currentLabel });

  return (
    <div className="shape-menu-anchor">
      <EditorToolbarMenuButton
        buttonRef={buttonRef}
        variant="lineDash"
        active={open}
        tooltip={touch ? undefined : { label: t("format.lineDash.tooltip", { value: currentLabel }) }}
        aria-label={buttonLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
      >
        <LineDashButtonPreview options={resolvedOptions} value={currentValue} mixed={!currentValue} />
      </EditorToolbarMenuButton>
      <Menu open={open} anchorRef={buttonRef} returnFocusToAnchor={returnFocusToButton} onOpenChange={onToggle}>
        <MenuContent aria-label={t("format.lineDash.label")} side={touch?.side}>
          <MenuRadioGroup value={currentValue ?? ""}>
            {resolvedOptions.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} aria-label={option.label} icon={<LineDashMenuPreview option={option} />} onSelect={keepOpen(() => onSelect(option.value))}>
                {option.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    </div>
  );
}

export function OverlayLineWidthMenuButton<T extends string = OverlayTextSize>({
  buttonRef,
  options,
  currentValue,
  open,
  disabled = false,
  onToggle,
  onSelect,
  returnFocusToButton = false,
  touch,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  options?: OverlayLineWidthOption<T>[];
  currentValue: T | null;
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onSelect: (value: T) => void;
  /** 閉じた焦点をこのボタンへ戻す。表の罫線は、セルの本文へ戻すと選択が外れる。 */
  returnFocusToButton?: boolean;
  /** 指で押す所での開く側。名前の吹き出しは、そこではほかの部品が出す (`selection-toolbar/controls` の `TouchTools`)。 */
  touch?: { side: "top" | "bottom" } | null;
}) {
  const t = useT("chrome");
  const resolvedOptions = options ?? (OVERLAY_LINE_WIDTH_VALUES.map((option) => ({
    ...option,
    label: t(`format.lineWidth.${option.value}`),
  })) as unknown as OverlayLineWidthOption<T>[]);
  const currentOption = resolvedOptions.find((option) => option.value === currentValue);
  const currentLabel = currentOption?.label ?? t("format.mixed");
  const buttonLabel = t("format.currentValue", { label: t("format.lineWidth.label"), value: currentLabel });
  const previewValue = currentValue
    ?? resolvedOptions[Math.min(1, resolvedOptions.length - 1)]?.value
    ?? resolvedOptions[0].value;

  return (
    <div className="shape-menu-anchor">
      <EditorToolbarMenuButton
        buttonRef={buttonRef}
        variant="lineWidth"
        active={open}
        tooltip={touch ? undefined : { label: t("format.lineWidth.tooltip", { value: currentLabel }) }}
        aria-label={buttonLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
      >
        <LineWidthPreview size={previewValue} mixed={!currentValue} variant="button" options={options} />
      </EditorToolbarMenuButton>
      <Menu open={open} anchorRef={buttonRef} returnFocusToAnchor={returnFocusToButton} onOpenChange={onToggle}>
        <MenuContent aria-label={t("format.lineWidth.label")} side={touch?.side}>
          <MenuRadioGroup value={currentValue ?? ""}>
            {resolvedOptions.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} aria-label={option.label} icon={<LineWidthPreview size={option.value} options={options} />} onSelect={keepOpen(() => onSelect(option.value))}>
                {option.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    </div>
  );
}

export type OverlayTextAlignOption<T extends string> = {
  value: T;
  label: string;
  icon: IconName;
};

export function OverlayTextAlignMenuButton<T extends string>({
  buttonRef,
  options,
  currentValue,
  open,
  disabled = false,
  onToggle,
  onSelect,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  options: OverlayTextAlignOption<T>[];
  currentValue: T | null;
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onSelect: (value: T) => void;
}) {
  // このファイルはクロームと共用なので、`chrome` の `t` と名前を分ける
  // (`chrome-i18n.test.ts` は `t("…")` を全てクロームのキーとして走査する)。
  const tShape = useT("shape");
  const activeOption = options.find((option) => option.value === currentValue) ?? options[0];
  const buttonLabel = tShape("textAlign.currentAria", { align: activeOption.label });

  return (
    <div className="shape-menu-anchor">
      <EditorToolbarMenuButton
        buttonRef={buttonRef}
        variant="textAlign"
        active={open}
        tooltip={{ label: tShape("textAlign.tooltip", { align: activeOption.label }) }}
        aria-label={buttonLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
      >
        <Icon name={activeOption.icon} />
        <Icon name="openDown" size={14} />
      </EditorToolbarMenuButton>
      <Menu open={open} anchorRef={buttonRef} onOpenChange={onToggle}>
        <MenuContent aria-label={tShape("textAlign.menuAria")}>
          <MenuRadioGroup value={currentValue ?? ""}>
            {options.map(({ value, label, icon }) => (
              <MenuRadioItem key={value} value={value} icon={<Icon name={icon} />} onSelect={keepOpen(() => onSelect(value))}>
                {label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    </div>
  );
}
