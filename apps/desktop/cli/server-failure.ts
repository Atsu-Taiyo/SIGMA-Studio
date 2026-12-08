import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import { readRefusalReason } from "@/features/collaboration/model/refusal-reason";
import { toolFailure } from "../mcp/sigma-doc-mcp-response";
import { AgentCliError, type ServerFailure } from "./agent-client";

export interface CliFailure {
  code: string;
  message: string;
  retryable: boolean;
  nextAction: string;
  details?: Record<string, unknown>;
}

/** Refusals that say the token itself is no longer accepted. */
const TOKEN_CODES = new Set(["AGENT_TOKEN_INVALID", "AUTH_REQUIRED", "AUTH_EXPIRED", "AUTH_IDENTITY_CHANGED"]);
/** Refusals that say the token, or its owner, may not do this. */
const PERMISSION_CODES = new Set([
  "AGENT_TOKEN_FORBIDDEN", "FORBIDDEN", "ACCESS_DENIED", "READ_ONLY", "EDITOR_REQUIRED", "MEMBERSHIP_REQUIRED",
  "OWNER_REQUIRED", "ADMIN_REQUIRED", "PRO_REQUIRED", "SHARE_LOCKED",
]);
/** Refusals because the shared document changed since it was read. */
const CHANGED_CODES = new Set(["PROPOSAL_CONFLICT", "EPOCH_CHANGED", "REVISION_MISMATCH"]);

function refusal(error: CollaborationHttpError): CliFailure {
  // The server's code as the app reads it: a known code (whatever the status), else HTTP_<status>.
  const code = error.message;
  const reason = readRefusalReason(error.details.reason);
  const details = {
    status: error.status,
    ...(reason && reason !== code ? { reason } : {}),
    ...(error.details.action ? { request: error.details.action } : {}),
    ...(error.retryAfterMs > 0 ? { retryAfterSeconds: Math.ceil(error.retryAfterMs / 1000) } : {}),
  };
  const said = `共同編集サーバーが要求を断りました: ${code}${reason && reason !== code ? `（${reason}）` : ""}。`;
  const failure = (message: string, retryable: boolean, nextAction: string): CliFailure =>
    ({ code, message: `${said}${message}`, retryable, nextAction, details });
  switch (refusalKind(code, error.status)) {
    case "token":
      return failure("トークンが失効したか、期限が切れた可能性があります。", false,
        "同じトークンで再試行しても通りません。利用者にアプリでエージェント用トークンの状態を確かめてもらい、必要なら発行し直したトークンを SIGMA_AGENT_TOKEN に設定してください。");
    case "permission":
      return failure("このトークンでは、この操作が許可されていません。", false,
        "同じトークンで再試行しても通りません。利用者に、トークンの権限（読み取りのみか書き込みか）と共有範囲、教材での役割を確かめてもらってください。");
    case "changed":
      return failure("共有教材が読んだ後に変わりました。", true, "教材を読み直し、最新の revision で同じ編集をし直してください。");
    case "busy":
      return failure("要求が多すぎるため、しばらく受け付けられません。", true,
        "error.details.retryAfterSeconds（無ければ1分）待ってから、同じ引数で再試行してください。");
    case "missing":
      return failure("対象が見つかりません。教材が削除されたか、トークンの共有範囲から外れた可能性があります。", false,
        "sigma list で共有範囲の教材を確かめ、必要なら利用者に共有範囲を確かめてもらってください。");
    case "unavailable":
      return failure("共同編集サーバーが一時的に使えない可能性があります。", true,
        "時間をおいて同じ引数で再試行してください。続く場合は利用者に伝えてください。");
    case "refused":
      return failure("同じ要求を送り直しても受け付けられません。", false,
        "error.code と error.details.reason を利用者に伝え、要求を直すか、利用者の判断を待ってください。");
  }
}

/** What a refusal asks of the agent: by its code, and by its HTTP status for a code not listed here. */
function refusalKind(code: string, status: number) {
  if (TOKEN_CODES.has(code)) return "token";
  if (PERMISSION_CODES.has(code)) return "permission";
  if (CHANGED_CODES.has(code)) return "changed";
  if (status === 401) return "token";
  if (status === 403) return "permission";
  if (status === 409) return "changed";
  if (status === 429) return "busy";
  if (status === 404) return "missing";
  return status >= 500 ? "unavailable" : "refused";
}

const CLIENT_NEXT_ACTIONS: Record<string, { retryable: boolean; nextAction: string }> = {
  SERVER_UNAVAILABLE: { retryable: true, nextAction: "接続を確かめ、同じ引数で再試行してください。" },
  AGENT_TOKENS_UNSUPPORTED: { retryable: false, nextAction: "接続先のサーバーが対応するまで使えないことを利用者に伝えてください。" },
  SERVER_REVISION_MISMATCH: { retryable: false, nextAction: "接続先のサーバーと互換のある sigma.cjs を利用者に用意してもらってください。" },
};

/** What the CLI reports for a failure: the server's own code and reason, and what to do next. */
export function describeFailure(error: unknown): CliFailure {
  if (error instanceof CollaborationHttpError) return refusal(error);
  if (error instanceof AgentCliError) {
    return {
      code: error.code,
      message: error.message,
      ...(CLIENT_NEXT_ACTIONS[error.code] ?? { retryable: false, nextAction: "メッセージを利用者に伝え、指示を待ってください。" }),
    };
  }
  return {
    code: "CLI_FAILED",
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
    nextAction: "メッセージを利用者に伝え、指示を待ってください。",
  };
}

export function serverFailureResult(failure: ServerFailure): CallToolResult {
  return toolFailure(describeFailure(failure));
}

function failureCode(result: CallToolResult): unknown {
  const error = (result.structuredContent as { error?: { code?: unknown } } | undefined)?.error;
  return error?.code;
}

/**
 * A tool call that failed after the server refused its last request fails for the server's reason. The
 * step in between only guesses (the shared approval reads any refusal as a failed sync), and its guess
 * would tell an agent to retry a revoked token. A result that already carries the server's code keeps
 * its own details (the approval limit's retry time).
 */
export function withServerFailure(result: CallToolResult, failure: ServerFailure | undefined): CallToolResult {
  if (!result.isError || !failure) return result;
  return failureCode(result) === describeFailure(failure).code ? result : serverFailureResult(failure);
}
