import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { APP_READY_EVENT, SPLASH_FADE_OUT_MS, SPLASH_MARKER_ATTRIBUTE, SPLASH_MAX_VISIBLE_MS } from "@/components/StartupSplash";
import { Button } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Shimmer } from "@/components/ui/Shimmer";
import { sendToTablet } from "@/components/editor/notebook/host";
import { howFar, type ImportProgress } from "./converter";
import { NoteLogo } from "./NoteMark";
import { PenReveal } from "./PenReveal";
import { SEEN_MS } from "./pen-motion";

/** A wait of up to a second needs no sign. The ground comes in the last fifth of it (`note-quiet`), and then the pen. */
const QUIET_MS = 1000;
const GROUND_MS = QUIET_MS * .8;
const quiet = { "--quiet": `${QUIET_MS}ms` } as CSSProperties;
const logo = <PenReveal afterMs={QUIET_MS}/>;
/** Under the splash, which has shown the motion: the logo stays where it is when the splash goes. */
const still = <div className="startup-splash-logo-frame"><NoteLogo/></div>;

const splashed = () => !!document.querySelector(`[${SPLASH_MARKER_ATTRIBUTE}]`);

/**
 * What covers something while it is loaded (`on`). If that is over before the cover is seen, there has been none. But once the pen has
 * come, it writes the logo to its end, and the logo is seen for a while (`SEEN_MS`), also for what is loaded meanwhile. Who touches it
 * does not want to wait for that.
 */
function useCover(on: boolean) {
  const begin = () => ({ at: performance.now(), still: splashed(), leaving: false });
  const [cover, setCover] = useState(() => on ? begin() : undefined);
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (on) {
      const next = begin();
      setCover(cover => cover?.leaving === false ? cover : next);
      return;
    }
    if (!cover || !element.current) return;
    // The motion counts, not the time of the load: a busy page shows the first of it late, and then it goes on by itself.
    const { dataset } = element.current, [motion] = element.current.querySelector(".startup-splash-logo")!.getAnimations();
    const from = cover.still ? -Infinity : motion ? Number(motion.startTime ?? Infinity) : cover.at;
    const until = motion ? from + Number(motion.effect!.getComputedTiming().endTime) + SEEN_MS : from;
    let frame = 0, timer = 0;
    const end = () => {
      const now = performance.now(), touched = Number(dataset.touched) > from + GROUND_MS;
      if (now < from + GROUND_MS) setCover(undefined);
      else if (now >= from + QUIET_MS && now < until && !touched) frame = requestAnimationFrame(end);
      else {
        setCover({ ...cover, leaving: true });
        timer = window.setTimeout(() => setCover(undefined), SPLASH_FADE_OUT_MS);
      }
    };
    end();
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [on]);
  return { cover, element };
}

/** What is said of a wait which has become long, as long as it is one. */
function Late({ on, children }: { on: boolean; children: ReactNode }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), SPLASH_MAX_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [on]);
  return late && children;
}

/** The cover may be gone before a touch on it ends: as with the splash (`start.js`), iPadOS makes nothing of one, but for the buttons. */
const onlyTouched = (event: TouchEvent) => { if (!(event.target as Element).closest("button")) event.preventDefault(); };

/**
 * The logo over the whole app while something is opened or read. `children` stand under it as soon as it is seen, `late`
 * once it takes long. When it is over it goes as the splash does: what is under it can be touched while it still fades.
 */
export function Loading({ on, children, late }: { on: boolean; children?: ReactNode; late: ReactNode }) {
  const { cover, element } = useCover(on);
  if (!cover) return null;
  return <div key={cover.at} ref={made => { element.current = made; made?.addEventListener("touchstart", onlyTouched, { passive: false }); }}
    className={`startup-splash note-loading${cover.leaving ? " is-leaving" : ""}`} style={cover.still ? undefined : quiet} role="status">
    {cover.still ? still : logo}
    <div>{children ?? <Late on={on}>{late}</Late>}</div>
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

/**
 * The same in one part of the screen, in the place of what is loaded there (`children`). The words are for who cannot see it. A tap on it is
 * over before it goes, so that nothing else hears of that.
 */
export function LoadingPart({ on, words, children }: { on: boolean; words: string; children?: ReactNode }) {
  const { cover, element } = useCover(on);
  if (!cover || cover.leaving) return children;
  return <div key={cover.at} ref={element} className="note-wait" style={cover.still ? undefined : quiet} role="status"
    onClick={({ currentTarget, timeStamp }) => { currentTarget.dataset.touched = `${timeStamp}`; }}>
    {cover.still ? still : logo}{on && <span className="visually-hidden">{words}</span>}
  </div>;
}
