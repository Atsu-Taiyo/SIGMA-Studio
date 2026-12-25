const STORAGE_KEY = "sigma-studio:notebook.recent-colors";
/** パレットの1行の数。 */
const MAX = 10;
const isColor = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/.test(value);

/** 新しい順に1つずつ。 */
export function withRecentColor(colors: readonly string[], color: string): string[] {
  const value = color.toLowerCase();
  return [value, ...colors.filter((other) => other !== value)].filter(isColor).slice(0, MAX);
}

export function parseRecentColors(stored: string | null): string[] {
  try {
    const colors: unknown = JSON.parse(stored ?? "[]");
    return Array.isArray(colors) ? colors.filter(isColor).slice(0, MAX) : [];
  } catch {
    return [];
  }
}

/** この端末で最近選んだ色。どの教材にも、文字・線・塗りのどのパレットにも同じものが出る。 */
export function readRecentColors(): string[] {
  try {
    return parseRecentColors(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return [];
  }
}

export function rememberColor(color: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(withRecentColor(readRecentColors(), color)));
  } catch {
    // 覚えられなくても、選んだ色は使える。
  }
}
