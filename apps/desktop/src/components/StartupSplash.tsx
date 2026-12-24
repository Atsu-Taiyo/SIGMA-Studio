"use client";

import { useEffect, useRef, useState, type ComponentType, type CSSProperties, type Ref } from "react";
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
 * 区間の長さの出どころはここだけで、こま (`revealMotion`) にして CSS (`.startup-splash-*`) に渡す。
 *
 * 配布版は教材が開けるまで 0.1〜0.5 秒なので、表示時間はほぼこの演出の長さで決まる。
 * 全体 (現れる〜消え終わる) は約 2 秒までと決めて、それに収めている。
 * 起動が遅いときは演出の後ろでロゴが待つだけで、演出自体は伸びない。
 */
const MARK_IN_MS = 260;
const MARK_HOLD_MS = 300;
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

type Stroke = (typeof STROKES)[number]["name"];

/**
 * 現れるロゴ。どの絵でも同じ動きで現れるよう、受け取った `className` と `ref` を 1 つの要素に付ける。
 * `stroke` を受け取ったら、その筆が通り終えたところまでの絵を描く (どの筆が何を描くかを絵の側で決められる)。
 * `lifts` は、描く物に合わせて筆の通る所を上へずらす量 (ロゴの 1 辺を 1 とする)。傾き・太さ・速さは変わらない。
 */
export type SplashLogo = ComponentType<{ className?: string; ref?: Ref<HTMLElement>; stroke?: Stroke }> & { lifts?: Partial<Record<Stroke, number>> };

function StudioLogo({ className, ref }: { className?: string; ref?: Ref<HTMLElement> }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={ref as Ref<HTMLImageElement>} className={className} src="./brand/sigma-studio-splash.png" alt="" draggable={false} />;
}

/**
 * ロゴが現れるまでの動き。`beginMs` は最初の筆が動き始める時刻。
 *
 * どの要素の動きも時刻 0 に始まる 1 本で、順番が来るまでは止まったこまで待つ。`animation-delay` で待つと、
 * WebKit (iPad) は動き始める瞬間に main thread を要る。起動や教材を開く処理でそこが詰まっていると筆が止まり、
 * 空いたときに途中のこまを飛ばして現れる。
 */
function revealMotion(beginMs: number, turnA: boolean) {
  const rules: string[] = [];
  const kind = `${beginMs}${turnA ? "-turn-a" : ""}`;
  const animation = (part: string, endMs: number, ...frames: [css: string, ...atMs: number[]][]) => {
    const name = `startup-${part}-${kind}`;
    const at = (ms: number) => `${(ms / endMs) * 100}%`;
    rules.push(`@keyframes ${name} { ${frames.map(([css, ...times]) => `${times.map(at).join(", ")} { ${css} }`).join(" ")} }`);
    return `${name} ${endMs}ms linear`;
  };
  const strokes = STROKES.map(({ name, startMs, durationMs }) => {
    const startsAt = beginMs + startMs;
    return animation(`stroke-${name}`, startsAt + durationMs,
      // --sx / --sy: 筆の跡の初期位置。中のロゴは逆向き (--side: -1) に同じ量だけ動く。
      ["transform: translate(calc(var(--logo-size) * var(--sx) * var(--side)), calc(var(--logo-size) * var(--sy) * var(--side))); animation-timing-function: cubic-bezier(0.3, 0.3, 0.6, 0.9)", 0, startsAt],
      ["transform: translate(0, 0)", startsAt + durationMs]);
  });
  const settlesAt = beginMs + STROKES_MS - LOGO_IN_BEFORE_MS;
  const logo = animation("logo", settlesAt + LOGO_IN_MS,
    ["opacity: 0; animation-timing-function: ease-out", 0, settlesAt],
    ["opacity: 1", settlesAt + LOGO_IN_MS]);
  // ∀ は 2 本目の筆が上を通る間に消える。
  const goesAt = beginMs + STROKES[1].startMs;
  const mark = turnA ? animation("mark", goesAt + STROKES[1].durationMs,
    ["opacity: 0; transform: scale(0.9); animation-timing-function: cubic-bezier(0.22, 1, 0.36, 1)", 0],
    ["opacity: 1; transform: scale(1)", MARK_IN_MS, goesAt],
    ["opacity: 0; transform: scale(1)", goesAt + STROKES[1].durationMs]) : undefined;
  return { id: `startup-splash-${kind}`, css: rules.join("\n"), mark, logo, strokes };
}

/**
 * 斜めの筆 3 本でロゴが現れる。`turnA` なら先に ∀ が現れ、筆がそれをロゴに変える (起動のときだけ)。
 * `afterMs` は ∀ を出さないときに、筆が動き始めるまで待つ時間。
 */
export function LogoReveal({ logo: Logo = StudioLogo, logoRef, turnA = false, afterMs = 0 }: {
  logo?: SplashLogo;
  logoRef?: Ref<HTMLElement>;
  turnA?: boolean;
  afterMs?: number;
}) {
  const motion = revealMotion(turnA ? MARK_IN_MS + MARK_HOLD_MS : afterMs, turnA);
  return (
    <div className="startup-splash-stage" style={{ "--logo-in": motion.logo, "--mark-in-out": motion.mark } as CSSProperties}>
      {/* `precedence` があると React は <head> に 1 つだけ置き、消さない。出し入れするたびに画面全体のスタイルを計算し直さずに済む。 */}
      <style href={motion.id} precedence="startup-splash">{motion.css}</style>
      {/* Turn A (∀)。Boost の起動画面と同じ字形を、フォントに依らないよう輪郭で持つ。 */}
      {turnA && <svg className="startup-splash-mark" viewBox="0 0 771 840" focusable="false">
        <path
          fill="currentColor"
          fillRule="evenodd"
          d="M110 0 217.5 227H553.5L661 0 771 50.5 385.5 840 0 50.5ZM268.5 334 385.5 589 503 334Z"
        />
      </svg>}
      <div className="startup-splash-logo-frame">
        <Logo ref={logoRef} className="startup-splash-logo" />
        {STROKES.map(({ name }, index) => (
          <span key={name} className={`startup-splash-stroke is-${name}`} style={{ "--stroke": motion.strokes[index], "--lift": Logo.lifts?.[name] } as CSSProperties}>
            <span className="startup-splash-sweep">
              <Logo stroke={name} />
            </span>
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
async function introEndsAt(logo: HTMLElement | null): Promise<number> {
  const animations = logo?.getAnimations?.();
  if (!animations) return performance.now() + STATIC_VISIBLE_MS;
  if (animations.length > 0) {
    await Promise.allSettled(animations.map((animation) => animation.ready));
    return LOGO_HOLD_MS + Math.max(...animations.map(({ startTime, effect }) => Number(startTime) + Number(effect?.getComputedTiming().endTime)));
  }
  // アニメーションが無いのは「動きを減らす」設定か、hydration より前に描き終わっているとき。
  return performance.now() + (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? STATIC_VISIBLE_MS : 0);
}

/**
 * `logo` はほかのアプリが自分のロゴにするため。`turnA={false}` は、同じ起動の中で画面だけを読み直したとき。
 * `hurried` は待ちきれない人がいるか (iPad で画面に触れた)。こまごとに尋ね、そうなら描き終わりを待たず、用意ができしだい退く。
 */
export function StartupSplash({ logo, turnA = true, hurried }: { logo?: SplashLogo; turnA?: boolean; hurried?: () => boolean }) {
  const [phase, setPhase] = useState<"visible" | "leaving" | "hidden">("visible");
  const logoRef = useRef<HTMLElement>(null);

  useEffect(() => {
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
    if (logoRef.current instanceof HTMLImageElement) logoRef.current.decode().catch(() => undefined);
    void introEndsAt(logoRef.current).then((at) => {
      introEnd = at;
    });
    window.addEventListener(APP_READY_EVENT, handleAppReady);
    const maxTimeoutId = window.setTimeout(leave, SPLASH_MAX_VISIBLE_MS);
    leaveIfReady();
    return () => {
      stopWaiting();
      window.clearTimeout(leaveTimeoutId);
    };
  }, [hurried]);

  if (phase === "hidden") {
    return null;
  }

  return (
    <div
      className={`startup-splash ${phase === "leaving" ? "is-leaving" : ""}`}
      style={{ "--splash-fade-out": `${SPLASH_FADE_OUT_MS}ms` } as CSSProperties}
      aria-hidden="true"
      {...{ [SPLASH_MARKER_ATTRIBUTE]: "" }}
    >
      <LogoReveal logo={logo} logoRef={logoRef} turnA={turnA} />
    </div>
  );
}
