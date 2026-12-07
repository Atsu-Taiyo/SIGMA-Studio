"use client";

import { Tabs as TabsPrimitive } from "radix-ui";
import type { CSSProperties, ReactNode } from "react";

import styles from "./Settings.module.css";

/** Tabsが表示する選択肢。パネル内のデータ状態は持たない。 */
export interface SettingsTab<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

/** Tabsの選択状態とパネルスロット。業務上の遷移可否は呼び出し側が決める。 */
export interface TabsProps<T extends string> {
  label: string;
  items: readonly SettingsTab<T>[];
  value: T;
  onValueChange: (value: T) => void;
  children: ReactNode;
  className?: string;
}

/**
 * Tabsの矢印/Home/End入力から次にフォーカスする有効タブを求める純粋関数。
 * フォーカス移動や選択stateの更新自体は行わない。
 * `Tabs` 自身は Radix Tabs のキー操作を使う。これはタブ以外の役割を持つ行 (リボンなど) 用。
 */
export function resolveTabsKeyboardIndex(
  disabledItems: readonly boolean[],
  currentIndex: number,
  key: string,
): number | null {
  const enabledIndexes = disabledItems.flatMap((disabled, index) => disabled ? [] : [index]);
  if (enabledIndexes.length === 0) {
    return null;
  }
  const currentEnabledIndex = enabledIndexes.indexOf(currentIndex);
  if (key === "ArrowRight" || key === "ArrowDown") {
    return enabledIndexes[(currentEnabledIndex + 1 + enabledIndexes.length) % enabledIndexes.length];
  }
  if (key === "ArrowLeft" || key === "ArrowUp") {
    return enabledIndexes[(currentEnabledIndex - 1 + enabledIndexes.length) % enabledIndexes.length];
  }
  if (key === "Home") {
    return enabledIndexes[0];
  }
  if (key === "End") {
    return enabledIndexes[enabledIndexes.length - 1];
  }
  return null;
}

/**
 * 同じ設定領域内の相互排他的なビューを切り替える。ARIA Tabs の関連付け、roving tabindex、
 * 矢印/Home/End の移動は Radix Tabs が持ち、ここは見た目と「表示中のパネルだけを描く」
 * スロットを持つ。各パネルの業務状態やデータ取得は持たない。
 */
export function Tabs<T extends string>({ label, items, value, onValueChange, children, className }: TabsProps<T>) {
  return (
    <TabsPrimitive.Root
      className={[styles.tabs, className].filter(Boolean).join(" ")}
      value={value}
      onValueChange={(next) => {
        const item = items.find((candidate) => candidate.value === next);
        if (item && !item.disabled) onValueChange(item.value);
      }}
    >
      <TabsPrimitive.List
        className={styles.tabList}
        aria-label={label}
        style={{ "--settings-tab-count": Math.max(1, items.length) } as CSSProperties}
      >
        {items.map((item) => (
          <TabsPrimitive.Trigger key={item.value} value={item.value} disabled={item.disabled} className={styles.tab}>
            {item.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      <TabsPrimitive.Content value={value} className={styles.tabPanel} data-value={value}>
        {children}
      </TabsPrimitive.Content>
    </TabsPrimitive.Root>
  );
}
