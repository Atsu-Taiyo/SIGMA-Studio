/**
 * What an island over the paper shows follows from the room beside the others: it never reaches over the edge of the
 * screen, and nothing in it scrolls. What has no room is under a button, one press away. All lengths are points of
 * the screen, as in `notebook.css`.
 */
const BUTTON = 44, LINE = 9;
/** How far below the bar the islands reach, and a little more. */
export const ISLANDS_REACH = 60;
/** The edge of an island, the grip which moves it, and the button which folds it. */
const EDGE = 4, GRIP = 28, FOLD = BUTTON;
/** With less than this the grip is not worth its place. The button which folds the island moves it as well. */
const GRIP_FROM = 360;
/** This many colors are in sight before the kinds and the widths are. */
const COLORS_FIRST = 4;

/** What is left for the settings of a tool in `space`, from one end of the island to the other. */
export function islandRoom(space: number): { grip: boolean; room: number } {
  const grip = space >= GRIP_FROM;
  return { grip, room: space - EDGE - FOLD - (grip ? GRIP : 0) };
}

/** How many of each there are, or are in sight. `lead` is the kinds of "write", or the figures. */
export interface InkCounts { lead: number; widths: number; colors: number }
export interface InkSight extends InkCounts {
  /** What is not in sight is under "more". The kinds have a button of their own when only one is in sight. */
  more: boolean;
  /** How far the island reaches. */
  width: number;
}

/**
 * The kinds, the widths and the colors of an ink in `room`. As it gets smaller, first the widths go, then the kinds,
 * then the colors; the ones in hand stay in sight as long as there is room for them. `beside`: other buttons.
 * `like`: with as many kinds and widths as the sight of another ink, so that they stay in their places.
 */
export function inkSight(room: number, all: InkCounts, beside = 0, like?: InkCounts): InkSight {
  const of = (lead: number, widths: number, colors: number, more: boolean): InkSight => ({ lead, widths, colors, more,
    width: (lead + widths + colors + beside + (more ? 1 : 0)) * BUTTON + (widths ? 2 : 1) * LINE });
  const fitting = (lead: number, widths: number, least: number) => {
    const whole = of(lead, widths, all.colors, false);
    if (widths === all.widths && whole.width <= room) return whole;
    const colors = Math.min(all.colors, Math.floor((room - of(lead, widths, 0, true).width) / BUTTON));
    return colors >= least ? of(lead, widths, colors, true) : undefined;
  };
  if (like) return fitting(like.lead, like.widths, 1) ?? of(like.lead, like.widths, 0, true);
  for (const lead of new Set([all.lead, 1])) for (const widths of new Set([all.widths, Math.min(3, all.widths), 1])) {
    const found = fitting(lead, widths, Math.min(COLORS_FIRST, all.colors));
    if (found) return found;
  }
  return fitting(1, 1, 1) ?? fitting(1, 0, 1) ?? of(1, 0, 0, true);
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
