import { useEffect, useRef, useState } from "react";
import { sendToTablet } from "./host";

/**
 * How far the end of the last page is pulled up, in points of the screen, before letting go adds a page.
 * The rubber band of UIScrollView moves the page about half as far as the finger, so this is about 150pt of the finger:
 * a little more than the 128dp of Android's pull to refresh (64dp of the circle at half the rate), and far more than
 * the end of a scroll bounces while the finger is still on the glass.
 */
export const PULL_PX = 80;

/**
 * What the iPad app sends while a finger pulls the page past its end. `distance` is how far the end is above the
 * bottom of the view. Only the pull of a finger on the glass is sent: the glide after it and its bounce are not.
 * `fast`: the finger flies as in a flick, which scrolls and adds nothing however far it goes.
 */
export type PullDetail = { phase: "changed"; distance: number; fast?: boolean } | { phase: "ended" };

/** The share of the pull which is done, 0 while nothing is pulled. Letting go past `PULL_PX` calls `add`, once. */
export function usePullPage(enabled: boolean, add: () => void): number {
  const [distance, setDistance] = useState(0);
  const latest = useRef({ add, armed: false });
  useEffect(() => { latest.current.add = add; });
  useEffect(() => {
    if (!enabled) return;
    const state = latest.current;
    const arm = (armed: boolean) => {
      if (armed === state.armed) return;
      state.armed = armed;
      sendToTablet({ action: "pull", armed });
    };
    const pull = (e: Event) => {
      const detail = (e as CustomEvent<PullDetail>).detail;
      if (detail.phase === "changed") {
        // The mark is full only where letting go adds a page.
        const next = Math.min(Math.max(0, detail.distance), detail.fast ? PULL_PX - 1 : Infinity);
        setDistance(next);
        arm(next >= PULL_PX);
        return;
      }
      const armed = state.armed;
      state.armed = false;
      setDistance(0);
      if (armed) state.add();
    };
    window.addEventListener("sigma-pull", pull);
    return () => {
      window.removeEventListener("sigma-pull", pull);
      state.armed = false;
      setDistance(0);
    };
  }, [enabled]);
  return enabled ? distance / PULL_PX : 0;
}
