import { useState } from "react";

const STORAGE_KEY = "sigma-studio:notebook.recent-colors";
/** One row under the colors which are always there, also in the panel. */
const MAX = 6;
const isColor = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/.test(value);

/** The colors chosen last, the newest first and each once. */
export function withRecentColor(colors: readonly string[], color: string): string[] {
  const value = color.toLowerCase();
  return [value, ...colors.filter(other => other !== value)].filter(isColor).slice(0, MAX);
}
export function readRecentColors(stored: string | null): string[] {
  try {
    const colors: unknown = JSON.parse(stored ?? "[]");
    return Array.isArray(colors) ? colors.filter(isColor).slice(0, MAX) : [];
  } catch { return []; }
}

const read = () => { try { return readRecentColors(localStorage.getItem(STORAGE_KEY)); } catch { return []; } };
/** Kept on this device, for all notes. */
export function useRecentColors(): [colors: readonly string[], remember: (color: string) => void] {
  const [colors, set] = useState<readonly string[]>(() => typeof window === "undefined" ? [] : read());
  return [colors, color => {
    const next = withRecentColor(read(), color);
    set(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* They are still offered until the app is closed. */ }
  }];
}
