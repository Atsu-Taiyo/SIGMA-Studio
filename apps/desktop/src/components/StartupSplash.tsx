"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";

export const APP_READY_EVENT = "sigma-studio:app-ready";

/**
 * スプラッシュが画面に居るかを外から確かめるための目印。
 * クラス名ではなく専用の属性にしているのは、`.startup-splash` が数式サニタイザで
 * 「画面全体を覆えるクラス」として警戒対象になっている名前だから (math-markup.ts)。
 */
export const SPLASH_MARKER_ATTRIBUTE = "data-startup-splash";

/**
 * 起動の流れは「∀ (Turn A) が現れる → 斜めの筆 3 本で Sigma Studio ロゴが現れる」。
 * ∀ は Boost の起動画面と同じ字形。筆は傾き・太さ・速さが 1 本ずつ違い (細い・太い・細い)、3 本とも
 * ロゴの外から外まで通り抜けて、筆先がロゴの中に残らない。形は CSS の `.startup-splash-stroke.is-*` が持つ。
 * ここが持つのは時間だけ。
 * 区間の長さの出どころはここだけで、こま (`keyframes`) にして CSS (`.startup-splash-*`) に渡す。
 *
 * 配布版は教材が開けるまで 0.1〜0.5 秒なので、表示時間はほぼこの演出の長さで決まる。
 * 全体 (現れる〜消え終わる) は約 2 秒までと決めて、それに収めている。
 * 起動が遅いときは演出の後ろでロゴが待つだけで、演出自体は伸びない。
 */
const MARK_IN_MS = 260;
const MARK_HOLD_MS = 300;
/** ∀ を見せ終えて、ロゴを描き始める時刻。 */
export const TURN_A_MS = MARK_IN_MS + MARK_HOLD_MS;
/** 筆ごとの開始 (筆の開始時刻からの遅れ) と長さ。2 本目だけ右から左へ進み、太くて一番ゆっくり。 */
const STROKES = [
  { name: "first", startMs: 0, durationMs: 340 },
  { name: "second", startMs: 240, durationMs: 420 },
  { name: "third", startMs: 500, durationMs: 300 },
] as const;
const STROKES_MS = Math.max(...STROKES.map(({ startMs, durationMs }) => startMs + durationMs));
/** 筆の下の全面のロゴは、描き終わる少し前から現れる。 */
const LOGO_IN_MS = 200;
const LOGO_IN_BEFORE_MS = 80;
/** 描き終わったロゴが読み取れる間は残す。 */
const LOGO_HOLD_MS = 220;
/** 動きを減らす設定では ∀ を出さずロゴだけを出す。起動が速くてもチラつかない最短。 */
const STATIC_VISIBLE_MS = 700;
/** Dismiss even if the ready event never arrives (e.g. workspace init hangs). */
export const SPLASH_MAX_VISIBLE_MS = 3500;
export const SPLASH_FADE_OUT_MS = 260;

/** 見た目と、そう見える時刻 (ms)。時刻が 2 つなら、その間は止まっている。 */
export type Frame = [css: string, ...atMs: number[]];

/**
 * 1 つの要素の動き。どの要素の動きも時刻 0 に始まる 1 本で、順番が来るまでは止まったこまで待つ。`animation-delay` で待つと、
 * WebKit (iPad) は動き始める瞬間に main thread を要る。起動や教材を開く処理でそこが詰まっていると動きが止まり、
 * 空いたときに途中のこまを飛ばして現れる。
 */
export function keyframes(name: string, endMs: number, ...frames: Frame[]) {
  const at = (ms: number) => `${(ms / endMs) * 100}%`;
  return {
    animation: `${name} ${endMs}ms linear`,
    css: `@keyframes ${name} { ${frames.map(([css, ...times]) => `${times.map(at).join(", ")} { ${css} }`).join(" ")} }`,
  };
}

/** Turn A (∀)。Boost の起動画面と同じ字形を、フォントに依らないよう輪郭で持つ。`goesAt` から `goneAt` までの間に消える。 */
export function TurnA({ goesAt, goneAt }: { goesAt: number; goneAt: number }) {
  const mark = keyframes("startup-mark", goneAt,
    ["opacity: 0; transform: scale(0.9); animation-timing-function: cubic-bezier(0.22, 1, 0.36, 1)", 0],
    ["opacity: 1; transform: scale(1)", MARK_IN_MS, goesAt],
    ["opacity: 0; transform: scale(1)", goneAt]);
  return (
    <>
      <style href="startup-mark" precedence="startup-splash">{mark.css}</style>
      <svg className="startup-splash-mark" style={{ "--mark-in-out": mark.animation } as CSSProperties} viewBox="0 0 771 840" focusable="false">
        <path
          fill="currentColor"
          fillRule="evenodd"
          d="M110 0 217.5 227H553.5L661 0 771 50.5 385.5 840 0 50.5ZM268.5 334 385.5 589 503 334Z"
        />
      </svg>
    </>
  );
}

const strokes = STROKES.map(({ name, startMs, durationMs }) => {
  const startsAt = TURN_A_MS + startMs;
  return { name, ...keyframes(`startup-stroke-${name}`, startsAt + durationMs,
    // --sx / --sy: 筆の跡の初期位置。中のロゴは逆向き (--side: -1) に同じ量だけ動く。
    ["transform: translate(calc(var(--logo-size) * var(--sx) * var(--side)), calc(var(--logo-size) * var(--sy) * var(--side))); animation-timing-function: cubic-bezier(0.3, 0.3, 0.6, 0.9)", 0, startsAt],
    ["transform: translate(0, 0)", startsAt + durationMs]) };
});
const LOGO_SETTLES_AT = TURN_A_MS + STROKES_MS - LOGO_IN_BEFORE_MS;
const logoIn = keyframes("startup-logo", LOGO_SETTLES_AT + LOGO_IN_MS,
  ["opacity: 0; animation-timing-function: ease-out", 0, LOGO_SETTLES_AT],
  ["opacity: 1", LOGO_SETTLES_AT + LOGO_IN_MS]);
const revealCss = [...strokes, logoIn].map(({ css }) => css).join("\n");

/** ∀ が現れ、斜めの筆 3 本がそれを Sigma Studio のロゴに変える。 */
function LogoReveal() {
  // eslint-disable-next-line @next/next/no-img-element
  const logo = (className?: string) => <img className={className} src="./brand/sigma-studio-splash.png" alt="" draggable={false} />;
  return (
    <div className="startup-splash-stage" style={{ "--logo-in": logoIn.animation } as CSSProperties}>
      {/* `precedence` があると React は <head> に 1 つだけ置き、消さない。出し入れするたびに画面全体のスタイルを計算し直さずに済む。 */}
      <style href="startup-reveal" precedence="startup-splash">{revealCss}</style>
      {/* ∀ は 2 本目の筆が上を通る間に消える。 */}
      <TurnA goesAt={TURN_A_MS + STROKES[1].startMs} goneAt={TURN_A_MS + STROKES[1].startMs + STROKES[1].durationMs} />
      <div className="startup-splash-logo-frame">
        {logo("startup-splash-logo")}
        {strokes.map(({ name, animation }) => (
          <span key={name} className={`startup-splash-stroke is-${name}`} style={{ "--stroke": animation } as CSSProperties}>
            <span className="startup-splash-sweep">{logo()}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * 描き終わったロゴを残し終える時刻 (`performance.now()` の時計)。
 *
 * タイマーは hydration 後に数え始めるが、CSS の時間軸は静的 HTML の初回描画から進んでいる。
 * 両者はずれるので、ロゴ自身のアニメーション (描き終わりに全面ロゴが現れる) の終わりから数える。
 * `finished` を待ってから数えない。教材を開く処理で main thread が詰まっている間に描き終わると、
 * 詰まりが解けてから、もう読み取れているロゴをさらに待たせる。
 */
async function introEndsAt(logo: HTMLElement | null, holdMs: number): Promise<number> {
  const animations = logo?.getAnimations?.();
  if (!animations) return performance.now() + STATIC_VISIBLE_MS;
  if (animations.length > 0) {
    await Promise.allSettled(animations.map((animation) => animation.ready));
    return holdMs + Math.max(...animations.map(({ startTime, effect }) => Number(startTime) + Number(effect?.getComputedTiming().endTime)));
  }
  // アニメーションが無いのは「動きを減らす」設定か、hydration より前に描き終わっているとき。
  return performance.now() + (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? STATIC_VISIBLE_MS : 0);
}

/**
 * `children` は、ほかのアプリが自分のロゴを自分の動きで出すため。描き終わったロゴの要素に `startup-splash-logo` を付け、
 * その要素の動きが終わる時刻を、ロゴが完成する時刻にする。`holdMs` は、そこからロゴを残す長さ。
 * `hurried` は待ちきれない人がいるか (iPad で画面に触れた)。こまごとに尋ね、そうなら描き終わりを待たず、用意ができしだい退く。
 */
export function StartupSplash({ children = <LogoReveal />, holdMs = LOGO_HOLD_MS, hurried }: { children?: ReactNode; holdMs?: number; hurried?: () => boolean }) {
  const [phase, setPhase] = useState<"visible" | "leaving" | "hidden">("visible");
  const splashRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const logo = splashRef.current?.querySelector<HTMLElement>(".startup-splash-logo") ?? null;
    let appReady = false;
    let introEnd = Infinity;
    let frameId = 0;
    let leaveTimeoutId = 0;

    const stopWaiting = () => {
      window.removeEventListener(APP_READY_EVENT, handleAppReady);
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(maxTimeoutId);
    };
    const leave = () => {
      stopWaiting();
      flushSync(() => setPhase("leaving"));
      leaveTimeoutId = window.setTimeout(() => setPhase("hidden"), SPLASH_FADE_OUT_MS);
    };
    // 退くかはこまの初めに確かめ、そのこまの描画に間に合わせる。タイマーで待つと、重い教材の最初の描画に先を越され、
    // もう書ける紙の上にロゴが 1 こま (0.3 秒ほど) 残る。
    const leaveIfReady = () => {
      if (appReady && (performance.now() >= introEnd || hurried?.())) leave();
      else frameId = window.requestAnimationFrame(leaveIfReady);
    };
    const handleAppReady = () => {
      appReady = true;
    };

    // 入れ替わりの途中でロゴを描き直すと一瞬欠けるので、先にデコードしておく。
    if (logo instanceof HTMLImageElement) logo.decode().catch(() => undefined);
    void introEndsAt(logo, holdMs).then((at) => {
      introEnd = at;
    });
    window.addEventListener(APP_READY_EVENT, handleAppReady);
    const maxTimeoutId = window.setTimeout(leave, SPLASH_MAX_VISIBLE_MS);
    leaveIfReady();
    return () => {
      stopWaiting();
      window.clearTimeout(leaveTimeoutId);
    };
  }, [holdMs, hurried]);

  if (phase === "hidden") {
    return null;
  }

  return (
    <div
      ref={splashRef}
      className={`startup-splash ${phase === "leaving" ? "is-leaving" : ""}`}
      style={{ "--splash-fade-out": `${SPLASH_FADE_OUT_MS}ms` } as CSSProperties}
      aria-hidden="true"
      {...{ [SPLASH_MARKER_ATTRIBUTE]: "" }}
    >
      {children}
    </div>
  );
}
