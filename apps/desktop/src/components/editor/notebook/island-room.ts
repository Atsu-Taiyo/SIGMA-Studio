/**
 * What an island over the paper shows follows from the room beside the others: it never reaches over the edge of the
 * screen, and nothing in it scrolls. What has no room is under a button, one press away. So it is with the settings in
 * the bar of the PC (`PenBar`). All lengths are points of the screen, as in `notebook.css`.
 */
const BUTTON = 44, LINE = 9;
/** How far below the bar the islands reach, and a little more. */
export const ISLANDS_REACH = 60;
/** The edge of an island, the grip which moves it, and the button which folds it. */
const EDGE = 4, GRIP = 28, FOLD = BUTTON;
/** With less than this the grip is not worth its place. The button which folds the island moves it as well. */
const GRIP_FROM = 360;
/** With this many added colors in sight the kinds and the widths still have all their buttons. More of them take the place of the widths. */
const ADDED_FIRST = 2;
/** This many colors of a text are in sight, or only the one in hand. */
const COLORS_FIRST = 4;

/** What is left for the settings of a tool in `space`, from one end of the island to the other. */
export function islandRoom(space: number): { grip: boolean; room: number } {
  const grip = space >= GRIP_FROM;
  return { grip, room: space - EDGE - FOLD - (grip ? GRIP : 0) };
}

/** How many of each there are, or are in sight. `lead` is the kinds of "write", or the figures. */
export interface InkCounts { lead: number; widths: number; colors: number }
/** `width`: how far the island reaches. */
export interface InkSight extends InkCounts { width: number }

/**
 * The kinds, the widths and the colors of an ink in `room`, and after them "＋", which has all other colors, and the
 * widths where none is in sight. As the room gets smaller, first the widths go under the one in hand, then the kinds;
 * the `basic` colors stay as long as there is room for them. `beside`: other buttons. `like`: with as many kinds and
 * widths as the sight of another ink, so that they stay in their places.
 */
export function inkSight(room: number, all: InkCounts & { basic: number }, beside = 0, like?: InkCounts): InkSight {
  const of = (lead: number, widths: number, colors: number): InkSight => ({ lead, widths, colors,
    width: (lead + widths + colors + 1 + beside) * BUTTON + (widths ? 2 : 1) * LINE });
  const fitting = (lead: number, widths: number, least: number) => {
    const colors = Math.min(all.colors, Math.floor((room - of(lead, widths, 0).width) / BUTTON));
    return colors >= Math.min(least, all.colors) ? of(lead, widths, colors) : undefined;
  };
  if (like) return fitting(like.lead, like.widths, 1) ?? of(like.lead, like.widths, 0);
  return fitting(all.lead, all.widths, all.basic + ADDED_FIRST) ?? fitting(all.lead, 1, all.basic) ?? fitting(1, all.widths, all.basic)
    ?? fitting(1, 1, 1) ?? fitting(1, 0, 1) ?? of(1, 0, 0);
}

export interface TextSight { arrows: boolean; colors: number; marks: boolean; math: boolean }
/**
 * The size of text, its color and the button for all settings are always there. As the room gets smaller, first bold,
 * italic and underline go, then the colors but the one in hand, then the arrows of the size and the formula: all of
 * them are in the panel as well.
 */
export function textSight(room: number, all: number): TextSight {
  for (const [arrows, marks, math, least] of [[true, true, true, COLORS_FIRST], [true, false, true, COLORS_FIRST], [true, false, true, 0], [false, false, true, 0]] as const) {
    const buttons = 3 + (arrows ? 2 : 0) + (marks ? 3 : 0) + (math ? 1 : 0), colors = Math.min(all, Math.floor((room - buttons * BUTTON - 2 * LINE) / BUTTON));
    if (colors >= least) return { arrows, colors: colors < COLORS_FIRST ? 0 : colors, marks, math };
  }
  return { arrows: false, colors: 0, marks: false, math: false };
}

/** How many colors of a text are in sight on the PC, between the size with its arrows and "＋" with the menu of the rest. */
export const menuTextSight = (room: number): number => Math.max(1, Math.floor((room - 5 * BUTTON - 2 * LINE) / BUTTON));

/** Which groups of buttons are under one button each, from the last to the first, until all fit in `room`. */
export function foldedGroups(room: number, groups: readonly number[]): boolean[] {
  const folded = groups.map(() => false);
  const width = () => groups.reduce((sum, count, i) => sum + (folded[i] ? 1 : count) * BUTTON, (groups.length - 1) * LINE);
  for (let i = groups.length - 1; i >= 0 && width() > room; i--) folded[i] = true;
  return folded;
}

interface Box { left: number; top: number; right: number; bottom: number }
/** An island this close to the tip gives way, and one under the hand, which lies below the tip on its own side. */
const TIP = 64, HAND = { width: 160, height: 200 };

/** Whether an island is in the way of the pencil at `tip`. */
export function inTheWay(island: Box, tip: { x: number; y: number }, leftHanded: boolean): boolean {
  const aside = Math.max(island.left - tip.x, tip.x - island.right, 0), away = Math.max(island.top - tip.y, tip.y - island.bottom, 0);
  if (Math.hypot(aside, away) < TIP) return true;
  const from = leftHanded ? tip.x - HAND.width : tip.x;
  return island.right > from && island.left < from + HAND.width && island.bottom > tip.y && island.top < tip.y + HAND.height;
}
