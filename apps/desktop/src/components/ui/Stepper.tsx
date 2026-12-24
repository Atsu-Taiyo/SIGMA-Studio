import { Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import type { ReactNode } from "react";

import styles from "./Stepper.module.css";

/** 押し続けたとき、続けて動き始めるまでの時間と、その後の間隔。 */
const HOLD_AFTER_MS = 400;
const HOLD_EVERY_MS = 120;

export interface StepperProps {
  /** 何の値か (読み上げの名前)。隣の `<label>` が中の入力欄に名前を付けているときは省く。 */
  label?: string;
  /** − と ＋ のボタンの名前。 */
  less: string;
  more: string;
  /** これより小さく・大きくできない。そのボタンは押せなくなる。 */
  atLeast?: boolean;
  atMost?: boolean;
  onStep: (by: 1 | -1) => void;
  /** `sm` (30px) は道具列のポップオーバーと狭いパネル、`md` (34px) はダイアログと設定。 */
  size?: "sm" | "md";
  /** 見せるだけの値。打ち込む欄や、候補を開くボタンを挟むときは `children` で渡す。 */
  value?: string;
  children?: ReactNode;
  /** 打ち込む欄を挟む。箱に入力欄の焦点の見た目が付き、ボタンも焦点を受ける。無いときは、書いている文字の焦点と選択を奪わない。 */
  typed?: boolean;
  onFocus?: () => void;
}

/**
 * 「− 値 ＋」を収めた1つの箱。押すと1つ動き、押し続けると続けて動く。
 * 打ち込める数の設定には、この箱に入力欄を入れた `SettingsNumberField` を使う。
 */
export function Stepper({ label, less, more, atLeast = false, atMost = false, onStep, size = "sm", value, children, typed = false, onFocus }: StepperProps) {
  return (
    <div className={styles.stepper} data-size={size} data-typed={typed || undefined} role={label ? "group" : undefined} aria-label={label} onFocus={onFocus}>
      <StepButton name={less} rests={atLeast} typed={typed} onStep={() => onStep(-1)}><Minus size={14} aria-hidden="true" /></StepButton>
      {value === undefined ? children : <output aria-live="polite">{value}</output>}
      <StepButton name={more} rests={atMost} typed={typed} onStep={() => onStep(1)}><Plus size={14} aria-hidden="true" /></StepButton>
    </div>
  );
}

function StepButton({ name, rests, typed, onStep, children }: {
  name: string;
  rests: boolean;
  typed: boolean;
  onStep: () => void;
  children: ReactNode;
}) {
  /** 押し続けている間も値は変わる。いつも最後に描いたときの動きを呼ぶ。 */
  const step = useRef(onStep);
  useEffect(() => { step.current = onStep; });
  const timer = useRef<number | undefined>(undefined);
  /** 押し続けて動かした。離したときの click では、もう動かさない。 */
  const held = useRef(false);
  const release = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => release, [release]);
  // 端まで来て押せなくなったボタンには、指やマウスを離したことが届かない。
  useEffect(() => { if (rests) release(); }, [rests, release]);

  const goOnAfter = (wait: number) => {
    timer.current = window.setTimeout(() => {
      held.current = true;
      step.current();
      goOnAfter(HOLD_EVERY_MS);
    }, wait);
  };

  return (
    <button
      type="button"
      className={styles.step}
      aria-label={name}
      title={name}
      disabled={rests}
      onMouseDown={typed ? undefined : (event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        release();
        held.current = false;
        goOnAfter(HOLD_AFTER_MS);
      }}
      onPointerUp={release}
      onPointerLeave={release}
      onPointerCancel={release}
      onClick={(event) => {
        // キーボードで押したとき (detail 0) は、いつも1つ動かす。
        if (event.detail === 0 || !held.current) onStep();
      }}
    >
      {children}
    </button>
  );
}
