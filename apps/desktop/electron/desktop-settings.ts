import { readFileSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { normalizeNewDocumentPageSetup, type NewDocumentPageSetup } from "@/features/document";
import { parseEditorCustomCommands, parseEditorShortcutOverrides } from "@/lib/editor-command-shortcuts";
import { DEFAULT_LOCALE, normalizeLocale, type AppLocale } from "@/lib/i18n/locale";
import {
  areAiSubagentSettingsEqual,
  DEFAULT_AI_SUBAGENT_SETTINGS,
  normalizeAiSubagentSettings,
  type AiSubagentSettings,
} from "@/lib/ai/subagent-settings";

const MAX_FONT_FAMILY_LENGTH = 512;
const MAX_CUSTOM_FONTS = 4096;
// 設定ファイルは起動中に何度も同期で読むので、ヘッダーのロゴ画像などで膨らませない。
const MAX_NEW_DOCUMENT_PAGE_SETUP_LENGTH = 2 * 1024 * 1024;

export interface DesktopSettings {
  codexBin?: string;
  claudeBin?: string;
  antigravityBin?: string;
  // 最後に選んだ書体。
  editorFontFamily?: string;
  // 設定画面で決めた既定の書体。キーの不在は「設定を触っていない」。値の解釈は renderer の lib/default-font-preference.ts。
  editorDefaultFontFamily?: string;
  customFonts?: DesktopCustomFont[];
  commandShortcuts?: unknown;
  customCommands?: unknown;
  // MCPサーバーが検証済み (verification.validationOk === true) と報告した pending 提案を、
  // baseRevision が現在のファイルrevisionと一致する場合に限り自動承認する。既定は無効 (false) で、
  // 未設定 (キー欠落) も false として扱う (readDesktopSettingsSync 参照)。
  aiAutoApplyVerifiedProposals?: boolean;
  // AIの権限「読み取りのみ」。true の間、AI は教材を読んで答えるだけで、編集案も設定の変更も作れない
  // (MCPサーバーが読み取り以外のツールを断る)。既定は無効 (false) で、true のときだけキーを書く。
  // 権限の 3 段階 (読み取りのみ / 承認を求める / 自動で適用) は lib/ai/ai-permission-mode.ts が
  // この値と aiAutoApplyVerifiedProposals から決める。
  aiReadOnlyMode?: boolean;
  // AIエージェント (Codex/Claude/Antigravity) にWeb検索を許可する。既定は有効 (true) で、
  // 未設定 (キー欠落) も true として扱う (isAiWebSearchEnabled 参照)。false のときだけ
  // キーを書き込む (設定ファイルを簡潔に保つため、他の bool 設定と極性が逆な点に注意)。
  aiWebSearchEnabled?: boolean;
  // AIエージェントがサブエージェントを使う設定 (全体のスイッチ・入れ子の深さ・同時に動かす数・
  // AIごとのスイッチ)。未設定 (キー欠落) は既定値 (DEFAULT_AI_SUBAGENT_SETTINGS) として扱い、
  // 既定値と同じ内容はキーごと書かない (resolveAiSubagentSettings 参照)。
  aiSubagents?: AiSubagentSettings;
  // UIの表示言語。mainプロセスとMCPサーバーも読むので、localStorageではなくここが正本。
  // 他の既定値と違いキーの「不在」が「まだ選んでいない」を意味する (= OSロケール検出に
  // 委ねる) ので、既定の ja を選んだ場合もキーを消さずに書く。
  uiLocale?: AppLocale;
  // 新しい空の教材が引き継ぐ用紙設定 (直前に開いていた教材のもの)。ホワイトボードは入らない。
  newDocumentPageSetup?: NewDocumentPageSetup;
  // エラーの記録 (落ちたときとエラー) を Sentry へ送る。既定は有効 (true) で、未設定 (キー欠落) も
  // true として扱い、false のときだけキーを書く (isCrashReportingEnabled 参照)。この端末だけの設定で、
  // アカウントの同期には載せない。
  crashReportsEnabled?: boolean;
  // 送ることを最初の起動で一度だけ知らせた。true のときだけキーを書く。
  crashReportsNoticeShown?: boolean;
}

export interface DesktopCustomFont {
  id: string;
  displayName: string;
  fileName: string;
  cssFamily: string;
  importedAt: string;
}

export interface DesktopCommandSettingsPayload {
  commandShortcuts?: unknown;
  customCommands?: unknown;
}

export interface DesktopEditorPreferences {
  fontFamily: string | null;
  defaultFontFamily: string | null;
}

export function desktopSettingsPath(dataDir: string): string {
  return path.join(dataDir, "settings.json");
}

function readDesktopSettingsRawSync(dataDir: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(desktopSettingsPath(dataDir), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

export function readDesktopSettingsSync(dataDir: string): DesktopSettings {
  return normalizeDesktopSettings(readDesktopSettingsRawSync(dataDir));
}

let desktopSettingsWriteQueue: Promise<void> = Promise.resolve();

export async function writeDesktopSettings(dataDir: string, settings: DesktopSettings): Promise<void> {
  const nextWrite = desktopSettingsWriteQueue.then(() => writeDesktopSettingsNow(dataDir, settings));
  desktopSettingsWriteQueue = nextWrite.catch(() => undefined);
  await nextWrite;
}

/**
 * 読んでから書くまでを、ほかの書き込みと同じ列でひと続きに行う (アカウントの同期用)。
 * `run` が読んだ後に別の書き込みが割り込まないので、読んだ内容から作った書き込みが、その間の変更を消さない。
 */
export async function transactDesktopSettings<T>(
  dataDir: string,
  run: (current: DesktopSettings, write: (settings: DesktopSettings) => Promise<void>) => Promise<T>,
): Promise<T> {
  const next = desktopSettingsWriteQueue.then(() => run(readDesktopSettingsSync(dataDir), settings => writeDesktopSettingsNow(dataDir, settings)));
  desktopSettingsWriteQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function writeDesktopSettingsNow(dataDir: string, settings: DesktopSettings): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  const next: Record<string, unknown> = { ...readDesktopSettingsRawSync(dataDir) };

  if ("codexBin" in settings) {
    setOptionalTrimmedSetting(next, "codexBin", settings.codexBin);
  }
  if ("claudeBin" in settings) {
    setOptionalTrimmedSetting(next, "claudeBin", settings.claudeBin);
  }
  if ("antigravityBin" in settings) {
    setOptionalTrimmedSetting(next, "antigravityBin", settings.antigravityBin);
  }
  if ("editorFontFamily" in settings) {
    const fontFamily = normalizeEditorFontFamily(settings.editorFontFamily);
    if (fontFamily) {
      next.editorFontFamily = fontFamily;
    } else {
      delete next.editorFontFamily;
    }
  }
  if ("editorDefaultFontFamily" in settings) {
    const fontFamily = normalizeEditorFontFamily(settings.editorDefaultFontFamily);
    if (fontFamily) {
      next.editorDefaultFontFamily = fontFamily;
    } else {
      delete next.editorDefaultFontFamily;
    }
  }
  if ("customFonts" in settings) {
    const customFonts = normalizeDesktopCustomFonts(settings.customFonts);
    if (customFonts.length > 0) {
      next.customFonts = customFonts;
    } else {
      delete next.customFonts;
    }
  }
  if ("commandShortcuts" in settings) {
    const commandShortcuts = normalizeDesktopCommandShortcuts(settings.commandShortcuts);
    if (Object.keys(commandShortcuts).length > 0) {
      next.commandShortcuts = commandShortcuts;
    } else {
      delete next.commandShortcuts;
    }
  }
  if ("customCommands" in settings) {
    const customCommands = normalizeDesktopCustomCommands(settings.customCommands);
    if (customCommands.length > 0) {
      next.customCommands = customCommands;
    } else {
      delete next.customCommands;
    }
  }
  if ("aiAutoApplyVerifiedProposals" in settings) {
    if (settings.aiAutoApplyVerifiedProposals) {
      next.aiAutoApplyVerifiedProposals = true;
    } else {
      // 既定値 (false) はキーごと削除して設定ファイルを簡潔に保つ。
      delete next.aiAutoApplyVerifiedProposals;
    }
  }
  if ("aiReadOnlyMode" in settings) {
    if (settings.aiReadOnlyMode) {
      next.aiReadOnlyMode = true;
    } else {
      delete next.aiReadOnlyMode;
    }
  }
  if ("aiWebSearchEnabled" in settings) {
    if (settings.aiWebSearchEnabled === false) {
      next.aiWebSearchEnabled = false;
    } else {
      // 既定値 (true) はキーごと削除して設定ファイルを簡潔に保つ。
      delete next.aiWebSearchEnabled;
    }
  }
  if ("aiSubagents" in settings) {
    const aiSubagents = normalizeAiSubagentSettings(settings.aiSubagents);
    if (areAiSubagentSettingsEqual(aiSubagents, DEFAULT_AI_SUBAGENT_SETTINGS)) {
      // 既定値はキーごと削除して設定ファイルを簡潔に保つ。
      delete next.aiSubagents;
    } else {
      next.aiSubagents = aiSubagents;
    }
  }
  if ("newDocumentPageSetup" in settings) {
    const pageSetup = normalizeStoredNewDocumentPageSetup(settings.newDocumentPageSetup);
    if (pageSetup) {
      next.newDocumentPageSetup = pageSetup;
    } else {
      delete next.newDocumentPageSetup;
    }
  }
  if ("crashReportsEnabled" in settings) {
    if (settings.crashReportsEnabled === false) {
      next.crashReportsEnabled = false;
    } else {
      delete next.crashReportsEnabled;
    }
  }
  if ("crashReportsNoticeShown" in settings) {
    if (settings.crashReportsNoticeShown) {
      next.crashReportsNoticeShown = true;
    } else {
      delete next.crashReportsNoticeShown;
    }
  }
  if ("uiLocale" in settings) {
    const uiLocale = normalizeUiLocale(settings.uiLocale);
    if (uiLocale) {
      // 既定の ja でもキーを書く。ここでキーを消すと「日本語を明示的に選んだ」が
      // 「まだ選んでいない」と区別できなくなり、英語OSでは次回起動が英語に戻る。
      next.uiLocale = uiLocale;
    } else {
      delete next.uiLocale;
    }
  }

  const settingsPath = desktopSettingsPath(dataDir);
  const tempPath = `${settingsPath}.${process.pid}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  await fs.rename(tempPath, settingsPath);
}

export function readDesktopEditorPreferences(dataDir: string): DesktopEditorPreferences {
  const settings = readDesktopSettingsSync(dataDir);
  return {
    fontFamily: settings.editorFontFamily ?? null,
    defaultFontFamily: settings.editorDefaultFontFamily ?? null,
  };
}

/** 新しい空の教材に当てる用紙設定。無い・読めないときは null (既定の用紙で作る)。 */
export function readNewDocumentPageSetup(dataDir: string): NewDocumentPageSetup | null {
  return readDesktopSettingsSync(dataDir).newDocumentPageSetup ?? null;
}

/**
 * 保存・読み込みの両方で通す。大きすぎるときはヘッダー/フッターの図形 (画像を含む) を外し、
 * それでも大きければ覚えない (新しい教材は既定の用紙になるだけで、作成は止めない)。
 */
export function normalizeStoredNewDocumentPageSetup(value: unknown): NewDocumentPageSetup | undefined {
  const pageSetup = normalizeNewDocumentPageSetup(value);
  if (!pageSetup) {
    return undefined;
  }
  if (JSON.stringify(pageSetup).length <= MAX_NEW_DOCUMENT_PAGE_SETUP_LENGTH) {
    return pageSetup;
  }
  const { header, footer } = pageSetup.pageLayout;
  const withoutShapes: NewDocumentPageSetup = {
    ...pageSetup,
    pageLayout: {
      ...pageSetup.pageLayout,
      ...(header ? { header: { ...header, overlay: undefined } } : {}),
      ...(footer ? { footer: { ...footer, overlay: undefined } } : {}),
    },
  };
  return JSON.stringify(withoutShapes).length <= MAX_NEW_DOCUMENT_PAGE_SETUP_LENGTH ? withoutShapes : undefined;
}

export function normalizeEditorFontFamily(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const fontFamily = value.trim();
  return fontFamily.length > 0 && fontFamily.length <= MAX_FONT_FAMILY_LENGTH ? fontFamily : undefined;
}

export function normalizeDesktopCustomFonts(value: unknown): DesktopCustomFont[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const fonts: DesktopCustomFont[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id = normalizeFontToken(record.id);
    const displayName = normalizeFontDisplayName(record.displayName);
    const fileName = normalizeFontFileName(record.fileName);
    const cssFamily = normalizeEditorFontFamily(record.cssFamily);
    const importedAt = typeof record.importedAt === "string" && record.importedAt.trim()
      ? record.importedAt.trim()
      : new Date(0).toISOString();
    if (!id || !displayName || !fileName || !cssFamily || seen.has(id)) {
      continue;
    }
    seen.add(id);
    fonts.push({ id, displayName, fileName, cssFamily, importedAt });
    if (fonts.length >= MAX_CUSTOM_FONTS) {
      break;
    }
  }
  return fonts;
}

function normalizeFontToken(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const token = value.trim();
  return /^[a-zA-Z0-9_-]{1,80}$/u.test(token) ? token : undefined;
}

function normalizeFontDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const name = value.trim();
  return name.length > 0 && name.length <= 120 ? name : undefined;
}

function normalizeFontFileName(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const fileName = value.trim();
  return /^[^/\\:]{1,180}\.(?:ttf|otf|woff2?|ttc)$/iu.test(fileName) ? fileName : undefined;
}

export function normalizeDesktopCommandShortcuts(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return parseEditorShortcutOverrides(JSON.stringify(value));
}

export function normalizeDesktopCustomCommands(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return parseEditorCustomCommands(JSON.stringify(value));
}

export function parseDesktopCommandSettingsPayload(value: unknown): DesktopCommandSettingsPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const commandShortcuts = record.commandShortcuts ?? null;
  const customCommands = record.customCommands ?? [];
  if (commandShortcuts !== null && (typeof commandShortcuts !== "object" || Array.isArray(commandShortcuts))) {
    return null;
  }
  if (!Array.isArray(customCommands)) {
    return null;
  }
  const normalizedCommandShortcuts = normalizeDesktopCommandShortcuts(commandShortcuts);
  const normalizedCustomCommands = normalizeDesktopCustomCommands(customCommands);
  return {
    commandShortcuts: Object.keys(normalizedCommandShortcuts).length > 0 ? normalizedCommandShortcuts : undefined,
    customCommands: normalizedCustomCommands,
  };
}

function normalizeDesktopSettings(value: unknown): DesktopSettings {
  if (typeof value !== "object" || value === null) {
    return {};
  }

  const parsed = value as Record<string, unknown>;
  const next: DesktopSettings = {};
  const codexBin = normalizeTrimmedString(parsed.codexBin);
  const claudeBin = normalizeTrimmedString(parsed.claudeBin);
  const antigravityBin = normalizeTrimmedString(parsed.antigravityBin) ?? normalizeTrimmedString(parsed.geminiBin);
  const editorFontFamily = normalizeEditorFontFamily(parsed.editorFontFamily);
  const editorDefaultFontFamily = normalizeEditorFontFamily(parsed.editorDefaultFontFamily);
  const customFonts = normalizeDesktopCustomFonts(parsed.customFonts);
  const commandShortcuts = normalizeDesktopCommandShortcuts(parsed.commandShortcuts);
  const customCommands = normalizeDesktopCustomCommands(parsed.customCommands);
  const aiAutoApplyVerifiedProposals = parsed.aiAutoApplyVerifiedProposals === true;
  const aiWebSearchEnabled = parsed.aiWebSearchEnabled !== false;
  const aiReadOnlyMode = parsed.aiReadOnlyMode === true;
  const uiLocale = normalizeUiLocale(parsed.uiLocale);
  const newDocumentPageSetup = normalizeStoredNewDocumentPageSetup(parsed.newDocumentPageSetup);
  const aiSubagents = normalizeAiSubagentSettings(parsed.aiSubagents);

  if (codexBin) {
    next.codexBin = codexBin;
  }
  if (claudeBin) {
    next.claudeBin = claudeBin;
  }
  if (antigravityBin) {
    next.antigravityBin = antigravityBin;
  }
  if (editorFontFamily) {
    next.editorFontFamily = editorFontFamily;
  }
  if (editorDefaultFontFamily) {
    next.editorDefaultFontFamily = editorDefaultFontFamily;
  }
  if (customFonts.length > 0) {
    next.customFonts = customFonts;
  }
  if (Object.keys(commandShortcuts).length > 0) {
    next.commandShortcuts = commandShortcuts;
  }
  if (customCommands.length > 0) {
    next.customCommands = customCommands;
  }
  if (aiAutoApplyVerifiedProposals) {
    next.aiAutoApplyVerifiedProposals = true;
  }
  if (!aiWebSearchEnabled) {
    next.aiWebSearchEnabled = false;
  }
  if (!areAiSubagentSettingsEqual(aiSubagents, DEFAULT_AI_SUBAGENT_SETTINGS)) {
    next.aiSubagents = aiSubagents;
  }
  if (aiReadOnlyMode) {
    next.aiReadOnlyMode = true;
  }
  if (uiLocale) {
    next.uiLocale = uiLocale;
  }
  if (newDocumentPageSetup) {
    next.newDocumentPageSetup = newDocumentPageSetup;
  }
  if (parsed.crashReportsEnabled === false) {
    next.crashReportsEnabled = false;
  }
  if (parsed.crashReportsNoticeShown === true) {
    next.crashReportsNoticeShown = true;
  }

  return next;
}

/** 設定ファイル / IPC から来た表示言語を対応ロケールへ畳む。判定できなければ undefined。 */
export function normalizeUiLocale(value: unknown): AppLocale | undefined {
  return normalizeLocale(typeof value === "string" ? value : null) ?? undefined;
}

/** Web検索設定の既定値 (true) を含めて解決する。未設定 (キー欠落) は true として扱う。 */
export function isAiWebSearchEnabled(settings: DesktopSettings): boolean {
  return settings.aiWebSearchEnabled !== false;
}

/** エラーの記録を送る設定。未設定 (キー欠落) は true として扱う。 */
export function isCrashReportingEnabled(settings: DesktopSettings): boolean {
  return settings.crashReportsEnabled !== false;
}

/** サブエージェント設定の既定値を含めて解決する。未設定 (キー欠落) は既定値として扱う。 */
export function resolveAiSubagentSettings(settings: DesktopSettings): AiSubagentSettings {
  return normalizeAiSubagentSettings(settings.aiSubagents);
}

/** AIの権限が「読み取りのみ」か。未設定 (キー欠落) は false。 */
export function isAiReadOnlyMode(settings: DesktopSettings): boolean {
  return settings.aiReadOnlyMode === true;
}

let aiReadOnlyModeCache: { path: string; mtimeMs: number; size: number; value: boolean } | null = null;

/**
 * 「読み取りのみ」かだけを、設定ファイルから読む。MCPサーバーがツール呼び出しのたびに聞くので、
 * ファイルが変わっていなければ読み直さない (設定ファイルは用紙設定の画像で数MBになりうる)。
 * 書き込みは一時ファイルからの rename なので、変更のたびに更新時刻が変わる。
 * 読めない・無いときは既定 (読み取りのみではない)。
 */
export function readAiReadOnlyModeSync(dataDir: string): boolean {
  const file = desktopSettingsPath(dataDir);
  try {
    const { mtimeMs, size } = statSync(file);
    const cached = aiReadOnlyModeCache;
    if (cached && cached.path === file && cached.mtimeMs === mtimeMs && cached.size === size) {
      return cached.value;
    }
    const value = readDesktopSettingsRawSync(dataDir).aiReadOnlyMode === true;
    aiReadOnlyModeCache = { path: file, mtimeMs, size, value };
    return value;
  } catch {
    return false;
  }
}

function normalizeTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function setOptionalTrimmedSetting<Key extends "codexBin" | "claudeBin" | "antigravityBin">(
  settings: Record<string, unknown>,
  key: Key,
  value: DesktopSettings[Key],
): void {
  const normalized = normalizeTrimmedString(value);
  if (normalized) {
    settings[key] = normalized;
  } else {
    delete settings[key];
  }
}

/**
 * main プロセスでプロンプトを組むときの表示言語。
 *
 * **renderer の React context はここから見えない**ので、保存済み設定 → OS ロケール →
 * 既定 (日本語) の順で解決する。教材の中身の言語はこれとは独立で、
 * `prompt.documentLanguagePolicy` が「編集中の教材の言語で書く」ことを指示する (D2)。
 */
export function resolveDesktopPromptLocale(dataDir: string, osLocale?: string): AppLocale {
  return readDesktopSettingsSync(dataDir).uiLocale
    ?? normalizeUiLocale(osLocale)
    ?? DEFAULT_LOCALE;
}
