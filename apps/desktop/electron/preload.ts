import type { DesktopPageExportPayload } from "@/types/desktop";
import { contextBridge, ipcRenderer } from "electron";
import type { CreateAgentToken } from "@/features/collaboration/model/agent-tokens";

type AiEditEvent = unknown;

let runCounter = 0;

const desktopAPI = {
  linkConfirmation: {
    pending: () => ipcRenderer.invoke("link-confirmation:pending"),
    respond: (id: string, approved: boolean) => ipcRenderer.invoke("link-confirmation:respond", id, approved),
    onChanged(handler: () => void) {
      const listener = () => handler();
      ipcRenderer.on("link-confirmation:changed", listener);
      return () => ipcRenderer.removeListener("link-confirmation:changed", listener);
    },
  },
  tikz: {
    render: (input: unknown) => ipcRenderer.invoke("tikz:render", input),
  },
  problems: {
    search: (query: unknown) => ipcRenderer.invoke("problems:search", query),
    getSolution: (request: unknown) => ipcRenderer.invoke("problems:solution", request),
    library: {
      access: () => ipcRenderer.invoke("problems:library-access"),
      search: (request: unknown) => ipcRenderer.invoke("problems:library-search", request),
      searchPage: (request: unknown) => ipcRenderer.invoke("problems:library-page", request),
      counts: (request: unknown) => ipcRenderer.invoke("problems:library-counts", request),
      facets: (request: unknown) => ipcRenderer.invoke("problems:library-facets", request),
      get: (request: unknown) => ipcRenderer.invoke("problems:library-get", request),
    },
  },
  isDesktop: true as const,
  platform: process.platform,
  shareLinks: {
    pending: () => ipcRenderer.invoke("share-link:pending"),
    acknowledge: (id: string) => ipcRenderer.invoke("share-link:acknowledge", id),
    onAvailable(handler: () => void) {
      const listener = () => handler();
      ipcRenderer.on("share-link:available", listener);
      return () => ipcRenderer.removeListener("share-link:available", listener);
    },
  },
  sharedCatalog: {
    searchOverview: () => ipcRenderer.invoke("shared-catalog:search-overview"),
    openLink: (target: unknown) => ipcRenderer.invoke("shared-catalog:open-link", target),
    retryTitle: (nodeId: string) => ipcRenderer.invoke("shared-catalog:retry-title", nodeId),
    billing: (action: string) => ipcRenderer.invoke("shared-catalog:billing", action),
    lockedDocumentCount: () => ipcRenderer.invoke("shared-catalog:locked-document-count"),
    recoverLocked: () => ipcRenderer.invoke("shared-catalog:recover-locked"),
    status: () => ipcRenderer.invoke("shared-catalog:status"),
    refresh: () => ipcRenderer.invoke("shared-catalog:refresh"),
    setVisible: (visible: boolean) => ipcRenderer.invoke("shared-catalog:visible", visible),
    start: (target: unknown) => ipcRenderer.invoke("shared-catalog:start", target),
    details: (target: unknown) => ipcRenderer.invoke("shared-catalog:details", target),
    join: (token: string) => ipcRenderer.invoke("shared-catalog:join", token),
    invite: (target: unknown, role: string) => ipcRenderer.invoke("shared-catalog:invite", target, role),
    changeMember: (target: unknown, userId: string, role: string | null) => ipcRenderer.invoke("shared-catalog:change-member", target, userId, role),
    revokeInvitation: (target: unknown, tokenHash: string) => ipcRenderer.invoke("shared-catalog:revoke-invitation", target, tokenHash),
    end: (target: unknown, action: string) => ipcRenderer.invoke("shared-catalog:end", target, action),
    onChange(handler: (status: unknown) => void) {
      const listener = (_: unknown, status: unknown) => handler(status);
      ipcRenderer.on("shared-catalog:change", listener);
      return () => ipcRenderer.removeListener("shared-catalog:change", listener);
    },
  },
  collaboration: {
    agentTokens: {
      list: (actorId: string) => ipcRenderer.invoke("collaboration:agent-tokens-list", actorId),
      create: (actorId: string, input: CreateAgentToken) => ipcRenderer.invoke("collaboration:agent-tokens-create", actorId, input),
      revoke: (actorId: string, id: string) => ipcRenderer.invoke("collaboration:agent-tokens-revoke", actorId, id),
      revokeAll: (actorId: string) => ipcRenderer.invoke("collaboration:agent-tokens-revoke-all", actorId),
      targets: (actorId: string) => ipcRenderer.invoke("collaboration:agent-tokens-targets", actorId),
    },
    accountDeletion: {
      preview: (actorId: string) => ipcRenderer.invoke("collaboration:account-deletion-preview", actorId),
      delete: (actorId: string, consent: unknown) => ipcRenderer.invoke("collaboration:delete-account", actorId, consent),
    },
    info: () => ipcRenderer.invoke("collaboration:info"),
    signInWithGoogle: () => ipcRenderer.invoke("collaboration:sign-in-google"),
    cancelSignIn: () => ipcRenderer.invoke("collaboration:cancel-sign-in"),
    signOut: () => ipcRenderer.invoke("collaboration:sign-out"),
    start: (fileId: string, document: unknown) => ipcRenderer.invoke("collaboration:start", fileId, document),
    join: (token: string) => ipcRenderer.invoke("collaboration:join", token),
    update: (fileId: string, update: string, operationId: string, kind: string, epoch: number, journal?: string, pairedInk?: unknown) => ipcRenderer.invoke("collaboration:update", fileId, update, operationId, kind, epoch, journal, pairedInk),
    repair: (fileId: string, update: string, operationId: string, epoch: number, journal?: string) => ipcRenderer.invoke("collaboration:repair", fileId, update, operationId, epoch, journal),
    queueInk: (fileId: string, intent: unknown, options?: unknown) => ipcRenderer.invoke("collaboration:queue-ink", fileId, intent, options),
    inkState: (fileId: string) => ipcRenderer.invoke("collaboration:ink-state", fileId),
    takeInkStash: (fileId: string) => ipcRenderer.invoke("collaboration:take-ink-stash", fileId),
    flush: (fileId: string, online?: boolean) => ipcRenderer.invoke("collaboration:flush", fileId, online),
    approve: (fileId: string, approval: unknown) => ipcRenderer.invoke("collaboration:approve", fileId, approval),
    members: (fileId: string) => ipcRenderer.invoke("collaboration:members", fileId),
    invite: (fileId: string, role: string) => ipcRenderer.invoke("collaboration:invite", fileId, role),
    changeMember: (fileId: string, userId: string, role: string | null) => ipcRenderer.invoke("collaboration:change-member", fileId, userId, role),
    revokeInvitation: (fileId: string, tokenHash: string) => ipcRenderer.invoke("collaboration:revoke-invitation", fileId, tokenHash),
    cachedBackups: (fileId: string) => ipcRenderer.invoke("collaboration:cached-backups", fileId),
    backups: (fileId: string) => ipcRenderer.invoke("collaboration:backups", fileId),
    version: (fileId: string, backupId: string) => ipcRenderer.invoke("collaboration:version", fileId, backupId),
    backup: (fileId: string) => ipcRenderer.invoke("collaboration:backup", fileId),
    upgradePaper: (fileId: string) => ipcRenderer.invoke("collaboration:upgrade-paper", fileId),
    restore: (fileId: string, backupId: string) => ipcRenderer.invoke("collaboration:restore", fileId, backupId),
    reload: (fileId: string) => ipcRenderer.invoke("collaboration:reload", fileId),
    visibleFiles: (fileIds: string[]) => ipcRenderer.invoke("collaboration:visible-files", fileIds),
    view: (fileId: string | null) => ipcRenderer.invoke("collaboration:view", fileId),
    presence: (fileId: string, state: unknown) => ipcRenderer.invoke("collaboration:presence", fileId, state),
    end: (fileId: string, action: string) => ipcRenderer.invoke("collaboration:end", fileId, action),
    copy: (fileId: string) => ipcRenderer.invoke("collaboration:copy", fileId),
    asset: (fileId: string, assetId: string, source?: string) => ipcRenderer.invoke("collaboration:asset", fileId, assetId, source),
    replaceMissingImages: (fileId: string) => ipcRenderer.invoke("collaboration:replace-missing-images", fileId),
    keepCopyAndFollowServer: (fileId: string, copyTitle: string) => ipcRenderer.invoke("collaboration:keep-copy-follow-server", fileId, copyTitle),
    titleEditing: (fileId: string, visit: string, editing: boolean) => ipcRenderer.invoke("collaboration:title-editing", fileId, visit, editing),
    inputPaused: (fileId: string, pauseId: string, saved: boolean) => ipcRenderer.invoke("collaboration:input-paused", fileId, pauseId, saved),
    profile: () => ipcRenderer.invoke("collaboration:profile"),
    updateProfile: (input: { displayName: string | null }) => ipcRenderer.invoke("collaboration:update-profile", input),
    setAvatar: (bytes: Uint8Array, type: string) => ipcRenderer.invoke("collaboration:set-avatar", bytes, type),
    clearAvatar: () => ipcRenderer.invoke("collaboration:clear-avatar"),
    profiles: (userIds: string[]) => ipcRenderer.invoke("collaboration:profiles", userIds),
    onEvent(handler: (event: unknown) => void): () => void {
      const listener = (_: unknown, event: unknown) => handler(event);
      ipcRenderer.on("collaboration:event", listener);
      return () => ipcRenderer.removeListener("collaboration:event", listener);
    },
  },

  app: {
    getInfo(): Promise<{ version: string; releaseUrl: string }> {
      return ipcRenderer.invoke("app:get-info");
    },
    openLatestReleasePage(): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("app:open-latest-release-page");
    },
    getEditorPreferences(): Promise<unknown> {
      return ipcRenderer.invoke("app:get-editor-preferences");
    },
    saveEditorPreferences(preferences: unknown): Promise<unknown> {
      return ipcRenderer.invoke("app:save-editor-preferences", preferences);
    },
    onCloseRequested(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("app:close-requested", listener);
      return () => ipcRenderer.removeListener("app:close-requested", listener);
    },
    acknowledgeCloseRequest(): Promise<boolean> {
      return ipcRenderer.invoke("app:close-ack");
    },
    notifyCloseReady(): Promise<boolean> {
      return ipcRenderer.invoke("app:close-ready");
    },
    cancelCloseRequest(): Promise<boolean> {
      return ipcRenderer.invoke("app:close-cancel");
    },
    captureRegion(request: unknown): Promise<unknown> {
      return ipcRenderer.invoke("app:capture-region", request);
    },
    keepDrawing(keep: boolean): Promise<void> {
      return ipcRenderer.invoke("app:keep-drawing", keep);
    },
  },

  updater: {
    getStatus(): Promise<unknown> {
      return ipcRenderer.invoke("app-updater:get-status");
    },
    checkForUpdates(): Promise<unknown> {
      return ipcRenderer.invoke("app-updater:check");
    },
    downloadUpdate(): Promise<unknown> {
      return ipcRenderer.invoke("app-updater:download");
    },
    quitAndInstall(): Promise<unknown> {
      return ipcRenderer.invoke("app-updater:quit-and-install");
    },
    onStatusChange(handler: (status: unknown) => void): () => void {
      const listener = (_: unknown, status: unknown) => handler(status);
      ipcRenderer.on("app-updater:status-changed", listener);
      return () => ipcRenderer.removeListener("app-updater:status-changed", listener);
    },
  },

  inputSource: {
    switchToAscii(): Promise<unknown> {
      return ipcRenderer.invoke("input-source:switch-to-ascii");
    },
    restore(restoreToken: string): Promise<unknown> {
      return ipcRenderer.invoke("input-source:restore", restoreToken);
    },
  },

  shell: {
    openExternal(url: string): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("shell:open-external", url);
    },
  },

  settings: {
    get(): Promise<unknown> {
      return ipcRenderer.invoke("settings:get");
    },
    setCommandShortcuts(value: unknown): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("settings:set-command-shortcuts", value);
    },
    setCustomCommands(value: unknown): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("settings:set-custom-commands", value);
    },
    setCommandConfig(value: unknown): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("settings:set-command-config", value);
    },
    setAiAutoApplyVerifiedProposals(value: boolean): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("settings:set-ai-auto-apply-verified-proposals", value);
    },
    setAiPermissionMode(value: string): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("settings:set-ai-permission-mode", value);
    },
    setAiWebSearchEnabled(value: boolean): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("settings:set-ai-web-search-enabled", value);
    },
    setAiSubagents(value: unknown): Promise<{ ok: boolean; error?: string; aiSubagents?: unknown }> {
      return ipcRenderer.invoke("settings:set-ai-subagents", value);
    },
    setUiLocale(value: string): Promise<{ ok: boolean; error?: string }> {
      return ipcRenderer.invoke("settings:set-ui-locale", value);
    },
    initUiLocale(value: string): Promise<{ ok: boolean; uiLocale?: "ja" | "en"; error?: string }> {
      return ipcRenderer.invoke("settings:init-ui-locale", value);
    },
    onSynced(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("settings:synced", listener);
      return () => ipcRenderer.removeListener("settings:synced", listener);
    },
    onAiSettingsChanged(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("ai-settings:changed", listener);
      return () => ipcRenderer.removeListener("ai-settings:changed", listener);
    },
  },

  /** 落ちたときとエラーの記録 (Sentry) の設定と、手元のログの書き出し。 */
  diagnostics: {
    getState: () => ipcRenderer.invoke("diagnostics:get-state"),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke("diagnostics:set-enabled", enabled),
    acknowledgeNotice: () => ipcRenderer.invoke("diagnostics:acknowledge-notice"),
    exportLogs: () => ipcRenderer.invoke("diagnostics:export-logs"),
    onExportFailed(handler: (message: string) => void): () => void {
      const listener = (_: unknown, message: string) => handler(message);
      ipcRenderer.on("diagnostics:export-failed", listener);
      return () => ipcRenderer.removeListener("diagnostics:export-failed", listener);
    },
  },

  fonts: {
    resolve(resourceIds: string[]): Promise<unknown> {
      return ipcRenderer.invoke("fonts:resolve", resourceIds);
    },
    list(): Promise<unknown> {
      return ipcRenderer.invoke("fonts:list");
    },
    importFont(): Promise<unknown> {
      return ipcRenderer.invoke("fonts:import");
    },
    deleteFont(fontId: string): Promise<unknown> {
      return ipcRenderer.invoke("fonts:delete", fontId);
    },
  },

  codex: {
    getStatus(): Promise<unknown> {
      return ipcRenderer.invoke("codex:get-status");
    },
    listModels(): Promise<unknown> {
      return ipcRenderer.invoke("codex:list-models");
    },
    setBin(path: string | null): Promise<unknown> {
      return ipcRenderer.invoke("codex:set-bin", path);
    },
    selectBin(): Promise<unknown> {
      return ipcRenderer.invoke("codex:select-bin");
    },
    login(): Promise<unknown> {
      return ipcRenderer.invoke("codex:login");
    },
    openInstallPage(): Promise<unknown> {
      return ipcRenderer.invoke("codex:open-install-page");
    },
    getVersion(): Promise<unknown> {
      return ipcRenderer.invoke("codex:get-version");
    },
    updateCli(): Promise<unknown> {
      return ipcRenderer.invoke("codex:update");
    },
    logout(): Promise<{ ok: boolean }> {
      return ipcRenderer.invoke("codex:logout");
    },
    onStatusChange(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("codex:status-changed", listener);
      return () => ipcRenderer.removeListener("codex:status-changed", listener);
    },
  },

  browser: {
    getState: () => ipcRenderer.invoke("browser:get-state"),
    openTab: (request?: unknown) => ipcRenderer.invoke("browser:open-tab", request),
    closeTab: (tabId: string) => ipcRenderer.invoke("browser:close-tab", tabId),
    activateTab: (tabId: string) => ipcRenderer.invoke("browser:activate-tab", tabId),
    navigate: (tabId: string, input: string, engineId?: string) => ipcRenderer.invoke("browser:navigate", tabId, input, engineId),
    goBack: (tabId: string) => ipcRenderer.invoke("browser:go-back", tabId),
    goForward: (tabId: string) => ipcRenderer.invoke("browser:go-forward", tabId),
    reload: (tabId: string) => ipcRenderer.invoke("browser:reload", tabId),
    stop: (tabId: string) => ipcRenderer.invoke("browser:stop", tabId),
    setViewport: (viewport: unknown) => ipcRenderer.invoke("browser:set-viewport", viewport),
    captureSnapshot: () => ipcRenderer.invoke("browser:capture"),
    suggest: (query: string, engineId?: string) => ipcRenderer.invoke("browser:suggest", query, engineId),
    siteIcon: (url: string) => ipcRenderer.invoke("browser:site-icon", url),
    cancelDownload: (downloadId: string) => ipcRenderer.invoke("browser:cancel-download", downloadId),
    openDownload: (downloadId: string) => ipcRenderer.invoke("browser:open-download", downloadId),
    revealDownload: (downloadId: string) => ipcRenderer.invoke("browser:reveal-download", downloadId),
    clearDownloads: () => ipcRenderer.invoke("browser:clear-downloads"),
    onState(handler: (snapshot: unknown) => void): () => void {
      const listener = (_: unknown, snapshot: unknown) => handler(snapshot);
      ipcRenderer.on("browser:state", listener);
      return () => ipcRenderer.removeListener("browser:state", listener);
    },
    onDownloads(handler: (downloads: unknown) => void): () => void {
      const listener = (_: unknown, downloads: unknown) => handler(downloads);
      ipcRenderer.on("browser:downloads", listener);
      return () => ipcRenderer.removeListener("browser:downloads", listener);
    },
    onFocusAddress(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("browser:focus-address", listener);
      return () => ipcRenderer.removeListener("browser:focus-address", listener);
    },
  },

  claude: {
    getStatus(): Promise<unknown> {
      return ipcRenderer.invoke("claude:get-status");
    },
    listModels(): Promise<unknown> {
      return ipcRenderer.invoke("claude:list-models");
    },
    setBin(path: string | null): Promise<unknown> {
      return ipcRenderer.invoke("claude:set-bin", path);
    },
    selectBin(): Promise<unknown> {
      return ipcRenderer.invoke("claude:select-bin");
    },
    openInstallPage(): Promise<unknown> {
      return ipcRenderer.invoke("claude:open-install-page");
    },
    getVersion(): Promise<unknown> {
      return ipcRenderer.invoke("claude:get-version");
    },
    updateCli(): Promise<unknown> {
      return ipcRenderer.invoke("claude:update");
    },
    onStatusChange(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("claude:status-changed", listener);
      return () => ipcRenderer.removeListener("claude:status-changed", listener);
    },
  },

  gemini: {
    getStatus(): Promise<unknown> {
      return ipcRenderer.invoke("gemini:get-status");
    },
    listModels(): Promise<unknown> {
      return ipcRenderer.invoke("gemini:list-models");
    },
    setBin(path: string | null): Promise<unknown> {
      return ipcRenderer.invoke("gemini:set-bin", path);
    },
    selectBin(): Promise<unknown> {
      return ipcRenderer.invoke("gemini:select-bin");
    },
    openInstallPage(): Promise<unknown> {
      return ipcRenderer.invoke("gemini:open-install-page");
    },
    getVersion(): Promise<unknown> {
      return ipcRenderer.invoke("gemini:get-version");
    },
    updateCli(): Promise<unknown> {
      return ipcRenderer.invoke("gemini:update");
    },
    onStatusChange(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("gemini:status-changed", listener);
      return () => ipcRenderer.removeListener("gemini:status-changed", listener);
    },
  },

  sigmaAi: {
    getStatus(): Promise<unknown> {
      return ipcRenderer.invoke("sigma-ai:get-status");
    },
  },

  // AIの利用枠 (AIごとの使用率とリセットの時刻)。会話のコンテキスト使用量は run のイベントで届く。
  aiUsage: {
    get(): Promise<unknown> {
      return ipcRenderer.invoke("ai-usage:get");
    },
    refresh(provider?: string): Promise<unknown> {
      return ipcRenderer.invoke("ai-usage:refresh", provider);
    },
    onChanged(handler: (snapshot: unknown) => void): () => void {
      const listener = (_: unknown, snapshot: unknown) => handler(snapshot);
      ipcRenderer.on("ai-usage:changed", listener);
      return () => ipcRenderer.removeListener("ai-usage:changed", listener);
    },
  },

  aiEdit: {
    getGeneratedImage(runId: string, imageId: string): Promise<{ dataUrl: string | null }> {
      return ipcRenderer.invoke("ai-edit:generated-image", runId, imageId);
    },
    openPdfPreview(source: unknown): Promise<unknown> {
      return ipcRenderer.invoke("ai-edit:pdf-preview-open", source);
    },
    getPdfPreviewPage(previewId: string, pageNumber: number): Promise<unknown> {
      return ipcRenderer.invoke("ai-edit:pdf-preview-page", previewId, pageNumber);
    },
    openPdfPreviewExternally(previewId: string): Promise<{ ok: boolean }> {
      return ipcRenderer.invoke("ai-edit:pdf-preview-open-externally", previewId);
    },
    closePdfPreview(previewId: string): Promise<void> {
      return ipcRenderer.invoke("ai-edit:pdf-preview-close", previewId);
    },
    run(
      payload: unknown,
      onEvent: (event: AiEditEvent) => void,
      onRunId?: (runId: string) => void,
    ): Promise<unknown> {
      const runId = `r${Date.now().toString(36)}-${(runCounter++).toString(36)}`;
      // Handed to the caller synchronously, before the IPC round-trip even
      // starts, so a stop/cancel action taken immediately after calling run()
      // always has a valid runId to pass to cancel().
      onRunId?.(runId);
      const channel = `ai-edit:event:${runId}`;
      const listener = (_: unknown, event: AiEditEvent) => {
        onEvent(event);
      };
      ipcRenderer.on(channel, listener);
      return ipcRenderer.invoke("ai-edit:run", runId, payload).finally(() => {
        ipcRenderer.removeListener(channel, listener);
      });
    },
    cancel(runId: string): Promise<{ ok: boolean; cancelled: boolean }> {
      return ipcRenderer.invoke("ai-edit:cancel", runId);
    },
    listChatRooms(documentIdentityKey?: string): Promise<unknown> {
      return ipcRenderer.invoke("ai-edit:list-chat-rooms", documentIdentityKey);
    },
    saveChatRoom(room: unknown): Promise<unknown> {
      return ipcRenderer.invoke("ai-edit:save-chat-room", room);
    },
    deleteChatRoom(roomId: string): Promise<unknown> {
      return ipcRenderer.invoke("ai-edit:delete-chat-room", roomId);
    },
    deleteChatRoomsForDocument(documentIdentityKey: string): Promise<unknown> {
      return ipcRenderer.invoke("ai-edit:delete-chat-rooms-for-document", documentIdentityKey);
    },
  },

  aiSkillDraft: {
    generate(
      payload: unknown,
      onEvent?: (event: { kind: "delta" | "reasoning"; text: string }) => void,
      onRunId?: (runId: string) => void,
    ): Promise<unknown> {
      const runId = `sd${Date.now().toString(36)}-${(runCounter++).toString(36)}`;
      // 呼び出し側へIPC往復前に同期で渡す。ai-edit.run と同じ理由: run開始直後に停止操作が
      // 来てもcancel()に渡すrunIdが必ずある状態にするため。
      onRunId?.(runId);
      const channel = `ai-skill-draft:event:${runId}`;
      const listener = (_: unknown, event: { kind: "delta" | "reasoning"; text: string }) => {
        onEvent?.(event);
      };
      ipcRenderer.on(channel, listener);
      return ipcRenderer.invoke("ai-skill-draft:generate", runId, payload).finally(() => {
        ipcRenderer.removeListener(channel, listener);
      });
    },
    cancel(runId: string): Promise<{ ok: boolean; cancelled: boolean }> {
      return ipcRenderer.invoke("ai-skill-draft:cancel", runId);
    },
  },

  authoringStyle: {
    read: (workspaceId: string | null) => ipcRenderer.invoke("authoring-style:read", workspaceId),
    save: (input: unknown) => ipcRenderer.invoke("authoring-style:save", input),
    setEnabled: (workspaceId: string | null, enabled: boolean) => ipcRenderer.invoke("authoring-style:set-enabled", workspaceId, enabled),
    setAiSummary: (workspaceId: string | null, enabled: boolean) => ipcRenderer.invoke("authoring-style:set-ai-summary", workspaceId, enabled),
    setAutoApply: (workspaceId: string | null, enabled: boolean) => ipcRenderer.invoke("authoring-style:set-auto-apply", workspaceId, enabled),
    revertAutoChange: (input: unknown) => ipcRenderer.invoke("authoring-style:revert-auto-change", input),
    reset: (workspaceId: string | null) => ipcRenderer.invoke("authoring-style:reset", workspaceId),
    saveLearned: (input: unknown) => ipcRenderer.invoke("authoring-style:save-learned", input),
    review: (workspaceId: string) => ipcRenderer.invoke("authoring-style:review", workspaceId),
    resolvePending: (input: unknown) => ipcRenderer.invoke("authoring-style:resolve-pending", input),
    removeItem: (input: unknown) => ipcRenderer.invoke("authoring-style:remove-item", input),
    setSync: (workspaceId: string | null, enabled: boolean) => ipcRenderer.invoke("authoring-style:set-sync", workspaceId, enabled),
    syncNow: (workspaceId: string | null) => ipcRenderer.invoke("authoring-style:sync-now", workspaceId),
    relinkSync: (workspaceId: string | null) => ipcRenderer.invoke("authoring-style:relink-sync", workspaceId),
    deleteSynced: (workspaceId: string | null) => ipcRenderer.invoke("authoring-style:delete-synced", workspaceId),
    undo: (workspaceId: string) => ipcRenderer.invoke("authoring-style:undo", workspaceId),
    resolveMemberEntries: (input: unknown) => ipcRenderer.invoke("authoring-style:resolve-member-entries", input),
  },
  aiResources: {
    getTree(): Promise<unknown> {
      return ipcRenderer.invoke("ai-resources:get-tree");
    },
    readFile(resourceId: string): Promise<unknown> {
      return ipcRenderer.invoke("ai-resources:read-file", resourceId);
    },
    saveFile(input: unknown): Promise<unknown> {
      return ipcRenderer.invoke("ai-resources:save-file", input);
    },
    saveInstruction(input: unknown): Promise<unknown> {
      return ipcRenderer.invoke("ai-resources:save-instruction", input);
    },
    createSkill(input: unknown): Promise<unknown> {
      return ipcRenderer.invoke("ai-resources:create-skill", input);
    },
    deleteResource(resourceId: string): Promise<unknown> {
      return ipcRenderer.invoke("ai-resources:delete", resourceId);
    },
    setResourceEnabled(resourceId: string, enabled: boolean): Promise<unknown> {
      return ipcRenderer.invoke("ai-resources:set-enabled", resourceId, enabled);
    },
    onChanged(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("ai-resources:changed", listener);
      return () => ipcRenderer.removeListener("ai-resources:changed", listener);
    },
  },

  file: {
    getPendingOpenDocument() {
      return ipcRenderer.invoke("file:get-pending-open-document");
    },
    acknowledgeOpenDocument(id: number): Promise<void> {
      return ipcRenderer.invoke("file:acknowledge-open-document", id);
    },
    createLinkedMaterial(id: number): Promise<unknown> {
      return ipcRenderer.invoke("file:create-linked-material", id);
    },
    onOpenDocumentAvailable(handler: () => void): () => void {
      const listener = () => handler();
      ipcRenderer.on("file:open-document-available", listener);
      return () => ipcRenderer.removeListener("file:open-document-available", listener);
    },
    openSigmaDoc(): Promise<{ filePath: string; data: string } | null> {
      return ipcRenderer.invoke("file:open-sigma-doc");
    },
    openImportDocument(): Promise<{ filePath: string; dataBase64: string } | null> {
      return ipcRenderer.invoke("file:open-import-document");
    },
    openImportOtherDocument(): Promise<{ filePath: string; dataBase64: string } | null> {
      return ipcRenderer.invoke("file:open-import-other-document");
    },
    importPdf(bytes: Uint8Array, onProgress?: (progress: { page: number; pageCount: number }) => void): Promise<unknown> {
      const receive = (_event: unknown, progress: { page: number; pageCount: number }) => onProgress?.(progress);
      ipcRenderer.on("file:import-pdf-progress", receive);
      return ipcRenderer.invoke("file:import-pdf", bytes).finally(() => {
        ipcRenderer.removeListener("file:import-pdf-progress", receive);
      });
    },
    pdfFirstPage(bytes: Uint8Array): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
      return ipcRenderer.invoke("file:pdf-first-page", bytes);
    },
    saveSigmaDoc(payload: { suggestedName?: string; data: string }): Promise<{ filePath: string } | null> {
      return ipcRenderer.invoke("file:save-sigma-doc", payload);
    },
    exportTex(payload: DesktopPageExportPayload) {
      return ipcRenderer.invoke("file:export-tex", payload);
    },
    exportPdf(payload: DesktopPageExportPayload): Promise<{ filePath: string; pageCount: number } | null> {
      return ipcRenderer.invoke("file:export-pdf", payload);
    },
    saveToDownloads(payload: { fileName: string; dataBase64: string }): Promise<{ filePath: string }> {
      return ipcRenderer.invoke("file:save-to-downloads", payload);
    },
    showInFolder(filePath: string): Promise<{ ok: boolean }> {
      return ipcRenderer.invoke("file:show-in-folder", filePath);
    },
  },

  aiRender: {
    getRenderDocument(renderId: string): Promise<unknown> {
      return ipcRenderer.invoke("ai-render:get-document", renderId);
    },
  },

  materials: {
    listMaterials(): Promise<unknown> {
      return ipcRenderer.invoke("materials:list");
    },
    createMaterial(input: unknown): Promise<unknown> {
      return ipcRenderer.invoke("materials:create", input);
    },
    renameMaterial(id: string, name: string): Promise<unknown> {
      return ipcRenderer.invoke("materials:rename", id, name);
    },
    updateMaterialMetadata(id: string, input: unknown): Promise<unknown> {
      return ipcRenderer.invoke("materials:update-metadata", id, input);
    },
    deleteMaterial(id: string): Promise<unknown> {
      return ipcRenderer.invoke("materials:delete", id);
    },
  },

  templates: {
    listTemplates(workspaceId?: string | null): Promise<unknown> {
      return ipcRenderer.invoke("templates:list", workspaceId ?? null);
    },
    createTemplate(input: unknown): Promise<unknown> {
      return ipcRenderer.invoke("templates:create", input);
    },
    renameTemplate(id: string, name: string): Promise<unknown> {
      return ipcRenderer.invoke("templates:rename", id, name);
    },
    deleteTemplate(id: string): Promise<unknown> {
      return ipcRenderer.invoke("templates:delete", id);
    },
    renderThumbnail(document: unknown, profile: unknown): Promise<unknown> {
      return ipcRenderer.invoke("templates:render-thumbnail", document, profile);
    },
  },

  storage: {
    renameDocument: (workspaceId: string, fileId: string, name: string) => ipcRenderer.invoke("shared-catalog:rename-document", workspaceId, fileId, name),
    initializeWorkspace(payload: unknown): Promise<unknown> {
      return ipcRenderer.invoke("storage:initialize-workspace", payload);
    },
    listFiles(): Promise<unknown> {
      return ipcRenderer.invoke("storage:list-files");
    },
    loadDocument(fileId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:load-document", fileId);
    },
    loadDocumentWithRecovery(fileId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:load-document-with-recovery", fileId);
    },
    saveDocument(fileId: string, document: unknown, options: { expectedRevision: number; origin?: "user" | "ai" | "restore-backup" | "tab-switch" | "app-close" }): Promise<unknown> {
      return ipcRenderer.invoke("storage:save-document", fileId, document, options);
    },
    listDocumentVersions(fileId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:list-document-versions", fileId);
    },
    getDocumentVersion(fileId: string, versionId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:get-document-version", fileId, versionId);
    },
    captureDocumentVersion(fileId: string, document: unknown, options: { expectedRevision: number; origin: "user" | "ai" | "restore-backup" | "tab-switch" | "app-close" }): Promise<unknown> {
      return ipcRenderer.invoke("storage:capture-document-version", fileId, document, options);
    },
    createDocument(payload: unknown): Promise<unknown> {
      return ipcRenderer.invoke("storage:create-document", payload);
    },
    createFileFromDocument(payload: unknown): Promise<unknown> {
      return ipcRenderer.invoke("storage:create-file-from-document", payload);
    },
    duplicateFile(fileId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:duplicate-file", fileId);
    },
    deleteFile(fileId: string, options?: { expectedRevision: number }): Promise<unknown> {
      return ipcRenderer.invoke("storage:delete-file", fileId, options);
    },
    saveWorkspace(state: unknown): Promise<unknown> {
      return ipcRenderer.invoke("storage:save-workspace", state);
    },
    getWorkspaceOverview(workspaceId?: string | null): Promise<unknown> {
      return ipcRenderer.invoke("storage:get-workspace-overview", workspaceId);
    },
    createWorkspace(name: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:create-workspace", name);
    },
    renameWorkspace(workspaceId: string, name: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:rename-workspace", workspaceId, name);
    },
    deleteWorkspace(workspaceId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:delete-workspace", workspaceId);
    },
    createFolder(workspaceId: string, name: string, parentFolderId?: string | null): Promise<unknown> {
      return ipcRenderer.invoke("storage:create-folder", workspaceId, name, parentFolderId);
    },
    updateFolder(workspaceId: string, folderId: string, patch: unknown): Promise<unknown> {
      return ipcRenderer.invoke("storage:update-folder", workspaceId, folderId, patch);
    },
    deleteFolder(workspaceId: string, folderId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:delete-folder", workspaceId, folderId);
    },
    moveFileToFolder(workspaceId: string, fileId: string, folderId?: string | null): Promise<unknown> {
      return ipcRenderer.invoke("storage:move-file-to-folder", workspaceId, fileId, folderId);
    },
    moveFileToWorkspace(fileId: string, targetWorkspaceId: string, folderId?: string | null): Promise<unknown> {
      return ipcRenderer.invoke("storage:move-file-to-workspace", fileId, targetWorkspaceId, folderId);
    },
    getDataDir(): Promise<{ path: string }> {
      return ipcRenderer.invoke("storage:get-data-dir");
    },
    listMcpEditProposals(rawOptions?: unknown): Promise<unknown> {
      return ipcRenderer.invoke("storage:list-mcp-edit-proposals", rawOptions);
    },
    beginMcpProposalRun(roomId: string, fileId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:begin-mcp-proposal-run", roomId, fileId);
    },
    completeMcpProposalRun(snapshotId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:complete-mcp-proposal-run", snapshotId);
    },
    rollbackMcpProposalRun(snapshotId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:rollback-mcp-proposal-run", snapshotId);
    },
    approveMcpEditProposal(proposalId: string, options?: { force?: boolean }): Promise<unknown> {
      return ipcRenderer.invoke("storage:approve-mcp-edit-proposal", proposalId, options);
    },
    approveMcpEditProposals(proposalIds: string[], options?: { force?: boolean }): Promise<unknown> {
      return ipcRenderer.invoke("storage:approve-mcp-edit-proposals", proposalIds, options);
    },
    rejectMcpEditProposal(proposalId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:reject-mcp-edit-proposal", proposalId);
    },
    rejectMcpEditProposals(proposalIds: string[], reason?: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:reject-mcp-edit-proposals", { proposalIds, reason });
    },
    rebaseMcpEditProposal(proposalId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:rebase-mcp-edit-proposal", proposalId);
    },
    restoreMcpEditProposal(proposalId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:restore-mcp-edit-proposal", proposalId);
    },
    revertMcpEditProposal(proposalId: string): Promise<unknown> {
      return ipcRenderer.invoke("storage:revert-mcp-edit-proposal", proposalId);
    },
    markMcpEditProposalsReverted(proposalIds: string[]): Promise<unknown> {
      return ipcRenderer.invoke("storage:mark-mcp-edit-proposals-reverted", proposalIds);
    },
    markMcpEditProposalsReapplied(proposalIds: string[]): Promise<unknown> {
      return ipcRenderer.invoke("storage:mark-mcp-edit-proposals-reapplied", proposalIds);
    },
    onChange(handler: (event: unknown) => void): () => void {
      const listener = (_: unknown, event: unknown) => handler(event);
      ipcRenderer.on("storage:changed", listener);
      return () => ipcRenderer.removeListener("storage:changed", listener);
    },
  },

  workspaceSearch: {
    setQuery: (sessionId: string, queryId: number, query: string) => ipcRenderer.invoke("workspace-search:query", sessionId, queryId, query),
    close: (sessionId: string) => ipcRenderer.invoke("workspace-search:close", sessionId),
    onUpdate(handler: (update: unknown) => void) {
      const listener = (_: unknown, update: unknown) => handler(update);
      ipcRenderer.on("workspace-search:update", listener);
      return () => ipcRenderer.removeListener("workspace-search:update", listener);
    },
  },

  workspacePreview: {
    loadSharedDocument(fileId: string, options?: { assets?: boolean }) { return ipcRenderer.invoke("workspace-preview:shared-document", fileId, options); },
  },

  onMenuAction(handler: (action: string) => void): () => void {
    const listener = (_: unknown, action: string) => handler(action);
    ipcRenderer.on("menu:action", listener);
    return () => ipcRenderer.removeListener("menu:action", listener);
  },
};

contextBridge.exposeInMainWorld("desktopAPI", desktopAPI);

/** 公式プラグインの取得・有効化。権限と署名の検査はすべてホスト側で行う。 */
contextBridge.exposeInMainWorld("sigmaPlugins", {
  status: () => ipcRenderer.invoke("official-plugins:status"),
  check: () => ipcRenderer.invoke("official-plugins:check"),
  install: (id: string) => ipcRenderer.invoke("official-plugins:install", id),
  setEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke("official-plugins:enabled", id, enabled),
  setAutoUpdate: (enabled: boolean) => ipcRenderer.invoke("official-plugins:auto-update", enabled),
  onChange: (listener: (status: unknown) => void) => {
    const receive = (_event: unknown, status: unknown) => listener(status);
    ipcRenderer.on("official-plugins:change", receive);
    return () => ipcRenderer.removeListener("official-plugins:change", receive);
  },
});

/** 拡張機能のメニュー。描画側が渡せるのは拡張機能と項目の id だけで、実行内容はホストが決める。 */
contextBridge.exposeInMainWorld("sigmaExtensions", {
  menu: () => ipcRenderer.invoke("extensions:menu"),
  run: (extensionId: string, itemId: string) => ipcRenderer.invoke("extensions:run", extensionId, itemId),
  openFolderResult: (jobId: string, target: "folder" | "report") => ipcRenderer.invoke("extensions:open-folder-result", jobId, target),
  onFolderProgress: (listener: (progress: unknown) => void) => {
    const receive = (_event: unknown, progress: unknown) => listener(progress);
    ipcRenderer.on("extensions:folder-progress", receive);
    return () => ipcRenderer.removeListener("extensions:folder-progress", receive);
  },
  onMenuChange: (listener: (groups: unknown) => void) => {
    const receive = (_event: unknown, groups: unknown) => listener(groups);
    ipcRenderer.on("extensions:menu-change", receive);
    return () => ipcRenderer.removeListener("extensions:menu-change", receive);
  },
});

/** 書体メニュー用。追加フォントと、このPCの書体の名前の一覧を返す (書体の中身は渡さない)。 */
contextBridge.exposeInMainWorld("sigmaLocalFonts", {
  list: () => ipcRenderer.invoke("local-fonts:list"),
});

export type DesktopAPI = typeof desktopAPI;
