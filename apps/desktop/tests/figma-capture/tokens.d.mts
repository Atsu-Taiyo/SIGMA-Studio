export type Token = { set: string; name: string; scopes: string[]; code?: string; from?: string; alias?: string; value: string | number };
export type TextStyle = { name: string; size: number; weight?: number | null; line: number | null; font: string };
export type Values = { variables: Token[]; styles: TextStyle[]; shadows: Record<string, string> };
export const FONT: { ui: string; document: string };
export const READ_SCRIPT: string;
export function colour(text: string, read: (name: string) => string): number[];
export function codeTokens(file: (name: string) => string): Values;
export function shadowLayers(text: string, ring: string): string;
export function compare(code: Values, figma: Values): string[];
