import { randomUUID } from "node:crypto";
import { withDocumentReadScope } from "../electron/ai-read-state";

import type { McpServer, RegisteredTool, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { BodyImplementationName, BodyToolImplementation } from "./sigma-doc-mcp-app-tools";
import { LOAD_TOOLS_NAME } from "../electron/sigma-studio-mcp-launch";
import type { OnDemandTools } from "./sigma-doc-mcp-on-demand-tools";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { ToolOutputEnvelopeSchema, toolErrorResult, toolFailure, withFigureWarning } from "./sigma-doc-mcp-response";
import { recordDocumentRead } from "./sigma-doc-mcp-source-ledger";
import { runWithMcpToolStats } from "./sigma-doc-mcp-stats";
import type { ToolActivityLogger } from "./tool-activity";

const READ_ONLY_TOOL_NAMES = new Set([
  "search_apparatus",
  "search_chemical_structures", "get_chemical_structure",
  "get_problem_solution",
  "search_problems",
  "get_local_app_status", "list_edit_proposals", "get_edit_proposal", "list_local_documents",
  "read_local_document", "get_edit_context", "get_document_outline", "get_block", "get_blocks", "search_document",
  "search_library", "validate_local_document", "list_materials", "get_material", "render_block_context", "render_page",
  "get_selected_block", "get_insertion_candidates", "get_neighbor_blocks", "get_active_reference",
  "get_attached_media", "get_mentioned_sigma_docs", "list_generated_images", "get_image_reference",
  LOAD_TOOLS_NAME,
]);
const DESTRUCTIVE_TOOL_NAMES = new Set([
  "delete_ai_resource", "delete_shapes", "visual_remove_shape", "discard_visual_edit_session",
  "delete_local_document", "delete_local_folder",
]);
const IDEMPOTENT_TOOL_NAMES = new Set([
  ...READ_ONLY_TOOL_NAMES,
  "update_ai_settings",
]);

function annotationsForTool(name: string): ToolAnnotations {
  return {
    readOnlyHint: READ_ONLY_TOOL_NAMES.has(name),
    destructiveHint: DESTRUCTIVE_TOOL_NAMES.has(name),
    idempotentHint: IDEMPOTENT_TOOL_NAMES.has(name),
    openWorldHint: false,
  };
}

interface ToolRegistrationConfig<InputSchema> {
  title?: string;
  description?: string;
  inputSchema?: InputSchema;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

/**
 * AIの権限が「読み取りのみ」のときに、読み取り以外のツールへ返す文。
 * 「権限」を含めることで、応答の分類が PERMISSION_DENIED (やり直さず利用者へ伝える) になる。
 */
export const READ_ONLY_MODE_REFUSAL =
  "AIの権限が「読み取りのみ」のため、このツールは使えません。教材を読んで答えることはできます。"
  + "編集が必要なら、チャットの入力欄にある権限を「承認を求める」に変えるよう利用者へ伝えてください。";

export interface McpToolRegistrarOptions {
  activityLogger: ToolActivityLogger;
  confirmDestructiveTools?: () => boolean;
  isToolAvailable?: (name: string) => boolean;
  /** 一部のツールを、求められてから公開する (SIGMA AI だけ)。省略すると全部を公開する。 */
  onDemandTools?: OnDemandTools | null;
  runTool?: (
    name: string,
    args: Record<string, unknown>,
    execute: (args?: Record<string, unknown>) => Promise<CallToolResult>,
  ) => Promise<CallToolResult>;
  activeRunId?: () => string | undefined;
  visualSessionRunId: (sessionId: string) => string | undefined;
  /**
   * AIの権限が「読み取りのみ」か。呼び出しのたびに聞く (利用者が途中で切り替えても、次の呼び出しから効く)。
   * true の間は READ_ONLY_TOOL_NAMES 以外を実行せずに断る。提案を作るツールも、教材・設定・スキルを
   * 直接書くツールも同じ扱いで、どの AI・どの MCP クライアントから呼ばれても変わらない。
   */
  readOnlyMode?: () => boolean;
}

/**
 * Publishes tools and instruments calls at the transport boundary. Body-edit
 * implementations are only retained for the public body tools to dispatch to; the
 * registrar never creates another editing or proposal path and never replaces
 * methods on the SDK server.
 */
export function createMcpToolRegistrar(server: McpServer, options: McpToolRegistrarOptions) {
  const { activityLogger, visualSessionRunId } = options;
  const bodyImplementations = new Map<BodyImplementationName, BodyToolImplementation>();

  /**
   * Retains a validated body-edit handler without publishing it. The public body tools
   * (insert_content / edit_text / edit_problem / organize_blocks) call it after their own
   * registration has attributed and instrumented the call.
   */
  function registerBodyImplementation<InputSchema extends z.ZodRawShape>(
    name: BodyImplementationName,
    inputSchema: InputSchema,
    handler: ToolCallback<InputSchema>,
  ): void {
    if (!Object.values(inputSchema).every((schema) => schema instanceof z.ZodType)) {
      throw new Error(`Expected a raw input shape for ${name}`);
    }
    bodyImplementations.set(name, {
      inputSchema,
      // Forwarding erases the SDK callback's request-context argument type.
      handler: handler as (...handlerArgs: unknown[]) => CallToolResult | Promise<CallToolResult>,
    });
  }

  function registerTool<InputSchema extends z.ZodRawShape | z.ZodType | undefined = undefined>(
    name: string,
    config: ToolRegistrationConfig<InputSchema>,
    handler: ToolCallback<InputSchema>,
  ): RegisteredTool {
    // The public entry retains schema-based callback inference. Only forwarding needs
    // argument erasure because the SDK callback also includes its request context.
    const invoke = handler as (...handlerArgs: unknown[]) => CallToolResult | Promise<CallToolResult>;
    const annotations = { ...annotationsForTool(name), ...config.annotations };

    const wrappedHandler = async (...handlerArgs: unknown[]): Promise<CallToolResult> => {
      const callId = randomUUID();
      const firstArg = handlerArgs[0];
      const toolArgs = isRecord(firstArg) ? firstArg : null;
      const explicitRunId = typeof toolArgs?.runId === "string" ? toolArgs.runId.trim() || undefined : undefined;
      const sessionId = typeof toolArgs?.sessionId === "string" ? toolArgs.sessionId : undefined;
      const runId = explicitRunId ?? (sessionId ? visualSessionRunId(sessionId) : undefined) ?? options.activeRunId?.();
      // Read provenance is collected here. Only its intersection with library-search
      // hits is later exposed as a proposal source reference.
      if (READ_ONLY_TOOL_NAMES.has(name) && typeof toolArgs?.fileId === "string") {
        recordDocumentRead(runId, toolArgs.fileId);
      }
      if (!READ_ONLY_TOOL_NAMES.has(name) && options.readOnlyMode?.() === true) {
        activityLogger({ callId, tool: name, runId, status: "failed" });
        return toolErrorResult(new Error(READ_ONLY_MODE_REFUSAL));
      }
      if (annotations.destructiveHint && options.confirmDestructiveTools?.() === false) {
        return toolErrorResult(new Error("削除ツールの実行には利用者の許可と --yes が必要です。"));
      }
      activityLogger({ callId, tool: name, runId, status: "started" });
      const result = await runWithMcpToolStats(name, runId, async () => {
        try {
          const reading = READ_ONLY_TOOL_NAMES.has(name) || name === "export_pdf";
          let incomplete = false;
          const warning = () => createCurrentLocaleTranslator("error")("unsupportedFigures");
          const refuse = () => toolFailure({ code: "UNSUPPORTED_FIGURES", message: warning(), nextAction: warning(), retryable: false });
          const result = await withDocumentReadScope(runId, reading, async () => {
            const execute = async (args?: Record<string, unknown>) => args
              ? invoke(args, ...handlerArgs.slice(1))
              : invoke(...handlerArgs);
            return options.runTool ? options.runTool(name, toolArgs ?? {}, execute) : execute();
          }, () => {
            incomplete = true;
            if (!reading) throw new Error(warning());
          });
          activityLogger({ callId, tool: name, runId, status: "completed" });
          if (incomplete) return reading ? withFigureWarning(result, warning()) : refuse();
          return result;
        } catch (error) {
          activityLogger({ callId, tool: name, runId, status: "failed" });
          throw error;
        }
      });
      assertToolOutputEnvelope(name, result);
      return result;
    };

    const registered = server.registerTool(name, {
      ...config,
      annotations,
    }, wrappedHandler as ToolCallback<InputSchema>);
    if (options.isToolAvailable?.(name) === false) registered.disable();
    else options.onDemandTools?.adopt(name, registered);
    return registered;
  }

  return { registerTool, registerBodyImplementation, bodyImplementations };
}

/**
 * tools/list には outputSchema を載せない。宣言すると全ツールに同じ定義が複製され、
 * クライアントは structuredContent を必須として検証する。応答の共通形式はここで確かめる:
 * SDK が outputSchema の宣言時に行っていた検査と同じく、エラー以外の応答で形が崩れていれば
 * ツールエラーとして返る。
 */
function assertToolOutputEnvelope(name: string, result: CallToolResult): void {
  if (result.isError) return;
  if (!result.structuredContent) {
    throw new Error(`Output validation error: Tool ${name} returned no structured content`);
  }
  const parsed = ToolOutputEnvelopeSchema.safeParse(result.structuredContent);
  if (!parsed.success) {
    throw new Error(`Output validation error: Invalid structured content for tool ${name}: ${parsed.error.message}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
