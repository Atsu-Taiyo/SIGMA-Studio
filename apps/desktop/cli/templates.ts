import { lstat, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  ensurePageLayout,
  type BoxBlockNode,
  type InlineNode,
  type LayoutSectionNode,
  type PageLayout,
  type ProblemNode,
  type SigmaBlock,
  type SigmaDocument,
} from "@/features/document";
import { isNewerSigmaDocVersion } from "@/features/document/model/version";
import { resolveBoxFrame } from "@/lib/box-blocks";
import { walkDocumentBlocks, type EditableBlock } from "@/lib/document-tree";
import { hasUnknownFigures } from "@/lib/figure-compatibility";
import { createTranslator } from "@/lib/i18n";
import {
  isOfficialTemplate,
  listOfficialTemplateMaterials,
  listOfficialTemplates,
  OFFICIAL_TEMPLATE_WORKSPACE_ID,
} from "@/lib/official-templates";
import { describeSigmaDocumentSchemaFailures, getDocumentIssues, parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createDocumentFromTemplate, normalizeTemplateName } from "@/lib/templates";
import type { MaterialItem } from "@/types/material";
import type { TemplateItem } from "@/types/template";
import { parseLibrary } from "../electron/local-library-record";
import { DuplicateTemplateIdError, LocalTemplateStore } from "../electron/local-template-store";
import { AgentCliError } from "./agent-client";
import { assertNothingLost, lostFields } from "./document-loss";
import { createBuiltinClassroomDocument, isBuiltinClassroomTemplate, type BuiltinClassroomTemplateId } from "./local-create";
import { localMaterial } from "./local-layout";
import { renderDocumentPreview, type PrintOutputProfile } from "./pdf-export";
import { describeFailure } from "./server-failure";

export type TemplateSource = "official" | "user" | "cli";
export type TemplateSourceFilter = "all" | TemplateSource;
export type TemplateStoreMode = "custom" | "env" | "desktop-shared" | "cli-standalone";

export interface TemplateStoreLocation {
  mode: TemplateStoreMode;
  userDataDir: string;
  storeFile: string;
  storeFileExists: boolean;
}

export interface ResolvedWorkspaceId {
  workspaceId: string;
  source: "explicit" | "library-active" | "library-first" | "default";
}

export interface CatalogTemplateEntry {
  source: TemplateSource;
  id: string;
  key: string | null;
  name: string;
  workspaceId: string;
  parametric: boolean;
  createdAt: string;
  updatedAt: string;
  document: SigmaDocument;
  raw?: TemplateItem;
}

export interface TemplateSummary {
  id: string;
  key: string | null;
  name: string;
  source: TemplateSource;
  workspaceId: string;
  parametric: boolean;
  paper: {
    preset: string;
    orientation: string;
    widthMm: number;
    heightMm: number;
    marginsMm: { top: number; right: number; bottom: number; left: number };
  };
  columns: {
    columnCount: number;
    columnGapMm: number;
    hasRule: boolean;
    inlineColumnSections: number;
  };
  blockCounts: {
    topLevel: number;
    total: number;
    byType: Record<string, number>;
  };
  boxStyleIds: string[];
  fonts: string[];
  overlayShapes: number;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateDesignReference {
  paper: {
    preset: string;
    orientation: string;
    pageSize: { widthMm: number; heightMm: number };
    marginsMm: { top: number; right: number; bottom: number; left: number };
  };
  columns: {
    columnCount: number;
    columnGapMm: number;
    columnRule?: { style: string; widthPx: number; color: string };
    inlineSections: Array<{
      id: string;
      columnCount: number;
      columnGapMm?: number;
      columnWidths?: number[];
      columnRule?: { style: string; widthPx: number; color: string };
    }>;
  };
  runningRegions: {
    pageNumberStart?: number;
    header: {
      enabled: boolean;
      showOnFirstPage: boolean;
      heightMm: number;
      offsetMm: number;
      align?: string;
      fontSizesPt?: number[];
      fonts?: string[];
      text: string;
    };
    footer: {
      enabled: boolean;
      showOnFirstPage: boolean;
      heightMm: number;
      offsetMm: number;
      align?: string;
      fontSizesPt?: number[];
      fonts?: string[];
      text: string;
    };
  };
  typography: {
    fonts: Array<{ family: string; characters: number }>;
    fontSizesPt: Array<{ sizePt: number; characters: number }>;
    lineHeights: string[];
    spacingsPx: number[];
  };
  colors: {
    text: string[];
    accent: string[];
  };
  problemStyle?: {
    count: number;
    withFrameCount: number;
    withNumberingCount: number;
    withHintsCount: number;
    withSolutionCount: number;
    sampleFrame?: ProblemNode["frame"];
    sampleNumbering?: ProblemNode["numbering"];
    sampleAreaLayout?: ProblemNode["areaLayout"];
  };
  boxStyles: Array<{
    styleId: string;
    count: number;
    sampleFrame: {
      borderStyle?: string;
      borderWidthPx?: number;
      borderColor?: string;
      backgroundColor?: string;
      radiusPx?: number;
      paddingPx?: { top: number; right: number; bottom: number; left: number };
      titleVisible?: boolean;
      titleBackgroundColor?: string;
      hasCustomFrame: boolean;
    };
  }>;
  listStyles: Array<{ listType: string; markerStyle?: string; count: number }>;
  overlay: {
    shapeCount: number;
    assetCount: number;
    shapeTypes: Record<string, number>;
  };
}

export interface TemplateCommandOptions {
  source?: string;
  workspace?: string;
  query?: string;
  full?: boolean;
  "sample-blocks"?: string;
  "png-dir"?: string;
  "output-profile"?: string;
  "templates-dir"?: string;
  name?: string;
  update?: string;
  "input-file"?: string;
  "dry-run"?: boolean;
  "allow-loss"?: boolean;
  yes?: boolean;
}

export interface TemplateCommandResult {
  output: unknown;
  exitCode?: number;
}

export const templateHelp = {
  usage: "template list [--source all|official|user|cli] [--workspace <id>] [--query <text>] [--templates-dir <dir>] | template show <id|key|name> [--full] [--sample-blocks <n>] [--png-dir <dir>] [--output-profile teacher|student|answerBook] [--templates-dir <dir>] | template save <file.sigma> --name <テンプレ名> [--workspace <id>] [--update <templateId>] [--dry-run] [--allow-loss] [--templates-dir <dir>] | template rename <id> --name <新名称> [--templates-dir <dir>] | template delete <id> [--dry-run] [--yes] [--templates-dir <dir>]",
  summary: "デザインテンプレート（公式9種・ユーザー登録・CLI組込2種）を一覧・参照・登録・更新・削除します。ログイン不要でオフライン実行できます。template show は用紙・余白・段組・柱・書体・色・問題枠・囲み枠・見本ブロック JSON を返し、--png-dir で紙面プレビュー画像も書き出せます。template save は .sigma 教材を検証して templates.json に登録します（デスクトップ版がある端末ではアプリのテンプレートギャラリーと共有され、Linux VM 等では ~/.config/sigma/data/templates.json を使います）。delete は --yes を付けるまで削除しません。",
  examples: [
    "node sigma.cjs template list",
    "node sigma.cjs template list --source official",
    "node sigma.cjs template show guided_examples",
    "node sigma.cjs template show todai --png-dir ./tpl-preview",
    "node sigma.cjs template show kyotsu_test --full",
    "node sigma.cjs template save lesson.sigma --name 週テストB5 --dry-run",
    "node sigma.cjs template save lesson.sigma --name 週テストB5",
    "node sigma.cjs template save revised.sigma --update <templateId>",
    "node sigma.cjs template rename <templateId> --name 週テストB5改訂版",
    "node sigma.cjs template delete <templateId> --yes",
  ],
};

const OFFICIAL_TEMPLATE_ID_PREFIX = "official_template_";
const CLI_TEMPLATE_TIMESTAMP = "2026-01-01T00:00:00.000Z";
const DEFAULT_SAMPLE_BLOCKS = 4;
const MAX_SAMPLE_BLOCKS = 50;
const APP_NAME = "Sigma Studio";
const SAFE_TEMPLATE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u;

export function isSafeTemplateId(value: string): boolean {
  return SAFE_TEMPLATE_ID_RE.test(value);
}

function assertSafeTemplateId(value: string, label = "テンプレート ID"): string {
  const trimmed = value.trim();
  if (!isSafeTemplateId(trimmed)) {
    throw new AgentCliError(
      "INVALID_INPUT",
      `${label} の形式が正しくありません: ${value}（英数字・ハイフン・アンダースコアのみ、1〜128文字）。`,
      "`node sigma.cjs template list` で正しいテンプレート ID を確認してください。",
    );
  }
  return trimmed;
}

const CLI_BUILTIN_DESCRIPTIONS: ReadonlyArray<{ id: BuiltinClassroomTemplateId; name: string }> = [
  { id: "classroom-thirds", name: "授業プリント（縦・上中下3枠）" },
  { id: "classroom-columns", name: "授業プリント（横・左右3段）" },
];

const ALLOW_LOSS_ACTION = "すでに最新なら、error.details.problems に並ぶ項目がすべて無くなってよいか利用者に確かめ、よければ --allow-loss を付けて実行し直してください。";

async function lstatOrNull(targetPath: string) {
  try {
    return await lstat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function fileExistsNoFollow(filePath: string): Promise<boolean> {
  const info = await lstatOrNull(filePath);
  return Boolean(info && !info.isSymbolicLink() && info.isFile());
}

async function assertPathNotSymlink(targetPath: string, expectedKind: "dir" | "file"): Promise<void> {
  const info = await lstatOrNull(targetPath);
  if (!info) return;
  if (info.isSymbolicLink()) {
    throw new AgentCliError(
      "INVALID_INPUT",
      `テンプレート保存先にシンボリックリンクが含まれているため処理できません: ${targetPath}`,
      "通常の実ディレクトリ・通常ファイルを指定してください。",
    );
  }
  if (expectedKind === "dir" && !info.isDirectory()) {
    throw new AgentCliError(
      "INVALID_INPUT",
      `テンプレート保存先がディレクトリではありません: ${targetPath}`,
      "通常のディレクトリを指定してください。",
    );
  }
  if (expectedKind === "file" && !info.isFile()) {
    throw new AgentCliError(
      "INVALID_INPUT",
      `テンプレート保存先の対象が通常ファイルではありません: ${targetPath}`,
      "通常のファイルを確認してください。",
    );
  }
}

function isDarwinSystemRootAlias(candidate: string): boolean {
  return process.platform === "darwin"
    && (candidate === "/var" || candidate === "/tmp" || candidate === "/etc");
}

async function assertNoSymlinkInAncestors(targetDir: string): Promise<void> {
  const resolved = path.resolve(targetDir);
  const parsed = path.parse(resolved);
  const relative = path.relative(parsed.root, resolved);
  if (!relative) return;
  const segments = relative.split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const segment of segments) {
    current = path.join(current, segment);
    const info = await lstatOrNull(current);
    if (!info) break;
    if (info.isSymbolicLink()) {
      if (isDarwinSystemRootAlias(current)) continue;
      throw new AgentCliError(
        "INVALID_INPUT",
        `テンプレート保存先の親パスにシンボリックリンクが含まれているため処理できません: ${current}`,
        "シンボリックリンクを経由しない実ディレクトリを指定してください。",
      );
    }
    if (!info.isDirectory()) {
      throw new AgentCliError(
        "INVALID_INPUT",
        `テンプレート保存先の親パスがディレクトリではありません: ${current}`,
        "通常のディレクトリを指定してください。",
      );
    }
  }
}

export async function assertNoSymlinkInTemplateStore(userDataDir: string): Promise<void> {
  const resolved = path.resolve(userDataDir);
  await assertNoSymlinkInAncestors(resolved);
  const dataDir = path.join(resolved, "data");
  await assertPathNotSymlink(resolved, "dir");
  await assertPathNotSymlink(dataDir, "dir");
  await assertPathNotSymlink(path.join(dataDir, "recovery"), "dir");
  await assertPathNotSymlink(path.join(dataDir, "templates.json"), "file");
  await assertPathNotSymlink(path.join(dataDir, "templates.json.lock"), "file");
  await assertPathNotSymlink(path.join(dataDir, "templates.json.lock.mutex"), "file");
  await assertPathNotSymlink(path.join(dataDir, "library.json"), "file");
}

export function desktopAppUserDataDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  homedir: string = os.homedir(),
): string {
  if (platform === "darwin") {
    return path.join(homedir, "Library", "Application Support", APP_NAME);
  }
  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.join(homedir, "AppData", "Roaming");
    return path.join(appData, APP_NAME);
  }
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(homedir, ".config");
  return path.join(configHome, APP_NAME);
}

export function cliStandaloneTemplatesDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homedir: string = os.homedir(),
): string {
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(homedir, ".config");
  return path.join(configHome, "sigma");
}

export async function resolveTemplateStoreLocation(options?: {
  templatesDir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  homedir?: string;
}): Promise<TemplateStoreLocation> {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const homedir = options?.homedir ?? os.homedir();

  if (options?.templatesDir !== undefined) {
    const explicit = options.templatesDir.trim();
    if (!explicit) {
      throw new AgentCliError("INVALID_INPUT", "--templates-dir に空でない保存先ディレクトリを指定してください。");
    }
    const userDataDir = path.resolve(explicit);
    await assertNoSymlinkInTemplateStore(userDataDir);
    const storeFile = path.join(userDataDir, "data", "templates.json");
    return { mode: "custom", userDataDir, storeFile, storeFileExists: await fileExistsNoFollow(storeFile) };
  }

  if (env.SIGMA_STUDIO_USER_DATA_DIR !== undefined) {
    const envUserData = env.SIGMA_STUDIO_USER_DATA_DIR.trim();
    if (!envUserData) {
      throw new AgentCliError("INVALID_INPUT", "SIGMA_STUDIO_USER_DATA_DIR に空でないディレクトリパスを指定してください。");
    }
    const userDataDir = path.resolve(envUserData);
    await assertNoSymlinkInTemplateStore(userDataDir);
    const storeFile = path.join(userDataDir, "data", "templates.json");
    return { mode: "env", userDataDir, storeFile, storeFileExists: await fileExistsNoFollow(storeFile) };
  }

  const desktopDir = desktopAppUserDataDir(platform, env, homedir);
  const desktopDirInfo = await lstatOrNull(desktopDir);
  if (desktopDirInfo) {
    const desktopDataInfo = desktopDirInfo.isSymbolicLink() ? null : await lstatOrNull(path.join(desktopDir, "data"));
    if (desktopDirInfo.isSymbolicLink() || desktopDataInfo?.isSymbolicLink()) {
      await assertNoSymlinkInTemplateStore(desktopDir);
    }
    const desktopLibrary = path.join(desktopDir, "data", "library.json");
    const desktopTemplates = path.join(desktopDir, "data", "templates.json");
    const [desktopLibraryInfo, desktopTemplatesInfo] = await Promise.all([
      lstatOrNull(desktopLibrary),
      lstatOrNull(desktopTemplates),
    ]);
    if (desktopLibraryInfo?.isSymbolicLink() || desktopTemplatesInfo?.isSymbolicLink()) {
      await assertNoSymlinkInTemplateStore(desktopDir);
    }
    const hasDesktopLibrary = Boolean(desktopLibraryInfo?.isFile());
    const hasDesktopTemplates = Boolean(desktopTemplatesInfo?.isFile());
    if (hasDesktopLibrary || hasDesktopTemplates) {
      await assertNoSymlinkInTemplateStore(desktopDir);
      return {
        mode: "desktop-shared",
        userDataDir: desktopDir,
        storeFile: desktopTemplates,
        storeFileExists: hasDesktopTemplates,
      };
    }
  }

  const standaloneDir = cliStandaloneTemplatesDir(env, homedir);
  await assertNoSymlinkInTemplateStore(standaloneDir);
  const standaloneFile = path.join(standaloneDir, "data", "templates.json");
  return {
    mode: "cli-standalone",
    userDataDir: standaloneDir,
    storeFile: standaloneFile,
    storeFileExists: await fileExistsNoFollow(standaloneFile),
  };
}

export async function resolveDefaultWorkspaceId(
  location: TemplateStoreLocation,
  explicitWorkspace?: string,
): Promise<ResolvedWorkspaceId> {
  await assertNoSymlinkInTemplateStore(location.userDataDir);

  if (explicitWorkspace !== undefined) {
    const trimmed = explicitWorkspace.trim();
    if (!trimmed || /\s/u.test(trimmed) || CONTROL_CHAR_RE.test(trimmed) || trimmed.length > 180) {
      throw new AgentCliError("INVALID_INPUT", "--workspace には空白や制御文字を含まない有効なワークスペース ID を指定してください。");
    }
    if (trimmed === OFFICIAL_TEMPLATE_WORKSPACE_ID) {
      throw new AgentCliError("INVALID_INPUT", `ワークスペース ID "${OFFICIAL_TEMPLATE_WORKSPACE_ID}" は公式テンプレート専用のため指定できません。`);
    }
  }

  const libraryPath = path.join(location.userDataDir, "data", "library.json");
  const libraryInfo = await lstatOrNull(libraryPath);
  if (!libraryInfo) {
    return explicitWorkspace !== undefined
      ? { workspaceId: explicitWorkspace.trim(), source: "explicit" }
      : { workspaceId: "local", source: "default" };
  }

  let raw: string;
  try {
    raw = await readFile(libraryPath, "utf8");
  } catch {
    throw new AgentCliError(
      "INVALID_INPUT",
      `library.json を読み込めないため保存先ワークスペースを確定できません: ${libraryPath}`,
      "デスクトップ版の保存先権限を確認するか、別の保存先を --templates-dir で指定してください。",
    );
  }
  const parsed = parseLibrary(raw);
  if (parsed.status !== "parsed") {
    throw new AgentCliError(
      "INVALID_INPUT",
      `library.json の形式を解釈できないため保存先ワークスペースを確定できません: ${libraryPath}`,
      "デスクトップ版でライブラリ状態を確認するか、別の保存先を --templates-dir で指定してください。",
    );
  }

  const { activeWorkspaceId, workspaces } = parsed.outcome.library;
  const liveWorkspaces = workspaces
    .filter((workspace) => !workspace.deletedAt)
    .map((workspace) => ({ id: workspace.id, name: workspace.name }));

  if (liveWorkspaces.length === 0) {
    throw new AgentCliError(
      "INVALID_INPUT",
      "library.json に有効なワークスペースが存在しないためテンプレートを登録できません。",
      "デスクトップ版でワークスペースを作成してから再実行するか、別の保存先を --templates-dir で指定してください。",
      { availableWorkspaces: [] },
    );
  }

  if (explicitWorkspace !== undefined) {
    const trimmed = explicitWorkspace.trim();
    if (!liveWorkspaces.some((workspace) => workspace.id === trimmed)) {
      throw new AgentCliError(
        "INVALID_INPUT",
        `指定した --workspace（${trimmed}）は library.json に存在しないため、デスクトップ版のテンプレートギャラリーに表示されません。`,
        `library.json に存在するワークスペース ID（${liveWorkspaces.map((w) => w.id).join(", ")}）を指定するか、--workspace を省略してください。`,
        { availableWorkspaces: liveWorkspaces },
      );
    }
    return { workspaceId: trimmed, source: "explicit" };
  }

  if (activeWorkspaceId && liveWorkspaces.some((workspace) => workspace.id === activeWorkspaceId)) {
    return { workspaceId: activeWorkspaceId, source: "library-active" };
  }
  return { workspaceId: liveWorkspaces[0]!.id, source: "library-first" };
}

function officialKeyFromId(id: string): string {
  return id.startsWith(OFFICIAL_TEMPLATE_ID_PREFIX) ? id.slice(OFFICIAL_TEMPLATE_ID_PREFIX.length) : id;
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replaceAll("-", "_");
}

function buildOfficialEntries(): CatalogTemplateEntry[] {
  return listOfficialTemplates().map((template) => ({
    source: "official",
    id: template.id,
    key: officialKeyFromId(template.id),
    name: template.name,
    workspaceId: template.workspaceId,
    parametric: false,
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
    document: template.document,
    raw: template,
  }));
}

function buildCliEntries(): CatalogTemplateEntry[] {
  return CLI_BUILTIN_DESCRIPTIONS.map(({ id, name }) => ({
    source: "cli",
    id,
    key: id,
    name,
    workspaceId: "cli",
    parametric: true,
    createdAt: CLI_TEMPLATE_TIMESTAMP,
    updatedAt: CLI_TEMPLATE_TIMESTAMP,
    document: createBuiltinClassroomDocument(name, undefined, id),
  }));
}

async function buildUserEntries(location: TemplateStoreLocation): Promise<{
  entries: CatalogTemplateEntry[];
  invalidEntries: CatalogTemplateEntry[];
}> {
  if (!location.storeFileExists) return { entries: [], invalidEntries: [] };
  await assertNoSymlinkInTemplateStore(location.userDataDir);
  const store = new LocalTemplateStore(location.userDataDir);
  const templates = await store.listTemplates();
  const entries: CatalogTemplateEntry[] = [];
  const invalidEntries: CatalogTemplateEntry[] = [];
  for (const template of templates) {
    const entry: CatalogTemplateEntry = {
      source: "user",
      id: template.id,
      key: null,
      name: template.name,
      workspaceId: template.workspaceId,
      parametric: false,
      createdAt: template.createdAt,
      updatedAt: template.updatedAt,
      document: template.document,
      raw: template,
    };
    if (isSafeTemplateId(template.id)) entries.push(entry);
    else invalidEntries.push(entry);
  }
  return { entries, invalidEntries };
}

export async function loadTemplateCatalog(location: TemplateStoreLocation): Promise<CatalogTemplateEntry[]> {
  const { entries } = await buildUserEntries(location);
  return [...buildOfficialEntries(), ...entries, ...buildCliEntries()];
}

async function loadTemplateCatalogDetailed(location: TemplateStoreLocation): Promise<{
  catalog: CatalogTemplateEntry[];
  invalidEntries: CatalogTemplateEntry[];
}> {
  const { entries, invalidEntries } = await buildUserEntries(location);
  return {
    catalog: [...buildOfficialEntries(), ...entries, ...buildCliEntries()],
    invalidEntries,
  };
}

export function findCatalogTemplate(
  catalog: readonly CatalogTemplateEntry[],
  query: string,
  options?: { notFoundCode?: "NOT_FOUND" | "INVALID_INPUT"; invalidEntries?: readonly CatalogTemplateEntry[] },
): CatalogTemplateEntry {
  const needle = query.trim();
  const notFoundCode = options?.notFoundCode ?? "NOT_FOUND";
  if (!needle) {
    throw new AgentCliError("INVALID_INPUT", "テンプレートの ID・キー・名前を指定してください。", "`node sigma.cjs template list` で利用できるテンプレートを確認してください。");
  }
  if (CONTROL_CHAR_RE.test(needle)) {
    throw new AgentCliError("INVALID_INPUT", "テンプレート指定に制御文字は使えません。", "`node sigma.cjs template list` で利用できるテンプレートを確認してください。");
  }

  const matchedInvalid = options?.invalidEntries?.find((entry) => entry.id === needle || entry.name.trim() === needle);
  if (matchedInvalid) {
    throw new AgentCliError(
      "INVALID_INPUT",
      `不正な形式のテンプレート ID が保存されているため操作できません: ${matchedInvalid.id}`,
      "templates.json 内のテンプレート ID を安全な英数字（A-Za-z0-9_-）に修正してください。",
    );
  }

  const duplicateIdError = (matches: readonly CatalogTemplateEntry[]) => new AgentCliError(
    "INVALID_INPUT",
    `テンプレート ID が重複しているため特定できません: ${needle}（${matches.length}件）。`,
    "templates.json 内の重複したテンプレート ID を解消してから再実行してください。",
    { duplicateId: needle, count: matches.length, candidates: matches.map((entry) => ({ id: entry.id, name: entry.name, source: entry.source, workspaceId: entry.workspaceId })) },
  );

  const exactIds = catalog.filter((entry) => entry.id === needle);
  if (exactIds.length > 1) throw duplicateIdError(exactIds);
  if (exactIds.length === 1) return exactIds[0]!;

  const lower = needle.toLowerCase();
  const ciIds = catalog.filter((entry) => entry.id.toLowerCase() === lower);
  if (ciIds.length > 1) throw duplicateIdError(ciIds);
  if (ciIds.length === 1) return ciIds[0]!;

  const normalized = normalizeKey(needle);
  const byKeys = catalog.filter((entry) => entry.key !== null && normalizeKey(entry.key) === normalized);
  if (byKeys.length > 1) throw duplicateIdError(byKeys);
  if (byKeys.length === 1) return byKeys[0]!;

  const byName = catalog.filter((entry) => entry.name.trim() === needle);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    const candidates = byName.map((entry) => `${entry.id} (${entry.workspaceId})`).join(", ");
    throw new AgentCliError(
      "INVALID_INPUT",
      `同名のテンプレートが複数あります: ${needle}（候補: ${candidates}）。`,
      "候補の ID を指定して実行し直してください。",
      { candidates: byName.map((entry) => ({ id: entry.id, name: entry.name, source: entry.source, workspaceId: entry.workspaceId })) },
    );
  }

  throw new AgentCliError(
    notFoundCode,
    `テンプレートが見つかりません: ${needle}`,
    "`node sigma.cjs template list` で利用できるテンプレートの ID・キー・名前を確認してください。",
  );
}

/**
 * `local create --template <spec>` 用の解決関数。
 * CLI 組込 2 種（`classroom-thirds` / `classroom-columns`）に加えて、公式 9 種・ユーザー登録テンプレに対応する。
 */
export async function resolveTemplateForLocalCreate(
  spec: string,
  options?: { title?: string; defaultTitle?: string; paperSize?: string; templatesDir?: string },
): Promise<SigmaDocument> {
  const trimmed = spec.trim();
  if (options?.templatesDir !== undefined && !options.templatesDir.trim()) {
    throw new AgentCliError("INVALID_INPUT", "--templates-dir に空でない保存先ディレクトリを指定してください。");
  }
  if (isBuiltinClassroomTemplate(trimmed)) {
    return createBuiltinClassroomDocument(options?.title ?? options?.defaultTitle ?? "", options?.paperSize, trimmed);
  }
  const location = await resolveTemplateStoreLocation({ templatesDir: options?.templatesDir });
  const { catalog, invalidEntries } = await loadTemplateCatalogDetailed(location);
  const entry = findCatalogTemplate(catalog, trimmed, { notFoundCode: "INVALID_INPUT", invalidEntries });
  if (entry.source === "cli" && isBuiltinClassroomTemplate(entry.id)) {
    return createBuiltinClassroomDocument(options?.title ?? options?.defaultTitle ?? entry.name, options?.paperSize, entry.id);
  }
  if (options?.paperSize !== undefined) {
    throw new AgentCliError(
      "INVALID_INPUT",
      `固定用紙デザインのテンプレート（${entry.key ?? entry.id}）には --paper-size を併用できません。`,
      "`--paper-size` を外して作成し、用紙を変える必要がある場合だけ作成後に `update_page_layout` を使ってください。`classroom-thirds` / `classroom-columns` は `--paper-size` に対応しています。",
    );
  }
  const item: TemplateItem = entry.raw ?? {
    version: 1,
    id: entry.id,
    workspaceId: entry.workspaceId,
    name: entry.name,
    document: entry.document,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  const created = createDocumentFromTemplate(item);
  if (options?.title?.trim()) {
    return {
      ...created,
      metadata: { ...created.metadata, title: options.title.trim() },
    };
  }
  return created;
}

function inlineText(nodes: readonly InlineNode[] | undefined): string {
  if (!nodes?.length) return "";
  return nodes.map((node) => {
    if (node.type === "text") return node.text;
    if (node.type === "mathInline") return `$${node.tex}$`;
    return "";
  }).join("").replace(/\s+/gu, " ").trim();
}

function blockExcerpt(block: EditableBlock): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
    case "codeBlock":
      return inlineText(block.children).slice(0, 80);
    case "problem": {
      const lead = block.lead.map(blockExcerpt).filter(Boolean).join(" / ");
      const prompt = block.prompt.map(blockExcerpt).filter(Boolean).join(" / ");
      return (lead || prompt).slice(0, 80);
    }
    case "boxBlock": {
      const title = inlineText(block.title);
      const body = block.blocks.map(blockExcerpt).filter(Boolean).join(" / ");
      return (title ? `[${title}] ${body}` : body).slice(0, 80);
    }
    case "list":
      return block.items.slice(0, 2).map((item) => inlineText(item.children)).filter(Boolean).join(" / ").slice(0, 80);
    case "layoutSection":
      return `${block.layout.columnCount}段レイアウト (${block.children.length}ブロック)`;
    case "divider":
      return "区切り線";
    case "quote":
      return block.blocks.map(blockExcerpt).filter(Boolean).join(" / ").slice(0, 80);
    case "section":
      return block.title.slice(0, 80);
    case "pageSection":
      return "ページセクション";
    default:
      return "";
  }
}

function primaryFontFace(family: string): string {
  const parts = family.split(",").map((part) => part.trim().replace(/^["']|["']$/gu, "")).filter(Boolean);
  return parts[0] ?? family;
}

function isAccentColor(color: string | undefined): color is string {
  if (!color) return false;
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === "transparent" || trimmed === "none" || trimmed === "inherit") return false;
  if (/^#(?:000|000000|fff|ffffff|111|111111|222|222222|333|333333|666|666666|999|999999)$/u.test(trimmed)) return false;
  return true;
}

function collectInlineNodes(block: EditableBlock): InlineNode[] {
  const nodes: InlineNode[] = [];
  switch (block.type) {
    case "paragraph":
    case "heading":
    case "codeBlock":
      nodes.push(...block.children);
      break;
    case "list":
      for (const item of block.items) nodes.push(...item.children);
      break;
    case "boxBlock":
      if (block.title) nodes.push(...block.title);
      if (block.subtitle) nodes.push(...block.subtitle);
      break;
    default:
      break;
  }
  return nodes;
}

function runningRegionSummary(region: PageLayout["header"] | PageLayout["footer"]) {
  const blocks = region?.blocks ?? [];
  const texts: string[] = [];
  const sizes = new Set<number>();
  const fonts = new Set<string>();
  let align: string | undefined;
  for (const block of blocks) {
    const blockText = "children" in block && Array.isArray(block.children)
      ? inlineText(block.children as InlineNode[])
      : "";
    if (blockText) texts.push(blockText);
    if (!align && "align" in block && typeof block.align === "string" && block.align) {
      align = block.align;
    }
    if ("children" in block && Array.isArray(block.children)) {
      for (const inline of block.children as InlineNode[]) {
        if (inline.type === "text") {
          if (typeof inline.fontSize === "number") sizes.add(inline.fontSize);
          if (inline.fontFamily) fonts.add(primaryFontFace(inline.fontFamily));
        } else if (inline.type === "mathInline") {
          if (typeof inline.fontSize === "number") sizes.add(inline.fontSize);
        }
      }
    }
  }
  const fontSizesPt = [...sizes].sort((a, b) => a - b);
  const fontList = [...fonts].sort();
  return {
    enabled: Boolean(region?.enabled),
    showOnFirstPage: region?.showOnFirstPage ?? true,
    heightMm: region?.heightMm ?? 0,
    offsetMm: region?.offsetMm ?? 0,
    ...(align ? { align } : {}),
    ...(fontSizesPt.length > 0 ? { fontSizesPt } : {}),
    ...(fontList.length > 0 ? { fonts: fontList } : {}),
    text: texts.join(" / "),
  };
}

export function summarizeTemplateDesign(document: SigmaDocument): TemplateDesignReference {
  const normalized = ensurePageLayout(document);
  const layout = normalized.pageLayout!;
  const allBlocks = [...walkDocumentBlocks(normalized)];

  const fontCounts = new Map<string, number>();
  const sizeCounts = new Map<number, number>();
  const lineHeights = new Set<string>();
  const spacings = new Set<number>();
  const textColors = new Set<string>();
  const accentColors = new Set<string>();
  const inlineSections: TemplateDesignReference["columns"]["inlineSections"] = [];

  const problems: ProblemNode[] = [];
  const boxStyleMap = new Map<string, { count: number; sample: BoxBlockNode }>();
  const listStyleMap = new Map<string, { listType: string; markerStyle?: string; count: number }>();

  for (const block of allBlocks) {
    if ("lineHeight" in block && typeof block.lineHeight === "string" && block.lineHeight) {
      lineHeights.add(block.lineHeight);
    }
    if ("spaceAfterPx" in block && typeof block.spaceAfterPx === "number" && block.spaceAfterPx > 0) {
      spacings.add(block.spaceAfterPx);
    }

    for (const inline of collectInlineNodes(block)) {
      if (inline.type === "text") {
        const chars = inline.text.replace(/\s+/gu, "").length;
        if (inline.fontFamily && chars > 0) {
          const face = primaryFontFace(inline.fontFamily);
          fontCounts.set(face, (fontCounts.get(face) ?? 0) + chars);
        }
        if (typeof inline.fontSize === "number" && chars > 0) {
          sizeCounts.set(inline.fontSize, (sizeCounts.get(inline.fontSize) ?? 0) + chars);
        }
        if (isAccentColor(inline.color)) textColors.add(inline.color);
        if (isAccentColor(inline.backgroundColor)) accentColors.add(inline.backgroundColor);
      } else if (inline.type === "mathInline") {
        if (typeof inline.fontSize === "number") {
          sizeCounts.set(inline.fontSize, (sizeCounts.get(inline.fontSize) ?? 0) + Math.max(1, inline.tex.length));
        }
        if (isAccentColor(inline.color)) textColors.add(inline.color);
      }
    }

    if (block.type === "problem") {
      problems.push(block);
      if (block.fontFamily) {
        const face = primaryFontFace(block.fontFamily);
        fontCounts.set(face, (fontCounts.get(face) ?? 0) + 1);
      }
    } else if (block.type === "boxBlock") {
      const styleId = block.styleId || "plain";
      const existing = boxStyleMap.get(styleId);
      if (existing) existing.count += 1;
      else boxStyleMap.set(styleId, { count: 1, sample: block });
      const resolved = resolveBoxFrame(block);
      for (const candidate of [resolved.borderColor, resolved.backgroundColor, resolved.titleBackgroundColor, resolved.titleColor]) {
        if (isAccentColor(candidate)) accentColors.add(candidate);
      }
    } else if (block.type === "list") {
      const key = `${block.listType}:${block.markerStyle ?? ""}`;
      const existing = listStyleMap.get(key);
      if (existing) existing.count += 1;
      else listStyleMap.set(key, { listType: block.listType, ...(block.markerStyle ? { markerStyle: block.markerStyle } : {}), count: 1 });
    } else if (block.type === "layoutSection") {
      const section: LayoutSectionNode = block;
      inlineSections.push({
        id: section.id,
        columnCount: section.layout.columnCount,
        ...(section.layout.columnGapMm !== undefined ? { columnGapMm: section.layout.columnGapMm } : {}),
        ...(section.layout.columnWidths?.length ? { columnWidths: [...section.layout.columnWidths] } : {}),
        ...(section.layout.columnRule ? { columnRule: { ...section.layout.columnRule } } : {}),
      });
    }
  }

  for (const region of [layout.header, layout.footer]) {
    if (!region?.enabled) continue;
    for (const block of region.blocks ?? []) {
      if (!("children" in block) || !Array.isArray(block.children)) continue;
      for (const inline of block.children as InlineNode[]) {
        if (inline.type === "text") {
          const chars = inline.text.replace(/\s+/gu, "").length;
          if (inline.fontFamily && chars > 0) {
            const face = primaryFontFace(inline.fontFamily);
            fontCounts.set(face, (fontCounts.get(face) ?? 0) + chars);
          }
          if (typeof inline.fontSize === "number" && chars > 0) {
            sizeCounts.set(inline.fontSize, (sizeCounts.get(inline.fontSize) ?? 0) + chars);
          }
          if (isAccentColor(inline.color)) textColors.add(inline.color);
        } else if (inline.type === "mathInline") {
          if (typeof inline.fontSize === "number") {
            sizeCounts.set(inline.fontSize, (sizeCounts.get(inline.fontSize) ?? 0) + Math.max(1, inline.tex.length));
          }
        }
      }
    }
  }

  const shapes = layout.overlay?.overlaySnapshot?.shapes ?? [];
  const assets = layout.overlay?.overlaySnapshot?.assets ?? {};
  const shapeTypes: Record<string, number> = {};
  for (const shape of shapes) {
    shapeTypes[shape.type] = (shapeTypes[shape.type] ?? 0) + 1;
  }

  const problemStyle = problems.length === 0 ? undefined : {
    count: problems.length,
    withFrameCount: problems.filter((p) => p.frame?.enabled).length,
    withNumberingCount: problems.filter((p) => p.numbering?.enabled).length,
    withHintsCount: problems.filter((p) => p.hints.length > 0).length,
    withSolutionCount: problems.filter((p) => p.solution.length > 0).length,
    ...(problems.find((p) => p.frame)?.frame ? { sampleFrame: problems.find((p) => p.frame)!.frame } : {}),
    ...(problems.find((p) => p.numbering)?.numbering ? { sampleNumbering: problems.find((p) => p.numbering)!.numbering } : {}),
    ...(problems.find((p) => p.areaLayout)?.areaLayout ? { sampleAreaLayout: problems.find((p) => p.areaLayout)!.areaLayout } : {}),
  };

  const boxStyles = [...boxStyleMap.entries()].map(([styleId, { count, sample }]) => {
    const resolved = resolveBoxFrame(sample);
    return {
      styleId,
      count,
      sampleFrame: {
        ...(resolved.borderStyle ? { borderStyle: resolved.borderStyle } : {}),
        ...(resolved.borderWidthPx !== undefined ? { borderWidthPx: resolved.borderWidthPx } : {}),
        ...(resolved.borderColor ? { borderColor: resolved.borderColor } : {}),
        ...(resolved.backgroundColor ? { backgroundColor: resolved.backgroundColor } : {}),
        ...(resolved.radiusPx !== undefined ? { radiusPx: resolved.radiusPx } : {}),
        ...(resolved.paddingPx ? { paddingPx: resolved.paddingPx } : {}),
        ...(resolved.titleVisible !== undefined ? { titleVisible: resolved.titleVisible } : {}),
        ...(resolved.titleBackgroundColor ? { titleBackgroundColor: resolved.titleBackgroundColor } : {}),
        hasCustomFrame: Boolean(resolved.custom),
      },
    };
  });

  const flow = layout.flow;
  return {
    paper: {
      preset: layout.preset,
      orientation: layout.orientation,
      pageSize: { widthMm: layout.pageSize.widthMm, heightMm: layout.pageSize.heightMm },
      marginsMm: { ...layout.marginsMm },
    },
    columns: {
      columnCount: flow?.type === "columns" ? flow.columnCount : 1,
      columnGapMm: flow?.type === "columns" ? flow.columnGapMm : 0,
      ...(flow?.type === "columns" && flow.columnRule ? { columnRule: { ...flow.columnRule } } : {}),
      inlineSections,
    },
    runningRegions: {
      ...(layout.pageNumberStart !== undefined ? { pageNumberStart: layout.pageNumberStart } : {}),
      header: runningRegionSummary(layout.header),
      footer: runningRegionSummary(layout.footer),
    },
    typography: {
      fonts: [...fontCounts.entries()]
        .map(([family, characters]) => ({ family, characters }))
        .sort((a, b) => b.characters - a.characters),
      fontSizesPt: [...sizeCounts.entries()]
        .map(([sizePt, characters]) => ({ sizePt, characters }))
        .sort((a, b) => a.sizePt - b.sizePt),
      lineHeights: [...lineHeights].sort(),
      spacingsPx: [...spacings].sort((a, b) => a - b),
    },
    colors: {
      text: [...textColors].sort(),
      accent: [...accentColors].sort(),
    },
    ...(problemStyle ? { problemStyle } : {}),
    boxStyles,
    listStyles: [...listStyleMap.values()].sort((a, b) => b.count - a.count),
    overlay: {
      shapeCount: shapes.length,
      assetCount: Object.keys(assets).length,
      shapeTypes,
    },
  };
}

export function summarizeTemplateEntry(entry: CatalogTemplateEntry): TemplateSummary {
  const normalized = ensurePageLayout(entry.document);
  const layout = normalized.pageLayout!;
  const allBlocks = [...walkDocumentBlocks(normalized)];
  const byType: Record<string, number> = {};
  for (const block of allBlocks) {
    byType[block.type] = (byType[block.type] ?? 0) + 1;
  }
  const design = summarizeTemplateDesign(normalized);

  return {
    id: entry.id,
    key: entry.key,
    name: entry.name,
    source: entry.source,
    workspaceId: entry.workspaceId,
    parametric: entry.parametric,
    paper: {
      preset: layout.preset,
      orientation: layout.orientation,
      widthMm: layout.pageSize.widthMm,
      heightMm: layout.pageSize.heightMm,
      marginsMm: { ...layout.marginsMm },
    },
    columns: {
      columnCount: design.columns.columnCount,
      columnGapMm: design.columns.columnGapMm,
      hasRule: Boolean(design.columns.columnRule),
      inlineColumnSections: design.columns.inlineSections.length,
    },
    blockCounts: {
      topLevel: normalized.content.length,
      total: allBlocks.length,
      byType,
    },
    boxStyleIds: design.boxStyles.map((style) => style.styleId),
    fonts: design.typography.fonts.map((font) => font.family),
    overlayShapes: design.overlay.shapeCount,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

function buildTemplateOutline(document: SigmaDocument) {
  return document.content.map((block, index) => {
    const base = { index, id: block.id, type: block.type, excerpt: blockExcerpt(block) };
    if (block.type === "problem") {
      return {
        ...base,
        framed: Boolean(block.frame?.enabled),
        numbered: Boolean(block.numbering?.enabled),
        areas: {
          lead: block.lead.length,
          prompt: block.prompt.length,
          hints: block.hints.length,
          solution: block.solution.length,
        },
      };
    }
    if (block.type === "boxBlock") {
      return { ...base, styleId: block.styleId, childCount: block.blocks.length };
    }
    if (block.type === "layoutSection") {
      return { ...base, columnCount: block.layout.columnCount, childCount: block.children.length };
    }
    if (block.type === "list") {
      return { ...base, listType: block.listType, markerStyle: block.markerStyle, itemCount: block.items.length };
    }
    return base;
  });
}

function selectSampleBlocks(document: SigmaDocument, limit: number): SigmaBlock[] {
  if (limit <= 0) return [];
  const chosen: SigmaBlock[] = [];
  const seenKeys = new Set<string>();
  const keyOf = (block: SigmaBlock) => block.type === "boxBlock" ? `boxBlock:${block.styleId}` : block.type;

  for (const block of document.content) {
    if (chosen.length >= limit) break;
    const key = keyOf(block);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      chosen.push(block);
    }
  }
  for (const block of document.content) {
    if (chosen.length >= limit) break;
    if (!chosen.includes(block)) chosen.push(block);
  }
  return chosen;
}

function matchingOfficialMaterialParts(entry: CatalogTemplateEntry): Array<{
  id: string;
  name: string;
  description: string;
  tags: string[];
}> {
  if (entry.source !== "official") return [];
  const templateIds = new Set<string>();
  for (const block of walkDocumentBlocks(entry.document)) {
    templateIds.add(block.id);
  }
  return listOfficialTemplateMaterials()
    .filter((material: MaterialItem) => material.content.blocks.some((block) => templateIds.has(block.id)))
    .map((material) => ({
      id: material.id,
      name: material.name,
      description: material.description ?? "",
      tags: [...(material.tags ?? [])],
    }));
}

function parseSourceFilter(value: string | undefined): TemplateSourceFilter {
  if (value === undefined) return "all";
  if (value === "all" || value === "official" || value === "user" || value === "cli") return value;
  throw new AgentCliError("INVALID_INPUT", `--source には all / official / user / cli を指定してください（指定値: ${value}）。`);
}

function parseSampleBlocksLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_SAMPLE_BLOCKS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_SAMPLE_BLOCKS) {
    throw new AgentCliError("INVALID_INPUT", `--sample-blocks には 0〜${MAX_SAMPLE_BLOCKS} の整数を指定してください。`);
  }
  return parsed;
}

function parseOutputProfile(value: string | undefined, fallback: PrintOutputProfile): PrintOutputProfile {
  if (value === undefined) return fallback;
  if (value === "teacher" || value === "student" || value === "answerBook") return value;
  throw new AgentCliError("INVALID_INPUT", `--output-profile には teacher / student / answerBook を指定してください（指定値: ${value}）。`);
}

function defaultOutputProfileForSource(source: TemplateSource): PrintOutputProfile {
  return source === "official" ? "teacher" : "student";
}

function buildUpdatePageLayoutPatch(design: TemplateDesignReference): Record<string, unknown> {
  const { paper, runningRegions } = design;
  const patch: Record<string, unknown> = {
    preset: paper.preset,
    orientation: paper.orientation,
    ...(paper.preset === "custom" ? { customSizeMm: { ...paper.pageSize } } : {}),
    marginsMm: { ...paper.marginsMm },
    ...(runningRegions.pageNumberStart !== undefined ? { pageNumberStart: runningRegions.pageNumberStart } : {}),
  };
  if (runningRegions.header.enabled) {
    patch.header = {
      enabled: true,
      showOnFirstPage: runningRegions.header.showOnFirstPage,
      heightMm: runningRegions.header.heightMm,
      offsetMm: runningRegions.header.offsetMm,
      ...(runningRegions.header.align ? { align: runningRegions.header.align } : {}),
      ...(runningRegions.header.text ? { text: runningRegions.header.text } : {}),
    };
  }
  if (runningRegions.footer.enabled) {
    patch.footer = {
      enabled: true,
      showOnFirstPage: runningRegions.footer.showOnFirstPage,
      heightMm: runningRegions.footer.heightMm,
      offsetMm: runningRegions.footer.offsetMm,
      ...(runningRegions.footer.align ? { align: runningRegions.footer.align } : {}),
      ...(runningRegions.footer.text ? { text: runningRegions.footer.text } : {}),
    };
  }
  return patch;
}

function parseSourceDocument(candidate: unknown, allowLoss: boolean): { document: SigmaDocument; lost: string[] } {
  const version = typeof candidate === "object" && candidate !== null ? (candidate as { version?: unknown }).version : undefined;
  if (isNewerSigmaDocVersion(version)) {
    throw new AgentCliError("DOCUMENT_UNSUPPORTED", createTranslator("ja", "error")("schemaRecovery.newerVersion", { version }));
  }
  if (hasUnknownFigures(candidate)) {
    throw new AgentCliError(
      "UNSUPPORTED_FIGURES",
      createTranslator("ja", "error")("unsupportedFigures"),
      "この種類の図に対応した版に更新してからテンプレート登録してください。",
    );
  }
  let document: SigmaDocument;
  try {
    document = parseSigmaDocument(candidate);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new AgentCliError(
        "DOCUMENT_INVALID",
        "教材の形式に問題があります。",
        "local check で教材の形式を確認・修正してからテンプレート登録してください。",
        { issues: describeSigmaDocumentSchemaFailures(error.issues, candidate) },
      );
    }
    throw error;
  }
  let lost: string[] = [];
  if (allowLoss) lost = lostFields(candidate, document);
  else assertNothingLost(candidate, document, ALLOW_LOSS_ACTION);
  const issues = getDocumentIssues(document);
  if (issues.length > 0) {
    throw new AgentCliError(
      "DOCUMENT_INVALID",
      "教材に問題があるためテンプレートとして登録できません。",
      "local check で data.issues の箇所を修正してから再実行してください。",
      { issueCount: issues.length, issues },
    );
  }
  return { document, lost };
}

function duplicateTemplateIdCliError(error: DuplicateTemplateIdError): AgentCliError {
  return new AgentCliError(
    "INVALID_INPUT",
    `テンプレート ID が重複しているため変更できません: ${error.templateId}（${error.matchCount}件）。`,
    "templates.json 内の重複したテンプレート ID を解消してから再実行してください。",
    { duplicateId: error.templateId, count: error.matchCount },
  );
}

function isProtectedTemplate(id: string): boolean {
  return isOfficialTemplate({ id }) || isBuiltinClassroomTemplate(id);
}

function storeSummary(location: TemplateStoreLocation) {
  return {
    mode: location.mode,
    userDataDir: location.userDataDir,
    storeFile: location.storeFile,
    storeFileExists: location.storeFileExists,
  };
}

export async function runTemplateCommand(
  args: string[],
  options: TemplateCommandOptions,
): Promise<TemplateCommandResult> {
  const [verb, target, ...extra] = args;
  const helpAction = "`node sigma.cjs help template` で使い方と実行例を確認してください。";
  const invalidUsage = () => {
    throw new AgentCliError("INVALID_INPUT", `使い方: node sigma.cjs ${templateHelp.usage}`, helpAction);
  };

  if (!verb || verb === "help") {
    throw new AgentCliError("INVALID_INPUT", `使い方: node sigma.cjs ${templateHelp.usage}`, helpAction);
  }

  const location = await resolveTemplateStoreLocation({ templatesDir: options["templates-dir"] });

  if (verb === "list") {
    if (target !== undefined || extra.length > 0) return invalidUsage();
    const sourceFilter = parseSourceFilter(options.source);
    const workspaceFilter = options.workspace?.trim() || undefined;
    const query = options.query?.trim().toLowerCase() || "";
    const { catalog, invalidEntries } = await loadTemplateCatalogDetailed(location);
    const filtered = catalog.filter((entry) => {
      if (sourceFilter !== "all" && entry.source !== sourceFilter) return false;
      if (workspaceFilter && entry.workspaceId !== workspaceFilter) return false;
      if (query) {
        const haystack = [entry.id, entry.key ?? "", entry.name, entry.workspaceId].join(" ").toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
    const templates = filtered.map(summarizeTemplateEntry);
    const counts = {
      total: templates.length,
      official: templates.filter((item) => item.source === "official").length,
      user: templates.filter((item) => item.source === "user").length,
      cli: templates.filter((item) => item.source === "cli").length,
    };
    return {
      output: {
        ok: true,
        data: {
          store: storeSummary(location),
          source: sourceFilter,
          ...(workspaceFilter ? { workspace: workspaceFilter } : {}),
          ...(query ? { query: options.query?.trim() } : {}),
          counts,
          ...(invalidEntries.length > 0 ? { skippedInvalidIds: invalidEntries.length } : {}),
          templates,
        },
      },
    };
  }

  if (verb === "show") {
    if (!target || extra.length > 0) return invalidUsage();
    const { catalog, invalidEntries } = await loadTemplateCatalogDetailed(location);
    const entry = findCatalogTemplate(catalog, target, { notFoundCode: "NOT_FOUND", invalidEntries });
    const sampleLimit = parseSampleBlocksLimit(options["sample-blocks"]);
    const defaultProfile = defaultOutputProfileForSource(entry.source);
    const profile = parseOutputProfile(options["output-profile"], defaultProfile);
    const summary = summarizeTemplateEntry(entry);
    const design = summarizeTemplateDesign(entry.document);
    const outline = buildTemplateOutline(entry.document);
    const sampleBlocks = selectSampleBlocks(entry.document, sampleLimit);
    const materialParts = matchingOfficialMaterialParts(entry);
    const templateToken = assertSafeTemplateId(entry.key ?? entry.id);

    let preview: Record<string, unknown> | undefined;
    if (options["png-dir"] !== undefined) {
      if (!options["png-dir"].trim()) {
        throw new AgentCliError("INVALID_INPUT", "--png-dir に出力先フォルダを指定してください。", helpAction);
      }
      const rendered = await renderDocumentPreview({
        pngDir: options["png-dir"],
        locale: "ja",
        profile,
        load: async () => localMaterial(entry.document),
      });
      preview = { outputProfile: profile, ...rendered };
    }

    return {
      output: {
        ok: true,
        data: {
          store: storeSummary(location),
          template: summary,
          design,
          outline,
          sampleBlocks,
          ...(materialParts.length > 0 ? { materialParts } : {}),
          usage: {
            localCreate: `node sigma.cjs local create lesson.sigma --template ${templateToken}`,
            defaultOutputProfile: defaultProfile,
            pageLayoutPatch: buildUpdatePageLayoutPatch(design),
            reproduceManually: "共有教材や既存教材にスタイルを合わせる場合は、usage.pageLayoutPatch を update_page_layout に渡し（preset:\"custom\" の寸法は pageSize ではなく customSizeMm で指定）、段組みは update_column_layout、本文は sampleBlocks の構造を参考に edit_problem / insert_content で組み立ててください。",
          },
          ...(preview ? { preview } : {}),
          ...(options.full ? { document: entry.document } : {}),
        },
      },
    };
  }

  if (verb === "save") {
    if (extra.length > 0) return invalidUsage();
    const sourcePath = target ?? options["input-file"];
    if (!sourcePath || (target && options["input-file"])) {
      throw new AgentCliError(
        "INVALID_INPUT",
        "template save には登録元の .sigma ファイル（または --input-file <doc.json>）を1つだけ指定してください。",
        helpAction,
      );
    }

    const updateId = options.update !== undefined ? assertSafeTemplateId(options.update, "--update") : undefined;
    if (updateId && options.workspace !== undefined) {
      throw new AgentCliError(
        "INVALID_INPUT",
        "--update と --workspace は同時に指定できません。既存テンプレートのワークスペースは維持されます。",
        "既存テンプレートを更新する場合は --workspace を外し、別ワークスペースへ登録する場合は --update を外して新規登録してください。",
      );
    }
    if (updateId && isProtectedTemplate(updateId)) {
      throw new AgentCliError("INVALID_INPUT", `公式または CLI 組込テンプレートは更新できません: ${updateId}`, "新しい名前で別のユーザーテンプレートとして保存してください。");
    }

    const resolvedSource = path.resolve(sourcePath);
    let rawText: string;
    try {
      const info = await lstat(resolvedSource);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new AgentCliError("INVALID_INPUT", "通常のファイル（.sigma または SigmaDoc JSON）を指定してください。リンクは登録できません。", helpAction);
      }
      rawText = await readFile(resolvedSource, "utf8");
    } catch (error) {
      if (error instanceof AgentCliError) throw error;
      throw new AgentCliError("INVALID_INPUT", `登録元のファイルを読み込めません: ${sourcePath}`, "ファイルパスと読み取り権限を確認してください。");
    }

    let candidate: unknown;
    try {
      candidate = JSON.parse(rawText);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new AgentCliError("DOCUMENT_INVALID", `JSON として読み込めません: ${message}`, "local check で教材ファイルを確認してください。");
    }

    const { document, lost } = parseSourceDocument(candidate, options["allow-loss"] === true);
    const store = new LocalTemplateStore(location.userDataDir);

    let existing: TemplateItem | undefined;
    if (updateId) {
      const existingList = await store.listTemplates();
      const matched = existingList.filter((item) => item.id === updateId);
      if (matched.length > 1) {
        throw new AgentCliError(
          "INVALID_INPUT",
          `テンプレート ID が重複しているため更新できません: ${updateId}（${matched.length}件）。`,
          "templates.json 内の重複したテンプレート ID を解消してから再実行してください。",
          { duplicateId: updateId, count: matched.length },
        );
      }
      existing = matched[0];
      if (!existing) {
        throw new AgentCliError(
          "NOT_FOUND",
          `更新対象のユーザーテンプレートが見つかりません: ${updateId}`,
          "`node sigma.cjs template list --source user` で登録済みテンプレート ID を確認してください。",
        );
      }
    }

    const requestedName = options.name?.trim();
    if (!updateId && !requestedName) {
      throw new AgentCliError("INVALID_INPUT", "新規登録には --name <テンプレート名> を指定してください。", helpAction);
    }
    if (options.name !== undefined && !requestedName) {
      throw new AgentCliError("INVALID_INPUT", "--name には空でないテンプレート名を指定してください。", helpAction);
    }

    const resolvedWorkspace = existing
      ? { workspaceId: existing.workspaceId, source: "explicit" as const }
      : await resolveDefaultWorkspaceId(location, options.workspace);

    const finalName = requestedName
      ? normalizeTemplateName(requestedName)
      : existing!.name;

    const warnings = lost.length > 0
      ? ["この CLI が扱えない項目は、登録したテンプレートから無くなります。場所は data.lostFields にあります。"]
      : [];

    const design = summarizeTemplateDesign(document);

    if (options["dry-run"]) {
      const previewEntry: CatalogTemplateEntry = {
        source: "user",
        id: existing?.id ?? "(new)",
        key: null,
        name: finalName,
        workspaceId: resolvedWorkspace.workspaceId,
        parametric: false,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        document,
      };
      return {
        output: {
          ok: true,
          data: {
            saved: false,
            dryRun: true,
            action: existing ? "update" : "create",
            store: storeSummary(location),
            workspaceSource: resolvedWorkspace.source,
            sourceFile: resolvedSource,
            template: summarizeTemplateEntry(previewEntry),
            design,
            ...(lost.length > 0 ? { lostFields: lost, warnings } : {}),
          },
        },
      };
    }

    let savedItem: TemplateItem;
    try {
      savedItem = existing
        ? await store.updateTemplate(existing.id, { ...(requestedName ? { name: finalName } : {}), document })
        : await store.createTemplate({ workspaceId: resolvedWorkspace.workspaceId, name: finalName, document });
    } catch (error) {
      if (error instanceof DuplicateTemplateIdError) throw duplicateTemplateIdCliError(error);
      throw error;
    }

    const savedLocation: TemplateStoreLocation = { ...location, storeFileExists: true };
    const savedEntry: CatalogTemplateEntry = {
      source: "user",
      id: savedItem.id,
      key: null,
      name: savedItem.name,
      workspaceId: savedItem.workspaceId,
      parametric: false,
      createdAt: savedItem.createdAt,
      updatedAt: savedItem.updatedAt,
      document: savedItem.document,
      raw: savedItem,
    };

    return {
      output: {
        ok: true,
        data: {
          saved: true,
          action: existing ? "update" : "create",
          store: storeSummary(savedLocation),
          workspaceSource: resolvedWorkspace.source,
          sourceFile: resolvedSource,
          template: summarizeTemplateEntry(savedEntry),
          design,
          thumbnailNote: "テンプレートのサムネイルは templates.json に保存せず、デスクトップ版のテンプレートギャラリー表示時に自動描画されます。CLI で見た目を確認するには `node sigma.cjs template show <id> --png-dir <dir>` を使ってください。",
          ...(lost.length > 0 ? { lostFields: lost, warnings } : {}),
        },
      },
    };
  }

  if (verb === "rename") {
    if (!target || extra.length > 0) return invalidUsage();
    const safeTarget = assertSafeTemplateId(target);
    const nextName = options.name?.trim();
    if (!nextName) {
      throw new AgentCliError("INVALID_INPUT", "rename には --name <新しい名前> を指定してください。", helpAction);
    }
    const { catalog, invalidEntries } = await loadTemplateCatalogDetailed(location);
    const entry = findCatalogTemplate(catalog, safeTarget, { notFoundCode: "NOT_FOUND", invalidEntries });
    if (entry.source !== "user" || isProtectedTemplate(entry.id)) {
      throw new AgentCliError("INVALID_INPUT", `公式または CLI 組込テンプレートの名前は変更できません: ${entry.id}`, helpAction);
    }
    const store = new LocalTemplateStore(location.userDataDir);
    let updated: TemplateItem;
    try {
      updated = await store.renameTemplate(entry.id, nextName);
    } catch (error) {
      if (error instanceof DuplicateTemplateIdError) throw duplicateTemplateIdCliError(error);
      throw error;
    }
    const updatedEntry: CatalogTemplateEntry = {
      ...entry,
      name: updated.name,
      updatedAt: updated.updatedAt,
      raw: updated,
    };
    return {
      output: {
        ok: true,
        data: {
          renamed: true,
          store: storeSummary(location),
          previousName: entry.name,
          template: summarizeTemplateEntry(updatedEntry),
        },
      },
    };
  }

  if (verb === "delete") {
    if (!target || extra.length > 0) return invalidUsage();
    const safeTarget = assertSafeTemplateId(target);
    const { catalog, invalidEntries } = await loadTemplateCatalogDetailed(location);
    const entry = findCatalogTemplate(catalog, safeTarget, { notFoundCode: "NOT_FOUND", invalidEntries });
    if (entry.source !== "user" || isProtectedTemplate(entry.id)) {
      throw new AgentCliError("INVALID_INPUT", `公式または CLI 組込テンプレートは削除できません: ${entry.id}`, helpAction);
    }
    const summary = summarizeTemplateEntry(entry);
    if (options["dry-run"] || options.yes !== true) {
      return {
        output: {
          ok: true,
          data: {
            deleted: false,
            dryRun: true,
            store: storeSummary(location),
            template: summary,
            nextAction: `削除対象を確認し、削除してよければ \`node sigma.cjs template delete ${entry.id} --yes\` を実行してください。`,
          },
        },
      };
    }
    const store = new LocalTemplateStore(location.userDataDir);
    let result: { ok: boolean; error?: string };
    try {
      result = await store.deleteTemplate(entry.id);
    } catch (error) {
      if (error instanceof DuplicateTemplateIdError) throw duplicateTemplateIdCliError(error);
      throw error;
    }
    if (!result.ok) {
      return {
        exitCode: 1,
        output: {
          ok: false,
          error: describeFailure(new AgentCliError("NOT_FOUND", result.error ?? "テンプレートが見つかりません。")),
        },
      };
    }
    return {
      output: {
        ok: true,
        data: {
          deleted: true,
          store: storeSummary(location),
          template: summary,
        },
      },
    };
  }

  return invalidUsage();
}
