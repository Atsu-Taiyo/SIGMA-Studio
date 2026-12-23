import { createContext, type ReactNode } from "react";

/**
 * The tabs of what is open, one or many, given by the app around the editor. The iPad shows them in the upper row of its
 * bar, between the way home and the search. They carry the name of the note, so the bar has none of its own.
 */
export const BarTabs = createContext<ReactNode>(undefined);
