import { forwardRef, type ComponentPropsWithoutRef, type CSSProperties } from "react";

import styles from "./Slider.module.css";

export interface SliderProps extends Omit<ComponentPropsWithoutRef<"input">, "type" | "value" | "min" | "max"> {
  value: number;
  min: number;
  max: number;
}

/** 連続した値を変えるスライダー。確定の時機 (離したとき、動かすたび) は呼び出し側が決める。 */
export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider({ className, style, value, min, max, ...props }, ref) {
  const fill = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  return (
    <input
      {...props}
      ref={ref}
      type="range"
      min={min}
      max={max}
      value={value}
      className={[styles.slider, className].filter(Boolean).join(" ")}
      style={{ "--slider-fill": `${fill * 100}%`, ...style } as CSSProperties}
    />
  );
});
