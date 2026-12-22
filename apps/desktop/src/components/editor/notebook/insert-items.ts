import type { LucideIcon } from "lucide-react";

/** What an entry of "挿入" can reach when it is chosen. Add to it when a new entry needs more of the note. */
export interface InsertContext {
  /** The note is a whiteboard rather than pages. */
  board: boolean;
}
/** One entry of the "挿入" list at the right of the bar. The label is the same text as the same entry on the Mac. */
export interface InsertItem {
  id: string;
  label: (t: (key: string) => string) => string;
  icon: LucideIcon;
  /** Left out of the list where it cannot be used (for example on a whiteboard). */
  shown?: (context: InsertContext) => boolean;
  run: (context: InsertContext) => void;
}
/**
 * The entries of "挿入", in the order on the screen: photos and files first, then graphs, 3D, tables, videos.
 * The button is on the bar only while this list has entries. `t` reads the `editor` dictionary.
 */
export const INSERT_ITEMS: InsertItem[] = [];
