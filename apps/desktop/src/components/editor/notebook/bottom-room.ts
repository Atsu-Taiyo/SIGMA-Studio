import { useSyncExternalStore } from "react";
import type { Region } from "./island-dock";
import { seenBottom } from "./screen-keyboard";

/**
 * How far from the bottom of the screen a control stays, in CSS pixels: `--bottom-room`, which the iPad sets so that
 * nothing is dragged from the place of the swipe that leaves the app. `.notebook-tools` carries it as a length.
 */
export function bottomRoom(): number {
  const tools = document.querySelector(".notebook-tools");
  return (tools && Number.parseFloat(getComputedStyle(tools).scrollMarginBottom)) || 8;
}

let sheet = 0;
const told = new Set<() => void>();
/** How far a sheet reaches up from the bottom of the screen, as the questions to SIGMA AI do in portrait. The islands stay above it. */
export function setBottomSheet(height: number): void {
  if (height === sheet) return;
  sheet = height;
  for (const tell of told) tell();
}
export const useBottomSheet = () => useSyncExternalStore(tell => { told.add(tell); return () => told.delete(tell); }, () => sheet, () => 0);

/**
 * The part of the window for the islands and for all that opens from them: below the bar, beside the list of pages and
 * the questions to SIGMA AI. On the PC, and while the list lies over them in a narrow window, there is none.
 */
export function islandsRoom(): Region | undefined {
  const islands = document.querySelector(".notebook-islands");
  if (!islands || getComputedStyle(islands).visibility === "hidden") return undefined;
  const { left, top, right } = islands.getBoundingClientRect();
  return { left, top, right, bottom: window.innerHeight - sheet };
}

/** The islands which lie over the paper right below the bar (`Islands.tsx`): undo and the way back, and the settings of the tool where they lie there too. */
export const ISLANDS_AT_TOP = ".notebook-islands > .notebook-island, [data-dock=top] > .notebook-berth";

/** Where on the screen `room` is not under the settings of the tool, which take the edge at the bottom or at a side they were put to. */
export function besideDock({ left, top, right, bottom }: Region): Region {
  const berth = document.querySelector(".notebook-islands:not([data-dock=top]) > .notebook-berth"), box = berth?.getBoundingClientRect();
  switch (berth?.parentElement!.dataset.dock) {
    case "left": return { left: Math.max(left, box!.right), top, right, bottom };
    case "right": return { left, top, right: Math.min(right, box!.left), bottom };
    case "bottom": return { left, top, right, bottom: Math.min(bottom, box!.top) };
    default: return { left, top, right, bottom };
  }
}

/** How far down the screen a line which is written is seen: above a keyboard, and above the settings of the tool where these lie at the bottom. */
export const seenLine = () => besideDock({ left: 0, top: 0, right: window.innerWidth, bottom: seenBottom() }).bottom;

/** Where on the screen the paper is free for what lies beside a selection: below the bar and the islands which lie under it, and beside the settings of the tool. */
export function freeRoom(): Region {
  const top = Math.max(0, ...Array.from(document.querySelectorAll(`.notebook-tools, ${ISLANDS_AT_TOP}`), el => el.getBoundingClientRect().bottom));
  return besideDock({ left: 0, top, right: window.innerWidth, bottom: window.innerHeight });
}
