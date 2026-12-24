import { createContext, type ReactNode } from "react";
import type { ShowEraser } from "./EraserSettings";
import type { InkPreferences } from "./ink-preferences";
import type { PageBackground, SigmaDocument } from "@/features/document";

/** Optional settings surface supplied by the notebook host. */
export interface NotebookPreferencesProps {
  doc: SigmaDocument;
  commit(change: (current: SigmaDocument) => SigmaDocument): boolean;
  close(): void;
  editRegion(kind: "header" | "footer"): void;
  exportRecord(): void;
  preferences: InkPreferences;
  change(next: Partial<InkPreferences>): void;
  showEraser: ShowEraser;
  zoom: number;
  zoomTo(zoom: number): void;
  fit(): void;
  paper: PageBackground;
  setPaper(value: PageBackground): void;
  firstPage: number;
  lastPage: number;
}
export const NotebookPreferences = createContext<((props: NotebookPreferencesProps) => ReactNode) | null>(null);
