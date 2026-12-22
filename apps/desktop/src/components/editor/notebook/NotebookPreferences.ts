import { createContext, type ReactNode } from "react";
import type { PageBackground, SigmaDocument } from "@/features/document";

/** Optional settings surface supplied by the notebook host. */
export interface NotebookPreferencesProps {
  doc: SigmaDocument;
  commit(change: (current: SigmaDocument) => SigmaDocument): boolean;
  close(): void;
  paper: PageBackground;
  setPaper(value: PageBackground): void;
  firstPage: number;
  lastPage: number;
}
export const NotebookPreferences = createContext<((props: NotebookPreferencesProps) => ReactNode) | null>(null);
