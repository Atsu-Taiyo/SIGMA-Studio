"use client";

import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import { useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { POPOVER_LAYER_PROPS, stopEscapePropagation } from "./popover-layer";
import styles from "./Select.module.css";

export interface SelectOption {
  value: string;
  label: string;
  /** Shown instead of `label` inside the menu when the option needs richer content. */
  content?: ReactNode;
  disabled?: boolean;
  /** Per-option preview styling, e.g. a font family sample. */
  style?: CSSProperties;
}

export interface SelectOptionGroup {
  label: string;
  options: SelectOption[];
}

export type SelectItem = SelectOption | SelectOptionGroup;

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectItem[];
  disabled?: boolean;
  /** Shown when `value` matches no option. */
  placeholder?: string;
  /**
   * `plain` (default) leaves the trigger's height, border, surface and type to the screen's CSS
   * (`className`, or a rule such as `.custom-command-panel .ui-select`). `field` gives it the
   * settings-form look (border, surface, 34px height) for screens that have no CSS of their own.
   */
  variant?: "plain" | "field";
  /** Applied to the trigger, on top of the variant. */
  className?: string;
  style?: CSSProperties;
  id?: string;
  title?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "data-testid"?: string;
  /**
   * `auto` (default) は幅をトリガー以上・内容なりにする (狭いツールバーのコントロールでも
   * 選択肢が省略されない)。`trigger` はトリガー幅に固定する。
   */
  menuWidth?: "trigger" | "auto";
}

function isGroup(item: SelectItem): item is SelectOptionGroup {
  return Array.isArray((item as SelectOptionGroup).options);
}

function flattenOptions(items: SelectItem[]): SelectOption[] {
  return items.flatMap((item) => (isGroup(item) ? item.options : [item]));
}

/** Pairs every item with the flat option index its first option occupies. */
function withStartIndexes(items: SelectItem[]): Array<{ item: SelectItem; startIndex: number }> {
  const result: Array<{ item: SelectItem; startIndex: number }> = [];
  let startIndex = 0;
  for (const item of items) {
    result.push({ item, startIndex });
    startIndex += isGroup(item) ? item.options.length : 1;
  }
  return result;
}

// Radix reserves the empty string for "nothing selected", while our options may use it as a
// real value (e.g. "inherit"). Radix only ever sees these position keys; callers keep their values.
const OPTION_KEY_PREFIX = "option-";
const optionKey = (index: number) => `${OPTION_KEY_PREFIX}${index}`;
const optionIndex = (key: string) => Number(key.slice(OPTION_KEY_PREFIX.length));

/**
 * The app's only dropdown, built on Radix Select (the primitive shadcn/ui and Orca build theirs
 * on). A native `<select>` hands the list to the OS, which paints it in the platform's own
 * language and changes shape per platform; this keeps the list inside the product
 * (see DESIGN.md > Components > Selects And Pickers).
 *
 * Radix owns the behaviour (keyboard, typeahead, focus return, collision-aware placement,
 * dismissal); this wrapper owns the look and keeps the app's DOM signature: the closed trigger
 * publishes `data-value` / `data-option-count`, and each option carries its real `data-value`.
 */
export function Select({
  value,
  onChange,
  options,
  disabled = false,
  placeholder,
  variant = "plain",
  className,
  style,
  id,
  title,
  menuWidth = "auto",
  ...aria
}: SelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);

  const flatOptions = flattenOptions(options);
  const selectedIndex = flatOptions.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? flatOptions[selectedIndex] : undefined;

  const handleOpenChange = (next: boolean) => {
    if (next) {
      // Menus opened from inside a modal are portalled into that modal's backdrop so the modal's
      // focus isolation keeps treating them as its own content.
      setPortalHost(triggerRef.current?.closest<HTMLElement>("[data-modal-backdrop]") ?? null);
    }
    setOpen(next);
  };

  const renderOption = (option: SelectOption, index: number) => (
    <SelectPrimitive.Item
      key={`${index}:${option.value}`}
      value={optionKey(index)}
      textValue={option.label}
      disabled={option.disabled}
      className={styles.option}
      data-value={option.value}
      style={option.style}
    >
      <span className={styles.check} aria-hidden="true">
        <SelectPrimitive.ItemIndicator>
          <Check size={13} />
        </SelectPrimitive.ItemIndicator>
      </span>
      {/* Radix ignores `className` on ItemText (its text is also mirrored into the trigger), so the
          ellipsis lives on a wrapper of our own. */}
      <span className={styles.optionLabel}>
        <SelectPrimitive.ItemText>{option.content ?? option.label}</SelectPrimitive.ItemText>
      </span>
    </SelectPrimitive.Item>
  );

  return (
    <SelectPrimitive.Root
      open={open}
      onOpenChange={handleOpenChange}
      value={selectedIndex >= 0 ? optionKey(selectedIndex) : ""}
      onValueChange={(key) => {
        const option = flatOptions[optionIndex(key)];
        if (option && !option.disabled && option.value !== value) onChange(option.value);
      }}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        {...aria}
        ref={triggerRef}
        id={id}
        title={title}
        className={["ui-select", styles.trigger, variant === "field" && styles.field, className].filter(Boolean).join(" ")}
        style={style}
        aria-haspopup="listbox"
        data-ui-select-open={open || undefined}
        // The menu only exists while it is open, so the closed trigger is the one place the
        // current value and the size of the list can be observed (DOM signature specs read these).
        data-value={value}
        data-option-count={flatOptions.length}
      >
        {/* Radix ignores `className` on Value, so the ellipsis and placeholder colour live on a wrapper. */}
        <span className={styles.value}>
          <SelectPrimitive.Value placeholder={placeholder}>{selected?.label}</SelectPrimitive.Value>
        </span>
        <SelectPrimitive.Icon className={styles.chevron}>
          <ChevronDown size={13} aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal container={portalHost ?? undefined}>
        <SelectPrimitive.Content
          {...POPOVER_LAYER_PROPS}
          className={`ui-select-menu ${styles.menu}`}
          onEscapeKeyDown={stopEscapePropagation()}
          position="popper"
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          data-menu-width={menuWidth}
        >
          <SelectPrimitive.ScrollUpButton className={styles.scrollButton}>
            <ChevronUp size={13} aria-hidden="true" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className={styles.viewport}>
            {withStartIndexes(options).map(({ item, startIndex }) => (isGroup(item) ? (
              <SelectPrimitive.Group key={`group-${item.label}`} className={styles.group}>
                <SelectPrimitive.Label className={styles.groupLabel}>{item.label}</SelectPrimitive.Label>
                {item.options.map((option, offset) => renderOption(option, startIndex + offset))}
              </SelectPrimitive.Group>
            ) : renderOption(item, startIndex)))}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className={styles.scrollButton}>
            <ChevronDown size={13} aria-hidden="true" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
