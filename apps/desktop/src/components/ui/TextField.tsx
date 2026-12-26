import { forwardRef, type ComponentPropsWithoutRef } from "react";

import { withoutComposingKeys } from "@/lib/composing-key";

import styles from "./TextField.module.css";

export interface TextFieldProps extends Omit<ComponentPropsWithoutRef<"input">, "size"> {
  /** `md` (34px) はダイアログと設定、`sm` (30px) は道具列と狭いパネル。 */
  size?: "sm" | "md";
}

/** 1行の入力欄。検索には `SearchField`、増減ボタンのある数には `SettingsNumberField` を使う。 */
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField({ size = "md", className, onKeyDown, ...props }, ref) {
  return <input {...props} ref={ref} onKeyDown={withoutComposingKeys(onKeyDown)} data-size={size} className={[styles.field, className].filter(Boolean).join(" ")} />;
});

/** 複数行の入力欄。高さは `rows` か画面の CSS で決める。 */
export const TextArea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<"textarea">>(function TextArea({ className, onKeyDown, ...props }, ref) {
  return <textarea {...props} ref={ref} onKeyDown={withoutComposingKeys(onKeyDown)} className={[styles.field, styles.area, className].filter(Boolean).join(" ")} />;
});
