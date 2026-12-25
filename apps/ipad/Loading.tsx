import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { APP_READY_EVENT, LogoReveal, SPLASH_FADE_OUT_MS, SPLASH_MARKER_ATTRIBUTE, SPLASH_MAX_VISIBLE_MS } from "@/components/StartupSplash";
import { Button } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Shimmer } from "@/components/ui/Shimmer";
import { sendToTablet } from "@/components/editor/notebook/host";
import { howFar, type ImportProgress } from "./converter";
import { NoteLogo } from "./NoteMark";

/** A wait of up to a second needs no sign. The ground comes in the last fifth of it (`note-quiet`), and then the strokes begin. */
const QUIET_MS = 1000;
const quiet = { "--quiet": `${QUIET_MS}ms` } as CSSProperties;
const logo = <LogoReveal logo={NoteLogo} afterMs={QUIET_MS}/>;
/** Under the splash, which has shown the motion: the logo stays where it is when the splash goes. */
const still = <div className="startup-splash-logo-frame"><NoteLogo className="startup-splash-logo"/></div>;

const splashed = () => !!document.querySelector(`[${SPLASH_MARKER_ATTRIBUTE}]`);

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
      began.current = { at: performance.now(), still: splashed() };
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

function Importing({ name, ...progress }: ImportProgress) {
  const [stopping, stop] = useState(false);
  return <>
    <strong>{name}</strong>
    <ProgressBar label="取り込み" percent={progress.total ? (progress.done ?? 0) / progress.total * 100 : undefined}/>
    <span>{stopping ? "やめています…" : howFar(progress)}</span>
    <Button tone="secondary" disabled={stopping} onClick={() => {
      stop(true);
      window.dispatchEvent(new Event("sigma-import-cancel"));
      // The app has the file until it has arrived.
      sendToTablet({ action: "open", operation: "stop" });
    }}>キャンセル</Button>
  </>;
}

/** A note or a shared material is on its way to the front, or does not come after all. The app tells it of its files in the same way. */
export const setOpening = (on: boolean) => { window.dispatchEvent(new CustomEvent("sigma-loading", { detail: on })); };
let coming = false;
/** Until the editor says that it is there, as when SIGMA Studio starts. */
function followOpening(tell: () => void) {
  const told = (event: Event) => { coming = event.type !== APP_READY_EVENT && (event as CustomEvent<boolean>).detail; tell(); };
  const events = ["sigma-loading", APP_READY_EVENT];
  for (const name of events) window.addEventListener(name, told);
  return () => { for (const name of events) window.removeEventListener(name, told); };
}

/**
 * The loading of the whole app: something is on its way to the front, a file is imported, or nothing has been `visible` yet since
 * the page was loaded. The app around it knows none of this, for with each change it would draw the open notes again, which takes
 * long with a heavy one. What is `shown` without an editor (the library, a message) is there at once.
 */
export function AppLoading({ visible, shown, giveUp }: { visible: boolean; shown: boolean; giveUp(): void }) {
  const opening = useSyncExternalStore(followOpening, () => coming);
  const [importing, setImporting] = useState<ImportProgress>();
  const [empty, setEmpty] = useState(splashed);
  if (empty && visible) setEmpty(false);
  useEffect(() => {
    const progress = (event: Event) => { const { detail } = event as CustomEvent<ImportProgress>; setImporting(detail.name ? detail : undefined); };
    window.addEventListener("sigma-import-progress", progress);
    return () => window.removeEventListener("sigma-import-progress", progress);
  }, []);
  const over = (shown || !!importing) && !opening;
  useEffect(() => { if (over) window.dispatchEvent(new Event(APP_READY_EVENT)); }, [over]);
  return <Loading on={opening || empty || !!importing} late={<>
    <Shimmer>{opening ? "ノートを開いています" : "読み込んでいます"}</Shimmer>
    <Button tone="secondary" onClick={() => { giveUp(); setOpening(false); sendToTablet({ action: "workspace" }); }}>ノートの一覧へ</Button>
  </>}>{importing && <Importing {...importing}/>}</Loading>;
}

/** The same in one part of the screen. The words are for who cannot see it. */
export function LoadingPart({ children }: { children: string }) {
  return <div className="note-wait" style={quiet} role="status">{logo}<span className="visually-hidden">{children}</span></div>;
}
