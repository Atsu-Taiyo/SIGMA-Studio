"use client";

import { useMemo } from "react";

import { Select, type SelectItem, type SelectOptionGroup } from "@/components/ui/Select";

function isOptionGroup(item: SelectItem): item is SelectOptionGroup {
  return Array.isArray((item as SelectOptionGroup).options);
}

export function findFontLabel(items: readonly SelectItem[], value: string): string | undefined {
  for (const item of items) {
    const options = isOptionGroup(item) ? item.options : [item];
    const match = options.find((option) => option.value === value);
    if (match) return match.label;
  }
  return undefined;
}

/**
 * 書体の選択欄。先頭の `emptyLabel` (空) は書体を指定しないことを表す。一覧に無い書体 (別の端末で
 * 付けた書体など) を持っていたら、それも選べる候補として先頭に足し、黙って消さない。
 */
export function FontFamilySelect({
  id,
  testId,
  ariaLabel,
  className,
  items,
  value,
  emptyLabel,
  onChange,
}: {
  id?: string;
  testId: string;
  ariaLabel?: string;
  className?: string;
  items: readonly SelectItem[];
  value: string | undefined;
  emptyLabel: string;
  onChange: (value: string | undefined) => void;
}) {
  const options = useMemo<SelectItem[]>(() => {
    const known = value ? findFontLabel(items, value) !== undefined : true;
    return [
      { value: "", label: emptyLabel },
      ...(known || !value ? [] : [{ value, label: primaryFontName(value), style: { fontFamily: value } }]),
      ...items,
    ];
  }, [emptyLabel, items, value]);
  return (
    <Select
      id={id}
      aria-label={ariaLabel}
      data-testid={testId}
      className={className}
      value={value ?? ""}
      options={options}
      menuWidth="trigger"
      onChange={(next) => onChange(next || undefined)}
    />
  );
}

function primaryFontName(fontFamily: string): string {
  return fontFamily.split(",")[0]?.trim().replace(/^["']|["']$/gu, "") || fontFamily;
}
