import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { createSigmaDocMcpServer } from "../mcp/sigma-doc-mcp-server-core";
import { toolFailure, withToolErrorHandling } from "../mcp/sigma-doc-mcp-response";
import desktopPackage from "../package.json";
import {
  AgentCliError,
  stringifyAgentOutput,
  type AgentIdentity,
  type AgentSecretRedactor,
} from "./agent-client";
import {
  EDIT_FIELD_CONFLICT,
  FIELD_CONFLICT_NEXT_ACTION,
  MATCHED_WITHOUT_RECEIPT,
  getSharedEditOperation,
  listSharedEditOperations,
  OPERATION_ALREADY_APPLIED,
  OPERATION_NOT_FOUND,
  readSharedEditOperation,
  resumeSharedEditOperation,
  type SharedEditOperationStatus,
} from "./edit-recovery";
import { describeFailure } from "./server-failure";
import type { SharedLibrary } from "./shared-library";
import { sharedTools } from "./shared-tools";

const operationIdSchema = z.string().trim().min(1).max(200);
const listInputSchema = z.object({ fileId: z.uuid().optional() }).strict();
const getInputSchema = z.object({ operationId: operationIdSchema }).strict();
const resumeInputSchema = z.object({ operationId: operationIdSchema, confirmNotApplied: z.boolean().optional() }).strict();

/** Status view: never includes the stored request body. */
function operationView(status: SharedEditOperationStatus) {
  if (status.errorCode === EDIT_FIELD_CONFLICT) {
    return { ...status, resumable: false, procedure: FIELD_CONFLICT_NEXT_ACTION };
  }
  if (status.receiptVerified === false) return { ...status, resumable: false, procedure: MATCHED_WITHOUT_RECEIPT };
  if (status.noChange) {
    return { ...status, resumable: false, procedure: "すでに同じ内容だったため、追加の変更はありません。再送は不要です。" };
  }
  const resumable = status.phase === "unapplied"
    && (status.reconciliation === undefined || status.reconciliation === "unapplied");
  const procedure = resumable
    ? `未反映です。元の教材の epoch と revision が一致し、内容が反映されていないことを確認したうえで、\`node sigma.cjs resume ${status.operationId} --yes\` または MCP の resume_edit_operation（confirmNotApplied: true）で明示的に再開できます。`
    : status.phase === "applied"
      ? "反映済みです。再送は不要です。"
      : status.reconciliation === "concurrent"
        ? "別の変更で教材が変わったため反映有無を確定できません。再送しません。最新の教材と状態を確認してください。"
        : "反映有無を確定できません。自動でも明示的にも再送しません。最新の教材と状態を確認してください。";
  return { ...status, resumable, procedure };
}

function nonResumableFailure(status: SharedEditOperationStatus): AgentCliError {
  if (status.errorCode === EDIT_FIELD_CONFLICT) {
    return new AgentCliError(
      EDIT_FIELD_CONFLICT, "同じ項目が別の値に変更されたため、この操作は再開できません。", FIELD_CONFLICT_NEXT_ACTION,
      { operationId: status.operationId, phase: status.phase, conflicts: status.conflicts },
    );
  }
  if (status.receiptVerified === false) {
    return new AgentCliError(
      "EDIT_CONTENT_MATCH", MATCHED_WITHOUT_RECEIPT, "必要なら最新の教材を読み直してください。",
      { operationId: status.operationId, phase: status.phase, receiptVerified: false },
    );
  }
  if (status.phase === "applied") {
    return new AgentCliError(
      OPERATION_ALREADY_APPLIED,
      "この編集操作は反映済みです。再送しません。",
      "共有教材を読み直して結果を確認してください。",
      { operationId: status.operationId, phase: status.phase, reconciliation: status.reconciliation },
    );
  }
  if (status.reconciliation === "concurrent") {
    return new AgentCliError(
      "EDIT_CONFLICT",
      "共有教材が別の変更で変わったため、この編集操作は再開できません。",
      "最新の教材を読み直し、必要なら新しい内容で編集し直してください。",
      { operationId: status.operationId, phase: status.phase, reconciliation: status.reconciliation },
    );
  }
  return new AgentCliError(
    "EDIT_OUTCOME_UNKNOWN",
    "この編集操作の反映有無を確定できないため、再開しません。",
    "最新の教材と操作状態を確認してください。",
    {
      operationId: status.operationId,
      phase: status.phase,
      ...(status.reconciliation ? { reconciliation: status.reconciliation } : {}),
      ...(status.errorCode ? { errorCode: status.errorCode } : {}),
    },
  );
}

function isToolResult(value: unknown): value is CallToolResult {
  return typeof value === "object" && value !== null
    && Array.isArray((value as CallToolResult).content);
}

function redactResult(result: CallToolResult, redact?: AgentSecretRedactor): CallToolResult {
  if (!redact) return result;
  const original = result.structuredContent ? JSON.stringify(result.structuredContent) : undefined;
  const redacted = result.structuredContent ? stringifyAgentOutput(result.structuredContent, redact) : undefined;
  return {
    ...result,
    ...(original !== redacted && redacted ? { structuredContent: JSON.parse(redacted) } : {}),
    content: result.content.map((item) => item.type === "text"
      ? { ...item, text: redacted && item.text === original ? redacted : redact(item.text) }
      : item),
  };
}

function failureResult(error: unknown): CallToolResult {
  if (error instanceof AgentCliError || error instanceof CollaborationHttpError) {
    return toolFailure(describeFailure(error));
  }
  return toolFailure({
    code: "CLI_FAILED",
    message: "編集操作を処理できませんでした。",
    retryable: false,
    nextAction: "状態ディレクトリと操作IDを確認し、必要なら操作状態を読み直してください。",
  });
}

function mapResumeError(error: unknown): unknown {
  if (error instanceof AgentCliError) return error;
  if (!(error instanceof Error)) return error;
  if (error.message === OPERATION_NOT_FOUND) {
    return new AgentCliError("NOT_FOUND", "編集操作が見つかりません。", "`node sigma.cjs operations` で操作IDを確認してください。");
  }
  if (error.message === OPERATION_ALREADY_APPLIED) {
    return new AgentCliError(OPERATION_ALREADY_APPLIED, "この編集操作は反映済みです。再送しません。", "共有教材を読み直して結果を確認してください。");
  }
  if (error.message.startsWith("OPERATION_NOT_RESUMABLE:")) {
    const reason = error.message.slice("OPERATION_NOT_RESUMABLE:".length);
    return reason === "concurrent"
      ? new AgentCliError("EDIT_CONFLICT", "教材の epoch または revision が変わったため、この操作は再開できません。", "最新の教材を読み直して確認してください。")
      : new AgentCliError("EDIT_OUTCOME_UNKNOWN", "この編集操作は未反映と確定していないため、再開しません。", "最新の教材と操作状態を確認してください。");
  }
  return error;
}

/** Dispatches the recorded tool through a fresh in-memory MCP server with the same profile and tools. */
async function dispatchEditTool(
  library: SharedLibrary,
  identity: AgentIdentity,
  request: { name: string; args: Record<string, unknown> },
  redact?: AgentSecretRedactor,
): Promise<CallToolResult> {
  const server = createSigmaDocMcpServer({
    store: library.store,
    readSvgSource: (fileId, source) => library.readSvgSource(fileId, source),
    tools: sharedTools(library, identity, () => true, redact),
    instructions: "再開した共有教材の編集操作を実行します。",
    confirmDestructiveTools: () => true,
    warmProposalIndex: false,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "sigma-resume", version: desktopPackage.version });
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const result = await client.callTool({ name: request.name, arguments: request.args }, undefined, { timeout: 300_000 });
    if (!isToolResult(result)) {
      throw new AgentCliError(
        "CLI_FAILED",
        "編集操作の結果を取得できませんでした。",
        "状態ディレクトリと操作IDを確認し、必要なら操作状態を読み直してください。",
      );
    }
    return result;
  } finally {
    await client.close();
    await server.close();
  }
}

async function resumeOperation(
  profile: string,
  identity: AgentIdentity,
  library: SharedLibrary,
  operationId: string,
  redact?: AgentSecretRedactor,
): Promise<unknown> {
  if (identity.access !== "write") {
    throw new AgentCliError(
      "PERMISSION_DENIED",
      "このトークンは読み取り専用のため、編集操作を再開できません。",
      "書き込み権限のあるトークンで実行してください。",
    );
  }
  const record = await readSharedEditOperation(profile, operationId);
  if (!record) {
    throw new AgentCliError("NOT_FOUND", "編集操作が見つかりません。", "`node sigma.cjs operations` で操作IDを確認してください。");
  }
  const status = await getSharedEditOperation(profile, operationId);
  if (!status) {
    throw new AgentCliError("NOT_FOUND", "編集操作が見つかりません。", "`node sigma.cjs operations` で操作IDを確認してください。");
  }
  if (status.phase !== "unapplied" || (status.reconciliation !== undefined && status.reconciliation !== "unapplied")) {
    throw nonResumableFailure(status);
  }
  if (record.request.args.fileId !== record.fileId || !isWriteCapableMcpToolName(record.request.name)) {
    throw new AgentCliError(
      "INVALID_INPUT",
      "この操作記録は教材編集の要求と一致しないため再開できません。",
      "状態を確認し、必要なら最新の教材で編集し直してください。",
    );
  }
  const current = await library.run(async () => {
    const node = await library.node(record.fileId);
    if (identity.nodeIds !== null && !identity.nodeIds.includes(node.id) && !identity.nodeIds.includes(record.fileId)) {
      throw new AgentCliError(
        "PERMISSION_DENIED",
        "この共有教材はトークンの範囲外です。",
        "トークンの範囲にある教材を確認してください。",
      );
    }
    const snapshot = await library.snapshot(record.fileId);
    if (!node.capabilities.editDocument || snapshot.role === "viewer") {
      throw new AgentCliError(
        "PERMISSION_DENIED",
        "この共有教材には編集する権限がありません。",
        "書き込みできるトークンと教材を確認してください。",
      );
    }
    return { epoch: snapshot.epoch, revision: snapshot.revision };
  });
  if (current.epoch !== record.epoch || current.revision !== record.revision) {
    throw new AgentCliError(
      "EDIT_CONFLICT",
      "教材の epoch または revision が変わったため、この操作は再開できません。",
      "最新の教材を読み直して確認してください。",
      { operationId: status.operationId, phase: status.phase, epoch: current.epoch, revision: current.revision },
    );
  }
  try {
    return await resumeSharedEditOperation(profile, operationId, {
      confirmNotApplied: true,
      snapshot: () => library.run(async () => {
        const snapshot = await library.snapshot(record.fileId);
        return { document: snapshot.document, revision: snapshot.revision, epoch: snapshot.epoch };
      }),
      callback: (request) => dispatchEditTool(library, identity, request, redact),
    });
  } catch (error) {
    throw mapResumeError(error);
  }
}

export interface RegisterRecoveryToolsOptions {
  profile: string;
  identity: AgentIdentity;
  library: SharedLibrary;
  redact?: AgentSecretRedactor;
}

export function registerRecoveryTools(server: McpServer, options: RegisterRecoveryToolsOptions) {
  const { profile, identity, library, redact } = options;
  const runTool = async (callback: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    let result: CallToolResult;
    try {
      result = await callback();
    } catch (error) {
      result = failureResult(error);
    }
    return redactResult(result, redact);
  };

  server.registerTool("list_edit_operations", {
    description: "このプロファイルに保存された共有教材の編集操作の状態と再開手順を一覧します。リクエスト本文は返しません。",
    inputSchema: listInputSchema,
  }, (rawInput) => runTool(async () => {
    const input = listInputSchema.parse(rawInput ?? {});
    const statuses = await listSharedEditOperations(profile);
    const operations = statuses
      .filter((item) => !input.fileId || item.fileId === input.fileId)
      .map(operationView);
    return withToolErrorHandling(async () => ({
      ok: true,
      message: `編集操作を ${operations.length} 件返しました。`,
      operations,
      count: operations.length,
    }));
  }));

  server.registerTool("get_edit_operation", {
    description: "操作IDの編集操作の状態と再開手順を返します。リクエスト本文は返しません。",
    inputSchema: getInputSchema,
  }, (rawInput) => runTool(async () => {
    const input = getInputSchema.parse(rawInput);
    const status = await getSharedEditOperation(profile, input.operationId);
    if (!status) {
      return toolFailure({
        code: "NOT_FOUND",
        message: "編集操作が見つかりません。",
        retryable: false,
        nextAction: "`node sigma.cjs operations` で操作IDを確認してください。",
      });
    }
    return withToolErrorHandling(async () => ({
      ok: true,
      message: "編集操作の状態を返しました。",
      operation: operationView(status),
    }));
  }));

  server.registerTool("resume_edit_operation", {
    description: "未反映と確認済みの編集操作だけを、同じプロファイルと元の教材の同じ epoch・revision で明示的に再開します。confirmNotApplied: true が必要です。不明・競合は再送しません。",
    inputSchema: resumeInputSchema,
  }, (rawInput) => runTool(async () => {
    const input = resumeInputSchema.parse(rawInput);
    if (input.confirmNotApplied !== true) {
      return toolFailure({
        code: "INVALID_INPUT",
        message: "この編集操作を再開するには、未反映であることの明示的な確認が必要です。",
        retryable: false,
        nextAction: "`node sigma.cjs operations <id>` で状態を確認し、未反映であることが確かな場合だけ confirmNotApplied: true を指定してください。",
      });
    }
    const resumed = await resumeOperation(profile, identity, library, input.operationId, redact);
    if (isToolResult(resumed) && resumed.isError) return resumed;
    const status = await getSharedEditOperation(profile, input.operationId);
    return withToolErrorHandling(async () => ({
      ok: true,
      message: "未反映の編集操作を明示的に再開しました。",
      ...(status ? { operation: operationView(status) } : {}),
    }));
  }));
}
