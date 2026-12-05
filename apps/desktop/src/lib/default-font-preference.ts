import { TEX_BODY_FONT_FAMILY } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";

/**
 * 書体の好み。`defaultFontFamily` は新しい教材の既定の書体 (null = 既定を使わず、最後に選んだ書体を
 * 引き継ぐ)、`fontFamily` は最後に選んだ書体。デスクトップでは設定ファイル、Web ではこのブラウザに残る。
 */
export interface EditorFontPreferences {
  fontFamily: string | null;
  defaultFontFamily: string | null;
}

/** 設定を触っていないときの既定。 */
const INITIAL_DEFAULT_FONT_FAMILY = TEX_BODY_FONT_FAMILY;
/** 「最後に選んだフォント」を選んだ印。値が無いこと (設定を触っていない) と区別する。 */
const LAST_CHOSEN = "last-chosen";
const STORAGE_KEY = "sigma-studio:default-font";
const RECENT_FONTS_KEY = "sigma-studio:recent-fonts";
const listeners = new Set<(fontFamily: string | null) => void>();

function readStoredDefault(stored: string | null | undefined): string | null {
  if (stored === LAST_CHOSEN) return null;
  return stored || INITIAL_DEFAULT_FONT_FAMILY;
}

export function loadRecentFontFamilies(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(RECENT_FONTS_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function saveRecentFontFamilies(fontFamilies: readonly string[]): void {
  try {
    window.localStorage.setItem(RECENT_FONTS_KEY, JSON.stringify(fontFamilies));
  } catch { /* Storage can be unavailable. */ }
}

export async function loadEditorFontPreferences(): Promise<EditorFontPreferences> {
  const bridge = getDesktopBridge();
  if (bridge) {
    const preferences = await bridge.app.getEditorPreferences?.();
    return {
      fontFamily: preferences?.fontFamily ?? null,
      defaultFontFamily: readStoredDefault(preferences?.defaultFontFamily),
    };
  }
  let stored: string | null = null;
  try { stored = localStorage.getItem(STORAGE_KEY); } catch { /* Storage can be unavailable. */ }
  return { fontFamily: loadRecentFontFamilies()[0] ?? null, defaultFontFamily: readStoredDefault(stored) };
}

/** 既定の書体を保存し、開いているすべての編集面へ知らせる。保存できなければ知らせずに投げる。 */
export async function saveDefaultFontFamily(fontFamily: string | null): Promise<void> {
  const stored = fontFamily ?? LAST_CHOSEN;
  const bridge = getDesktopBridge();
  if (bridge) {
    if (!bridge.app.saveEditorPreferences) throw new Error("Editor preferences are unavailable");
    await bridge.app.saveEditorPreferences({ defaultFontFamily: stored });
  } else {
    localStorage.setItem(STORAGE_KEY, stored);
  }
  listeners.forEach((listener) => listener(fontFamily));
}

export function subscribeDefaultFontFamily(listener: (fontFamily: string | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
