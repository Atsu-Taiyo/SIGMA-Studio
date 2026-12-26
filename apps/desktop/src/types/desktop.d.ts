import type { AiEditReference } from "@/lib/ai/ai-edit-reference";
import type { AiProvider } from "@/lib/ai/ai-providers";
import type { AiPermissionMode } from "@/lib/ai/ai-permission-mode";
import type { AiContextUsage, AiUsageSnapshot } from "@/lib/ai/ai-usage";
import type { AiImageAnnotation } from "@/lib/ai/ai-image-annotations";
import type { AiEditPlanStep, AiEditRunEvent, AiEditRunResult } from "@/lib/ai/ai-edit-runtime";
import type { AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import type { AiAppliedDocumentDiff } from "@/lib/ai/applied-document-diff";
import type { ProposalMergeBasis, ProposalMergeReport } from "@/lib/ai/proposal-merge-basis";
import type { NewDocumentPageSetup, OutputProfileName, SigmaDocument } from "@/features/document";
import type { LedgerSchemaFailure } from "@/lib/library-schema";
import type { SigmaDocumentRecoveryIssue, SigmaDocumentSchemaFailure } from "@/lib/sigma-doc-schema";
import type { MaterialContent, MaterialItem } from "@/types/material";
import type { TemplateItem } from "@/types/template";
import type { DocumentVersion, DocumentVersionMetadata, DocumentVersionOrigin } from "@/lib/document-version-history";
import type { WorkspaceLayoutV2 } from "@/lib/workspace-tab-groups";

export interface DesktopAiEditChatAttachmentSummary {
  id: string;
  name: string;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  fileSize: number | null;
  dataUrl?: string | null;
  sourceReferenceKey?: string | null;
  /** 画像の中の場所を指したコメント。履歴では元の画像に同じ印を重ねて見せる。 */
  annotations?: AiImageAnnotation[] | null;
}

export interface DesktopAiEditChatMentionedDocumentSummary {
  id: string;
  fileId: string;
  title: string;
  documentPath: string;
  revision: number;
}

export interface DesktopAiEditChatUserTurn {
  id: string;
  role: "user";
  documentIdentityKey: string;
  instruction: string;
  references: AiEditReference[];
  attachments: DesktopAiEditChatAttachmentSummary[];
  mentionedDocuments: DesktopAiEditChatMentionedDocumentSummary[];
  timestamp: number;
}

export interface DesktopAiEditChatAssistantTurn {
  id: string;
  role: "assistant";
  documentIdentityKey: string;
  references: AiEditReference[];
  events: AiEditRunEvent[];
  streamText: string;
  reasoningText: string;
  planSteps: AiEditPlanStep[];
  planExplanation: string | null;
  startedAt: number;
  endedAt: number | null;
  isRunning: boolean;
  result: AiEditRunResult | null;
  targetId: string | null;
  error: string | null;
  applied: boolean;
  dismissed: boolean;
  restored?: boolean;
}

export type DesktopAiEditChatTurn = DesktopAiEditChatUserTurn | DesktopAiEditChatAssistantTurn;

export interface DesktopAiEditChatRoom {
  version: 1;
  id: string;
  documentIdentityKey: string;
  title: string;
  agentThreadId: string | null;
  // The AI provider this conversation is bound to, captured from its first run.
  // Follow-up messages reuse it (only reasoning effort stays adjustable) so a
  // thread never switches providers mid-conversation. Undefined for rooms that
  // predate this field / have not run yet.
  provider?: AiProvider;
  /** この会話のコンテキスト使用量 (最後の応答の時点)。AI が知らせた会話にだけ付く。 */
  contextUsage?: AiContextUsage;
  createdAt: string;
  updatedAt: string;
  turns: DesktopAiEditChatTurn[];
}

export type DesktopAiEditChatRoomSaveResult =
  | { ok: true; room: DesktopAiEditChatRoom }
  | { ok: false; error: string };

export type DesktopPdfPreviewFailure = "missing" | "password" | "invalid" | "failed";

/** 送る前の PDF は中身を渡し、送った後は会話に残した PDF を指す。 */
export type DesktopPdfPreviewSource =
  | { kind: "draft"; name: string; bytes: Uint8Array }
  | { kind: "sent"; name: string; roomId: string; attachmentId: string; fileSize: number | null };

export interface DesktopAiEditAPI {
  getGeneratedImage?(runId: string, imageId: string): Promise<{ dataUrl: string | null }>;

  /** 添付した PDF をアプリの中で見る。使い終えたら必ず closePdfPreview を呼ぶ。 */
  openPdfPreview?(source: DesktopPdfPreviewSource): Promise<{ ok: true; previewId: string } | { ok: false; reason: DesktopPdfPreviewFailure }>;
  getPdfPreviewPage?(previewId: string, pageNumber: number): Promise<
    | { ok: true; bytes: Uint8Array; mimeType: string; pageCount: number }
    | { ok: false; reason: DesktopPdfPreviewFailure }
  >;
  openPdfPreviewExternally?(previewId: string): Promise<{ ok: boolean }>;
  closePdfPreview?(previewId: string): Promise<void>;

  run(
    payload: unknown,
    onEvent: (event: unknown) => void,
    /** Invoked synchronously with the IPC-level runId before run() resolves, so a caller can cancel this specific run later. */
    onRunId?: (runId: string) => void,
  ): Promise<unknown>;
  /** Requests cancellation of an in-flight run started via run()'s onRunId callback. */
  cancel?(runId: string): Promise<{ ok: boolean; cancelled: boolean }>;
  listChatRooms?(documentIdentityKey?: string): Promise<DesktopAiEditChatRoom[]>;
  saveChatRoom?(room: DesktopAiEditChatRoom): Promise<DesktopAiEditChatRoomSaveResult>;
  deleteChatRoom?(roomId: string): Promise<DesktopStorageResult>;
  deleteChatRoomsForDocument?(documentIdentityKey: string): Promise<DesktopStorageResult & { deletedRoomIds?: string[] }>;
}

export interface DesktopSettingsAPI {
  get(): Promise<{
    commandShortcuts?: unknown;
    customCommands?: unknown;
    hasCommandShortcuts?: boolean;
    hasCustomCommands?: boolean;
    aiAutoApplyVerifiedProposals?: boolean;
    /** AIの権限 (読み取りのみ / 承認を求める / 自動で適用)。lib/ai/ai-permission-mode.ts。 */
    aiPermissionMode?: AiPermissionMode;
    aiWebSearchEnabled?: boolean;
    /** サブエージェントの設定。既定値を解決した完全な形で返る。 */
    aiSubagents?: import("@/lib/ai/subagent-settings").AiSubagentSettings;
    /** UIの表示言語。settings.jsonが正本。未設定はnullで、レンダラ側のOSロケール検出に委ねる。 */
    uiLocale?: "ja" | "en" | null;
  }>;
  setCommandShortcuts(value: unknown): Promise<DesktopStorageResult>;
  setCustomCommands(value: unknown): Promise<DesktopStorageResult>;
  setCommandConfig(value: {
    commandShortcuts?: unknown;
    customCommands?: unknown;
  }): Promise<DesktopStorageResult>;
  /** MCPサーバーが検証済みと報告した pending 提案を、baseRevisionが現在と一致する場合に限り自動承認する。既定false。 */
  setAiAutoApplyVerifiedProposals?(value: boolean): Promise<DesktopStorageResult>;
  /** AIの権限を選ぶ。読み取りのみ・自動承認の 2 つの設定を 1 度にそろえる。 */
  setAiPermissionMode?(value: AiPermissionMode): Promise<DesktopStorageResult>;
  /** AIエージェント (Codex/Claude/Antigravity) にWeb検索を許可する。既定true (未設定は有効扱い)。 */
  setAiWebSearchEnabled?(value: boolean): Promise<DesktopStorageResult>;
  /**
   * AIエージェントがサブエージェントを使う設定 (全体・深さ・同時に動かす数・AIごと) を保存する。
   * 範囲外の値は丸められ、実際に保存された設定が aiSubagents で返る。
   */
  setAiSubagents?(
    value: import("@/lib/ai/subagent-settings").AiSubagentSettings,
  ): Promise<DesktopStorageResult & { aiSubagents?: import("@/lib/ai/subagent-settings").AiSubagentSettings }>;
  /** UIの表示言語。既定(ja)を渡すとキーごと削除される。 */
  setUiLocale?(value: "ja" | "en"): Promise<DesktopStorageResult>;
  /** 表示言語がまだ settings.json に無いときだけ書く。返る uiLocale が実際に保存されている言語。 */
  initUiLocale?(value: "ja" | "en"): Promise<{ ok: boolean; uiLocale?: "ja" | "en"; error?: string }>;
  /** MCPの update_ai_settings tool等、他プロセス(MCPサーバー)からsettings.jsonが書き換えられた
   * ときにmainがfs.watch経由で検知して通知する。開いている設定画面の値を再取得させる用途。 */
  onAiSettingsChanged?(handler: () => void): () => void;
  /** アカウントの同期で、ほかの端末の表示言語・ショートカットが settings.json に入ったとき。開いている画面に読み直させる。 */
  onSynced?(handler: () => void): () => void;
}

export interface DesktopCustomFont {
  id: string;
  displayName: string;
  fileName: string;
  cssFamily: string;
  importedAt: string;
  url: string;
}

export interface DesktopFontsResult extends DesktopStorageResult {
  fonts: DesktopCustomFont[];
  canceled?: boolean;
}

export interface DesktopFontsAPI {
  resolve?(resourceIds: string[]): Promise<{ resources: Record<string, string>; missing: string[] }>;
  list(): Promise<DesktopFontsResult>;
  importFont(): Promise<DesktopFontsResult>;
  deleteFont(fontId: string): Promise<DesktopFontsResult>;
}

export type DesktopAiResourceProvider = "codex" | "claude" | "antigravity";
export type DesktopAiResourceKind = "instruction" | "skill";
export type DesktopAiResourceLoadMode = "always" | "auto" | "manual";

export interface DesktopAiResourceManifestEntry {
  id: string;
  kind: DesktopAiResourceKind;
  title: string;
  sourcePath: string;
  enabled: boolean;
  providers: DesktopAiResourceProvider[];
  loadMode: DesktopAiResourceLoadMode;
  description: string;
  tags: string[];
  /** null/undefined = グローバル(すべてのワークスペースで使用)。文字列 = そのワークスペースIDだけに適用。
   * skill・instruction のどちらもワークスペーススコープを持ちうる(2層: グローバル/ワークスペース)。 */
  workspaceId?: string | null;
  origin?: "official";
  bundledHash?: string;
  bundledTitle?: string;
  bundledDescription?: string;
  officialState?: "managed" | "modified";
  updatedAt: string;
}

export interface DesktopAiResourceTree {
  sourceRoot: string;
  codexRuntimeRoot: string;
  claudeRuntimeRoot: string;
  geminiRuntimeRoot: string;
  resources: DesktopAiResourceManifestEntry[];
}

export interface DesktopAiResourceFile {
  resource: DesktopAiResourceManifestEntry;
  content: string;
}

export interface DesktopAiResourcesAPI {
  getTree(): Promise<DesktopAiResourceTree>;
  readFile(resourceId: string): Promise<DesktopAiResourceFile>;
  saveFile(input: {
    resourceId: string;
    content: string;
    patch?: Partial<Pick<DesktopAiResourceManifestEntry, "title" | "description" | "enabled">>;
  }): Promise<DesktopAiResourceFile>;
  /** 「AIへの指示」の保存。ワークスペース指示は初回保存まで存在しないため、なければ新規作成する。 */
  saveInstruction(input: { workspaceId?: string | null; content: string }): Promise<DesktopAiResourceFile>;
  /** workspaceId省略/null = グローバルskill。指定時はそのワークスペース専用skillを作る。 */
  createSkill(input?: { name?: string; workspaceId?: string | null }): Promise<DesktopAiResourceFile>;
  deleteResource(resourceId: string): Promise<DesktopStorageResult>;
  /** リスト上の有効/無効スイッチ用の軽量トグル(本文には触れない)。 */
  setResourceEnabled(resourceId: string, enabled: boolean): Promise<DesktopAiResourceManifestEntry>;
  /** MCPの save_ai_resource/delete_ai_resource tool等、他プロセス(MCPサーバー)からリソースが
   * 変更されたときにmainがfs.watch経由で検知して通知する。開いているダイアログの再取得用途。 */
  onChanged(handler: () => void): () => void;
}

// electron/ai-skill-draft.ts の AiSkillDraftRequest/Result をミラーした型。スキル編集画面
// (AiSettingsDialog.tsx の SkillEditor)の「AIで下書き」用、ツールなしの一回きりの生成呼び出し。
export interface DesktopAiSkillDraftContext {
  title: string;
  description: string;
  /** 既存のスキル本文。空文字なら新規作成として扱う。 */
  currentContent: string;
  /** `frameDrawing` のチャットで、これまでにユーザーが出した要望 (古い順)。 */
  history?: string[];
}

export interface DesktopAiSkillDraftRequest {
  provider: AiProvider;
  prompt: string;
  context: DesktopAiSkillDraftContext;
  /** 省略はスキル本文。`frameDrawing` は問題・箱の枠線の絵 (SVG)。`currentContent` は改訂元の SVG。 */
  purpose?: "skill" | "frameDrawing";
  /** `frameDrawing`: 何の枠か。省略は問題。 */
  frameTarget?: "problem" | "box";
  /** 使うモデル。省略は各プロバイダの既定。 */
  model?: string;
  /** 推論の強さ。省略は各プロバイダの既定。 */
  reasoningEffort?: string;
}

export type DesktopAiSkillDraftResult =
  | {
      ok: true;
      text: string;
      /** `frameDrawing`: SVG に添えて返ってきた一言。 */
      message?: string;
    }
  | {
      ok: false;
      error: string;
      /** `frameDrawing`: 絵は無かったが、モデルが文章で返した内容。 */
      message?: string;
    };

/**
 * ストリーミング中に届く進捗イベント。`delta` は返答の断片、`reasoning` は思考の断片
 * (思考の本文を出すプロバイダだけ)。
 */
export interface DesktopAiSkillDraftEvent {
  kind: "delta" | "reasoning";
  text: string;
}

export interface DesktopAiSkillDraftAPI {
  /**
   * onEvent: 生成中のテキスト断片をリアルタイムで受け取る(内容欄への逐次反映用)。
   * onRunId: IPC往復が始まる前に同期で呼ばれ、cancel()に渡すrunIdを渡す(aiEdit.runと同じ形)。
   * 戻り値は完了後の最終確定結果(サニタイズ済みテキスト)。
   */
  generate(
    request: DesktopAiSkillDraftRequest,
    onEvent?: (event: DesktopAiSkillDraftEvent) => void,
    onRunId?: (runId: string) => void,
  ): Promise<DesktopAiSkillDraftResult>;
  cancel(runId: string): Promise<{ ok: boolean; cancelled: boolean }>;
}

/** 公開サイトのリンクの配り元。`url` は教材の URL (形の誤ったリンクでは空)、`host` は見せるホスト名 (分からなければ空)。 */
export interface DesktopMaterialLinkSource {
  url: string;
  host: string;
}

/**
 * OS やリンクから届いた、開く教材。
 * - `source` が無いもの: OS から開いたファイル。`data` は中身、`error` は読めなかった理由。
 * - `source` があるもの: 公開サイトのリンク (`sigma-studio://open?url=…`)。`filePath` は URL の最後のファイル名。
 *   `ready` なら main が取って確かめた教材があり、今の教材を保存した後に `file.createLinkedMaterial(id)` で main が
 *   このPCに作る (教材の中身は renderer に渡さない)。`error` は `MaterialLinkFailure`。
 */
export type DesktopExternalDocument =
  | ({ id: number; filePath: string; source?: never; ready?: never } & (
    | { data: string; error?: never }
    | { error: string; data?: never }
  ))
  | ({ id: number; filePath: string; source: DesktopMaterialLinkSource; data?: never } & (
    | { ready: true; error?: never }
    | { error: string; ready?: never }
  ));

export interface DesktopPageExportPayload {
  texPreamble?: string;
  /** TeXの式を、教材のマクロを展開して書き、定義は書かない。紙面に出ていない内容が教材に残るとき (`hidesContent`) に渡す。 */
  texExpandMacros?: boolean;
  suggestedName?: string;
  surfaceId: string;
  revision: number;
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
}

export interface DesktopFileAPI {
  getPendingOpenDocument?(): Promise<DesktopExternalDocument | null>;
  acknowledgeOpenDocument?(id: number): Promise<void>;
  /**
   * 公開サイトのリンクの教材 (`ready` の `DesktopExternalDocument`) を、main がこのPCだけの個人用ワークスペースに作る。
   * 共有しているワークスペースが既定でも、共有には作らない。同じ id で二度頼んでも1つだけ作る。
   */
  createLinkedMaterial?(id: number): Promise<DesktopFileCreateResult>;
  onOpenDocumentAvailable?(handler: () => void): () => void;
  openSigmaDoc(): Promise<{ filePath: string; data: string } | null>;
  openImportDocument?(): Promise<{ filePath: string; dataBase64: string } | null>;
  openImportOtherDocument?(): Promise<{ filePath: string; dataBase64: string } | null>;
  /** PDF を読み、ページごとの文字と図を返す (`PdfImportResult`)。描画側で形を検査してから使う。 */
  importPdf?(bytes: Uint8Array, onProgress?: (progress: { page: number; pageCount: number }) => void): Promise<unknown>;
  /** PDF の1ページ目の絵。取り込む前に見せる。描けない PDF では null。 */
  pdfFirstPage?(bytes: Uint8Array): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  saveSigmaDoc(payload: { suggestedName?: string; data: string }): Promise<{ filePath: string } | null>;
  exportTex?: DesktopFileAPI["exportPdf"];
  exportPdf?(payload: DesktopPageExportPayload): Promise<{ filePath: string; pageCount: number } | null>;
  /**
   * ダウンロードフォルダへそのまま書き出す。拡張子は main 側の許可リストで縛られている。
   * 名前が衝突したら `-2` を足すので、既存ファイルを上書きすることはない。
   */
  saveToDownloads?(payload: { fileName: string; dataBase64: string }): Promise<{ filePath: string }>;
  showInFolder?(filePath: string): Promise<{ ok: boolean }>;
}

export interface DesktopAiRenderAPI {
  getRenderDocument(renderId: string): Promise<SigmaDocument | null>;
}

export interface DesktopMaterialsAPI {
  listMaterials(): Promise<MaterialItem[]>;
  createMaterial(input: { name: string; content: MaterialContent } & Pick<MaterialItem, "description" | "tags" | "usage" | "visualConcepts" | "transformPolicy" | "ports">): Promise<MaterialItem>;
  renameMaterial(id: string, name: string): Promise<MaterialItem>;
  updateMaterialMetadata(id: string, input: Partial<Pick<MaterialItem, "name" | "description" | "tags" | "usage" | "visualConcepts" | "transformPolicy" | "ports" | "content">>): Promise<MaterialItem>;
  deleteMaterial(id: string): Promise<DesktopStorageResult>;
}

export interface DesktopTemplatesAPI {
  listTemplates(workspaceId?: string | null): Promise<TemplateItem[]>;
  createTemplate(input: { workspaceId: string; name: string; document: SigmaDocument }): Promise<TemplateItem>;
  renameTemplate(id: string, name: string): Promise<TemplateItem>;
  deleteTemplate(id: string): Promise<DesktopStorageResult>;
  /**
   * The top half of the document's first page as a PNG data URL, drawn in a hidden window so the app's
   * window stays responsive. `null` when it could not be drawn.
   */
  renderThumbnail?(document: SigmaDocument, profile: OutputProfileName): Promise<string | null>;
}

export interface DesktopCodexStatus {
  available: boolean;
  running: boolean;
  loggedIn: boolean;
  codexHome: string;
  codexBin: string;
  configuredCodexBin: string | null;
  account: {
    type: string;
    email?: string;
    planType?: string;
  } | null;
  error: string | null;
  /** 見つかったが古すぎて使えない Codex CLI の版。古い main プロセスは送らない。 */
  outdatedVersion?: string | null;
}

export interface DesktopAiReasoningEffortOption {
  id: string;
  description?: string;
}

/** A model currently advertised by the installed provider runtime. */
export interface DesktopAiModelOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: DesktopAiReasoningEffortOption[];
}

export interface DesktopAiModelCatalog {
  models: DesktopAiModelOption[];
}

export type DesktopCodexLoginResult =
  | {
      ok: true;
      authUrl?: string;
      loginId?: string;
    }
  | {
      ok: false;
      error: string;
    };

/** アプリの中から AI の CLI を更新した結果 (`electron/cli-update.ts`)。 */
export interface DesktopCliUpdateResult {
  ok: boolean;
  previousVersion: string | null;
  currentVersion: string | null;
  updated: boolean;
  output: string;
  error: string | null;
}

/** AI の CLI の版の表示と更新。どの CLI も同じ形。 */
export interface DesktopCliUpdateAPI {
  /** いまの版。CLI が見つからない・読めないときは null。 */
  getVersion?(): Promise<string | null>;
  /** CLI 自身の `update` を走らせる。AI の実行中は断る。 */
  updateCli?(): Promise<DesktopCliUpdateResult>;
}

export interface DesktopCodexAPI extends DesktopCliUpdateAPI {
  getStatus(): Promise<DesktopCodexStatus>;
  listModels?(): Promise<DesktopAiModelCatalog>;
  setBin(path: string | null): Promise<DesktopCodexStatus>;
  selectBin(): Promise<{ canceled: true } | { canceled: false; status: DesktopCodexStatus }>;
  login(): Promise<DesktopCodexLoginResult>;
  openInstallPage(): Promise<{ ok: boolean; error?: string }>;
  logout(): Promise<{ ok: boolean }>;
  onStatusChange(handler: () => void): () => void;
}

export interface DesktopClaudeStatus {
  available: boolean;
  running: boolean;
  loggedIn: boolean;
  claudeBin: string;
  configuredClaudeBin: string | null;
  account: {
    apiKeySource: string;
  } | null;
  error: string | null;
}

export interface DesktopClaudeAPI extends DesktopCliUpdateAPI {
  getStatus(): Promise<DesktopClaudeStatus>;
  listModels?(): Promise<DesktopAiModelCatalog>;
  setBin(path: string | null): Promise<DesktopClaudeStatus>;
  selectBin(): Promise<{ canceled: true } | { canceled: false; status: DesktopClaudeStatus }>;
  openInstallPage(): Promise<{ ok: boolean; error?: string }>;
  onStatusChange(handler: () => void): () => void;
}

export interface DesktopGeminiStatus {
  available: boolean;
  loggedIn: boolean;
  geminiBin: string;
  configuredGeminiBin: string | null;
  account: {
    type: string;
  } | null;
  error: string | null;
}

/** 内蔵AI (SIGMA AI) の状態。CLI もログインも無く、接続先と実行環境が揃っているかだけを返す。 */
export interface DesktopSigmaAiStatus {
  available: boolean;
  loggedIn: boolean;
  model: string;
  modelLabel: string;
  unavailableReason: "gateway" | "runtime" | "node" | "plan" | null;
  error: string | null;
}

/** AIの利用枠 (AIごとの使用率とリセットの時刻)。値は main が各 AI から受け取ったもの。 */
export interface DesktopAiUsageAPI {
  /** 覚えている値をすぐ返す (問い合わせない)。 */
  get(): Promise<AiUsageSnapshot>;
  /** AI に問い合わせてから返す。provider を省くと、問い合わせられる AI すべて。 */
  refresh(provider?: AiProvider): Promise<AiUsageSnapshot>;
  onChanged(handler: (snapshot: AiUsageSnapshot) => void): () => void;
}

export interface DesktopSigmaAiAPI {
  getStatus(): Promise<DesktopSigmaAiStatus>;
}

export interface DesktopGeminiAPI extends DesktopCliUpdateAPI {
  getStatus(): Promise<DesktopGeminiStatus>;
  listModels?(): Promise<DesktopAiModelCatalog>;
  setBin(path: string | null): Promise<DesktopGeminiStatus>;
  selectBin(): Promise<{ canceled: true } | { canceled: false; status: DesktopGeminiStatus }>;
  openInstallPage(): Promise<{ ok: boolean; error?: string }>;
  onStatusChange(handler: () => void): () => void;
}

export interface DesktopShellAPI {
  openExternal(url: string): Promise<{ ok: boolean; error?: string }>;
}

export interface DesktopAppInfo {
  version: string;
  releaseUrl: string;
}

export interface DesktopEditorPreferences {
  /** 最後に選んだ書体。 */
  fontFamily: string | null;
  /** 設定画面で決めた既定の書体の保存値。決めていなければ null (`lib/default-font-preference.ts` が解釈する)。 */
  defaultFontFamily?: string | null;
}

export interface DesktopEditorPreferencesSaveResult extends DesktopStorageResult {
  preferences: DesktopEditorPreferences;
}

/** 画面の一部を撮る要求。座標はウィンドウ内容の左上を原点にした CSS px。 */
export interface DesktopCaptureRegionRequest {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 出力の長辺の上限 (px)。省略時は取得した解像度のまま。 */
  maxDimension?: number;
}

export interface DesktopCaptureRegionResult {
  png: Uint8Array;
  width: number;
  height: number;
}

export interface DesktopAppAPI {
  getInfo(): Promise<DesktopAppInfo>;
  openLatestReleasePage(): Promise<{ ok: boolean; error?: string }>;
  getEditorPreferences?(): Promise<DesktopEditorPreferences>;
  /**
   * `newDocumentPageSetup` は直前に開いていた教材の用紙設定。新しい空の教材が引き継ぐ
   * (main が正規化して覚える。`null` で忘れる)。
   */
  saveEditorPreferences?(preferences: {
    fontFamily?: string | null;
    /** `null` で、設定を触っていない状態に戻す。 */
    defaultFontFamily?: string | null;
    newDocumentPageSetup?: NewDocumentPageSetup | null;
  }): Promise<DesktopEditorPreferencesSaveResult>;
  onCloseRequested?(handler: () => void): () => void;
  acknowledgeCloseRequest?(): Promise<boolean>;
  notifyCloseReady?(): Promise<boolean>;
  cancelCloseRequest?(): Promise<boolean>;
  /** 描画済みの画面の一部をPNGで返す。撮れなかったときは null。 */
  captureRegion?(request: DesktopCaptureRegionRequest): Promise<DesktopCaptureRegionResult | null>;
  /** ウィンドウが隠れていても描画を続けさせるか。呼ぶのは `lib/keep-window-drawing.ts` だけ。 */
  keepDrawing?(keep: boolean): Promise<void>;
}

export type DesktopUpdatePhase =
  | "idle"
  | "checking"
  | "not-available"
  | "available"
  | "downloading"
  | "downloaded"
  | "error";

export interface DesktopUpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface DesktopUpdateState {
  phase: DesktopUpdatePhase;
  currentVersion: string;
  releaseUrl: string;
  supported: boolean;
  availableVersion?: string;
  releaseName?: string | null;
  releaseDate?: string;
  progress?: DesktopUpdateProgress;
  error?: string;
}

export interface DesktopUpdaterAPI {
  getStatus(): Promise<DesktopUpdateState>;
  checkForUpdates(): Promise<DesktopUpdateState>;
  downloadUpdate(): Promise<DesktopUpdateState>;
  quitAndInstall(): Promise<{ ok: true } | { ok: false; error: string }>;
  onStatusChange(handler: (status: DesktopUpdateState) => void): () => void;
}

export type DesktopInputSourceSwitchResult =
  | { ok: true; platform: NodeJS.Platform; restoreToken?: string }
  | { ok: false; error: string; platform: NodeJS.Platform; skipped?: boolean };

export type DesktopInputSourceRestoreResult =
  | { ok: true; platform: NodeJS.Platform; restored: boolean }
  | { ok: false; error: string; platform: NodeJS.Platform; skipped?: boolean };

export interface DesktopInputSourceAPI {
  switchToAscii(): Promise<DesktopInputSourceSwitchResult>;
  restore(restoreToken: string): Promise<DesktopInputSourceRestoreResult>;
}

export interface DesktopDocumentMetadata {
  sharingPending?: boolean;
  sharing?: import("@/lib/runtime/shared-catalog").LibrarySharingMetadata;
  fileId: string;
  workspaceId: string;
  folderId: string | null;
  docId: string;
  title: string;
  documentPath?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface DesktopWorkspaceState {
  openFileIds: string[];
  activeFileId: string;
  layout?: WorkspaceLayoutV2;
}

export interface DesktopStorageResult {
  ok: boolean;
  metadata?: DesktopDocumentMetadata;
  error?: string;
  /** saveDocument の楽観ロック失敗時のみ: "revision-mismatch"。 */
  code?: "revision-mismatch";
  /** code === "revision-mismatch" のとき、実際に格納されていた revision。 */
  currentRevision?: number;
  /** saveDocument 成功時のみ: 保存直後のファイル revision。 */
  revision?: number;
  /** 通常保存に伴うバージョン履歴の記録有無。 */
  versionCaptured?: boolean;
  /** 正本保存は成功したが、履歴サイドカー記録だけが失敗した場合の詳細。 */
  versionCaptureError?: string;
  /** 正本削除は成功したが、履歴サイドカー掃除だけが失敗した場合の詳細。 */
  versionCleanupError?: string;
}

export type DesktopStorageChangeEvent =
  | {
      type: "documentVersion";
      fileId: string;
      change: "captured" | "pruned";
      timestamp: number;
    }
  | {
      type: "document";
      fileId: string;
      change: "changed" | "deleted";
      timestamp: number;
      /**
       * 検証済み提案の自動承認による変更なら、その承認を1手のundoへ関連付けるID群と、その保存で書いた
       * 中身の指紋 (`wholeDocumentFingerprint`)。読んだ版の指紋が一致したときだけ自分の操作とみなす。
       */
      autoAppliedWrite?: { proposalIds: string[]; contentFingerprint: string };
    }
  | {
      type: "workspace";
      timestamp: number;
    }
  | {
      type: "library";
      timestamp: number;
    }
  | {
      type: "watcher";
      scope: "documents" | "library" | "mcpProposal";
      change: "failed" | "recovered";
      timestamp: number;
    }
  | {
      type: "mcpProposal";
      proposalId?: string;
      change: "changed";
      timestamp: number;
      /** 検証済み自動承認 (aiAutoApplyVerifiedProposals) によって承認された変更であることを示す。 */
      autoApplied?: boolean;
      /** 却下時: 一括で却下された proposalId 群 (単一却下でも1件の配列)。 */
      rejectedProposalIds?: string[];
      /** 却下理由 (存在する場合)。 */
      rejectedReason?: string;
    };

export interface DesktopWorkspaceSummary {
  sharingPending?: boolean;
  sharing?: import("@/lib/runtime/shared-catalog").LibrarySharingMetadata;
  /** Made by the app for materials opened from public links. It and its folders cannot be shared. */
  linkedMaterials?: true;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface DesktopFolderSummary {
  sharingPending?: boolean;
  sharing?: import("@/lib/runtime/shared-catalog").LibrarySharingMetadata;
  id: string;
  workspaceId: string;
  parentFolderId: string | null;
  name: string;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
}

export type DesktopWorkspaceFileSummary = DesktopDocumentMetadata;

// "reverted": 承認済み提案を revertMcpEditProposal で巻き戻した後の終端状態。
export type DesktopMcpEditProposalStatus = "pending" | "approved" | "rejected" | "reverted";

export interface DesktopMcpEditProposalListOptions {
  status?: DesktopMcpEditProposalStatus | "all";
  fileId?: string;
  resolvedLimit?: number;
}

// electron/local-sigma-doc-proposal-store.ts の McpEditProposalProvider をミラーした型。
// renderer側 (この .d.ts) は electron モジュールを import できないため、値集合を手動で
// 同期させる必要がある。electron側の union を変更したら、ここも合わせて更新すること。
export type DesktopMcpEditProposalProvider = "claude" | "chatgpt" | "antigravity" | "sigma" | "external";
export type DesktopMcpEditProposalConflictReason =
  | "content-stale"
  | "anchor-missing"
  | "asset-collision"
  | "replay-failed";

// electron/local-sigma-doc-proposal-store.ts の LocalMcpEditProposalVerification をミラー。
export interface DesktopMcpEditProposalVerification {
  validationOk: boolean;
  previewSource?: string;
}

export interface DesktopMcpEditProposalHistoryEntry {
  action: "revised" | "rejected" | "withdrawn" | "reproposed";
  at: string;
  reason?: string;
  runId?: string;
  turnId?: string;
}

// electron/local-sigma-doc-proposal-store.ts の AiSourceReference をミラーした型。
// renderer側 (この .d.ts) は electron モジュールを import できないため、値集合を手動で
// 同期させる必要がある (2箇所が上限)。electron側の union を変更したら、ここも合わせて更新すること。
export type DesktopAiSourceReference =
  | { type: "document"; fileId: string; title?: string; blockId?: string; note?: string }
  | { type: "web"; url: string; title?: string }
  | { type: "webSearch"; query: string }
  | { type: "material"; materialId: string; name?: string };

export interface DesktopMcpEditProposalSummary {
  proposalId: string;
  groupId?: string;
  groupMemberIds?: string[];
  groupPosition?: number;
  fileId: string;
  baseRevision: number;
  baseDocId: string;
  title: string;
  summary: string;
  plan: string[];
  warnings: string[];
  changedIds: string[];
  provider: DesktopMcpEditProposalProvider | null;
  /** Insert toolが要求した元図形ID。delete+insertを1つの論理置換として扱うための要約値。 */
  requestedShapeId?: string;
  draft: AiEditSessionDraft;
  status: DesktopMcpEditProposalStatus;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  resolutionMessage?: string;
  // 帰属情報 (ai-edit:run の runId / チャットのroomId・turnId / 任意のセッションラベル)。
  // すべて任意 — 外部CLI経由など判別できないケースがある。
  runId?: string;
  roomId?: string;
  turnId?: string;
  sessionLabel?: string;
  // MCPサーバーが報告した検証結果 (今回のバッチではストアが往復させるだけ)。
  verification?: DesktopMcpEditProposalVerification;
  // status === "rejected" のときの却下理由・日時。
  rejectedReason?: string;
  rejectedAt?: string;
  // rebaseMcpEditProposal で再適用された場合、巻き戻し前の baseRevision。
  rebasedFrom?: number;
  // status === "approved" のとき、保存直後のファイルrevision。Phase 2以降、revertは
  // 現在のrevisionがこれと一致しなくても選択的revertで成功しうる (main側のgetRevertPlan/
  // buildSelectiveRevertDocument参照) — この値はもう「revertできる/できない」の唯一の
  // 判定材料ではなく、「同じ1回の保存を共有した承認バッチ」を特定するためのキーとして使われる。
  appliedRevision?: number;
  // status === "approved" のとき、適用直前／直後のSigmaDocから切り出した実差分。
  // チャットの適用結果はsummary文ではなく、このノードスナップショットだけを表示する。
  appliedDiff?: AiAppliedDocumentDiff;
  // 検証済み自動承認 (aiAutoApplyVerifiedProposals設定) によって承認された場合 true。
  autoApplied?: boolean;
  // Phase 1: Agentic RAG。この編集が参照した過去教材・素材・Webページ (存在する場合のみ)。
  sourceReferences?: DesktopAiSourceReference[];
  // electron/local-sigma-doc-proposal-store.ts の LocalMcpEditProposalTouchedBlock/Conflict を
  // ミラー。承認/自動rebaseの鮮度判定に使う (旧レコードには存在しない)。
  touchedBlocks?: { id: string; baseHash: string | null }[];
  // electron/local-sigma-doc-proposal-store.ts の LocalMcpEditProposalRequestSelection をミラー。
  // 「依頼時の選択範囲」スナップショット。新しい提案では監査情報、精密判定できない旧提案では
  // 衝突判定のフォールバックとして使われる (さらに古いレコードには存在しない)。
  requestSelection?: { blockIds: string[]; hashes: Record<string, string>; capturedRevision: number };
  conflict?: {
    blockIds: string[];
    detectedAtRevision: number;
    reason?: DesktopMcpEditProposalConflictReason;
  };
  invalidReason?: string;
  history?: DesktopMcpEditProposalHistoryEntry[];
  // electron/proposals/contracts.ts の mergeBasis。上書きする単位の、AIが最初に触った時点の内容。
  // 承認・自動追従はこれをbaseにした三者マージで人間の編集を残す (旧レコードには存在しない)。
  mergeBasis?: ProposalMergeBasis;
  // status === "approved" のとき、承認時の合成replayの判断 (監査用)。
  mergeReport?: ProposalMergeReport;
  // 人間の編集との合成が必要なため検証済み自動承認を見送った文書revision (その間は再試行しない)。
  autoApplyDeferredAtRevision?: number;
  // 同じroomの後ターンで前ターンを保存文書へ載せ替えたときの合成の判断の累積 (承認時のreportに足される)。
  mergeCarry?: ProposalMergeReport;
}

export interface DesktopWorkspaceOverview {
  catalog?: import("@/lib/runtime/shared-catalog").SharedCatalogStatus;
  activeWorkspaceId: string;
  workspaces: DesktopWorkspaceSummary[];
  folders: DesktopFolderSummary[];
  files: DesktopWorkspaceFileSummary[];
}

export type DesktopWorkspaceOverviewResult =
  | { state: "error"; error: string }
  | { state: "ledger-schema-error"; failure: LedgerSchemaFailure }
  | { state: "ready"; overview: DesktopWorkspaceOverview };

export interface DesktopFileCreateResult {
  readOnlyReason?: "unsupported-figures";
  file: DesktopDocumentMetadata;
  document: SigmaDocument;
  recoveryIssues?: SigmaDocumentRecoveryIssue[];
  recoveryBackupPath?: string;
}

export type DesktopMcpEditProposalActionResult =
  | {
      ok: true;
      proposal: unknown;
      file?: DesktopDocumentMetadata;
      document?: SigmaDocument;
      /** 承認時の合成replayの判断。rendererがフォールバック件数を数える (MISS R3)。 */
      mergeReport?: ProposalMergeReport;
    }
  | {
      ok: false;
      error: string;
      /** 承認直前の鮮度確認で、対象ブロックが実際に変更されていたことを検出した場合のみ。 */
      code?: "conflict";
      /** code === "conflict" のとき、実際に変更が検出されたブロック/overlay図形ID。 */
      conflictBlockIds?: string[];
      conflictReason?: DesktopMcpEditProposalConflictReason;
    };

export type DesktopMcpEditProposalsActionResult =
  | {
      ok: true;
      file?: DesktopDocumentMetadata;
      document?: SigmaDocument;
      versionCaptured?: boolean;
      versionCaptureError?: string;
      /** 承認した提案すべての合成replayの判断をまとめたもの (フォールバック計測用)。 */
      mergeReport?: ProposalMergeReport;
      /** Proposals that failed to (re-)apply during a batch approve and were left pending. */
      failed?: {
        proposalId: string;
        error: string;
        conflictBlockIds?: string[];
        conflictReason?: DesktopMcpEditProposalConflictReason;
      }[];
    }
  | {
      ok: false;
      error: string;
      code?: "conflict";
      conflictBlockIds?: string[];
      conflictReason?: DesktopMcpEditProposalConflictReason;
    };

export type DesktopMcpEditProposalsRejectResult =
  | {
      ok: true;
      proposals: unknown[];
      failed: { proposalId: string; error: string }[];
    }
  | {
      ok: false;
      error: string;
    };

export type DesktopMcpEditProposalRebaseResult =
  | { ok: true; proposal: DesktopMcpEditProposalSummary }
  | { ok: false; reason: string };

export type DesktopMcpEditProposalRestoreResult =
  | { ok: true; proposal: DesktopMcpEditProposalSummary }
  | { ok: false; error: string };

// Phase 2: 承認直後のrevisionと現在のrevisionが一致していなくても、AIが触ったブロック/図形
// 自体がその後無編集なら、mainが選択的revert (現在のドキュメントを土台に触られた範囲だけ戻す)
// で成功させる。呼び出し側はどちらのmodeで戻ったかを区別する必要はなく、ok/reasonだけを見ればよい。
export type DesktopMcpEditProposalRevertResult =
  | { ok: true; proposal: unknown }
  | { ok: false; reason: string };

export interface DesktopStorageAPI {
  renameDocument?(workspaceId: string, fileId: string, name: string): Promise<import("@/lib/runtime/types").WorkspaceOverviewResult>;
  initializeWorkspace(payload: {
    initialDocument: SigmaDocument;
  }): Promise<
    | { ok: true; state: DesktopWorkspaceState }
    | { ok: false; ledgerError: LedgerSchemaFailure }
  >;
  listFiles(): Promise<DesktopDocumentMetadata[]>;
  loadDocument(fileId: string): Promise<SigmaDocument | null>;
  loadDocumentWithRecovery?(fileId: string): Promise<
    | {
        ok: true;
        document: SigmaDocument;
        revision: number;
        readOnlyReason?: "unsupported-figures";
        recoveryIssues: SigmaDocumentRecoveryIssue[];
        recoveryBackupPath?: string;
      }
    | {
        ok: false;
        error: string;
        failureKind?: "missing" | "json" | "schema" | "io";
        failures?: SigmaDocumentSchemaFailure[];
        documentPath?: string;
        title?: string;
      }
  >;
  saveDocument(
    fileId: string,
    document: SigmaDocument,
    options: { expectedRevision: number; origin?: DocumentVersionOrigin },
  ): Promise<DesktopStorageResult>;
  listDocumentVersions(fileId: string): Promise<DocumentVersionMetadata[]>;
  getDocumentVersion(fileId: string, versionId: string): Promise<DocumentVersion | null>;
  captureDocumentVersion(
    fileId: string,
    document: SigmaDocument,
    options: { expectedRevision: number; origin: DocumentVersionOrigin },
  ): Promise<{ ok: boolean; version?: DocumentVersionMetadata; error?: string }>;
  createDocument(payload?: {
    title?: string;
    workspaceId?: string | null;
    folderId?: string | null;
  }): Promise<DesktopFileCreateResult>;
  createFileFromDocument(payload: {
    unsupportedSource?: string;
    document: SigmaDocument;
    workspaceId?: string | null;
    folderId?: string | null;
  }): Promise<DesktopFileCreateResult>;
  duplicateFile(fileId: string): Promise<DesktopFileCreateResult>;
  deleteFile(fileId: string, options?: { expectedRevision: number }): Promise<DesktopStorageResult>;
  saveWorkspace(state: DesktopWorkspaceState): Promise<DesktopStorageResult>;
  getWorkspaceOverview(workspaceId?: string | null): Promise<DesktopWorkspaceOverviewResult>;
  createWorkspace(name: string): Promise<DesktopWorkspaceOverviewResult>;
  renameWorkspace(workspaceId: string, name: string): Promise<DesktopWorkspaceOverviewResult>;
  deleteWorkspace(workspaceId: string): Promise<DesktopWorkspaceOverviewResult>;
  createFolder(
    workspaceId: string,
    name: string,
    parentFolderId?: string | null,
  ): Promise<DesktopWorkspaceOverviewResult>;
  updateFolder(
    workspaceId: string,
    folderId: string,
    patch: { name?: string; parentFolderId?: string | null },
  ): Promise<DesktopWorkspaceOverviewResult>;
  deleteFolder(workspaceId: string, folderId: string): Promise<DesktopWorkspaceOverviewResult>;
  moveFileToFolder(
    workspaceId: string,
    fileId: string,
    folderId?: string | null,
  ): Promise<DesktopWorkspaceOverviewResult>;
  moveFileToWorkspace(
    fileId: string,
    targetWorkspaceId: string,
    folderId?: string | null,
  ): Promise<DesktopWorkspaceOverviewResult>;
  getDataDir(): Promise<{ path: string }>;
  listMcpEditProposals(options?: DesktopMcpEditProposalListOptions): Promise<DesktopMcpEditProposalSummary[]>;
  beginMcpProposalRun?(roomId: string, fileId: string): Promise<{ ok: true; snapshotId: string } | { ok: false; error: string }>;
  completeMcpProposalRun?(snapshotId: string): Promise<{ ok: boolean }>;
  rollbackMcpProposalRun?(snapshotId: string): Promise<{ ok: boolean }>;
  approveMcpEditProposal(
    proposalId: string,
    options?: { force?: boolean },
  ): Promise<DesktopMcpEditProposalActionResult>;
  approveMcpEditProposals(
    proposalIds: string[],
    options?: { force?: boolean },
  ): Promise<DesktopMcpEditProposalsActionResult>;
  rejectMcpEditProposal(proposalId: string): Promise<DesktopMcpEditProposalActionResult>;
  /** 理由つきで複数件をまとめて却下する。既存の単体版 (rejectMcpEditProposal) はそのまま残っている。 */
  rejectMcpEditProposals?(proposalIds: string[], reason?: string): Promise<DesktopMcpEditProposalsRejectResult>;
  /** stale (baseRevisionが古い) 提案を、現在のドキュメントに対して再適用できるか試す。 */
  rebaseMcpEditProposal?(proposalId: string): Promise<DesktopMcpEditProposalRebaseResult>;
  /** 却下(rejected)・差し戻し(reverted)済みdraftが現在の教材と競合しない場合だけpendingとして復活させる。 */
  restoreMcpEditProposal?(proposalId: string): Promise<DesktopMcpEditProposalRestoreResult>;
  /** 承認直後のrevisionから教材が変更されていない場合に限り、承認前のドキュメントへ戻す。 */
  revertMcpEditProposal?(proposalId: string): Promise<DesktopMcpEditProposalRevertResult>;
  /** エディタのundoがAI適用を巻き戻した際のストア整合: approved → reverted (ドキュメントは触らない)。 */
  markMcpEditProposalsReverted?(proposalIds: string[]): Promise<{ ok: boolean; transitioned?: string[]; skipped?: string[] }>;
  /** エディタのredoがAI適用をやり直した際のストア整合: reverted → approved (ドキュメントは触らない)。 */
  markMcpEditProposalsReapplied?(proposalIds: string[]): Promise<{ ok: boolean; transitioned?: string[]; skipped?: string[] }>;
  onChange(handler: (event: DesktopStorageChangeEvent) => void): () => void;
}

/** Read-only access to shared materials without opening an editing session. */
export interface DesktopWorkspacePreviewAPI {
  /** `{ assets: false }` skips downloading images: enough for reading text and comments. */
  loadSharedDocument?: (fileId: string, options?: { assets?: boolean }) => Promise<SigmaDocument | null>;
}

export interface DesktopAPI {
  linkConfirmation?: import("@/lib/link-confirmation").LinkConfirmationAPI;
  problems?: import("@/lib/problem-library").ProblemLibraryBridge;
  tikz?: import("@/lib/tikz-contract").TikzRenderAPI;
  shareLinks?: {
    pending(): Promise<{ id: string; url: string } | null>;
    acknowledge(id: string): Promise<void>;
    onAvailable(handler: () => void): () => void;
  };
  sharedCatalog?: import("@/lib/runtime/shared-catalog").SharedCatalogBridge;
  collaboration?: import("@/features/collaboration/model/bridge").CollaborationBridge;
  isDesktop: true;
  platform: NodeJS.Platform;
  app: DesktopAppAPI;
  updater?: DesktopUpdaterAPI;
  shell: DesktopShellAPI;
  settings?: DesktopSettingsAPI;
  diagnostics?: import("@/lib/diagnostics/diagnostics-bridge").DesktopDiagnosticsAPI;
  fonts?: DesktopFontsAPI;
  codex: DesktopCodexAPI;
  claude?: DesktopClaudeAPI;
  gemini?: DesktopGeminiAPI;
  sigmaAi?: DesktopSigmaAiAPI;
  aiUsage?: DesktopAiUsageAPI;
  aiEdit: DesktopAiEditAPI;
  authoringStyle?: import("@/lib/ai/authoring-style").AuthoringStyleAPI;
  aiResources?: DesktopAiResourcesAPI;
  aiSkillDraft?: DesktopAiSkillDraftAPI;
  file: DesktopFileAPI;
  aiRender?: DesktopAiRenderAPI;
  inputSource?: DesktopInputSourceAPI;
  materials: DesktopMaterialsAPI;
  templates: DesktopTemplatesAPI;
  storage: DesktopStorageAPI;
  workspacePreview?: DesktopWorkspacePreviewAPI;
  workspaceSearch?: import("@/lib/workspace-body-search-contract").WorkspaceBodySearchBridge;
  browser?: import("@/lib/browser/in-app-browser-contract").DesktopBrowserAPI;
  onMenuAction(handler: (action: string) => void): () => void;
}

declare global {
  interface Window {
    desktopAPI?: DesktopAPI;
    sigmaPreviewAPI?: { getRenderDocument(renderId: string): Promise<SigmaDocument | null> };
    sigmaPlugins?: import("@/lib/plugin-status-contracts").OfficialPluginBridge;
    sigmaExtensions?: import("@/lib/extension-contracts").ExtensionBridge;
  }
}
