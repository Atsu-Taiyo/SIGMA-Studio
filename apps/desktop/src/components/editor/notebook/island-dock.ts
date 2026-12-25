import { createContext } from "react";
import type { ScreenPoint } from "./views";

/** The edges of the screen at which the settings of the tool in hand can lie over the paper (`Islands.tsx`). */
export const DOCKS = ["top", "bottom", "left", "right"] as const;
export type Dock = typeof DOCKS[number];
/** At the sides they stand one below the other, at the top and at the bottom in a row. */
export const isUpright = (dock: Dock) => dock === "left" || dock === "right";
/** What opens from them goes this way: over the paper, and never beyond their own edge. */
export const INWARD = { top: "bottom", bottom: "top", left: "right", right: "left" } as const satisfies Record<Dock, Dock>;
/** For the buttons of an island: which way what they open goes. In the bar of the PC and beside what is chosen it goes down. */
export const Opens = createContext<Dock>("bottom");

/** Where the island can be, on the screen. */
export interface Region { left: number; top: number; right: number; bottom: number }
/** How thick an island is. */
const THICK = 48;
/** An edge without its ends: in a corner two of them would be equally near. */
const CORNER_PX = 96;
/** From this far an edge draws the island to itself, in a small window from less far. In the middle of the paper none does. */
const DRAWS_PX = 160, DRAWS_PART = .3;
/** So much nearer than the one before another edge has to be: the island does not go to and fro between two. */
const NEARER_PX = 24;

const beyond = (value: number, from: number, to: number) => Math.max(from - value, value - to, 0);

/**
 * The edge at which the island lands when it is let go at `at`: the nearest one, once it is near enough. Until then it is
 * the one it was drawn to last, `now`.
 */
export function dockAt({ left, top, right, bottom }: Region, at: ScreenPoint, now: Dock): Dock {
  const width = right - left, height = bottom - top;
  const depth: Record<Dock, number> = { top: at.y - top, bottom: bottom - at.y, left: at.x - left, right: right - at.x };
  const away = (dock: Dock) => {
    const end = Math.min(CORNER_PX, (isUpright(dock) ? height : width) / 4);
    return Math.hypot(Math.max(0, depth[dock] - THICK), isUpright(dock) ? beyond(at.y, top + end, bottom - end) : beyond(at.x, left + end, right - end));
  };
  const nearest = DOCKS.toSorted((a, b) => away(a) - away(b))[0];
  return away(nearest) < Math.min(DRAWS_PX, DRAWS_PART * Math.min(width, height)) && away(nearest) < away(now) - NEARER_PX ? nearest : now;
}

/** The same for an island which was thrown at `at` and would rest at `rest`: it goes to the edge it meets on its way. */
export function dockThrown(region: Region, at: ScreenPoint, rest: ScreenPoint, now: Dock): Dock {
  const by = { x: rest.x - at.x, y: rest.y - at.y };
  const part = Math.max(0, Math.min(1, by.x ? ((by.x < 0 ? region.left : region.right) - at.x) / by.x : 1, by.y ? ((by.y < 0 ? region.top : region.bottom) - at.y) / by.y : 1));
  return dockAt(region, { x: at.x + by.x * part, y: at.y + by.y * part }, now);
}
