import { forwardRef, type ComponentPropsWithoutRef } from "react";

import styles from "./Checkable.module.css";

type CheckableProps = Omit<ComponentPropsWithoutRef<"input">, "type">;

function classes(kind: string, className?: string) {
  return [styles.box, kind, className].filter(Boolean).join(" ");
}

/** 同意と複数選びのチェック。押した時に効く1つだけの入り切りには `SwitchField` を使う。 */
export const Checkbox = forwardRef<HTMLInputElement, CheckableProps>(function Checkbox({ className, ...props }, ref) {
  return <input {...props} ref={ref} type="checkbox" className={classes(styles.checkbox, className)} />;
});

/** 言葉で並べた排他の選択。`name` をそろえると、矢印キーでの移動はブラウザが持つ。 */
export const Radio = forwardRef<HTMLInputElement, CheckableProps>(function Radio({ className, ...props }, ref) {
  return <input {...props} ref={ref} type="radio" className={classes(styles.radio, className)} />;
});
