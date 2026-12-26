import {
  buildMathliveContextPrompt,
  buildSigmaDocContextPrompt,
} from "@/lib/ai/ai-edit-runtime";
import { createTranslator, DEFAULT_LOCALE, type AppLocale, type Translate } from "@/lib/i18n";
import { prompt as jaPrompt } from "@/lib/i18n/dictionaries/ja/prompt";
import type { AiResourceRunContext } from "../../../electron/ai-resource-store";
import { ANTIGRAVITY_WORKSPACE_SERVER_NAME, SIGMA_DOC_MCP_SERVER_NAME } from "../../../electron/sigma-studio-mcp-launch";
import { asksToReproducePage } from "./page-reproduction";
import type { AiEditPdfAttachmentInfo } from "./sigma-doc-agent-tools";
import { formatAiImageAnnotationsForPrompt, type AiImageAnnotation } from "./ai-image-annotations";
import type { AiSubagentPolicy } from "./subagent-settings";

/** この層のプロンプト文言は全て `prompt` namespace が持つ。 */
type PromptTranslate = Translate<"prompt">;

/**
 * 節のキー。**辞書から導出する** — `string` にすると綴り間違いがコンパイルを通り、
 * i18next はキーをそのまま返すので `mcp.doesNotExist` という文字列がプロンプトへ
 * 混入する (定数だった頃はシンボル名の誤りとして落ちていた: code-review 指摘)。
 */
type McpPromptSectionKey = keyof typeof jaPrompt.mcp;

/**
 * 節の本文。**ここでは出力言語ポリシーを足さない** — 節は互いに合成されるので、
 * 足すと最終プロンプトに同じ一文が何度も並ぶ。
 */
function section(t: PromptTranslate, key: McpPromptSectionKey): string {
  return t(`mcp.${key}`);
}

/**
 * **モデルへ実際に送られるプロンプトの先頭に、出力言語ポリシーを 1 度だけ置く (D2)。**
 *
 * プロンプト自体は UI の表示言語に連動するので、英語 UI では英語の指示が飛ぶ。
 * それだけだとモデルが「英語で書けという意味だ」と読み違えて日本語の教材を英語に
 * 書き換えかねないので、「教材の中身は編集中の教材の言語で書く」を必ず添える。
 *
 * **付けるのは送信の入口だけ** (`buildMcpEditPrompt` / `buildMcpEditTurnPrompt` /
 * `buildMcpEditInvariantGuidance` / `buildMcpRefusedOperationContinuationPrompt`)。
 * 節ビルダーは互いに合成されるので、そちらに付けると同じ一文が何度も並ぶ。
 * どの入口も漏らさないことは `prompt-policy.test.ts` が実測で守る。
 */
function withPolicy(t: PromptTranslate, body: string): string {
  return `${t("documentLanguagePolicy")}\n${body}`;
}

/**
 * 画像からの教材再構成ポリシー。元資料に無い解答を作らないルールがこの節の途中に挟まる。
 * 合成にも単体にも同じものを使う (両者に違いは無い)。
 */
export function buildMcpImageMaterialReconstructionPrompt(t: PromptTranslate): string {
  return [
    section(t, "imageMaterialReconstructionHead"),
    section(t, "imageSourceFidelity"),
    section(t, "imageMaterialReconstructionTail"),
  ].join("\n");
}

export function buildMcpImageSourceFidelityRule(t: PromptTranslate): string {
  return section(t, "imageSourceFidelity");
}

export function buildMcpChatgptVisualPreviewPrompt(t: PromptTranslate): string {
  return section(t, "chatgptVisualPreview");
}

export function buildMcpMaterialReusePrompt(t: PromptTranslate): string {
  return section(t, "materialReuse");
}

export function buildMcpContentToolGuidePrompt(t: PromptTranslate): string {
  return section(t, "contentToolGuide");
}

export function buildMcpShapeToolGuidePrompt(t: PromptTranslate): string {
  return section(t, "shapeToolGuide");
}

export function buildMcpGraphToolGuidePrompt(t: PromptTranslate): string {
  return section(t, "graphToolGuide");
}

// Web検索が有効な場合だけ per-turn で注入するポリシー (MCP_EDIT_INVARIANT_GUIDANCE には
// 含めない)。aiWebSearchEnabled は実行時に変わりうる設定なので、静的な invariant
// ガイダンスに焼き込まず BuildMcpEditTurnPromptArgs.webSearchEnabled 経由で毎turn
// 条件付きで送る。出典の提示は MCP_LIBRARY_REFERENCE_PROMPT と同じ sourceReferences 機構。
export function buildMcpWebSearchPrompt(t: PromptTranslate): string {
  return section(t, "webSearch");
}

/**
 * サブエージェントの方針。Web検索と同じく実行時に変わる設定なので、毎turn条件付きで送る。
 *
 * - 有効: 使ってよいこと・同時に動かす数・入れ子の段数・引き継ぎの書き方を伝える。
 *   Claude と Codex の上限はCLIも強制する (electron/claude-stream-client.ts・codex-mcp-config.ts)。
 *   Antigravity はCLIに設定が無いので、この節だけが上限を伝える。
 * - 無効: Claude・Codex・内蔵AIは実行環境が道具ごと外すので何も送らない。Antigravity だけ、
 *   呼ばないよう伝える (道具は残るため)。
 * - 内蔵AI (dsh) の `subagent` ツールは起動してすぐ返り、終わると完了の知らせが届く。待つための
 *   道具は無いので、知らせを待ってから仕上げるよう一文を足す。
 */
export function buildMcpSubagentPrompt(
  provider: McpEditPromptProvider,
  policy: AiSubagentPolicy | undefined,
  t: PromptTranslate,
): string {
  if (!policy) {
    return "";
  }
  if (!policy.enabled) {
    return provider === "antigravity"
      ? t("mcp.subagentsDisabled", { replace: { tool: t("mcp.subagentToolsAntigravityAll") } })
      : "";
  }
  const tool = provider === "claude"
    ? t("mcp.subagentToolClaude")
    : provider === "codex"
      ? t("mcp.subagentToolCodex")
      : provider === "sigma"
        ? t("mcp.subagentToolSigma")
        : t("mcp.subagentToolAntigravity");
  const depthRule = policy.maxDepth <= 1
    ? t("mcp.subagentsNoNesting")
    : t("mcp.subagentsNested", { replace: { maxDepth: policy.maxDepth } });
  const body = t("mcp.subagentsEnabled", {
    replace: { tool, maxConcurrent: policy.maxConcurrent, depthRule },
  });
  return provider === "sigma" ? `${body}\n${t("mcp.subagentsSigmaWait")}` : body;
}

// AIが自分のskill/設定を書き換えられることをエージェントへ知らせる恒常ガイダンス。
// save_ai_resource / delete_ai_resource / update_ai_settings 自体のtool descriptionにも
// 同様の注意書きがあるが、ここでは「ユーザーがAIの挙動について相談してきたら実際に変更できる」
// という気づきをMCP編集方針全体の一部として常時渡す (per-turn条件分岐は不要な静的ガイダンス)。
export function buildMcpSelfConfigPrompt(t: PromptTranslate): string {
  return section(t, "selfConfig");
}

export function buildMcpLibraryReferencePrompt(t: PromptTranslate): string {
  return section(t, "libraryReference");
}

export function buildMcpReferenceExplorationPrompt(t: PromptTranslate): string {
  return section(t, "referenceExploration");
}

export function buildMcpTableToolGuidePrompt(t: PromptTranslate): string {
  return section(t, "tableToolGuide");
}

// Two long worked examples, split out of MCP_GRAPH_TOOL_GUIDE_PROMPT so they
// are not sent on every turn regardless of whether the current instruction
// involves a graph. Appended to the turn prompt only when the instruction or
// selection reference plausibly involves a graph (see mentionsGraphContext).
export function buildMcpEditGraphExamples(t: PromptTranslate): string {
  return section(t, "editGraphExamples");
}

// Keyword gate for MCP_EDIT_GRAPH_EXAMPLES: only worth the tokens when the
// current turn's instruction or selection reference plausibly involves a
// Graph2D (function plot, coordinate plane, number line, curve).
/**
 * 「グラフの話をしている turn か」を利用者の指示から見る。
 *
 * **日本語の語だけでは英語 UI で当たらない。** プロンプトが英語になると利用者も英語で
 * 指示するので、同じ意味の英語も並べる。訳語ではなく**その言語で実際に打たれる語**を
 * 足すのが要点 (WI-5 の反応語彙と同じ考え方)。
 */
const GRAPH_CONTEXT_KEYWORD_PATTERN =
  // 英語側は**必ず語境界で**囲む。`graph` を裸で並べると `paragraph` に当たり、
  // 「この段落を直して」程度の指示でグラフ例 (900 字) が毎回差し込まれる (code-review 指摘)。
  /グラフ|放物線|関数|曲線|数直線|座標|\b(?:graphs?|parabolas?|functions?|curves?|number lines?|coordinates?|axis|axes|plots?)\b/i;

function mentionsGraphContext(instruction: string, referenceText: string | undefined): boolean {
  return GRAPH_CONTEXT_KEYWORD_PATTERN.test(instruction)
    || (referenceText ? GRAPH_CONTEXT_KEYWORD_PATTERN.test(referenceText) : false);
}

export function buildMcpEditAppContextToolGuide(t: PromptTranslate): string {
  return section(t, "editAppContextToolGuide");
}

export function buildMcpOfficialSkillGuide(t: PromptTranslate): string {
  return section(t, "officialSkillGuide");
}

// Short, always-on per-turn rules (see buildMcpEditPrompt/buildMcpEditTurnPrompt
// callers). Kept to ≤6 lines and sent on every turn for every provider so
// these survive even when a resumed session skips the full static guidance
// below (see mcp-edit-shared-runner.ts's slimmed resumed-turn prompt).
// These rules (expectedRevision and conflicts, writeMode, verification, SVG
// first, selection is not a boundary) live only here: the once-per-session
// guidance below and the MCP server instructions must not restate them.
export function buildMcpEditTurnHardRules(t: PromptTranslate): string {
  // 末尾の公式スキル案内は同じ行に続ける (元の template literal と同じ並び)。
  return `${section(t, "editTurnHardRules")}${section(t, "officialSkillGuide")}`;
}

// User-facing labels for the operations the app refuses. The app never widens
// this set (see FORBIDDEN_ITEM_TYPES in electron/codex-app-server-client.ts);
// these only name the refused operation in the activity log and in the
// continuation prompt below.
/** 辞書に呼び名がある操作。未知の itemType は id をそのまま出す。 */
export const REFUSED_ITEM_TYPES = [
  "commandExecution", "fileChange", "imageGeneration", "collabAgentToolCall", "webSearch",
] as const;

const REFUSED_ITEM_TYPE_SET: ReadonlySet<string> = new Set(REFUSED_ITEM_TYPES);

export function describeRefusedItemType(itemType: string, t: PromptTranslate): string {
  return REFUSED_ITEM_TYPE_SET.has(itemType)
    ? (t(`refused.item.${itemType}` as never) as unknown as string)
    : t("refused.unknownItem", { replace: { itemType } });
}

/**
 * Sent as the next turn's input after the app refused a forbidden operation
 * (shell execution / direct file edits / connectors / web
 * search while disabled). The refusal never widens what the agent may do; this
 * only keeps the run alive so the remaining work can still be done with MCP
 * tools. The refused operations are named explicitly because "don't retry the
 * same operation" is useless if the agent cannot tell which one was refused.
 */
export function buildMcpRefusedOperationContinuationPrompt(
  refusedItemTypes: readonly string[],
  runId: string | undefined,
  t: PromptTranslate,
): string {
  const refusedLabels = refusedItemTypes.map((itemType) => describeRefusedItemType(itemType, t));
  const refusedSentence = refusedLabels.length > 0
    ? t("refused.named", { replace: { operations: refusedLabels.join(t("refused.separator")) } })
    : t("refused.unnamed");
  return withPolicy(t, [
    refusedSentence,
    t("refused.alwaysUnavailable"),
    t("refused.continueWithMcp"),
    t("refused.explainIfImpossible"),
    ...(runId ? [t("refused.passRunId", { replace: { runId } })] : []),
  ].join("\n"));
}

/**
 * 合成に使う節 (ポリシー無し)。単体で送る版は `buildMcpEditInvariantGuidance`。
 * export してあるのは、合成後のプロンプトに節が入っていることを検査できるようにするため。
 *
 * **ツールをまたぐ方針だけを置く。** 1つのツールの使い方はそのツールの description と
 * inputSchema が持ち、毎ターンの厳守事項 (`buildMcpEditTurnHardRules`) にある規則も
 * ここでは繰り返さない。MCP の server instructions はホストごとに届き方が違う
 * (Claude は先頭約4,000字だけ、Codex は各ツール説明の前に毎回、Antigravity はモデルが読むファイル)
 * ので、方針の置き場にしない。配置の一覧は docs/mcp-local-app.md の「AIへの指示の置き場所」。
 */
export function buildMcpEditInvariantGuidanceSection(t: PromptTranslate): string {
  return [
    section(t, "editInvariantGuidanceHead"),
    section(t, "materialDesign"),
    section(t, "svgImageGuidance"),
    section(t, "apparatusGuidance"),
    section(t, "chemicalStructureGuidance"),
    section(t, "editAppContextToolGuide"),
    section(t, "editInvariantGuidanceMiddle"),
    "",
    buildMcpImageMaterialReconstructionPrompt(t),
    buildMcpContentToolGuidePrompt(t),
    section(t, "materialReuse"),
    section(t, "shapeToolGuide"),
    section(t, "graphToolGuide"),
    section(t, "tableToolGuide"),
    section(t, "referenceExploration"),
    section(t, "libraryReference"),
    section(t, "selfConfig"),
  ].join("\n\n");
}

export function buildMcpEditInvariantGuidance(t: PromptTranslate): string {
  return withPolicy(t, buildMcpEditInvariantGuidanceSection(t));
}

export type McpEditPromptProvider = "claude" | "codex" | "antigravity" | "sigma";

function toolNamespaceLine(provider: McpEditPromptProvider, t: PromptTranslate): string {
  // Claude と内蔵AI (dsh) は名前空間つきのツール名で届く (他の provider は素のツール名)。
  return provider === "claude" || provider === "sigma"
    ? t("turn.toolNamespaceClaude", { replace: { server: SIGMA_DOC_MCP_SERVER_NAME } })
    : t("turn.toolNamespace", { replace: { server: provider === "antigravity" ? ANTIGRAVITY_WORKSPACE_SERVER_NAME : SIGMA_DOC_MCP_SERVER_NAME } });
}

export function formatAiResourcePromptSection(
  context: AiResourceRunContext | undefined,
  t: PromptTranslate,
): string {
  if (!context) {
    return "";
  }
  const contentItems = [...context.always, ...context.explicit].filter((item) => item.content?.trim());
  const resourceSection = contentItems.length > 0
    ? [
        t("turn.aiResources"),
        ...contentItems.map((item) => [
          `--- ${item.kind}: ${item.title} (${item.id}) ---`,
          truncateForPrompt(item.content ?? ""),
        ].join("\n")),
      ].join("\n")
    : "";

  return resourceSection;
}

function truncateForPrompt(value: string, maxLength = 12_000): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}\n...` : value;
}

export interface BuildMcpEditTurnPromptMentionedDocument {
  title: string;
}

export interface BuildMcpEditTurnPromptAttachment {
  id?: string;
  name: string;
  mimeType?: string | null;
  /** 画像の中の場所を指したコメント。IPCの生の値でも受けられるよう、整形時に正規化する。 */
  annotations?: readonly AiImageAnnotation[] | null;
  /** 添付PDFの渡し方 (electron/ai-edit-pdf-attachments.ts が送る直前に決める)。 */
  pdf?: AiEditPdfAttachmentInfo;
}

export interface BuildMcpEditTurnPromptArgs {
  instruction: string;
  fileId: string;
  selectedId?: string | null;
  aiResources?: AiResourceRunContext;
  mentionedDocuments?: BuildMcpEditTurnPromptMentionedDocument[];
  /** App-chat files available from get_attached_media for this specific turn. */
  attachments?: BuildMcpEditTurnPromptAttachment[];
  /** この会話に前に添付されたPDF。この依頼の添付ではないが、get_attached_media で読める。 */
  conversationPdfs?: BuildMcpEditTurnPromptAttachment[];
  /**
   * Pre-formatted selection context (see formatAiEditReferencesForPrompt in
   * ai-edit-reference.ts): selected text / math tex / overlay shape selection
   * the user had active when they issued this instruction. Callers are
   * responsible for calling formatAiEditReferencesForPrompt themselves (this
   * module only truncates and labels the result) so that a bare block id
   * never has to stand in for the user's actual selection.
   */
  referenceText?: string;
  /**
   * This turn's runId (see ai-edit:run IPC). Told to the agent so it can pass
   * it back as the `runId` argument on every app-context tool call
   * (get_selected_block / get_active_reference / get_insertion_candidates /
   * get_neighbor_blocks / get_attached_media / get_mentioned_sigma_docs) as
   * well as every write/visual-session tool (insert_content, edit_text,
   * begin_visual_edit_session, etc.) so the pending proposals
   * they create are attributed back to this AI session.
   * Codex and Antigravity share one long-lived MCP server process across
   * concurrent runs, so without this the server cannot tell which run-context
   * file belongs to which in-flight run.
   */
  runId?: string;
  /**
   * aiWebSearchEnabled設定の現在値 (main.ts が run ごとに読み直して渡す)。true のとき
   * だけ MCP_WEB_SEARCH_PROMPT を turn プロンプトへ含める。設定は同一会話のturn間でも
   * 変わりうるため、静的ガイダンスではなく意図的に per-turn で送る (resumed turn 含む)。
   */
  webSearchEnabled?: boolean;
  /**
   * このAIの、この実行でのサブエージェントの扱い (設定は run ごとに読み直す)。
   * 未指定なら節を出さない。詳しくは buildMcpSubagentPrompt。
   */
  subagents?: AiSubagentPolicy;
  /**
   * AIの権限が「読み取りのみ」(aiReadOnlyMode)。true のときだけ、編集せずに返答で答えるよう
   * turn プロンプトで伝える。断るのは MCP サーバー (読み取り以外のツールを実行しない) で、
   * この一文は AI が断られるツールを試さずに済むようにするためのもの。
   */
  readOnly?: boolean;
}

// 複数参照 (最大8件) の連結分の余裕を持たせる。
const MAX_REFERENCE_PROMPT_CHARS = 6000;

function formatReferenceSection(referenceText: string | undefined, t: PromptTranslate): string {
  if (!referenceText || referenceText.trim().length === 0) {
    return "";
  }
  const bounded = referenceText.length > MAX_REFERENCE_PROMPT_CHARS
    ? `${referenceText.slice(0, MAX_REFERENCE_PROMPT_CHARS)}\n${t("turn.selectionTruncated")}`
    : referenceText;
  return [t("turn.selectionContext"), bounded].join("\n");
}

/**
 * 厳守事項。内蔵AIにはシェルが無いので、「シェルで SKILL.md を読む」という一文だけを外す
 * (読み方は `sigmaSkillTool` の節が持つ)。同じターンに相反する読み方を 2 つ渡さない。
 */
function hardRulesFor(provider: McpEditPromptProvider, t: PromptTranslate): string {
  const rules = section(t, "editTurnHardRules");
  return provider === "sigma" ? rules.replace(t("mcp.editTurnShellRule"), "") : rules;
}

function turnPromptHeadLines(
  provider: McpEditPromptProvider,
  args: BuildMcpEditTurnPromptArgs,
  t: PromptTranslate,
): string[] {
  return [
    t("turn.assistantIntro"),
    toolNamespaceLine(provider, t),
    t("turn.fileId", { replace: { fileId: args.fileId } }),
    args.runId ? t("turn.runId", { replace: { runId: args.runId } }) : "",
    args.selectedId ? t("turn.selectedId", { replace: { selectedId: args.selectedId } }) : "",
    hardRulesFor(provider, t) + section(t, "officialSkillGuide"),
    section(t, "bodyToolGuide"),
    // agy headless cannot prompt for command permission. Keep this on resumed
    // turns too: inspecting its large, single-line MCP schema cache with a
    // shell command otherwise aborts the turn before a proposal is created.
    provider === "antigravity" ? section(t, "antigravityHeadlessTools") : "",
    provider === "antigravity" ? section(t, "antigravityTextEditExample") : "",
    provider === "codex" ? section(t, "chatgptVisualPreview") : "",
    provider === "sigma" ? section(t, "sigmaSkillTool") : "",
    t("turn.procedure"),
    t("turn.completionReport"),
  ];
}

function formatMentionedDocumentsHint(
  mentionedDocuments: BuildMcpEditTurnPromptMentionedDocument[] | undefined,
  t: PromptTranslate,
): string {
  if (!mentionedDocuments || mentionedDocuments.length === 0) {
    return "";
  }
  const titles = mentionedDocuments.map((doc) => doc.title).join(", ");
  return t("turn.mentionedDocuments", { replace: { count: mentionedDocuments.length, titles } });
}

/** 1ページの文字をプロンプトに載せる上限。超えた分はページ画像か道具で読む。 */
const MAX_PDF_PAGE_TEXT_CHARS = 12_000;

/** 紙面の寸法。道具へそのまま渡せる値なので、JSON のまま載せる。 */
function formatPdfGeometry(pdf: BuildMcpEditTurnPromptAttachment, t: PromptTranslate): string {
  const pages = pdf.pdf?.pageGeometry ?? [];
  return pages.length === 0 ? "" : [
    t("turn.pdfGeometry", { replace: { name: pdf.name } }),
    ...pages.map(({ pageNumber, geometry }) => t("turn.pdfGeometryPage", {
      replace: { page: pageNumber, geometry: JSON.stringify(geometry) },
    })),
  ].join("\n");
}

/**
 * 添付PDFが、どこまでこの依頼に付いていて、続きをどう読むか。
 *
 * **渡し方ごとに1つだけ書く。** 付いているページまで「先に get_attached_media で読む」と伝えると、
 * 同じページをもう一度取りに行く往復が増える (実測で1回約10秒)。
 */
function formatPdfHint(
  pdf: BuildMcpEditTurnPromptAttachment,
  firstImageNumber: number,
  t: PromptTranslate,
): string {
  const info = pdf.pdf;
  if (!info) return "";
  const total = info.pageCount === null ? "" : t("turn.pdfPageTotal", { replace: { count: info.pageCount } });
  const replace = { name: pdf.name, id: pdf.id ?? "", total };
  if (info.delivery !== "pages") {
    return t(`turn.pdf.${info.delivery}`, { replace });
  }
  const pages = info.pages ?? [];
  const last = pages.at(-1)?.pageNumber ?? 0;
  const hasMore = info.pageCount !== null && last < info.pageCount;
  return [
    t("turn.pdf.pages", {
      replace: { ...replace, last, from: firstImageNumber, to: firstImageNumber + pages.length - 1 },
    }),
    hasMore ? t("turn.pdfRemainingPages", { replace: { ...replace, next: last + 1 } }) : t("turn.pdfAllPages"),
    ...pages.map((page) => {
      const text = page.text.trim();
      return [
        t("turn.pdfPageText", { replace: { name: pdf.name, page: page.pageNumber } }),
        text ? truncateForPrompt(text, MAX_PDF_PAGE_TEXT_CHARS) : t("turn.pdfPageWithoutText"),
      ].join("\n");
    }),
    t("turn.pdfTextEnd", { replace: { name: pdf.name } }),
  ].join("\n");
}

function formatAttachmentsHint(
  attachments: BuildMcpEditTurnPromptAttachment[] | undefined,
  conversationPdfs: BuildMcpEditTurnPromptAttachment[] | undefined,
  t: PromptTranslate,
): string {
  const given = attachments ?? [];
  const pdfs = given.filter((attachment) => attachment.pdf);
  const others = given.filter((attachment) => !attachment.pdf);
  // 依頼に付く画像の並びは、利用者の画像 → PDFのページ。各AIの送り方もこの順にそろえてある。
  let nextImageNumber = others.filter((attachment) => isInlineImage(attachment.mimeType)).length + 1;
  const pdfHints = pdfs.map((pdf) => {
    const hint = [formatPdfHint(pdf, nextImageNumber, t), formatPdfGeometry(pdf, t)].filter(Boolean).join("\n");
    nextImageNumber += pdf.pdf?.pages?.length ?? 0;
    return hint;
  });
  return [
    others.length > 0
      ? t("turn.attachments", { replace: { count: others.length, names: others.map((attachment) => attachment.name).join(", ") } })
      : "",
    ...pdfHints,
    ...(conversationPdfs ?? []).map((pdf) => formatPdfHint(pdf, 0, t)),
    given.length > 0 ? section(t, "imageSourceFidelity") : "",
    formatAiImageAnnotationsForPrompt(given, t),
  ].filter((line) => line.length > 0).join("\n");
}

/** 依頼に画像として直接付く形式 (electron/ai-edit-image.ts の対応形式と同じ)。 */
function isInlineImage(mimeType: string | null | undefined): boolean {
  return /^image\/(?:png|jpeg|gif|webp)$/i.test(mimeType ?? "");
}

/** 元にするページ (画像か PDF) があって、その再現を頼まれた依頼か。前に渡した PDF への「レイアウトも」も含む。 */
function reproducesAttachedPage(args: BuildMcpEditTurnPromptArgs): boolean {
  const hasPage = (args.attachments ?? []).some((attachment) => attachment.pdf || isInlineImage(attachment.mimeType))
    || (args.conversationPdfs ?? []).length > 0;
  return hasPage && !args.readOnly && asksToReproducePage(args.instruction);
}

function turnPromptTailLines(
  provider: McpEditPromptProvider,
  args: BuildMcpEditTurnPromptArgs,
  t: PromptTranslate,
): string[] {
  return [
    formatAttachmentsHint(args.attachments, args.conversationPdfs, t),
    formatMentionedDocumentsHint(args.mentionedDocuments, t),
    formatAiResourcePromptSection(args.aiResources, t),
    "",
    formatReferenceSection(args.referenceText, t),
    mentionsGraphContext(args.instruction, args.referenceText) ? section(t, "editGraphExamples") : "",
    reproducesAttachedPage(args) ? section(t, "pageReproduction") : "",
    args.webSearchEnabled ? section(t, "webSearch") : "",
    buildMcpSubagentPrompt(provider, args.subagents, t),
    args.readOnly ? section(t, "readOnlyMode") : "",
    "",
    t("turn.userInstruction"),
    args.instruction,
  ];
}

export function buildMcpEditTurnPrompt(
  provider: McpEditPromptProvider,
  args: BuildMcpEditTurnPromptArgs,
  locale: AppLocale = DEFAULT_LOCALE,
): string {
  const t = createTranslator(locale, "prompt");
  return withPolicy(t, [...turnPromptHeadLines(provider, args, t), ...turnPromptTailLines(provider, args, t)]
    .filter((line) => line.length > 0)
    .join("\n"));
}

export interface BuildMcpEditPromptArgs extends BuildMcpEditTurnPromptArgs {
  provider: McpEditPromptProvider;
  /**
   * True when this turn resumes an existing agent session/thread (an
   * agentThreadId was passed in). Claude and Antigravity otherwise get the
   * full ~19KB static guidance (SIGMA_DOC_AI_CONTEXT_PROMPT,
   * MATHLIVE_AI_CONTEXT_PROMPT, MCP_EDIT_INVARIANT_GUIDANCE) re-sent on every
   * single turn even though the model already saw it earlier in the same
   * conversation. On a resumed turn we send only the turn-level content
   * (head + hard rules + reference + instruction) via buildMcpEditTurnPrompt,
   * the same shape Codex already sends every turn. The first turn of a
   * session (no agentThreadId yet) still gets the full guidance.
   */
  isResumedTurn?: boolean;
  /**
   * プロンプトを組む言語。**Electron main には React の context が無いので引数で運ぶ。**
   *
   * **必須にしてあるのは、引き回しの漏れを実行時ではなくコンパイル時に落とすため。**
   * 途中の 1 箇所で渡し忘れるだけで英語 UI に日本語のプロンプトが飛ぶが、辞書は英語で
   * 揃っているので辞書側の検査では気づけない (WI-8 で実際に共有ランナーが落としていた)。
   * 教材の中身の言語はこれとは独立で、`documentLanguagePolicy` が文書に従わせる。
   */
  locale: AppLocale;
}

// claude/antigravity は developerInstructions を持たない1回きりのプロンプトなので、共通
// ガイダンスと turn プロンプトを合成して1本にする（ただし resumed turn では合成しない。
// isResumedTurn を参照）。codex は共通ガイダンスをスレッド開始時の developerInstructions
// として一度だけ送り、turnごとには常に buildMcpEditTurnPrompt だけを送る。
export function buildMcpEditPrompt(args: BuildMcpEditPromptArgs): string {
  const { provider, isResumedTurn, locale, ...turnArgs } = args;
  if (isResumedTurn) {
    return buildMcpEditTurnPrompt(provider, turnArgs, locale);
  }
  const t = createTranslator(locale, "prompt");
  return withPolicy(t, [
    ...turnPromptHeadLines(provider, turnArgs, t),
    "",
    buildSigmaDocContextPrompt(t),
    "",
    section(t, "markdownBoundary"),
    buildMathliveContextPrompt(t),
    "",
    // 合成する側なのでポリシー無しの節を使う (先頭で 1 度だけ付ける)。
    buildMcpEditInvariantGuidanceSection(t),
    ...turnPromptTailLines(provider, turnArgs, t),
  ].filter((line) => line.length > 0).join("\n"));
}
