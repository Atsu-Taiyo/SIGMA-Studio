import { Switch as SwitchPrimitive } from "radix-ui";
import type { ComponentPropsWithoutRef } from "react";

import styles from "./Settings.module.css";

/** Switchの制御状態。永続化や失敗時ロールバックは呼び出し側が担う。 */
export interface SwitchProps
  extends Omit<ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>, "checked" | "defaultChecked" | "onCheckedChange" | "onChange" | "role"> {
  checked: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}

/**
 * 二値設定の状態と操作可能性を色以外でも伝える共通スイッチ。Radix Switch (`role="switch"`、
 * `aria-checked`、Space/Enter での切り替え) に見た目だけを足す。
 * 値の楽観更新、保存、失敗時のロールバックは呼び出し側が管理する。
 */
export function Switch({ checked, label, onCheckedChange, className, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      {...props}
      checked={checked}
      onCheckedChange={onCheckedChange}
      aria-label={label}
      className={[styles.switch, className].filter(Boolean).join(" ")}
    >
      <SwitchPrimitive.Thumb className={styles.switchKnob} />
    </SwitchPrimitive.Root>
  );
}

/** 隣に名前を見せる1つだけの入り切り。押した時に効くものに使い、同意や複数選びには `Checkbox` を使う。 */
export function SwitchField({ className, ...props }: SwitchProps) {
  return (
    <label className={[styles.switchField, className].filter(Boolean).join(" ")}>
      <Switch {...props} />
      <span>{props.label}</span>
    </label>
  );
}
