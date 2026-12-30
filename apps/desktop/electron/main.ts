import { authorizePreviewSender, configureTrustedIpc, holdTrustedIpcUntil, ipcMain, isTrustedRendererUrl } from "./trusted-ipc";
import { fetchProblemSearch } from "./problem-search-client";
import { app, BrowserWindow, crashReporter, dialog, Menu, nativeImage, shell, protocol } from "electron";
import {
  applyEarlyBackgroundLaunchSetup,
  applyReadyBackgroundLaunchSetup,
  resolveBackgroundLaunchPolicy,
} from "./background-launch";
import crypto from "node:crypto";
import { fetchProblemSolution } from "./problem-solution-client";
import { fetchLibraryAccess, fetchLibraryCounts, fetchLibraryPage, fetchLibraryFacets, fetchLibraryProblem, fetchLibrarySearch } from "./problem-library-client";
import { createInterface } from "node:readline";
import { resolveDevServerUrl } from "./dev-server";
import http from "node:http";
import path from "node:path";
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { pathToFileURL } from "node:url";

import { LocalAiEditChatRoomStore } from "./ai-edit-chat-room-store";
import { AiEditPdfStore } from "./ai-edit-pdf-store";
import { LocalAiEditRunContextStore, sweepOrphanPerRunContextFiles } from "./ai-edit-run-context";
import { LocalAiEditRunLogStore } from "./ai-edit-run-log-store";
import {
  computePageContextCaptureRect,
  computePreviewBadgeLayout,
  ConvertedSvgImageSchema,
  BlockMeasurementsSchema,
  createAiRenderBridgeServer,
  DEFAULT_MAX_LONG_SIDE_PX,
  LocalAiRenderBridgeStore,
  resolvePageContextCapturePage,
  type RenderPageContextRequest,
  type RenderPageContextResult,
  type RenderRect,
  type ConvertSvgImageRequest,
  type ConvertSvgImageResult,
  type MeasureBlockRectsRequest,
  type MeasureBlockRectsResult,
  renderSvgScript,
  type RenderSvgRequest,
  type RenderSvgResult,
} from "./ai-render-bridge";
import { LocalAiResourceStore } from "./ai-resource-store";
import { AppUpdateController } from "./app-updater";
import { CodexAppServerClient } from "./codex-app-server-client";
import { resolveAiSubagentPolicy } from "@/lib/ai/subagent-settings";
import { buildCodexAgentConfigToml, type CodexAgentConfigInput } from "./codex-mcp-config";
import { ClaudeStreamClient } from "./claude-stream-client";
import { buildClaudeMcpConfig } from "./claude-mcp-config";
import { DshHarnessClient } from "./dsh-harness-client";
import { GeminiHeadlessClient } from "./gemini-headless-client";
import {
  cleanupStaleAgentWorkspaceGeminiAttachments,
  cleanupStaleGeminiAttachments,
} from "./gemini-settings-config";
import {
  desktopSettingsPath,
  isAiWebSearchEnabled,
  resolveAiSubagentSettings,
  readDesktopSettingsSync,
  readNewDocumentPageSetup,
  resolveDesktopPromptLocale,
} from "./desktop-settings";
import { AUTO_APPLY_DEFER_MS, shouldDeferAutoApply } from "./auto-apply-defer";
import { DATA_DIR_NAME, LocalSigmaDocStore, type LocalStoreChangeEvent } from "./local-sigma-doc-store";
import { logRendererConsole, startCrashReporting } from "./crash-reporting";
import { exportDiagnosticsLogs, registerDiagnosticsIpc } from "./ipc/diagnostics";
import { appSettingsPart } from "./app-settings-sync";
import { workspaceKey } from "./authoring-style-sync";
import { LocalAuthoringStyleStore } from "./authoring-style-store";
import { LocalMaterialStore } from "./local-material-store";
import { LocalTemplateStore } from "./local-template-store";
import {
  LocalMcpEditProposalStore,
  shouldAutoApplyProposal,
  type LocalMcpEditProposalChangeEvent,
} from "./local-sigma-doc-proposal-store";
import { registerAppIpc } from "./ipc/app";
import { LocalFontService } from "./local-fonts";
import { registerBrowserIpc } from "./ipc/browser";
import { registerShellIpc } from "./ipc/shell";
import { LinkConfirmation } from "./link-confirmation";
import { registerSettingsIpc } from "./ipc/settings";
import { registerTikzIpc } from "./ipc/tikz";
import { assertUsableCliBinPath } from "./cli-spawn";
import { registerCodexIpc } from "./ipc/codex";
import { AiEditPdfPreviews } from "./ai-edit-pdf-preview";
import { registerAiEditIpc } from "./ipc/ai-edit";
import { registerAiUsageIpc } from "./ipc/ai-usage";
import { AiUsageStore } from "./ai-usage-store";
import { claudeUsageFromRateLimitInfo, codexUsageFromRateLimits } from "@/lib/ai/ai-usage";
import type { AiProvider } from "@/lib/ai/ai-providers";
import { registerAuthoringStyleIpc } from "./ipc/authoring-style";
import { runToollessPrompt, stopCodexDrafts } from "./ai-skill-draft";
import { registerAiResourcesIpc } from "./ipc/ai-resources";
import { registerFileIpc } from "./ipc/file";
import { ApplicationFontStore } from "./application-font-store";
import { extensionsBuildConfig } from "./plugins/config";
import { PluginHost } from "./plugins/host";
import { printPreviewReadyScript } from "./print-preview-ready";
import { DOCUMENT_MEASUREMENT_TIMEOUT_MS, PRINT_PREPARATION_TIMEOUT_MS, PRINT_PREVIEW_TIMEOUT_MS } from "@/lib/print-preparation";
import { documentMeasurementScript } from "./plugins/document-measurement";
import { registerPluginIpc } from "./ipc/plugins";
import { ExternalDocumentOpenQueue, forwardedLaunchRequests, launchRequestsFromArgv } from "./external-document-open";
import { createLinkedMaterialFile, downloadMaterial, MaterialLinkReceiver } from "./material-link";
import { materialLinkOrigins } from "@/lib/material-link";
import { registerMaterialsIpc } from "./ipc/materials";
import { registerStorageIpc } from "./ipc/storage";
import { DesktopSharedCatalog } from "./collaboration/catalog";
import { catalogSessionsPort } from "./collaboration/catalog-port";
import { registerLinkProtocol } from "./link-protocol";
import { ShareLinkQueue } from "./collaboration/share-link-queue";
import { registerCatalogIpc } from "./collaboration/catalog-ipc";
import { CollaborationSessions } from "./collaboration/sessions";
import { registerCollaborationIpc } from "./collaboration/ipc";
import { profileProtocolResponse } from "./collaboration/profiles";
import { startSessionBridge } from "./collaboration/local-bridge";
import { createSharedProposalApprover } from "./collaboration/proposal-approval";
import { createProposalApprovalCoordinator } from "./proposal-approval";
import { registerWorkspacePreviewIpc, removeRetiredWorkspacePreviewCaches } from "./ipc/workspace-preview";
import { registerWorkspaceSearchIpc } from "./ipc/workspace-search";
import { createWorkspaceBodySearchService } from "./workspace-body-search";
import { createRendererCrashRecovery } from "./renderer-crash-recovery";
import { createWindowCloseHandshake, type WindowCloseHandshake } from "./window-close-handshake";
import {
  getPageMetrics,
  PAGE_GAP_PX,
  type OutputProfileName,
  type SigmaDocument,
} from "@/features/document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createCurrentLocaleTranslator, setAppLocale } from "@/lib/i18n";

const te = createCurrentLocaleTranslator("error");

// The shared upstream credential belongs to Workers, never to desktop child processes.
delete process.env.SIGMA_API_KEY;

const APP_NAME = "Sigma Studio";
const DIST_RENDERER_DIR = path.join(__dirname, "..", "out");
const APP_ICON_PATH = path.join(__dirname, "..", "build", "icon.png");
const RELEASE_PAGE_URL = "https://github.com/Atsu-Taiyo/SIGMA-Studio/releases/latest";
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
app.setName(APP_NAME);
loadElectronEnvFiles();
const DEV_SERVER_URL = resolveDevServerUrl(app.isPackaged, process.env.SIGMA_STUDIO_DEV_SERVER_URL);
// Background test mode: explicit SIGMA env/flags (SIGMA_HEADLESS=1 / SIGMA_BACKGROUND_TEST=1 /
// SIGMA_STUDIO_LAUNCH_HIDDEN=1 / --headless / --background-test) apply to both unpackaged and
// packaged builds; generic PLAYWRIGHT=1 / NODE_ENV=test apply only to unpackaged builds (explicitly
// overridden by SIGMA_SHOW_WINDOW=1 / SIGMA_STUDIO_LAUNCH_HIDDEN=0 / --show-window).
// Must run synchronously before `app.whenReady()` so macOS never activates or flashes a Dock icon.
const BACKGROUND_LAUNCH = resolveBackgroundLaunchPolicy({
  env: process.env,
  argv: process.argv,
  isPackaged: app.isPackaged,
  platform: process.platform,
});
applyEarlyBackgroundLaunchSetup(app, BACKGROUND_LAUNCH);
if (DEV_SERVER_URL) {
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line === "sigma:quit") app.quit();
  });
}
const USER_DATA_PATH = resolveUserDataPath();
// Shared items (`sigma-studio://share/…`) and public materials (`sigma-studio://open?url=…`) go to the link queues,
// local files to the file queue. Windows and Linux deliver both in argv (macOS through open-url and open-file); a
// link is never also read as a file.
const { documentPaths: startupDocumentPaths, appLinks: startupAppLinks } = launchRequestsFromArgv(process.argv, process.cwd(), Boolean(process.defaultApp));
// A secondary launch forwards requests without clearing AI contexts or starting stores.
const hasSingleInstanceLock = app.requestSingleInstanceLock({ documentPaths: startupDocumentPaths, appLinks: startupAppLinks });
if (!hasSingleInstanceLock) {
  if (DEV_SERVER_URL && startupDocumentPaths.length === 0 && startupAppLinks.length === 0) {
    console.error("[desktop] This development data directory is already open in another instance.");
    app.exit(1);
  } else app.exit(0);
}
// 落ちたときとエラーの記録 (手元のログと Sentry)。ほかの準備より先、ready の前に始める。
// 2つ目の起動は依頼を渡して終わるだけなので始めない (1つ目とクラッシュの記録を取り合わない)。
if (hasSingleInstanceLock) {
  startCrashReporting({
    app,
    crashReporter,
    userDataPath: USER_DATA_PATH,
    settingsDir: path.join(USER_DATA_PATH, DATA_DIR_NAME),
    distribution: process.windowsStore ? "store" : "direct",
  });
  app.on("web-contents-created", (_event, contents) => {
    logRendererConsole(contents, url => isTrustedRendererUrl(url, DIST_RENDERER_DIR, DEV_SERVER_URL));
  });
}
let mainWindow: BrowserWindow | null = null;
const linkConfirmation = new LinkConfirmation(() => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("link-confirmation:changed");
});
configureTrustedIpc({ getMainWebContents: () => mainWindow?.webContents ?? null, rendererDirectory: DIST_RENDERER_DIR, devServerUrl: DEV_SERVER_URL });
const shareLinkQueue = new ShareLinkQueue(() => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("share-link:available");
});
const externalDocumentOpenQueue = new ExternalDocumentOpenQueue(() => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("file:open-document-available");
  }
});
// Development builds and Electron tests may add origins (a local test server); the installed app never reads them.
const materialLinkTrustedOrigins = materialLinkOrigins({ packaged: app.isPackaged, extra: process.env.SIGMA_STUDIO_MATERIAL_LINK_ORIGINS });
const materialLinks = new MaterialLinkReceiver({
  trustedOrigins: materialLinkTrustedOrigins,
  download: url => downloadMaterial(url, { trustedOrigins: materialLinkTrustedOrigins, userAgent: `SigmaStudio/${app.getVersion()}` }),
  deliver: material => {
    externalDocumentOpenQueue.enqueueReceived(material);
    focusDocumentWindow();
  },
});
/** A link this app owns. Anything else is left to the caller (usually the system browser). */
function openAppLink(url: string): boolean {
  if (shareLinkQueue.enqueue(url) || materialLinks.receive(url)) {
    focusDocumentWindow();
    return true;
  }
  return false;
}
// A secondary launch only forwards its links (above) and must not download a material itself before it exits.
if (hasSingleInstanceLock) for (const link of startupAppLinks) openAppLink(link);
app.on("open-url", (event, url) => {
  event.preventDefault();
  openAppLink(url);
});
externalDocumentOpenQueue.enqueue(startupDocumentPaths);
// macOS can deliver open-file before ready (including a cold Finder/Dock launch).
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  externalDocumentOpenQueue.enqueue([filePath]);
  focusDocumentWindow();
});
app.on("second-instance", (_event, argv, workingDirectory, additionalData) => {
  const forwarded = forwardedLaunchRequests(argv, workingDirectory, additionalData, Boolean(process.defaultApp));
  for (const link of forwarded.appLinks) openAppLink(link);
  externalDocumentOpenQueue.enqueue(forwarded.documentPaths);
  focusDocumentWindow();
});

function focusDocumentWindow(): void {
  if (!app.isReady()) return;
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  // In background test mode windows stay hidden; in unpackaged dev mode they appear inactive without stealing focus.
  if (BACKGROUND_LAUNCH.background || BACKGROUND_LAUNCH.openWindowsInactive) return;
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.show();
  mainWindow?.focus();
}
let activeWindowCloseHandshake: WindowCloseHandshake | null = null;
let allowMainWindowClose = false;
let quitAfterMainWindowClose = false;
let installUpdateAfterMainWindowClose = false;
let stopLocalStoreWatch: (() => Promise<void>) | null = null;
let stopLocalProposalWatch: (() => void) | null = null;
let stopAiResourceWatch: (() => void) | null = null;
let stopAiSettingsWatch: (() => void) | null = null;
const localAuthoringStyleStore = new LocalAuthoringStyleStore(USER_DATA_PATH, {
  // A document bound to a shared one is a stand-in for it: what it holds is not this author's writing alone.
  listFiles: async () => {
    const bound = new Set(collaborationSessions.bindings().map(binding => binding.fileId));
    return (await localSigmaDocStore.listFiles()).filter(file => !bound.has(file.fileId));
  },
  loadDocument: fileId => localSigmaDocStore.loadDocument(fileId),
  // Only shared workspaces are synced, each under the id the server knows it by, as one copy for all members. The others stay on this device.
  listWorkspaces: async () => {
    const result = await sharedCatalog.overview();
    return result.state !== "ready" ? [] : result.overview.workspaces.flatMap(({ id, sharing }) => sharing?.state === "active" && sharing.target.kind === "workspace"
      // Whoever cannot edit the workspace's documents does not change the style its members share either.
      // Resetting it for everyone, and the switches that hold for everyone, are for its owner and admins.
      ? [{ id, key: workspaceKey(sharing.target.catalogNodeId), readOnly: sharing.role === "viewer", manager: sharing.role === "owner" || sharing.role === "admin" }] : []);
  },
  // Signed out, loading or offline, the lists below come back empty. That is "cannot tell", not "nothing is shared".
  sharedCatalogReady: async () => (await sharedCatalog.status()).state === "ready",
  // A shared workspace's style is learned from all of its documents, whoever wrote them. They are only read.
  listSharedFiles: async () => (await sharedCatalog.listFiles()).filter(file => file.sharing),
  loadSharedDocument: fileId => sharedCatalog.preview(fileId, { assets: false }),
  // Keeps the author's note and the settings in step across a Pro account's devices, and a shared workspace's style across its members.
  sync: { client: { read: (userId, key, signal) => collaborationSessions.personalData.read(userId, key, signal),
    write: (userId, key, content, revision, signal) => collaborationSessions.personalData.write(userId, key, content, revision, signal),
    removeAll: userId => collaborationSessions.personalData.removeAll(userId) }, userId: () => collaborationSessions.actorId(), available: () => Boolean(collaborationSessions.auth),
    // The same answer the sharing limits and the plan dialog go by. A trial has what Pro has.
    entitled: async () => ["pro", "trial"].includes((await collaborationSessions.request<{ plan?: string }>("/catalog/capabilities")).plan ?? "") },
  syncParts: [appSettingsPart(() => SIGMA_STUDIO_DATA_PATH, change => {
    if (change.aiWebSearchEnabled !== undefined) codexAppServerClient.setWebSearchEnabled(change.aiWebSearchEnabled);
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("settings:synced");
  })],
  // The same tool-less single call the skill editor uses, to the provider the author already uses.
  summarize: ({ provider, prompt }) => runToollessPrompt(provider, prompt,
    { claude: claudeStreamClient, geminiSkillDraft: geminiSkillDraftClient, codex: codexAppServerClient,
      sigma: { client: dshHarnessClient, cwd: SIGMA_AI_TOOLLESS_CWD } }, `authoring-style-${crypto.randomUUID()}`, 90_000),
});
const localSigmaDocStore = new LocalSigmaDocStore(USER_DATA_PATH, {
  onDocumentSaved: event => localAuthoringStyleStore.observe(event),
});
protocol.registerSchemesAsPrivileged([
  { scheme: "sigma-app-font", privileges: { secure: true, corsEnabled: true, supportFetchAPI: true, stream: true } },
  { scheme: "sigma-doc-storage", privileges: { secure: true, supportFetchAPI: false, stream: true } },
  { scheme: "sigma-collaboration-profile", privileges: { secure: true, supportFetchAPI: false, stream: true } },
]);
const collaborationSessions = new CollaborationSessions(USER_DATA_PATH, localSigmaDocStore, (event, approvalWindow) => {
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) {
    const delivered = event.type === "update" && window.webContents.id !== approvalWindow
      ? { ...event, approvalIds: undefined }
      : event;
    window.webContents.send("collaboration:event", delivered);
  }
}, app.getVersion());
const sharedCatalog = new DesktopSharedCatalog(collaborationSessions.directory, localSigmaDocStore, catalogSessionsPort(collaborationSessions), status => {
  noteLibraryChanged();
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send("shared-catalog:change", status);
});
localSigmaDocStore.setLibraryAuthority(sharedCatalog.authority());
localSigmaDocStore.setDocumentAuthority({
  read: async fileId => sharedCatalog.read(fileId),
  save: async (fileId, document) => collaborationSessions.has(fileId) ? collaborationSessions.boundarySave(fileId, document) : undefined,
});
let stopSessionBridge: (() => Promise<void>) | undefined;
const workspaceBodySearch = createWorkspaceBodySearchService({
  userDataPath: USER_DATA_PATH,
  // 実行時 __dirname は dist-electron/ なので隣接ファイルとして解決できる (dev/packaged 共通)。
  workerPath: path.join(__dirname, "workspace-body-search-worker.cjs"),
  searchOverview: () => sharedCatalog.searchOverview(),
  documentBodyPath: file => localSigmaDocStore.documentBodyPath(file),
  loadSharedDocument: id => sharedCatalog.preview(id, { assets: false }),
  sharedScope: () => collaborationSessions.actorId(),
});
const localMaterialStore = new LocalMaterialStore(USER_DATA_PATH);
const localTemplateStore = new LocalTemplateStore(USER_DATA_PATH);
const localMcpProposalStore = new LocalMcpEditProposalStore(USER_DATA_PATH);
const localAiEditRunLogStore = new LocalAiEditRunLogStore(USER_DATA_PATH);
const localAiEditChatRoomStore = new LocalAiEditChatRoomStore(USER_DATA_PATH);
const aiEditPdfStore = new AiEditPdfStore(USER_DATA_PATH);
const aiEditPdfPreviews = new AiEditPdfPreviews({
  store: aiEditPdfStore,
  temporaryRoot: path.join(USER_DATA_PATH, "data", "ai-pdf-previews"),
  openPath: (filePath) => shell.openPath(filePath),
});
const localAiResourceStore = new LocalAiResourceStore(USER_DATA_PATH);
const SIGMA_STUDIO_DATA_PATH = localSigmaDocStore.getDataDir();
const applicationFontStore = new ApplicationFontStore(path.join(SIGMA_STUDIO_DATA_PATH, "font-resources"));
const pluginAuthReady = Promise.withResolvers<void>();
const pluginHost = new PluginHost({
  dataDir: SIGMA_STUDIO_DATA_PATH, appVersion: app.getVersion(), isPackaged: app.isPackaged,
  config: extensionsBuildConfig(), auth: collaborationSessions.auth, authReady: pluginAuthReady.promise, fontStore: applicationFontStore,
  getMainContents: () => mainWindow?.webContents ?? null,
  partialFontNote: () => te("electron.plugins.partialFont"),
  measureDocument: measurePluginDocument,
});
const localFontService = new LocalFontService();
const appUpdateController = new AppUpdateController({ releaseUrl: RELEASE_PAGE_URL });
const desktopSettings = readDesktopSettingsSync(SIGMA_STUDIO_DATA_PATH);
/**
 * 設定ファイルに残っている bin パスも起動時に検証する。IPC 側だけ塞ぐと、**このパッチより前の
 * ビルドで書き込まれた値** (まさにこの WI が塞ごうとしている XSS→RCE の成果物) が更新後も
 * 毎回 spawn され続ける。読めない値は「未設定」に倒して自動検出へ戻す。
 */
function usablePersistedBin(bin: string | undefined): string | undefined {
  const trimmed = bin?.trim();
  if (!trimmed) {
    return undefined;
  }
  return assertUsableCliBinPath(trimmed, process.platform).ok ? trimmed : undefined;
}
const localAiEditRunContextStore = new LocalAiEditRunContextStore(USER_DATA_PATH, "claude");
const localChatgptRunContextStore = new LocalAiEditRunContextStore(USER_DATA_PATH, "chatgpt");
const localGeminiRunContextStore = new LocalAiEditRunContextStore(USER_DATA_PATH, "antigravity");
const localAiRenderBridgeStore = new LocalAiRenderBridgeStore(USER_DATA_PATH);
// webSearchEnabled 以外は起動後不変の Codex config 入力。設定変更時に
// codexAppServerClient.setWebSearchEnabled() が buildConfigToml 経由で config.toml を
// 再生成できるよう、構築時の入力を1か所にまとめておく。
const startupPromptLocale = resolveDesktopPromptLocale(SIGMA_STUDIO_DATA_PATH, app.getLocale());
setAppLocale(startupPromptLocale);

const codexAgentConfigBase: Omit<CodexAgentConfigInput, "webSearchEnabled" | "uiLocale" | "subagents"> = {
  execPath: process.execPath,
  scriptPath: resolveMcpServerScriptPath(),
  userDataDir: USER_DATA_PATH,
  runContextFile: localChatgptRunContextStore.getRunContextFilePath(),
  renderBridgeFile: localAiRenderBridgeStore.getBridgeFilePath(),
  provider: "chatgpt",
};
const startupCodexSubagentPolicy = resolveAiSubagentPolicy(resolveAiSubagentSettings(desktopSettings), "chatgpt");
const codexAppServerClient = new CodexAppServerClient({
  codexHome: path.join(SIGMA_STUDIO_DATA_PATH, "codex-agent-home"),
  codexWorkspace: path.join(SIGMA_STUDIO_DATA_PATH, "codex-agent-workspace"),
  codexBin: process.env.SIGMA_STUDIO_CODEX_BIN?.trim() || usablePersistedBin(desktopSettings.codexBin),
  configToml: buildCodexAgentConfigToml({
    ...codexAgentConfigBase,
    uiLocale: startupPromptLocale,
    webSearchEnabled: isAiWebSearchEnabled(desktopSettings),
    subagents: startupCodexSubagentPolicy,
  }),
  webSearchEnabled: isAiWebSearchEnabled(desktopSettings),
  uiLocale: startupPromptLocale,
  subagentPolicy: startupCodexSubagentPolicy,
  buildConfigToml: (webSearchEnabled, uiLocale, subagents) =>
    buildCodexAgentConfigToml({ ...codexAgentConfigBase, uiLocale, webSearchEnabled, subagents }),
});
const claudeStreamClient = new ClaudeStreamClient({
  claudeConfigDir: path.join(SIGMA_STUDIO_DATA_PATH, "claude-agent-home"),
  mcpConfig: buildClaudeMcpConfig({
    execPath: process.execPath,
    scriptPath: resolveMcpServerScriptPath(),
    userDataDir: USER_DATA_PATH,
    runContextFile: localAiEditRunContextStore.getRunContextFilePath(),
    renderBridgeFile: localAiRenderBridgeStore.getBridgeFilePath(),
    provider: "claude",
    // 起動時スナップショット。言語を切り替えた run は ipc 側が per-run で上書きする
    // (Codex の app-server 設定だけは起動時に焼かれるので、切り替えは次回起動から)。
    uiLocale: startupPromptLocale,
  }),
  claudeBin: process.env.SIGMA_STUDIO_CLAUDE_BIN?.trim() || usablePersistedBin(desktopSettings.claudeBin),
});
// AIごとの利用枠 (使用率とリセットの時刻)。受け取るたびに、開いている画面へ知らせる。
const aiUsageStore = new AiUsageStore(path.join(SIGMA_STUDIO_DATA_PATH, "ai-usage.json"), (snapshot) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send("ai-usage:changed", snapshot);
});
// 内蔵AI (SIGMA AI)。エージェントは DeepSeek Harness で、実行環境はアプリ本体の依存とは
// 別に置く (配布物では resources、開発時は apps/desktop/dsh-runtime)。
const dshHarnessClient = new DshHarnessClient({
  onAccountUsage: usage => aiUsageStore.set(usage),
  dshHome: path.join(SIGMA_STUDIO_DATA_PATH, "sigma-ai", "dsh-home"),
  patchDir: path.join(SIGMA_STUDIO_DATA_PATH, "sigma-ai", "patches"),
  packaged: app.isPackaged,
  gatewayAccount: collaborationSessions.auth,
  runtimeDirCandidates: () => [path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), "dsh-runtime")],
  // 内蔵AIは Pro プランだけ (試用期間は Pro と同じ扱い。共有の上限・プランの画面と同じ判定)。
  // 開発中のビルドではサインイン無しで確かめられるよう、配布物でだけ確かめる。
  ...(app.isPackaged ? {
    entitled: async () => ["pro", "trial"].includes(
      (await collaborationSessions.request<{ plan?: string }>("/catalog/capabilities")).plan ?? ""),
    // 結果はアカウントごとに覚える (サインアウト・切り替えの後に前の人の結果を使わない)。
    entitlementAccount: () => collaborationSessions.actorId(),
  } : {}),
});
/**
 * 問い合わせられる AI の利用枠を読み直す。Claude は実行中に届く知らせだけ (下の rateLimit)、
 * Antigravity は利用枠を知らせないので、ここでは何もしない。
 */
async function refreshAiUsage(providers: readonly AiProvider[], options: { start: boolean }): Promise<void> {
  await Promise.all(providers.map(async (provider) => {
    if (provider === "sigma") {
      // 利用枠はアカウントのもの。サインインしていないなら、前の人の値を残さない。
      if (app.isPackaged && !collaborationSessions.actorId()) {
        aiUsageStore.reset("sigma");
        return;
      }
      // 読めた値は onAccountUsage が覚える。
      await dshHarnessClient.getUsage();
    } else if (provider === "chatgpt") {
      const usage = codexUsageFromRateLimits(await codexAppServerClient.readRateLimits(options), Date.now(), aiUsageStore.get().chatgpt);
      if (usage) aiUsageStore.set(usage);
    }
  }));
}
// 道具を持たせない 1 回の問い合わせ (スキルの下書き・枠の描画・作風の要約) の作業ディレクトリ。
const SIGMA_AI_TOOLLESS_CWD = path.join(SIGMA_STUDIO_DATA_PATH, "sigma-ai", "toolless");
const geminiAgentWorkspaceDir = path.join(SIGMA_STUDIO_DATA_PATH, "antigravity-agent-workspace");
const geminiHeadlessClient = new GeminiHeadlessClient({
  workspaceDir: geminiAgentWorkspaceDir,
  userDataDir: USER_DATA_PATH,
  geminiBin: process.env.SIGMA_STUDIO_ANTIGRAVITY_BIN?.trim() || process.env.SIGMA_STUDIO_GEMINI_BIN?.trim() || usablePersistedBin(desktopSettings.antigravityBin),
});
// Drafts use a separate workspace without the Studio edit server.
const geminiSkillDraftClient = new GeminiHeadlessClient({
  workspaceDir: path.join(SIGMA_STUDIO_DATA_PATH, "antigravity-skill-draft-workspace"),
  userDataDir: USER_DATA_PATH,
  geminiBin: process.env.SIGMA_STUDIO_ANTIGRAVITY_BIN?.trim() || process.env.SIGMA_STUDIO_GEMINI_BIN?.trim() || usablePersistedBin(desktopSettings.antigravityBin),
});
void cleanupStaleGeminiAttachments(geminiAgentWorkspaceDir);
// ワークスペースごとのagent-workspaces/<ws>/antigravity/ にも同じ掃除を広げる(#workspace-agent-dirs)。
void cleanupStaleAgentWorkspaceGeminiAttachments(SIGMA_STUDIO_DATA_PATH);
void localAiEditRunContextStore.clear();
void localChatgptRunContextStore.clear();
void localGeminiRunContextStore.clear();
// Every provider's turns now also get their own <provider>-<runId>-scoped
// run-context file (see runEditWithRunContext below) so that concurrent runs
// of the same provider never rely solely on one shared file. Sweep any left
// behind by a previous run that crashed before cleanup.
void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "claude");
void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "chatgpt");
void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "antigravity");
void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "sigma");
// もう無い会話に添付された PDF を消す。会話の一覧が読めないときは何も消さない。
void aiEditPdfPreviews.sweep();
void localAiEditChatRoomStore.listRooms()
  .then((rooms) => aiEditPdfStore.sweep(rooms.map((room) => room.id)))
  .catch((error) => console.warn("[ai-edit] failed to sweep the PDFs of deleted chats", error));
// 教材一覧のサムネイル画像は廃止した。以前の版が端末に残した画像を消す。
void removeRetiredWorkspacePreviewCaches(USER_DATA_PATH);
void localAiRenderBridgeStore.clear();
let aiRenderBridgeServer: http.Server | null = null;
const pendingRenderDocuments = new Map<string, SigmaDocument>();

function resolveUserDataPath(): string {
  const explicit = process.env.SIGMA_STUDIO_USER_DATA_DIR?.trim();
  const userDataPath = explicit ? path.resolve(explicit) : path.join(app.getPath("appData"), APP_NAME);
  app.setPath("userData", userDataPath);
  return userDataPath;
}

interface PrintPreviewReadyState {
  pageCount: number;
  renderedPageCount: number;
  /** Paper size the surface laid the pages out at. Zero when the surface omitted it. */
  pageWidthMm: number;
  pageHeightMm: number;
}

// MCP サーバーは build-electron.mjs が main.cjs と同じ dist-electron/ に出力する。
// 実行時 __dirname は dist-electron/ なので隣接ファイルとして解決できる (dev/packaged 共通)。
function resolveMcpServerScriptPath(): string {
  return path.join(__dirname, "sigma-doc-mcp-server.cjs");
}

function loadElectronEnvFiles(): void {
  const envFiles = [
    path.join(__dirname, "..", ".env.local"),
    path.join(__dirname, "..", ".env"),
    path.join(__dirname, "..", "..", ".env.local"),
    path.join(__dirname, "..", "..", ".env"),
    path.join(__dirname, "..", "..", "..", ".env.local"),
    path.join(__dirname, "..", "..", "..", ".env"),
  ];

  for (const filePath of envFiles) {
    loadEnvFile(filePath);
  }
}

function loadEnvFile(filePath: string): void {
  let raw = "";
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (!isMissingFile(error)) {
      console.warn(`Failed to read env file ${filePath}:`, error);
    }
    return;
  }

  for (const line of raw.split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (!parsed || process.env[parsed.key] !== undefined) {
      continue;
    }
    process.env[parsed.key] = parsed.value;
  }
}

function parseEnvLine(line: string): { key: string; value: string } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return null;
  }

  const assignment = trimmed.startsWith("export ") ? trimmed.slice("export ".length).trimStart() : trimmed;
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(assignment);
  if (!match) {
    return null;
  }

  return {
    key: match[1],
    value: parseEnvValue(match[2]),
  };
}

function parseEnvValue(value: string): string {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if ((quote === "\"" || quote === "'") && trimmed.endsWith(quote)) {
    const inner = trimmed.slice(1, -1);
    return quote === "\"" ? inner.replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t").replace(/\\"/g, "\"").replace(/\\\\/g, "\\") : inner;
  }
  return trimmed.replace(/\s+#.*$/, "");
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT";
}


function openExternalUrl(url: string): void {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      void linkConfirmation.confirm(url, "external").then(approved => {
        if (approved) return shell.openExternal(url);
      }).catch(() => undefined);
    }
  } catch {
    // Ignore malformed navigation attempts.
  }
}

function getAppIconPath(): string | undefined {
  return existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined;
}

function applyDockIcon(): void {
  if (BACKGROUND_LAUNCH.hideFromDock) return;
  const iconPath = getAppIconPath();
  if (process.platform === "darwin" && iconPath) {
    app.dock?.setIcon(iconPath);
  }
}

/** アプリの画面の URL から、その名前 ("index"・"workspace"・"recovery" など) を取り出す。 */
function rendererRouteName(value: string): string {
  try {
    return path.posix.basename(new URL(value).pathname, ".html") || "index";
  } catch {
    return "";
  }
}

function createWindow() {
  allowMainWindowClose = false;
  quitAfterMainWindowClose = false;
  installUpdateAfterMainWindowClose = false;
  const iconPath = getAppIconPath();
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    icon: iconPath,
    show: !BACKGROUND_LAUNCH.openWindowsInactive,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      ...(BACKGROUND_LAUNCH.background ? { backgroundThrottling: false } : {}),
    },
  });
  mainWindow = win;
  win.webContents.on("did-start-navigation", event => {
    if (event.isMainFrame && !event.isSameDocument) linkConfirmation.cancel();
  });
  win.once("closed", () => linkConfirmation.cancel());
  // Interactive unpackaged dev runs show the window without activating it. Background test runs keep
  // `show: false` permanently so macOS never activates the app or steals focus.
  if (!BACKGROUND_LAUNCH.background && BACKGROUND_LAUNCH.openWindowsInactive) {
    win.once("ready-to-show", () => {
      win.showInactive();
    });
  }
  activeWindowCloseHandshake = createWindowCloseHandshake({
    sendCloseRequested: () => {
      if (!win.isDestroyed()) win.webContents.send("app:close-requested");
    },
    finishClose: () => {
      allowMainWindowClose = true;
      if (installUpdateAfterMainWindowClose) appUpdateController.quitAndInstall();
      else if (quitAfterMainWindowClose) app.quit();
      else if (!win.isDestroyed()) win.close();
    },
    onCancel: () => {
      if (DEV_SERVER_URL) process.stdout.write("[desktop] close-cancelled\n");
      quitAfterMainWindowClose = false;
      installUpdateAfterMainWindowClose = false;
    },
    isExpectedSender: (sender) => sender === win.webContents,
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!openAppLink(url)) openExternalUrl(url);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (isTrustedRendererUrl(url, DIST_RENDERER_DIR, DEV_SERVER_URL)) {
      return;
    }
    event.preventDefault();
    if (!openAppLink(url)) openExternalUrl(url);
  });
  const loadRoute = (route: "" | "workspace" | "recovery", query: Record<string, string> = {}) => {
    if (!DEV_SERVER_URL) return win.loadFile(path.join(DIST_RENDERER_DIR, `${route || "index"}.html`), { query });
    const url = new URL(route, DEV_SERVER_URL);
    url.search = new URLSearchParams(query).toString();
    return win.loadURL(url.href);
  };
  let sessionEnding = false;
  win.on("session-end", () => { sessionEnding = true; });
  const crashRecovery = createRendererCrashRecovery({
    isClosing: () => win.isDestroyed() || allowMainWindowClose || sessionEnding,
    isNoticeUrl: (url) => rendererRouteName(url) === "recovery",
    loadNotice: ({ repeated, crashedUrl }) => loadRoute("recovery", {
      ...(repeated ? { repeated: "1" } : {}),
      ...(rendererRouteName(crashedUrl) === "workspace" ? { from: "workspace" } : {}),
    }),
    showFallback: async () => {
      // eslint-disable-next-line no-restricted-properties -- 案内を描くプロセスも動かないときだけの最後の手段 (DESIGN.md)。
      const { response } = await dialog.showMessageBox(win, {
        type: "error",
        message: te("rendererCrash.title"),
        detail: `${te("rendererCrash.kept")}\n${te("rendererCrash.lost")}`,
        buttons: [te("rendererCrash.reopen"), te("rendererCrash.close")],
        defaultId: 0,
        cancelId: 1,
      });
      return response === 0;
    },
    reopen: () => loadRoute(""),
    closeWindow: () => win.close(),
  });
  // 落ちた理由は logRendererConsole が、どの窓の分もまとめて残す。
  win.webContents.on("render-process-gone", () => {
    // 閉じる途中なら、画面の返事を待たずに閉じる。
    if (activeWindowCloseHandshake?.forceFinish()) return;
    crashRecovery.processGone(win.webContents.getURL());
  });
  win.webContents.on("did-navigate", (_event, url) => crashRecovery.navigated(url));

  win.webContents.on("will-redirect", (event, url) => {
    if (!isTrustedRendererUrl(url, DIST_RENDERER_DIR, DEV_SERVER_URL)) {
      event.preventDefault();
    }
  });

  loadRoute(shareLinkQueue.peek() ? "workspace" : "").catch((err) => {
    console.error("Failed to load renderer", err);
  });
  win.on("close", (event) => {
    if (allowMainWindowClose) return;
    event.preventDefault();
    activeWindowCloseHandshake?.requestClose();
    // 落ちた後の案内には保存するものも返事をする編集画面も無いので、待たずに閉じる。
    if (crashRecovery.isShowingNotice()) setImmediate(() => activeWindowCloseHandshake?.forceFinish());
  });
  win.on("closed", () => {
    closeTemplateThumbnailPage();
    activeWindowCloseHandshake?.dispose();
    activeWindowCloseHandshake = null;
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

interface RenderDomRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RenderPageContextDomMeasurement {
  anchorRect: RenderDomRect | null;
  anchorBlockFound: boolean;
  anchorPageIndex: number | null;
  pageRects: RenderDomRect[];
  pageBlockIds: string[][];
  pageFigureProblems: string[][];
}

function renderRectsIntersect(a: RenderRect, b: RenderRect): boolean {
  return a.x < b.x + b.w
    && a.x + a.w > b.x
    && a.y < b.y + b.h
    && a.y + a.h > b.y;
}

// capturePage's rect is viewport-relative and can only capture pixels that
// are actually laid out within the BrowserWindow's current content bounds at
// its current scroll position (no scroll offset is applied by capturePage
// itself). We keep the window's content height fixed and bounded
// (RENDER_WINDOW_HEIGHT_PX — a viewport size, not a page-depth limit) and
// scroll the target page to the top of the viewport before measuring/
// capturing (see measureRenderPageContextDom's scrollToPageIndex), so every
// rect returned by getBoundingClientRect() is viewport-relative at y>=0
// regardless of how deep the target page is in the document. This removes
// the previous page-depth limit, where growing the window itself hit a
// height cap and silently truncated the capture for pages beyond ~page 6.
//
// Window width is derived from the document's own page metrics (not
// hardcoded to A4 portrait) so wide layouts (B4/A3 landscape) aren't
// clipped horizontally; RENDER_WINDOW_MIN_WIDTH_PX/RENDER_WINDOW_MAX_WIDTH_PX
// only bound very narrow/oversized custom page sizes.
const RENDER_WINDOW_MIN_WIDTH_PX = 1200;
const RENDER_WINDOW_MAX_WIDTH_PX = 8000;
const RENDER_WINDOW_HEIGHT_PX = 1600;

async function appendPreviewBadgeToPng(
  renderWindow: BrowserWindow,
  png: Buffer,
  badgeText: string,
): Promise<Buffer> {
  const image = nativeImage.createFromBuffer(png);
  const size = image.getSize();
  const layout = computePreviewBadgeLayout(size.width, size.height, badgeText);
  const pngBase64 = png.toString("base64");
  const canvasUnavailable = te("electron.preview.canvasUnavailable");
  const pngLoadFailed = te("electron.preview.pngLoadFailed");
  const result = await renderWindow.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const source = new Image();
      source.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = ${JSON.stringify(size.width)};
          canvas.height = ${JSON.stringify(size.height)};
          const context = canvas.getContext("2d");
          if (!context) {
            reject(new Error(${JSON.stringify(canvasUnavailable)}));
            return;
          }
          context.drawImage(source, 0, 0);
          const layout = ${JSON.stringify(layout)};
          context.fillStyle = "#ffffff";
          context.strokeStyle = "#000000";
          context.lineWidth = 1;
          context.fillRect(layout.x, layout.y, layout.width, layout.height);
          context.strokeRect(layout.x + 0.5, layout.y + 0.5, Math.max(0, layout.width - 1), Math.max(0, layout.height - 1));
          context.fillStyle = "#000000";
          context.font = "700 " + layout.fontSize + "px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.fillText(
            ${JSON.stringify(badgeText)},
            layout.x + layout.width / 2,
            layout.y + layout.height / 2,
            Math.max(1, layout.width - layout.padding * 2),
          );
          resolve(canvas.toDataURL("image/png"));
        } catch (error) {
          reject(error);
        }
      };
      source.onerror = () => reject(new Error(${JSON.stringify(pngLoadFailed)}));
      source.src = "data:image/png;base64,${pngBase64}";
    })
  `, true);
  const prefix = "data:image/png;base64,";
  if (typeof result !== "string" || !result.startsWith(prefix)) {
    throw new Error(te("electron.preview.codeOverlayFailed"));
  }
  return Buffer.from(result.slice(prefix.length), "base64");
}

/** How long one rasterization may take before its offscreen window is torn down. */
const RENDER_SVG_TIMEOUT_MS = 20_000;
/**
 * Concurrent rasterizations. Each one holds a hidden window and a full-size canvas, so the cap is
 * what stops a burst of requests from pinning them all until the app is restarted.
 */
const RENDER_SVG_MAX_CONCURRENT = 2;
let renderSvgInFlight = 0;

/**
 * Rasterizes a self-contained SVG in an offscreen window.
 *
 * The picture is drawn as an `<img>` onto a canvas: Chromium is already here, and a packaged app
 * has no other rasterizer (`@resvg/resvg-js` is a devDependency). The page is a blank data URL
 * with nothing else on it, and the SVG is handed over as a base64 data URL rather than injected
 * into the document, so nothing in it is ever parsed as markup by the host page.
 */
async function renderAiSvgPng(request: RenderSvgRequest): Promise<RenderSvgResult> {
  if (renderSvgInFlight >= RENDER_SVG_MAX_CONCURRENT) {
    return { ok: false, error: te("electron.preview.renderBusy") };
  }
  renderSvgInFlight += 1;
  // The slot is released in the `finally` below, so everything that can throw — the window
  // constructor included — has to be inside the `try`. Constructing it above the `try` instead
  // would raise the count for good on a failed construction, and every later request would be
  // told the renderer is busy until the app restarts.
  let renderWindow: BrowserWindow | null = null;
  try {
    renderWindow = new BrowserWindow({
      width: 16,
      height: 16,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        javascript: true,
        images: true,
      },
    });
    renderWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    await renderWindow.loadURL("data:text/html;charset=utf-8,%3C!doctype%20html%3E%3Chtml%3E%3Cbody%3E%3C/body%3E%3C/html%3E");
    const svgLoadFailed = te("electron.preview.svgLoadFailed");
    // The promise below only settles from the image's own events; without this race a decode that
    // never reports either way would leave the window (and its canvas) alive for the app's life.
    const result = await Promise.race([
      renderWindow.webContents.executeJavaScript(renderSvgScript(request), true),
      new Promise<null>((resolve) => { setTimeout(() => resolve(null), RENDER_SVG_TIMEOUT_MS); }),
    ]);
    const prefix = "data:image/png;base64,";
    if (typeof result !== "string" || !result.startsWith(prefix)) {
      return { ok: false, error: svgLoadFailed };
    }
    return {
      ok: true,
      pngBase64: result.slice(prefix.length),
      width: request.width,
      height: request.height,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : te("electron.preview.renderFailed") };
  } finally {
    renderSvgInFlight -= 1;
    if (renderWindow && !renderWindow.isDestroyed()) {
      renderWindow.destroy();
    }
  }
}

/** Measure conversion output with the same settled page canvas as editing and PDF. */
export async function measurePluginDocument(document: unknown, blockIds: string[]): Promise<unknown> {
  const script = documentMeasurementScript(blockIds);
  const { value, pageCount } = await measureInHiddenPage(parseSigmaDocument(document), script);
  return { ...value as Record<string, unknown>, pageCount };
}

/**
 * Where every body block of the AI's working document is, for the figure tools. The teacher profile of
 * a material may leave solutions out of its paper; the editor shows them, and the figure is placed there.
 */
async function measureAiBlockRects(request: MeasureBlockRectsRequest): Promise<MeasureBlockRectsResult> {
  const document = parseSigmaDocument(request.document);
  const { value } = await measureInHiddenPage({
    ...document,
    outputProfiles: { ...document.outputProfiles, teacher: { showSolutions: true, includeAnswers: true, showHints: true } },
  }, "window.__sigmaBlockLayout ? window.__sigmaBlockLayout() : null");
  const blocks = BlockMeasurementsSchema.safeParse(value);
  return blocks.success ? { ok: true, blocks: blocks.data } : { ok: false, error: te("electron.preview.renderFailed") };
}

/** Lays one document out in a hidden window of the print page, and evaluates `script` there once it has settled. */
async function measureInHiddenPage(parsed: SigmaDocument, script: string): Promise<{ value: unknown; pageCount: number }> {
  const renderId = createRenderId();
  let window: BrowserWindow | null = null;
  let revokePreview: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    pendingRenderDocuments.set(renderId, parsed);
    window = new BrowserWindow({ width: 1600, height: 1200, show: false, webPreferences: {
      preload: path.join(__dirname, "preview-preload.cjs"), nodeIntegration: false,
      contextIsolation: true, sandbox: true, backgroundThrottling: false,
    } });
    const previewUrl = DEV_SERVER_URL ? new URL("/print", DEV_SERVER_URL) : pathToFileURL(path.join(DIST_RENDERER_DIR, "print.html"));
    previewUrl.search = new URLSearchParams({ renderId, profile: "teacher", task: "document-measure" }).toString();
    revokePreview = authorizePreviewSender(window.webContents, renderId, previewUrl.href);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", event => event.preventDefault());
    window.webContents.on("will-redirect", event => event.preventDefault());
    const task = async () => {
      await window!.loadURL(previewUrl.href);
      const ready = await waitForPrintPreviewReady(window!, PRINT_PREVIEW_TIMEOUT_MS, false);
      const value = await window!.webContents.executeJavaScript(script, true) as unknown;
      return { value, pageCount: ready.pageCount };
    };
    return await Promise.race([task(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Document measurement timed out (stage: load/measure)")), DOCUMENT_MEASUREMENT_TIMEOUT_MS);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
    revokePreview();
    if (window && !window.isDestroyed()) window.destroy();
    pendingRenderDocuments.delete(renderId);
  }
}

/** How long one conversion may take, from opening the hidden page to its result. */
const CONVERT_SVG_TIMEOUT_MS = 30_000;
let convertSvgInFlight = 0;

/**
 * Converts an SVG image to shapes in a hidden window of the app's own print page, so text and math are
 * measured with the editor's fonts and KaTeX exactly as "図形に変換" on the canvas measures them. The
 * page reads its one document through the preview bridge (`renderId`), runs the converter, and leaves
 * the result on `window.__sigmaSvgConversion` (`src/components/print/svg-conversion-task.ts`).
 */
async function convertAiSvgImage(request: ConvertSvgImageRequest): Promise<ConvertSvgImageResult> {
  if (convertSvgInFlight >= RENDER_SVG_MAX_CONCURRENT) {
    return { ok: false, error: te("electron.preview.renderBusy") };
  }
  convertSvgInFlight += 1;
  const renderId = createRenderId();
  let renderWindow: BrowserWindow | null = null;
  let revokePreview: () => void = () => {};
  try {
    pendingRenderDocuments.set(renderId, parseSigmaDocument(request.document));
    renderWindow = new BrowserWindow({
      width: 1200,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preview-preload.cjs"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const taskUrl = DEV_SERVER_URL ? new URL("/print", DEV_SERVER_URL) : pathToFileURL(path.join(DIST_RENDERER_DIR, "print.html"));
    taskUrl.search = new URLSearchParams({ renderId, task: "svg-convert", shapeId: request.shapeId }).toString();
    revokePreview = authorizePreviewSender(renderWindow.webContents, renderId, taskUrl.href);
    renderWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    renderWindow.webContents.on("will-navigate", (event) => event.preventDefault());
    renderWindow.webContents.on("will-redirect", (event) => event.preventDefault());
    await renderWindow.loadURL(taskUrl.href);
    const timedOut = te("electron.preview.svgConversionTimedOut");
    const result = await Promise.race([
      renderWindow.webContents.executeJavaScript(`
        new Promise((resolve) => {
          const tick = () => {
            const pending = window.__sigmaSvgConversion;
            if (pending) {
              Promise.resolve(pending).then(resolve, (error) => resolve({ ok: false, error: String(error && error.message || error) }));
              return;
            }
            setTimeout(tick, 50);
          };
          tick();
        })
      `, true) as Promise<unknown>,
      new Promise<ConvertSvgImageResult>((resolve) => {
        setTimeout(() => resolve({ ok: false, error: timedOut }), CONVERT_SVG_TIMEOUT_MS);
      }),
    ]);
    if (result && typeof result === "object" && (result as { ok?: unknown }).ok === true) {
      const conversion = ConvertedSvgImageSchema.safeParse((result as { conversion?: unknown }).conversion);
      if (conversion.success) {
        return { ok: true, conversion: conversion.data };
      }
    }
    const error = result && typeof result === "object" ? (result as { error?: unknown }).error : undefined;
    return { ok: false, error: typeof error === "string" && error ? error : te("electron.preview.svgConversionFailed") };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : te("electron.preview.svgConversionFailed") };
  } finally {
    convertSvgInFlight -= 1;
    revokePreview();
    if (renderWindow && !renderWindow.isDestroyed()) {
      renderWindow.destroy();
    }
    pendingRenderDocuments.delete(renderId);
  }
}

/** The page's own preparation deadline, plus drawing the picture. */
const TEMPLATE_THUMBNAIL_TIMEOUT_MS = PRINT_PREPARATION_TIMEOUT_MS + 15_000;
/** How long the hidden thumbnail page stays open after its last picture, for the next card. */
const TEMPLATE_THUMBNAIL_IDLE_CLOSE_MS = 15_000;
/** Pictures waiting for the hidden page. The gallery asks for one at a time; this only bounds a misbehaving caller. */
const TEMPLATE_THUMBNAIL_MAX_QUEUED = 4;

interface TemplateThumbnailPage {
  window: BrowserWindow;
  renderId: string;
  ready: Promise<void>;
  revoke: () => void;
}
let templateThumbnailPage: TemplateThumbnailPage | null = null;
let templateThumbnailQueue: Promise<unknown> = Promise.resolve();
let templateThumbnailsQueued = 0;
let templateThumbnailIdleTimer: ReturnType<typeof setTimeout> | undefined;

function closeTemplateThumbnailPage(): void {
  if (templateThumbnailIdleTimer) clearTimeout(templateThumbnailIdleTimer);
  templateThumbnailIdleTimer = undefined;
  const page = templateThumbnailPage;
  templateThumbnailPage = null;
  if (!page) return;
  page.revoke();
  pendingRenderDocuments.delete(page.renderId);
  if (!page.window.isDestroyed()) page.window.destroy();
}

/**
 * One hidden window of the app's own print page (`task=thumbnail` in `src/app/print/page.tsx`), kept
 * open while the gallery is drawing: loading the page costs more than drawing one picture on a slow
 * computer. Its one `renderId` is the only document it can read; each picture replaces that document.
 */
function openTemplateThumbnailPage(): TemplateThumbnailPage {
  const renderId = createRenderId();
  const window = new BrowserWindow({
    width: 1200,
    height: 900,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preview-preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const taskUrl = DEV_SERVER_URL ? new URL("/print", DEV_SERVER_URL) : pathToFileURL(path.join(DIST_RENDERER_DIR, "print.html"));
  taskUrl.search = new URLSearchParams({ renderId, task: "thumbnail" }).toString();
  const revoke = authorizePreviewSender(window.webContents, renderId, taskUrl.href);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-redirect", (event) => event.preventDefault());
  const page: TemplateThumbnailPage = {
    window,
    renderId,
    revoke,
    ready: window.loadURL(taskUrl.href),
  };
  window.webContents.once("render-process-gone", () => {
    if (templateThumbnailPage === page) closeTemplateThumbnailPage();
  });
  return page;
}

async function drawTemplateThumbnail(document: SigmaDocument, profile: OutputProfileName): Promise<string | null> {
  if (templateThumbnailIdleTimer) clearTimeout(templateThumbnailIdleTimer);
  templateThumbnailIdleTimer = undefined;
  templateThumbnailPage ??= openTemplateThumbnailPage();
  const page = templateThumbnailPage;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    pendingRenderDocuments.set(page.renderId, document);
    const result = await Promise.race([
      (async () => {
        await page.ready;
        // The page publishes `__sigmaDrawThumbnail` once it has started; it reads the document again on every call.
        return await page.window.webContents.executeJavaScript(`
          new Promise((resolve) => {
            const tick = () => {
              if (typeof window.__sigmaDrawThumbnail === "function") {
                Promise.resolve(window.__sigmaDrawThumbnail(${JSON.stringify(profile)})).then(resolve, () => resolve(null));
                return;
              }
              setTimeout(tick, 50);
            };
            tick();
          })
        `, true) as unknown;
      })(),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), TEMPLATE_THUMBNAIL_TIMEOUT_MS);
      }),
    ]);
    // A page that did not answer may still be drawing; the next picture starts from a fresh one.
    if (result === "timeout" && templateThumbnailPage === page) closeTemplateThumbnailPage();
    return typeof result === "string" && result.startsWith("data:image/png;base64,") ? result : null;
  } catch (error) {
    console.warn("[template-thumbnail] Could not draw a template thumbnail.", error);
    if (templateThumbnailPage === page) closeTemplateThumbnailPage();
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    if (templateThumbnailPage === page) {
      pendingRenderDocuments.delete(page.renderId);
      templateThumbnailIdleTimer = setTimeout(closeTemplateThumbnailPage, TEMPLATE_THUMBNAIL_IDLE_CLOSE_MS);
    }
  }
}

/**
 * Draws a template gallery thumbnail in a hidden window, so the app's window stays responsive while it
 * is drawn: mounting the page canvas and laying the page out froze the window for seconds on a slow
 * computer. The hidden page draws it with the same component and surface as the print preview and the
 * PDF. `null` when it could not be drawn: the card then shows its fallback.
 */
async function renderTemplateThumbnail(document: unknown, profile: unknown): Promise<string | null> {
  if (templateThumbnailsQueued >= TEMPLATE_THUMBNAIL_MAX_QUEUED) return null;
  let parsed: SigmaDocument;
  try {
    parsed = parseSigmaDocument(document);
  } catch {
    return null;
  }
  templateThumbnailsQueued += 1;
  const drawn = templateThumbnailQueue.then(() => drawTemplateThumbnail(parsed, toOutputProfileName(profile)));
  templateThumbnailQueue = drawn.catch(() => undefined);
  try {
    return await drawn;
  } finally {
    templateThumbnailsQueued -= 1;
  }
}

function toOutputProfileName(value: unknown): OutputProfileName {
  return value === "student" || value === "answerBook" ? value : "teacher";
}

async function renderAiPageContextPng(request: RenderPageContextRequest): Promise<RenderPageContextResult> {
  const document = parseSigmaDocument(request.document);
  const pageMetrics = getPageMetrics(document.pageLayout);
  const pagePxSize = { width: pageMetrics.page.widthPx, height: pageMetrics.page.heightPx };
  const renderId = createRenderId();
  pendingRenderDocuments.set(renderId, document);

  const renderWindowWidthPx = Math.min(
    RENDER_WINDOW_MAX_WIDTH_PX,
    Math.max(RENDER_WINDOW_MIN_WIDTH_PX, Math.ceil(pagePxSize.width) + PAGE_GAP_PX * 2),
  );

  const renderWindow = new BrowserWindow({
    width: renderWindowWidthPx,
    height: RENDER_WINDOW_HEIGHT_PX,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preview-preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  const query = { renderId, profile: request.profile ?? "teacher" };
  const previewUrl = DEV_SERVER_URL ? new URL("/print", DEV_SERVER_URL) : pathToFileURL(path.join(DIST_RENDERER_DIR, "print.html"));
  previewUrl.search = new URLSearchParams(query).toString();
  const revokePreview = authorizePreviewSender(renderWindow.webContents, renderId, previewUrl.href);
  renderWindow.once("closed", revokePreview);
  renderWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // Generated documents never navigate this privileged document-fetch surface.
  renderWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  renderWindow.webContents.on("will-redirect", (event) => event.preventDefault());

  try {
    await renderWindow.loadURL(previewUrl.href);
    await waitForPrintPreviewReady(renderWindow);

    // First measure without scrolling: if the target page already fits
    // within the initial viewport (e.g. pageIndex 0 of a short document),
    // there is nothing to scroll and we can skip the extra round trip.
    let measurement = await measureRenderPageContextDom(renderWindow, request.targetId, null);
    let pageResolution = resolvePageContextCapturePage({
      requestedPageIndex: request.focus.pageIndex,
      pageCount: measurement.pageRects.length,
      targetId: request.targetId,
      anchorBlockFound: measurement.anchorBlockFound,
      anchorPageIndex: measurement.anchorPageIndex,
      preferTargetPage: request.focus.preferTargetPage,
    });
    if (!pageResolution.ok) {
      return { ok: false, error: pageResolution.error };
    }
    let capturePageIndex = pageResolution.pageIndex;
    let pageRectDip = measurement.pageRects[capturePageIndex];

    if (!pageRectDip || pageRectDip.y < 0 || pageRectDip.y + pageRectDip.height > RENDER_WINDOW_HEIGHT_PX) {
      measurement = await measureRenderPageContextDom(renderWindow, request.targetId, capturePageIndex);
      pageResolution = resolvePageContextCapturePage({
        requestedPageIndex: request.focus.pageIndex,
        pageCount: measurement.pageRects.length,
        targetId: request.targetId,
        anchorBlockFound: measurement.anchorBlockFound,
        anchorPageIndex: measurement.anchorPageIndex,
        preferTargetPage: request.focus.preferTargetPage,
      });
      if (!pageResolution.ok) {
        return { ok: false, error: pageResolution.error };
      }
      capturePageIndex = pageResolution.pageIndex;
      pageRectDip = measurement.pageRects[capturePageIndex];
    }

    if (!pageRectDip) {
      return { ok: false, error: te("electron.preview.pageNotFound", { page: capturePageIndex }) };
    }

    const anchorRectDip: RenderRect | null = measurement.anchorRect
      ? { x: measurement.anchorRect.x, y: measurement.anchorRect.y, w: measurement.anchorRect.width, h: measurement.anchorRect.height }
      : null;

    const pageRect = { x: pageRectDip.x, y: pageRectDip.y, w: pageRectDip.width, h: pageRectDip.height };
    if (
      request.targetId
      && (
        !anchorRectDip
        || measurement.anchorPageIndex !== capturePageIndex
        || !renderRectsIntersect(anchorRectDip, pageRect)
      )
    ) {
      return {
        ok: false,
        error: te("electron.preview.targetNotFound", { targetId: request.targetId }),
      };
    }

    const fullPageCapture = request.captureMode === "page";
    const { cropRectDip, resolvedMaxLongSidePx } = fullPageCapture
      ? {
          cropRectDip: pageRect,
          resolvedMaxLongSidePx: request.maxLongSidePx ?? DEFAULT_MAX_LONG_SIDE_PX,
        }
      : computePageContextCaptureRect({
          anchorRectDip,
          pageRectDip: pageRect,
          overlayRect: request.focus.overlayRect,
          pagePxSize,
          paddingPx: request.paddingPx,
          maxLongSidePx: request.maxLongSidePx,
        });

    const image = await renderWindow.webContents.capturePage({
      x: Math.round(cropRectDip.x),
      y: Math.round(cropRectDip.y),
      width: Math.max(1, Math.round(cropRectDip.w)),
      height: Math.max(1, Math.round(cropRectDip.h)),
    });

    const size = image.getSize();
    const longSide = Math.max(size.width, size.height);
    const resizedImage = longSide > resolvedMaxLongSidePx
      ? image.resize(size.width >= size.height
        ? { width: resolvedMaxLongSidePx }
        : { height: resolvedMaxLongSidePx })
      : image;
    const resizedPng = resizedImage.toPNG();
    const png = request.badgeText
      ? await appendPreviewBadgeToPng(renderWindow, resizedPng, request.badgeText)
      : resizedPng;
    const finalSize = resizedImage.getSize();
    const blockIds = measurement.pageBlockIds[capturePageIndex] ?? [];
    const splitBlockIds = blockIds.filter((id) => (
      measurement.pageBlockIds.some((ids, pageIndex) => pageIndex !== capturePageIndex && ids.includes(id))
    ));

    return {
      ok: true,
      pngBase64: png.toString("base64"),
      width: finalSize.width,
      height: finalSize.height,
      capture: { pageIndex: capturePageIndex, cropRect: cropRectDip },
      anchorBlockFound: anchorRectDip !== null,
      totalPages: measurement.pageRects.length,
      blockIds,
      splitBlockIds,
      warnings: measurement.pageFigureProblems[capturePageIndex] ?? [],
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : te("electron.preview.renderFailed") };
  } finally {
    revokePreview();
    if (!renderWindow.isDestroyed()) {
      renderWindow.close();
    }
    pendingRenderDocuments.delete(renderId);
  }
}

async function measureRenderPageContextDom(
  renderWindow: BrowserWindow,
  targetId: string | null,
  scrollToPageIndex: number | null,
): Promise<RenderPageContextDomMeasurement> {
  // targetId is attacker-influenced (it flows from MCP tool input through the
  // render bridge request body) and must not be interpolated into the
  // querySelector string unescaped: JSON.stringify only escapes for the JS
  // string-literal context here, not for the CSS attribute-selector syntax
  // that querySelector re-parses the concatenated string as. A targetId
  // containing a literal `"` (or `]`) could otherwise break out of the
  // attribute-value quoting and inject an arbitrary selector. We pass
  // targetId in as a plain JS string (safely escaped by JSON.stringify for
  // that purpose) and build the attribute selector via CSS.escape inside the
  // page context instead of string concatenation.
  //
  // scrollToPageIndex: capturePage() only captures pixels within the
  // BrowserWindow's current viewport (no scroll offset applied). Rather than
  // growing the window's content area to cover every page down to the target
  // (unbounded as documents get deep — see RENDER_WINDOW_MAX_HEIGHT_PX), we
  // keep the window at a fixed, bounded size and scroll the target page to
  // the top of the viewport before measuring. getBoundingClientRect() is
  // viewport-relative, so after scrolling every rect (including the target
  // page's own rect) is reported relative to the new scroll position, and a
  // deep page renders identically to page 0.
  return renderWindow.webContents.executeJavaScript(`
    (function () {
      function rectOf(el) {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }
      function blockIdsOf(pageEl) {
        const ids = new Set();
        const attributes = [
          "data-sigma-doc-id",
          "data-block-source-id",
          "data-layout-section-source-id",
          "data-box-source-id",
          "data-problem-source-id",
        ];
        pageEl.querySelectorAll(attributes.map((name) => "[" + name + "]").join(",")).forEach((element) => {
          attributes.forEach((name) => {
            const id = element.getAttribute(name);
            if (id) ids.add(id);
          });
        });
        return Array.from(ids);
      }
      const figureProblems = JSON.parse(
        document.querySelector(".paged-surface")?.getAttribute("data-paged-surface-problems") ?? "[]",
      );
      const scrollToPageIndex = ${JSON.stringify(scrollToPageIndex)};
      if (scrollToPageIndex !== null) {
        const pageEls0 = Array.from(document.querySelectorAll(".paged-surface-page"));
        const scrollTargetEl = pageEls0[scrollToPageIndex];
        if (scrollTargetEl) {
          window.scrollTo(0, scrollTargetEl.offsetTop);
        }
      }
      const targetId = ${JSON.stringify(targetId)};
      // Page windows carry a full copy of the canvas, but identifying attributes are
      // scoped to the page each element lands on, so this resolves to the right page.
      const anchorEl = targetId
        ? document.querySelector('.paged-surface-page [data-sigma-doc-id="' + CSS.escape(targetId) + '"]')
        : null;
      const pageEls = Array.from(document.querySelectorAll(".paged-surface-page"));
      const anchorPageEl = anchorEl ? anchorEl.closest(".paged-surface-page") : null;
      return {
        anchorRect: anchorEl ? rectOf(anchorEl) : null,
        anchorBlockFound: Boolean(anchorEl),
        anchorPageIndex: anchorPageEl ? pageEls.indexOf(anchorPageEl) : null,
        pageRects: pageEls.map(rectOf),
        pageBlockIds: pageEls.map(blockIdsOf),
        pageFigureProblems: pageEls.map((_, index) => figureProblems
          .filter(({ page, lastPage }) => page <= index + 1 && index + 1 <= lastPage)
          .map(({ text }) => text)),
      };
    })();
  `, true);
}

function createRenderId(): string {
  return `ai_render_${crypto.randomUUID()}`;
}

async function waitForPrintPreviewReady(win: BrowserWindow, timeoutMs = PRINT_PREVIEW_TIMEOUT_MS, requirePageWindows = true): Promise<PrintPreviewReadyState> {
  return win.webContents.executeJavaScript(printPreviewReadyScript({
    timeoutMs,
    requirePageWindows,
    documentLoadFailed: te("electron.preview.documentLoadFailed"),
    preparationTimedOut: te("electron.preview.preparationTimedOut"),
  }), true);
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const sendMenuAction = (action: string) => () => {
    mainWindow?.webContents.send("menu:action", action);
  };

  // Edit メニューは合成 role (`{ role: "editMenu" }`) をやめて明示テンプレートに展開する。
  //
  // 直す対象は「⌘Z がネイティブメニューに取られること」ではなく、**取った先が
  // webContents.undo() だったこと**。`role: "undo"` を指定すると Electron は `click` を
  // 無視して必ず webContents.undo() を呼ぶ。それは Blink のネイティブ undo で、
  // ProseMirror が所有する contenteditable を外から書き換える (何も起きないか、
  // React の commit が DOM 例外で落ちてクラッシュ画面になる)。
  //
  // なので undo / redo は **role を使わず** label + accelerator + click の手書きにして、
  // メニューが ⌘Z / ⇧⌘Z を持ったまま、その click をレンダラの edit.undo / edit.redo へ配る。
  // キーボードから来てもメニュークリックから来ても、通る道は 1 本だけになる。
  //
  // **`registerAccelerator: false` は使わない。** electron.d.ts の当該オプションには
  // `@platform linux,win32` と明記されていて、macOS での挙動は契約上どちらでもよい。
  // 無視されれば修正が効かず、効けば cut / copy / paste から macOS のキー等価
  // (AppKit のメニューキー等価 → NSResponder の copy: / paste:) が消えてクリップボードが
  // アプリ全体で壊れる。二択のどちらも受け入れられないので、この不確実性に依存しない形にする。
  // (File > Export… の registerAccelerator: false は Windows / Linux 向けの既存指定で、
  //  こちらはメニュー click が同じコマンドへ配られるため本 WI では触らない。)
  //
  // cut / copy / paste 等は **素の role のまま**。キー等価も OS ローカライズされたラベルも
  // enable / disable も従来どおりで、今日の挙動を 1mm も変えない。その帰結として
  // ⌘⇧V (リテラル貼り付け) と ⌘A (跨ぎ全選択 / 図形全選択) の復活は本 WI の対象外にする。
  //
  // ずれと後戻りは electron/menu-accelerator-parity.test.ts が落とす。
  const editMenuItems: Electron.MenuItemConstructorOptions[] = [
    { label: "Undo", accelerator: "CmdOrCtrl+Z", click: sendMenuAction("undo") },
    { label: "Redo", accelerator: "CmdOrCtrl+Shift+Z", click: sendMenuAction("redo") },
    { type: "separator" },
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    ...(isMac
      ? [
          { role: "pasteAndMatchStyle" as const },
          { role: "delete" as const },
          { role: "selectAll" as const },
          { type: "separator" as const },
          { label: "Speech", submenu: [{ role: "startSpeaking" as const }, { role: "stopSpeaking" as const }] },
        ]
      : [
          // 非 macOS の既定 editMenu には pasteAndMatchStyle が無い。並びも Electron 既定のまま。
          { role: "delete" as const },
          { type: "separator" as const },
          { role: "selectAll" as const },
        ]),
  ];

  // View も同じ理由で明示テンプレートへ展開する (合成 role は検査の射程外になる)。
  // **ただし挙動は現状維持** — ⌘0 / ⌘± は今もネイティブの画面倍率が動いており、
  // レンダラの view.zoom* との一本化は別 WI。parity テストが
  // KNOWN_NATIVE_KEY_OWNERS として名前で残しているので、直したら消し忘れが落ちる。
  const viewMenuItems: Electron.MenuItemConstructorOptions[] = [
    { role: "reload" },
    { role: "forceReload" },
    { role: "toggleDevTools" },
    { type: "separator" },
    { role: "resetZoom" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { type: "separator" },
    { role: "togglefullscreen" },
  ];

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: "about" as const },
            { type: "separator" as const },
            { label: "Settings…", accelerator: "Cmd+,", click: sendMenuAction("open-settings") },
            { type: "separator" as const },
            { role: "services" as const },
            { type: "separator" as const },
            { role: "hide" as const },
            { role: "hideOthers" as const },
            { role: "unhide" as const },
            { type: "separator" as const },
            { role: "quit" as const },
          ],
        }]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Document", accelerator: "CmdOrCtrl+N", click: sendMenuAction("new-document") },
        { type: "separator" },
        // 取り込みと出力は1行ずつ。行を選ぶと前に使った形式で、キーで呼ぶとそのキーの形式で、同じダイアログが開く
        // (⌘O と ⌘⇧S は sigmaファイル、⌘⇧P は PDF)。
        {
          label: "Import…",
          accelerator: "CmdOrCtrl+O",
          click: (_item, _window, event) => (event.triggeredByAccelerator ? sendMenuAction("open-document") : sendMenuAction("import-document"))(),
        },
        // ⌘P はコマンドパレットへ譲った (src/lib/editor-command-bindings.ts)。
        // ネイティブメニューの accelerator は **レンダラの keydown より先に発火する**ので、
        // ここが古いままだとレンダラのパレットには永久に届かない。
        // ずれは electron/menu-accelerator-parity.test.ts が落とす。
        //
        // `registerAccelerator: false` はメニューに**表記だけ残してキー処理をしない**指定。
        // これが無いと、ユーザーがショートカット設定で「出力する」を付け替えても
        // メニューが ⌘⇧P を握り続け、逆に ⌘⇧P を別のコマンドに割り当てると
        // メニューが先に発火してユーザーの割り当てが黙って負ける。
        {
          label: "Export…",
          accelerator: "CmdOrCtrl+Shift+P",
          registerAccelerator: false,
          click: (_item, _window, event) => (event.triggeredByAccelerator ? sendMenuAction("print-document") : sendMenuAction("export-document"))(),
        },
        // 行は増やさず、キーだけを残す。隠した項目のキーは、どの OS でも効く。
        { label: "Export Sigma File…", visible: false, accelerator: "CmdOrCtrl+Shift+S", click: sendMenuAction("save-document") },
        ...(isMac ? [] : [
          { type: "separator" as const },
          { label: "Settings…", accelerator: "Ctrl+,", click: sendMenuAction("open-settings") },
          { type: "separator" as const },
          { role: "quit" as const },
        ]),
      ],
    },
    {
      label: "Edit",
      submenu: editMenuItems,
    },
    {
      label: "View",
      submenu: viewMenuItems,
    },
    // windowMenu だけは展開しない。⌘M / ⌘W は **レンダラが持ってはいけない OS 側のキー**で、
    // レンダラのどのコマンドもこの 2 つを既定バインドに持たないことを parity テストが
    // 逆向きに検査している。
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        {
          label: "Check for Updates…",
          click: sendMenuAction("check-updates"),
        },
        // 画面が落ちていても書き出せるよう、main が直接保存先を聞く。書けなかったときだけ画面に知らせる。
        {
          label: "Export Logs…",
          click: () => {
            void exportDiagnosticsLogs(mainWindow).then((result) => {
              if (!result.ok && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("diagnostics:export-failed", result.error);
            });
          },
        },
        { type: "separator" },
        {
          label: "Project Page",
          click: () => {
            shell.openExternal("https://github.com/Atsu-Taiyo/SIGMA-Studio").catch(() => undefined);
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** 教材の一覧が変わった。読み込み中の一覧を使い回さず、開いている本文検索は次の検索語で一覧を取り直す。 */
function noteLibraryChanged(): void {
  sharedCatalog.noteLibraryChanged();
  workspaceBodySearch.invalidate();
}

function broadcastLocalStoreChange(event: LocalStoreChangeEvent | LocalMcpEditProposalChangeEvent): void {
  if (event.type === "library" || event.type === "workspace" || event.type === "document") noteLibraryChanged();
  if (event.type === "document" && collaborationSessions.has(event.fileId)) return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("storage:changed", event);
  }
}

// ドキュメント保存が成功するすべての経路 (renderer からの保存IPC・単体承認・一括承認・
// 自動承認・revert) の直後に呼ぶ共通フック。(1) その教材の pending 提案を、対象ブロックが
// 実際には変わっていない限り現在revisionへ自動追従(rebase)させる — 人間の無関係な編集
// だけで提案が即staleになる問題への対処。rebaseは提案ファイルしか書き換えないため、
// ここから再度ドキュメント保存が走ることはなく無限ループしない。(2) 検証済み自動承認の
// 再チェックをスケジュールする (rebaseで baseRevision===current に追いついた提案を拾う)。
async function runPostSaveHooks(fileId: string, document: SigmaDocument, revision: number): Promise<void> {
  noteLibraryChanged();
  if (collaborationSessions.isShared(fileId)) return;
  if (await localMcpProposalStore.countPendingProposalsForFile(fileId) === 0) {
    scheduleAutoApplyCheck();
    return;
  }
  try {
    await localMcpProposalStore.autoRebaseProposalsForFile(fileId, document, revision);
  } catch (error) {
    console.warn(`保存後の編集案自動追従(rebase)に失敗しました (${fileId})。`, error);
  }
  scheduleAutoApplyCheck();
}

const { approveSingleProposal } = createProposalApprovalCoordinator({
  sharedProposalApprover: createSharedProposalApprover(collaborationSessions, localMcpProposalStore, { localSigmaDocStore, broadcastLocalStoreChange, translate: te }),
  localSigmaDocStore,
  localMcpProposalStore,
  broadcastLocalStoreChange,
  runPostSaveHooks,
  translate: te,
});

// 検証済み自動承認 (aiAutoApplyVerifiedProposals) の直列化キュー。proposalStore.watch() は
// fs監視の debounce されたイベントを高頻度に発火しうるため、チェック自体を直列に実行して
// 同じ提案に対する承認が重複実行されないようにする (承認済みの提案は
// shouldAutoApplyProposal が status !== "pending" で弾く二重ガードもある)。
let autoApplyQueue: Promise<void> = Promise.resolve();
const autoApplyInFlight = new Set<string>();

// fileId → 直近の「renderer からの保存IPC (storage:save-document)」のタイムスタンプ。人間が
// アクティブに編集中 (自動保存が最近走った) の教材は、下の runAutoApplyCheck で自動承認を
// 一時的に見送るために使う。承認IPC・revert等、renderer保存以外の保存経路では記録しない
// (それらは人間のアクティブな編集ではないため)。
const lastRendererSaveAt = new Map<string, number>();
// fileId → 「延期中の再チェック」タイマー。人間の入力が止まった時点でも自動承認が確実に
// 行われるよう、AUTO_APPLY_DEFER_MS 経過後に scheduleAutoApplyCheck を1回予約する。
const autoApplyDeferTimers = new Map<string, NodeJS.Timeout>();

function recordRendererSave(fileId: string): void {
  lastRendererSaveAt.set(fileId, Date.now());
}

function scheduleDeferredAutoApplyRecheck(fileId: string, delayMs: number): void {
  if (autoApplyDeferTimers.has(fileId)) {
    // 既に再チェックが予約済み。次回の runAutoApplyCheck 実行時に、その時点でも延期が
    // 必要なら改めて(新しい残り時間で)予約し直される。
    return;
  }
  const timer = setTimeout(() => {
    autoApplyDeferTimers.delete(fileId);
    scheduleAutoApplyCheck();
  }, Math.max(0, delayMs));
  autoApplyDeferTimers.set(fileId, timer);
}

function scheduleAutoApplyCheck(): void {
  autoApplyQueue = autoApplyQueue.then(runAutoApplyCheck).catch((error) => {
    console.warn("検証済み編集案の自動承認チェックに失敗しました。", error);
  });
}

async function runAutoApplyCheck(): Promise<void> {
  const settings = readDesktopSettingsSync(SIGMA_STUDIO_DATA_PATH);
  if (!settings.aiAutoApplyVerifiedProposals) {
    return;
  }

  const pending = await localMcpProposalStore.listProposals({ status: "pending" });
  const eligible = pending.filter((proposal) =>
    proposal.provider !== "external" && !collaborationSessions.has(proposal.fileId) && !autoApplyInFlight.has(proposal.proposalId));
  if (eligible.length === 0) {
    return;
  }

  const files = await localSigmaDocStore.listFiles();

  // 実行順は「保存→自動rebase→自動承認判定」: baseRevisionが古い(かつtouchedBlocksを
  // 記録している)pending提案は、対象ブロックが変わっていなければ先にrebaseで現在revisionへ
  // 追従させる。そうして初めて下のshouldAutoApplyProposalのbaseRevision===currentRevision
  // 判定を通過できる (保存経路自体はrunPostSaveHooksが既に呼んでいるはずだが、設定ONへの
  // 切り替えや提案の新規作成など保存を伴わない契機で呼ばれた場合にも同じ順序を保証する)。
  const staleFileIds = new Set(
    eligible
      .filter((proposal) => {
        const file = files.find((item) => item.fileId === proposal.fileId);
        return Boolean(file) && proposal.baseRevision !== file!.revision;
      })
      .map((proposal) => proposal.fileId),
  );
  for (const fileId of staleFileIds) {
    const file = files.find((item) => item.fileId === fileId);
    if (!file) {
      continue;
    }
    const document = await localSigmaDocStore.loadDocument(fileId);
    if (!document) {
      continue;
    }
    try {
      await localMcpProposalStore.autoRebaseProposalsForFile(fileId, document, file.revision);
    } catch (error) {
      console.warn(`検証済み編集案の自動rebaseに失敗しました (${fileId})。`, error);
    }
  }

  const refreshedPending = staleFileIds.size > 0
    ? await localMcpProposalStore.listProposals({ status: "pending" })
    : eligible;
  for (const proposal of refreshedPending) {
    if (autoApplyInFlight.has(proposal.proposalId)) {
      continue;
    }
    const file = files.find((item) => item.fileId === proposal.fileId);
    if (!file) {
      continue;
    }
    // 人間がその教材をアクティブに編集中 (直近のrenderer保存から日が浅い) なら、この教材への
    // 自動承認を今回は見送り、入力が落ち着いた頃に再チェックする。提案はpendingのまま残るため
    // 取りこぼしはない。
    const now = Date.now();
    const lastSaveAt = lastRendererSaveAt.get(proposal.fileId);
    if (shouldDeferAutoApply(lastSaveAt, now)) {
      scheduleDeferredAutoApplyRecheck(proposal.fileId, AUTO_APPLY_DEFER_MS - (now - lastSaveAt!));
      continue;
    }
    if (!shouldAutoApplyProposal({ settingEnabled: true, proposal, currentRevision: file.revision })) {
      continue;
    }
    autoApplyInFlight.add(proposal.proposalId);
    try {
      const result = await approveSingleProposal(proposal.proposalId, { autoApplied: true });
      // merge-review は失敗ではない: 人間の編集と合成が必要な提案を、手動確認のためpendingに残した。
      if (!result.ok && result.code !== "merge-review") {
        // 失敗しても提案はpendingのまま残る (approveSingleProposal は失敗時にレコードを変更しない)。
        // 次回の変更検知でまた条件を満たせば再試行される。
        console.warn(`検証済み編集案の自動承認に失敗しました (${proposal.proposalId}): ${result.error}`);
      }
    } catch (error) {
      console.warn(`検証済み編集案の自動承認中に例外が発生しました (${proposal.proposalId})。`, error);
    } finally {
      autoApplyInFlight.delete(proposal.proposalId);
    }
  }
}

function broadcastCodexStatusChange(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("codex:status-changed");
  }
}

function broadcastClaudeStatusChange(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("claude:status-changed");
  }
}

function startLocalStoreWatch(): void {
  if (stopLocalStoreWatch) {
    return;
  }

  stopLocalStoreWatch = localSigmaDocStore.watch(broadcastLocalStoreChange);
}

function startLocalProposalWatch(): void {
  if (stopLocalProposalWatch) {
    return;
  }

  stopLocalProposalWatch = localMcpProposalStore.watch((event) => {
    broadcastLocalStoreChange(event);
    if (event.type !== "mcpProposal") {
      return;
    }
    // 新規/更新された提案が検証済み自動承認の対象になりうるので、変更のたびにチェックする。
    // runAutoApplyCheck 自身が設定OFF・対象なしの場合は即returnする軽量パス。
    scheduleAutoApplyCheck();
  });
}

function hashFileContent(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function readFileHashSafe(filePath: string): string | null {
  try {
    return hashFileContent(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

// MCPサーバー(sigma-doc-mcp-server-core.ts、Electron mainとは別プロセス)がsave_ai_resource /
// delete_ai_resource経由でai-agent-config/manifest.jsonを書き換えても、mainの
// localAiResourceStoreはメモリ上に状態を持たない(毎回ディスクを読み直す)ため取りこぼしはないが、
// Studioを開いたままのAI設定ダイアログ(AiSettingsDialog)は自分から再取得しない限り古い一覧のままになる。
// manifest.jsonをfs.watchし、内容ハッシュが前回と変わっていればレンダラへ通知して
// 開いているダイアログに再取得させる(bridge.aiResources.onChanged→refreshTree)。
// 書き込み元がmain自身(既存のai-resources:* IPCハンドラ経由の保存)であっても、
// ハッシュ比較で同一内容の再発火を抑えるだけで実害はない(ダイアログは保存直後に
// 自前でrefreshTree()済みなので二重通知になるだけ)。
function startAiResourceWatch(): void {
  if (stopAiResourceWatch) {
    return;
  }
  const sourceRoot = localAiResourceStore.getSourceRoot();
  const manifestPath = path.join(sourceRoot, "manifest.json");
  let lastHash = readFileHashSafe(manifestPath);
  let timer: NodeJS.Timeout | null = null;
  const check = () => {
    const hash = readFileHashSafe(manifestPath);
    if (hash === null || hash === lastHash) {
      return;
    }
    lastHash = hash;
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send("ai-resources:changed");
    }
  };
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(sourceRoot, { persistent: true }, (_event, filename) => {
      const name = filename?.toString();
      if (name && name !== "manifest.json") {
        return;
      }
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(check, 200);
    });
  } catch {
    // ai-agent-config がまだ存在しない初回起動直後は諦める
    // (localAiResourceStoreがensureDefaults()で後から作る。次回起動時watchされる)。
  }
  stopAiResourceWatch = () => {
    watcher?.close();
    if (timer) {
      clearTimeout(timer);
    }
  };
}

// settings.jsonも同様にMCPのupdate_ai_settings tool(別プロセス)からの書き換えを検知する。
// aiWebSearchEnabledは常駐中のCodex app-serverクライアントへ明示的に伝える必要があり
// (setWebSearchEnabledは値が変わらなければ内部で即returnするノーガード呼び出し安全設計)、
// aiAutoApplyVerifiedProposalsがONになった場合は既存の検証済みpending提案をすぐ拾わせる
// (手動のsettings:set-ai-*系IPCハンドラと同じ振る舞いをwatch経由でも揃える)。
function startAiSettingsWatch(): void {
  if (stopAiSettingsWatch) {
    return;
  }
  const settingsFilePath = desktopSettingsPath(SIGMA_STUDIO_DATA_PATH);
  const settingsDir = path.dirname(settingsFilePath);
  let lastHash = readFileHashSafe(settingsFilePath);
  let timer: NodeJS.Timeout | null = null;
  const check = () => {
    const hash = readFileHashSafe(settingsFilePath);
    if (hash === null || hash === lastHash) {
      return;
    }
    lastHash = hash;
    const settings = readDesktopSettingsSync(SIGMA_STUDIO_DATA_PATH);
    codexAppServerClient.setWebSearchEnabled(isAiWebSearchEnabled(settings));
    codexAppServerClient.setSubagentPolicy(resolveAiSubagentPolicy(resolveAiSubagentSettings(settings), "chatgpt"));
    scheduleAutoApplyCheck();
    // The shortcuts live in this file too: send a change on to the account's other devices. The language stays on this one.
    localAuthoringStyleStore.sync.soon();
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send("ai-settings:changed");
    }
  };
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(settingsDir, { persistent: true }, (_event, filename) => {
      const name = filename?.toString();
      if (name && name !== "settings.json") {
        return;
      }
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(check, 200);
    });
  } catch {
    // dataDir がまだ存在しない初回起動直後は諦める。
  }
  stopAiSettingsWatch = () => {
    watcher?.close();
    if (timer) {
      clearTimeout(timer);
    }
  };
}

function checkForUpdatesInBackground(): void {
  const phase = appUpdateController.getStatus().phase;
  if (phase === "checking" || phase === "downloading" || phase === "downloaded") {
    return;
  }

  appUpdateController.checkAndDownloadInBackground().catch(() => {});
}

function registerIpc() {
  registerTikzIpc();
  ipcMain.handle("problems:search", (_event, query: unknown) => fetchProblemSearch(query, collaborationSessions.auth));
  ipcMain.handle("problems:solution", (_event, request: unknown) => fetchProblemSolution(request, collaborationSessions.auth));
  // The members-only library. The token is read per request in main and never crosses to the renderer.
  ipcMain.handle("problems:library-access", () => fetchLibraryAccess(collaborationSessions.auth));
  ipcMain.handle("problems:library-search", (_event, request: unknown) => fetchLibrarySearch(request, collaborationSessions.auth));
  ipcMain.handle("problems:library-page", (_event, request: unknown) => fetchLibraryPage(request, collaborationSessions.auth));
  ipcMain.handle("problems:library-counts", (_event, request: unknown) => fetchLibraryCounts(request, collaborationSessions.auth));
  ipcMain.handle("problems:library-facets", (_event, request: unknown) => fetchLibraryFacets(request, collaborationSessions.auth));
  ipcMain.handle("problems:library-get", (_event, request: unknown) => fetchLibraryProblem(request, collaborationSessions.auth, applicationFontStore));
  ipcMain.handle("app:close-ack", (event) => {
    return activeWindowCloseHandshake?.acknowledge(event.sender) ?? false;
  });
  ipcMain.handle("app:close-ready", (event) => {
    return activeWindowCloseHandshake?.notifyReady(event.sender) ?? false;
  });
  ipcMain.handle("app:close-cancel", (event) => {
    return activeWindowCloseHandshake?.cancel(event.sender) ?? false;
  });
  registerPluginIpc({ host: pluginHost, getMainWindow: () => mainWindow });
  registerAppIpc({
    listSystemFonts: sender => localFontService.list(sender),
    getMainWindow: () => mainWindow,
    releaseUrl: RELEASE_PAGE_URL,
    dataDir: SIGMA_STUDIO_DATA_PATH,
    applicationFontStore, isFontVisible: font => pluginHost.isFontVisible(font),
    appUpdateController,
    quitAndInstall: () => {
      if (appUpdateController.getStatus().phase !== "downloaded") {
        return appUpdateController.quitAndInstall();
      }
      installUpdateAfterMainWindowClose = true;
      quitAfterMainWindowClose = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      else appUpdateController.quitAndInstall();
      return { ok: true };
    },
  });

  ipcMain.handle("link-confirmation:pending", () => linkConfirmation.pending());
  ipcMain.handle("link-confirmation:respond", (_event, id: unknown, approved: unknown) => {
    if (typeof id === "string" && typeof approved === "boolean") linkConfirmation.respond(id, approved);
  });
  registerShellIpc({ confirm: url => linkConfirmation.confirm(url, "external"), openSharedLink: openAppLink });
  registerBrowserIpc({
    getMainWindow: () => mainWindow,
    confirmLink: (url, signal) => linkConfirmation.confirm(url, "browser", signal),
    openSharedLink: openAppLink,
    suppressDockNotifications: BACKGROUND_LAUNCH.hideFromDock,
  });

  registerSettingsIpc({
    dataDir: SIGMA_STUDIO_DATA_PATH,
    codexAppServerClient,
    scheduleAutoApplyCheck,
  });

  registerCodexIpc({
    dataDir: SIGMA_STUDIO_DATA_PATH,
    codexAppServerClient,
    claudeStreamClient,
    geminiHeadlessClient,
    geminiSkillDraftClient,
    dshHarnessClient,
    getMainWindow: () => mainWindow,
    openExternalUrl,
  });

  registerAiUsageIpc({ read: () => aiUsageStore.get(), refresh: refreshAiUsage });

  registerAiEditIpc({
    // 実行が終わるたびに、その AI の利用枠を読み直す (使った分がすぐ画面に出る)。
    refreshAiUsage: provider => void refreshAiUsage([provider], { start: false }).catch(() => {}),
    userDataPath: USER_DATA_PATH,
    dataDir: SIGMA_STUDIO_DATA_PATH,
    localSigmaDocStore,
    localAiResourceStore,
    localAuthoringStyleStore,
    localAiEditRunLogStore,
    localAiEditChatRoomStore,
    aiEditPdfStore,
    aiEditPdfPreviews,
    localMcpProposalStore,
    localChatgptRunContextStore,
    localGeminiRunContextStore,
    localAiRenderBridgeStore,
    claudeStreamClient,
    codexAppServerClient,
    geminiHeadlessClient,
    dshHarnessClient,
    resolveMcpServerScriptPath,
    pendingRenderDocuments,
  });

  registerAuthoringStyleIpc(localAuthoringStyleStore);

  registerAiResourcesIpc({
    localAiResourceStore,
    claudeStreamClient,
    codexAppServerClient,
    geminiSkillDraftClient,
    dshHarnessClient,
    sigmaToollessCwd: SIGMA_AI_TOOLLESS_CWD,
  });

  registerFileIpc({
    getMainWindow: () => mainWindow,
    externalDocumentOpenQueue,
    createLinkedMaterial: id => externalDocumentOpenQueue.createReceived(id, material => createLinkedMaterialFile(localSigmaDocStore, material)),
    resolveSessionImage: async source => {
      const response = await collaborationSessions.assetResponse(source);
      if (!response.ok) throw new Error("PDF_IMAGE_UNAVAILABLE");
      return `data:${response.headers.get("Content-Type")};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
    },
  });

  registerMaterialsIpc({
    localMaterialStore,
    localTemplateStore,
    renderTemplateThumbnail,
  });

  registerStorageIpc({
    sharedProposalApprover: createSharedProposalApprover(collaborationSessions, localMcpProposalStore, { localSigmaDocStore, broadcastLocalStoreChange, translate: te }),
    sharedSessions: collaborationSessions,
    localSigmaDocStore,
    localMcpProposalStore,
    approveSingleProposal,
    broadcastLocalStoreChange,
    runPostSaveHooks,
    recordRendererSave,
    onProposalsRejected: fileIds => localAuthoringStyleStore.recordRejected(fileIds),
    readNewDocumentPageSetup: () => readNewDocumentPageSetup(SIGMA_STUDIO_DATA_PATH),
  });

  registerWorkspacePreviewIpc({
    loadSharedDocument: (id, options) => options ? sharedCatalog.preview(id, options) : sharedCatalog.preview(id),
  });

  registerWorkspaceSearchIpc(workspaceBodySearch);

  registerDiagnosticsIpc({ getMainWindow: () => mainWindow });
}

app.whenReady().then(async () => {
  // 起動画面 (静的HTMLのスプラッシュ) は窓が開けばすぐ描かれる。共有教材の復元は教材の数に
  // 比例して秒単位かかるので、窓を先に開き、画面からの呼び出しは準備が済むまで待たせる。
  let finishStartup!: () => void;
  let failStartup!: (error: unknown) => void;
  holdTrustedIpcUntil(new Promise<void>((resolve, reject) => {
    finishStartup = resolve;
    failStartup = reject;
  }));
  protocol.handle("sigma-app-font", request => applicationFontStore.response(request.url));
  protocol.handle("sigma-doc-storage", request => collaborationSessions.assetResponse(request.url));
  protocol.handle("sigma-collaboration-profile", request => profileProtocolResponse(request.url, collaborationSessions.profiles));
  registerCollaborationIpc(collaborationSessions, sharedCatalog);
  registerCatalogIpc(sharedCatalog, localSigmaDocStore, fileId => broadcastLocalStoreChange({ type: "document", fileId, change: "changed", timestamp: Date.now() }));
  ipcMain.handle("share-link:pending", event => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error("MAIN_FRAME_REQUIRED");
    return shareLinkQueue.peek();
  });
  ipcMain.handle("share-link:acknowledge", (event, id: unknown) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error("MAIN_FRAME_REQUIRED");
    if (typeof id === "string") shareLinkQueue.acknowledge(id);
  });
  // GPU・utility などの子プロセスが落ちた理由。Windows でウィンドウが消える不具合を調べるために残す
  // (console.error は手元のログにも書かれる。diagnostics-log.ts)。
  app.on("child-process-gone", (_event, details) => {
    console.error("[desktop] child process gone", details);
  });
  codexAppServerClient.on("statusChanged", broadcastCodexStatusChange);
  claudeStreamClient.on("statusChanged", broadcastClaudeStatusChange);
  // 利用枠の知らせ。Claude は変わった窓だけ、Codex も変わった分だけを送るので、前の値に重ねる。
  claudeStreamClient.on("rateLimit", (info: unknown) => {
    const usage = claudeUsageFromRateLimitInfo(info, aiUsageStore.get().claude, Date.now());
    if (usage) aiUsageStore.set(usage);
  });
  codexAppServerClient.on("rateLimits", (snapshot: unknown) => {
    const usage = codexUsageFromRateLimits(snapshot, Date.now(), aiUsageStore.get().chatgpt);
    if (usage) aiUsageStore.set(usage);
  });
  registerIpc();
  buildMenu();
  applyReadyBackgroundLaunchSetup(app, BACKGROUND_LAUNCH);
  applyDockIcon();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  try {
    await collaborationSessions.initialize();
    // Account sync of the writing style: once the saved sign-in is known, then from time to time.
    // It does nothing unless the user turned it on, and a failure only waits for the next round.
    localAuthoringStyleStore.sync.soon(3000);
    setInterval(() => localAuthoringStyleStore.sync.soon(0), 15 * 60_000).unref();
    pluginAuthReady.resolve();
    stopSessionBridge = await startSessionBridge(collaborationSessions, localSigmaDocStore);
  } catch (error) {
    console.error("[desktop] startup failed before the editor could be served", error);
    failStartup(error);
    return;
  }
  // Registry access can be blocked by Windows policy. Keep the installer's association in that case.
  void registerLinkProtocol(app).catch(() => console.warn("[desktop] Could not register application links"));
  void sharedCatalog.refresh().then(status => status.state === "ready" ? sharedCatalog.recoverPending() : undefined).catch(() => {});
  startLocalStoreWatch();
  startLocalProposalWatch();
  void localMcpProposalStore.warmIndex();
  startAiResourceWatch();
  startAiSettingsWatch();
  finishStartup();
  // Best-effort: the render bridge accelerates render_visual_edit_session PNG
  // previews, but the MCP server always has a resvg SVG-fallback path when
  // it's unavailable, so a failure here must not abort app startup.
  try {
    await startAiRenderBridgeServer();
  } catch (error) {
    console.warn("AI render bridge serverを起動できませんでした。MCPはresvgフォールバックを使用します。", error);
  }

  // Prewarm the Codex app-server subprocess shortly after the window is ready so
  // the first user edit doesn't pay spawn+initialize latency. getStatus()
  // triggers ensureStarted() when codex is available. Fire-and-forget; never throw.
  setTimeout(() => {
    codexAppServerClient.getStatus().catch(() => {});
  }, 1500);

  // Store manages AppX updates; do not schedule the GitHub updater there.
  if (appUpdateController.getStatus().supported) {
    setTimeout(checkForUpdatesInBackground, 5000);
    setInterval(checkForUpdatesInBackground, UPDATE_CHECK_INTERVAL_MS);
  }
});

let authoringStyleFlushedForQuit = false;
let authoringStyleQuitFlush: Promise<void> | undefined;
/** 終了前に「開いている教材」の記録を待つ上限。ふつうは数十ミリ秒で終わる。 */
const WORKSPACE_RECORD_QUIT_WAIT_MS = 2000;
let workspaceRecordsSettledForQuit = false;
let workspaceRecordQuitWait: Promise<unknown> | undefined;
let servicesStoppedForQuit = false;
let quitServicesStop: Promise<void> | undefined;
app.on("before-quit", (event) => {
  if (mainWindow && !mainWindow.isDestroyed() && !allowMainWindowClose) {
    event.preventDefault();
    quitAfterMainWindowClose = true;
    mainWindow.close();
    return;
  }
  // 画面が閉じる直前に送ったタブの記録を、(上限つきで) 書き終えてから終わる。待たないと、
  // 最後に開いた教材が次の起動で前に出ないことがある。
  if (!workspaceRecordsSettledForQuit) {
    event.preventDefault();
    workspaceRecordQuitWait ??= sharedCatalog.settleWorkspaceRecords(WORKSPACE_RECORD_QUIT_WAIT_MS).catch(() => false).finally(() => {
      workspaceRecordsSettledForQuit = true;
      app.quit();
    });
    return;
  }
  if (!authoringStyleFlushedForQuit) {
    event.preventDefault();
    localAuthoringStyleStore.dispose();
    authoringStyleQuitFlush ??= localAuthoringStyleStore.flush().finally(() => {
      authoringStyleFlushedForQuit = true;
      app.quit();
    });
    return;
  }
  // 内蔵AIの橋渡しが dsh を畳み終えるまで (上限つきで) 待つ。待たないと dsh が孤児で残る。
  if (!servicesStoppedForQuit) {
    event.preventDefault();
    // 監視中に始まった台帳更新もロック解放まで待ってから終了する。
    quitServicesStop ??= Promise.allSettled([dshHarnessClient.dispose(), stopLocalStoreWatch?.()]).then(() => {
      stopLocalStoreWatch = null;
      servicesStoppedForQuit = true;
      app.quit();
    });
    return;
  }
  codexAppServerClient.dispose();
  claudeStreamClient.dispose();
  geminiHeadlessClient.dispose();
  geminiSkillDraftClient.dispose();
  stopCodexDrafts();
  stopLocalProposalWatch?.();
  stopLocalProposalWatch = null;
  stopAiResourceWatch?.();
  stopAiResourceWatch = null;
  stopAiSettingsWatch?.();
  stopAiSettingsWatch = null;
  void localAiEditRunContextStore.clear();
  void localChatgptRunContextStore.clear();
  void localGeminiRunContextStore.clear();
  void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "claude");
  void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "chatgpt");
  void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "antigravity");
  void sweepOrphanPerRunContextFiles(USER_DATA_PATH, "sigma");
  stopAiRenderBridgeServer();
  void stopSessionBridge?.();
  sharedCatalog.close();
  workspaceBodySearch.close();
  void collaborationSessions.close();
});

async function startAiRenderBridgeServer(): Promise<void> {
  const token = crypto.randomBytes(32).toString("hex");
  const server = createAiRenderBridgeServer({
    token,
    searchProblems: (request) => fetchProblemSearch(request, collaborationSessions.auth),
    getProblemSolution: (request) => fetchProblemSolution(request, collaborationSessions.auth),
    renderPageContext: renderAiPageContextPng,
    renderSvg: renderAiSvgPng,
    convertSvgImage: convertAiSvgImage,
    measureBlockRects: measureAiBlockRects,
    parseDocument: (input) => parseSigmaDocument(input),
  });
  aiRenderBridgeServer = server;

  // Errors after listen() succeeds (e.g. an unexpected socket error) must not
  // crash the whole app: the render bridge is a best-effort accelerator and
  // the MCP server always has a resvg fallback when it's unavailable.
  server.on("error", (error) => {
    console.warn("AI render bridge serverでエラーが発生しました。", error);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error(te("electron.preview.bridgePortMissing"));
  }

  await localAiRenderBridgeStore.write({
    version: 1,
    url: `http://127.0.0.1:${address.port}`,
    token,
    pid: process.pid,
    createdAt: new Date().toISOString(),
  });
}

function stopAiRenderBridgeServer(): void {
  aiRenderBridgeServer?.close();
  aiRenderBridgeServer = null;
  void localAiRenderBridgeStore.clear();
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
