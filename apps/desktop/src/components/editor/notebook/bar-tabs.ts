import { createContext, type ReactNode } from "react";

/**
 * The tabs of the notes which are open, given by the app around the editor while there is more than one. The bar puts
 * them where the name of the note is (`bar`), or in a row of their own above it where there is less room (`row`).
 * They show the name, so the bar leaves its own out.
 */
export const BarTabs = createContext<((placement: "row" | "bar") => ReactNode) | undefined>(undefined);
