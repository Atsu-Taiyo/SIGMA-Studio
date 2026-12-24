import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { LogoReveal, SPLASH_FADE_OUT_MS, SPLASH_MARKER_ATTRIBUTE, SPLASH_MAX_VISIBLE_MS } from "@/components/StartupSplash";
import { Button } from "@/components/ui/Button";
import { sendToTablet } from "@/components/editor/notebook/host";
import type { ImportProgress } from "./import";
import { NoteLogo } from "./NoteMark";

/** A wait of up to a second needs no sign. The ground comes in the last fifth of it (`note-quiet`), and then the strokes begin. */
const QUIET_MS = 1000;
const quiet = { "--quiet": `${QUIET_MS}ms` } as CSSProperties;
const logo = <LogoReveal logo={NoteLogo} afterMs={QUIET_MS}/>;
/** Under the splash, which has shown the motion: the logo stays where it is when the splash goes. */
const still = <div className="startup-splash-logo-frame"><NoteLogo className="startup-splash-logo"/></div>;

/** What is said of a wait which has become long. */
function Late({ children }: { children: ReactNode }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SPLASH_MAX_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return late && children;
}

/**
 * The logo over the whole app while something is opened or read. `children` stand under it as soon as it is seen, `late`
 * once it takes long. When it is over it goes as the splash does: what is under it can be touched at once.
 */
export function Loading({ on, children, late }: { on: boolean; children?: ReactNode; late: ReactNode }) {
  const [phase, setPhase] = useState<"away" | "here" | "leaving">("away");
  const began = useRef({ at: 0, still: false });
  useLayoutEffect(() => {
    if (on) {
      began.current = { at: performance.now(), still: !!document.querySelector(`[${SPLASH_MARKER_ATTRIBUTE}]`) };
      setPhase("here");
      return;
    }
    const seen = began.current.still || performance.now() - began.current.at > QUIET_MS * .8;
    setPhase(phase => phase === "here" && seen ? "leaving" : "away");
    const timer = setTimeout(() => setPhase("away"), SPLASH_FADE_OUT_MS);
    return () => clearTimeout(timer);
  }, [on]);
  if (phase === "away") return null;
  const { at, still: under } = began.current;
  return <div key={at} className={`startup-splash note-loading${phase === "leaving" ? " is-leaving" : ""}`} style={under ? undefined : quiet} role="status">
    {under ? still : logo}
    <div>{children ?? <Late>{late}</Late>}</div>
  </div>;
}

export function Importing({ name, done = 0, total }: ImportProgress) {
  const [stopping, stop] = useState(false);
  return <>
    <strong>{name}</strong>
    <progress className="tablet-progress" aria-label="読み込み" {...(total && { value: done, max: total })}/>
    <span>{stopping ? "やめています…" : total ? `${done} / ${total} ページ` : done ? `${done}冊目` : "読み込んでいます"}</span>
    <Button tone="secondary" disabled={stopping} onClick={() => {
      stop(true);
      window.dispatchEvent(new Event("sigma-import-cancel"));
      // The app has the file until it has arrived.
      sendToTablet({ action: "open", operation: "stop" });
    }}>キャンセル</Button>
  </>;
}

/** The same in one part of the screen. The words are for who cannot see it. */
export function LoadingPart({ children }: { children: string }) {
  return <div className="note-wait" style={quiet} role="status">{logo}<span className="visually-hidden">{children}</span></div>;
}
