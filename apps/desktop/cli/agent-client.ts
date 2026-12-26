import { AsyncLocalStorage } from "node:async_hooks";
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stdin } from "node:process";
import { z } from "zod";
import { CollaborationHttpError, readResponseJson, responseError } from "@/features/collaboration/client/transport";
import { COLLABORATION_PROTOCOL } from "@/features/collaboration/model/protocol";
import { durableWrite } from "../electron/collaboration/journal";
import type { parseSharedImage } from "../electron/collaboration/shared-assets";
import desktopPackage from "../package.json";
import { cliContractFiles, compareServerContract, ServerContractSchema, type ContractComparison, type ServerContract } from "./server-contract";

declare const __SIGMA_CLI_COLLABORATION_URL__: string | null;

const ServerRevisionSchema = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/u);
const IdentitySchema = z.object({
  userId: z.string().min(1).max(180),
  tokenId: z.string().min(1).max(180),
  label: z.string().min(1).max(64),
  access: z.enum(["read", "write"]),
  canCreate: z.boolean().optional(),
  nodeIds: z.array(z.string().min(1).max(180)).nullable(),
  expiresAt: z.iso.datetime({ offset: true }),
  serverRevision: ServerRevisionSchema,
});
export type AgentIdentity = z.infer<typeof IdentitySchema>;

export class AgentCliError extends Error {
  /** `nextAction`: what to do for this failure in particular, in place of the code's usual advice. */
  constructor(
    readonly code: string, message: string, readonly nextAction?: string, readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
  }
}

export const SERVER_UNAVAILABLE = "SERVER_UNAVAILABLE";
export const SERVER_CONTRACT_UNAVAILABLE = "SERVER_CONTRACT_UNAVAILABLE";
export const SERVER_CONTRACT_UNREADABLE = "SERVER_CONTRACT_UNREADABLE";

/** How a request to the sharing server failed: its refusal, or the CLI's own reason (no connection, an incompatible server). */
export type ServerFailure = AgentCliError | CollaborationHttpError;

/** The requests this CLI sends to the sharing server. What a refusal means can depend on the request it refused. */
export const SERVER_REQUESTS = ["whoami", "catalog", "snapshot", "asset-get", "asset-put", "approve"] as const;
export type ServerRequest = (typeof SERVER_REQUESTS)[number];

function serverRequest(pathname: string, method: string): ServerRequest | undefined {
  if (pathname === "/agent/whoami") return "whoami";
  if (pathname === "/catalog/delta") return "catalog";
  const action = /^\/documents\/[^/]+\/(snapshot|approve|assets\/[^/]+)$/u.exec(pathname)?.[1];
  if (action === "snapshot" || action === "approve") return action;
  if (action) return method === "PUT" ? "asset-put" : "asset-get";
  return undefined;
}

const failedRequests = new WeakMap<ServerFailure, ServerRequest>();

/** The request a failure answered, when it came from one this CLI sent. */
export function failedRequest(failure: unknown): ServerRequest | undefined {
  return failure instanceof AgentCliError || failure instanceof CollaborationHttpError ? failedRequests.get(failure) : undefined;
}

function noteRequest(error: unknown, request: ServerRequest | undefined): never {
  if (request && (error instanceof AgentCliError || error instanceof CollaborationHttpError) && !failedRequests.has(error)) {
    failedRequests.set(error, request);
  }
  throw error;
}

const lastServerFailure = new AsyncLocalStorage<{ failure?: ServerFailure }>();

/**
 * Runs `callback` keeping how its last request to the server ended. A step that catches a refusal (the
 * shared approval turns every server failure into its own message) cannot hide it from the caller.
 */
export function trackServerFailures<T>(callback: (lastFailure: () => ServerFailure | undefined) => Promise<T>): Promise<T> {
  const slot: { failure?: ServerFailure } = {};
  return lastServerFailure.run(slot, () => callback(() => slot.failure));
}

/** Runs one request to the server, and whatever the CLI must check of its answer, so `trackServerFailures` sees how it ended. */
export async function tracked<T>(request: () => Promise<T>): Promise<T> {
  const slot = lastServerFailure.getStore();
  try {
    const result = await request();
    if (slot) slot.failure = undefined;
    return result;
  } catch (error) {
    if (slot) slot.failure = error instanceof AgentCliError || error instanceof CollaborationHttpError ? error : undefined;
    throw error;
  }
}

export function redactAgentSecrets(text: string): string {
  return text.replace(/sga_[A-Za-z0-9_-]{43}/gu, "[SIGMA_AGENT_TOKEN]");
}

/**
 * Masks the userinfo of every URL (`https://user:pass@mirror/...` → `https://[REDACTED]@mirror/...`).
 * Download mirrors, proxies and registries take credentials this way, and Playwright and npm print
 * the URL they failed on. The match runs to the last `@` before the path, so a password with a raw
 * `@` is masked whole.
 */
export function redactUrlCredentials(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/giu, "$1[REDACTED]@");
}

export type AgentSecretRedactor = (text: string) => string;

export function stringifyAgentOutput(value: unknown, redact: AgentSecretRedactor): string {
  return JSON.stringify(value, (_key, item: unknown) => typeof item === "string" ? redact(item) : item);
}

function tokenFile(): string {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "sigma", "agent-token");
}

function requireAgentToken(value: string): string {
  if (!value.trim()) throw new AgentCliError("AGENT_TOKEN_REQUIRED", "エージェント用トークンを指定してください。");
  return value;
}

function tokenFromLine(value: string): string {
  return requireAgentToken(value.replace(/\r?\n$/u, ""));
}

export async function readAgentTokenFromStdin(): Promise<string> {
  if (stdin.isTTY) {
    throw new AgentCliError("TOKEN_STDIN_REQUIRED", "エージェント用トークンを標準入力へ渡してください。");
  }
  let value = "";
  for await (const chunk of stdin.setEncoding("utf8")) value += chunk;
  return tokenFromLine(value);
}

export async function loadAgentToken(): Promise<string> {
  if (process.env.SIGMA_AGENT_TOKEN !== undefined) return requireAgentToken(process.env.SIGMA_AGENT_TOKEN);
  let file;
  try {
    file = await open(tokenFile(), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new AgentCliError("AGENT_TOKEN_REQUIRED", "SIGMA_AGENT_TOKEN を設定するか、sigma login でトークンを保存してください。");
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      throw new AgentCliError("AGENT_TOKEN_FILE_INVALID", "保存済みトークンは所有者だけが読める通常ファイルにしてください。");
    }
    return tokenFromLine(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

export async function saveAgentToken(token: string): Promise<void> {
  const file = tokenFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await durableWrite(file, requireAgentToken(token) + "\n");
}

export function agentServerOrigin(): string {
  const source = process.env.SIGMA_COLLABORATION_URL
    ?? (typeof __SIGMA_CLI_COLLABORATION_URL__ === "string" ? __SIGMA_CLI_COLLABORATION_URL__ : null);
  if (!source) throw new AgentCliError("SERVER_URL_REQUIRED", "SIGMA_COLLABORATION_URL に共同編集サーバーを指定してください。");
  try {
    const url = new URL(source);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) {
      throw new Error();
    }
    return url.origin;
  } catch {
    throw new AgentCliError("SERVER_URL_INVALID", "共同編集サーバーは HTTPS のオリジンで指定してください。");
  }
}

/**
 * The one deployment a developer or a test has checked by hand. With it, the revision alone decides and
 * the server's contract is not read. A distributed `sigma.cjs` has none: every deployment changes it.
 */
function pinnedServerRevision(): string | undefined {
  const pinned = process.env.SIGMA_COLLABORATION_REVISION?.trim();
  if (!pinned) return undefined;
  const revision = ServerRevisionSchema.safeParse(pinned);
  if (!revision.success) {
    throw new AgentCliError("SERVER_REVISION_INVALID", "SIGMA_COLLABORATION_REVISION の値がサーバーの revision の形ではありません。");
  }
  return revision.data;
}

/**
 * Reads what the server tells anyone. The agent token stays out: the server refuses it on these routes.
 * No answer is told apart from an unusable one, because only the first is worth trying again.
 */
async function readPublicRoute<T>(origin: string, route: "/contract" | "/health", schema: z.ZodType<T>): Promise<T> {
  const unavailable = (reason: string) => new AgentCliError(SERVER_CONTRACT_UNAVAILABLE,
    `接続先のサーバーと互換があるかを、まだ確かめられていません（${route} の応答を得られませんでした: ${reason}）。互換が無いという意味ではありません。書き込みの前に止めました。`);
  const unreadable = (reason: string) => new AgentCliError(SERVER_CONTRACT_UNREADABLE,
    `接続先のサーバーと互換があるかを確かめられません（${route} の応答を使えません: ${reason}）。書き込みの前に止めました。`);
  const response = await fetch(new URL(route, origin), { redirect: "error", signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw unavailable("通信できません"); });
  if (!response.ok) {
    await response.body?.cancel();
    throw ([408, 429].includes(response.status) || response.status >= 500 ? unavailable : unreadable)(`HTTP ${response.status}`);
  }
  const body = await readResponseJson<unknown>(response, 1024 * 1024, () => { throw unavailable("通信が途中で切れました"); })
    .catch((error: unknown) => { throw error instanceof AgentCliError ? error : unreadable("JSON として読めません"); });
  const result = schema.safeParse(body);
  if (!result.success) throw unreadable("形が違います");
  return result.data;
}

const REPLACE_CLI = "新しい sigma.cjs に替えてから、同じ引数で実行し直してください。";
const SERVER_BEHIND = "サーバーの更新がまだの可能性があるので、利用者に伝えてください。";

function contractMismatch(result: Extract<ContractComparison, { compatible: false }>, server: ServerContract): AgentCliError {
  const what = "protocol" in result
    ? `共同編集のプロトコルの版が CLI は ${COLLABORATION_PROTOCOL}、サーバーは ${result.protocol} です`
    : `サーバーが教材を扱うファイルのうち ${result.differing.length} 件が、この CLI の内容と違い、サーバーが受け付ける内容にも入っていません`;
  const older = result.older === "cli" ? "CLI のほうが古いと考えられます。"
    : result.older === "server" ? "サーバーのほうが古いと考えられます。"
      : "CLI とサーバーのどちらが古いかは、この情報だけでは決められません。";
  return new AgentCliError("SERVER_CONTRACT_MISMATCH",
    `この CLI (${desktopPackage.version}) は、接続先のサーバーと互換がありません。${what}。${older}このまま編集すると内容の一部が失われるおそれがあるので、書き込みの前に止めました。`,
    result.older === "cli" ? REPLACE_CLI
      : result.older === "server" ? SERVER_BEHIND
        : `配布されている最新の sigma.cjs に替えてください。すでに最新なら、${SERVER_BEHIND}`,
    {
      cliVersion: desktopPackage.version,
      olderSide: result.older ?? "unknown",
      ...(server.publicCommit ? { serverPublicCommit: server.publicCommit } : {}),
      ...("differing" in result ? { differingFiles: result.differing.slice(0, 10), differingFileCount: result.differing.length } : {}),
    });
}

const HealthSchema = z.object({ protocol: z.number().int().positive(), revision: ServerRevisionSchema });

/**
 * The one judgement of whether this CLI may use the server at `origin`: connecting, every write and
 * `sigma check-server` all ask here. It reads both public routes, because a server deployed on 2026-12-13 or
 * earlier names its protocol only at `/health`. Where both name one, the one this CLI does not speak counts.
 */
async function checkServerContract(origin: string) {
  const own = cliContractFiles();
  if (!own) {
    throw new AgentCliError("CLI_CONTRACT_MISSING", "この CLI には、サーバーとの互換を確かめるための記録が入っていません。");
  }
  const [contract, health] = await Promise.all([
    readPublicRoute(origin, "/contract", ServerContractSchema), readPublicRoute(origin, "/health", HealthSchema),
  ]);
  const protocol = [contract.protocol, health.protocol].find((named) => named !== undefined && named !== COLLABORATION_PROTOCOL);
  const result = compareServerContract({ ...contract, protocol }, own);
  if (!result.compatible) throw contractMismatch(result, contract);
  return { ...health, ...result, publicCommit: contract.publicCommit };
}

/** What `sigma check-server` reports, from the two routes the server answers to anyone. It needs no token. */
export async function checkServer() {
  const server = agentServerOrigin();
  const { protocol, revision, files, updated, publicCommit } = await checkServerContract(server);
  return {
    server, protocol, revision,
    contract: { compatible: true, files, updatedFiles: updated, ...(publicCommit ? { publicCommit } : {}) },
  };
}

export class AgentClient {
  readonly origin = agentServerOrigin();
  readonly #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  readonly redactSecrets: AgentSecretRedactor = (text) =>
    redactAgentSecrets(text.replaceAll(this.#token, "[SIGMA_AGENT_TOKEN]"));

  request(route: string, init: RequestInit = {}): Promise<Response> {
    const request = serverRequest(new URL(route, this.origin).pathname, init.method ?? "GET");
    return tracked(() => this.#request(route, init).catch((error: unknown) => noteRequest(error, request)));
  }

  async #request(route: string, init: RequestInit): Promise<Response> {
    const url = new URL(route, this.origin);
    if (url.origin !== this.origin) throw new AgentCliError("SERVER_URL_INVALID", "共同編集サーバーの接続先が変わりました。");
    const headers = new Headers(init.headers);
    try {
      headers.set("Authorization", `Bearer ${this.#token}`);
    } catch {
      throw new AgentCliError("AGENT_TOKEN_INVALID", "エージェント用トークンを HTTP ヘッダーとして送信できません。");
    }
    const response = await fetch(url, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    }).catch(() => { throw new AgentCliError(SERVER_UNAVAILABLE, "共同編集サーバーに接続できません。"); });
    // The route lets a refusal of the approval be told apart from one of an earlier sync.
    if (!response.ok) throw await responseError(response, url.pathname);
    return response;
  }

  async uploadAsset(fileId: string, assetId: string, image: ReturnType<typeof parseSharedImage>): Promise<void> {
    const response = await this.request(`/documents/${encodeURIComponent(fileId)}/assets/${assetId}`, {
      method: "PUT", headers: { "Content-Type": image.type }, body: image.bytes,
    });
    await response.body?.cancel();
  }

  async json<T>(route: string, limit: number, body?: unknown): Promise<T> {
    const init = body === undefined ? undefined : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    };
    return readResponseJson<T>(await this.request(route, init), limit);
  }

  /** Who the token speaks for, once the server is known to be compatible. Every write asks again right before it. */
  async requirePaperSupport(): Promise<void> {
    const contract = await readPublicRoute(this.origin, "/contract", z.object({ sigmaDocVersions: z.array(z.string()).optional() }));
    if (!contract.sigmaDocVersions?.includes("2.2"))
      throw new AgentCliError("AGENT_CREATION_UNSUPPORTED", "接続先のサーバーは SigmaDoc 2.2 にまだ対応していません。");
  }

  whoami(): Promise<AgentIdentity> {
    return tracked(() => this.#whoami());
  }

  async #whoami(): Promise<AgentIdentity> {
    const pinned = pinnedServerRevision();
    const response = await this.json<unknown>("/agent/whoami", 64 * 1024).catch((error: unknown) => {
      // A server deployed before agent tokens (Internal #40) has no such route and answers 404.
      if (error instanceof CollaborationHttpError && error.status === 404 && ["NOT_FOUND", "HTTP_404"].includes(error.message)) {
        noteRequest(new AgentCliError("AGENT_TOKENS_UNSUPPORTED", "接続先の共同編集サーバーはエージェント用トークンにまだ対応していません。サーバーが更新されるまで、この CLI は使えません。"), "whoami");
      }
      throw error;
    });
    const result = IdentitySchema.safeParse(response);
    if (!result.success) throw new AgentCliError("INVALID_AGENT_RESPONSE", "共同編集サーバーの認証応答が不正です。");
    if (pinned === undefined) {
      // Asked each time: a server deployed since the last check may run other files.
      await checkServerContract(this.origin);
    } else if (result.data.serverRevision !== pinned) {
      throw new AgentCliError("SERVER_REVISION_MISMATCH", `SIGMA_COLLABORATION_REVISION で指定したサーバー revision は ${pinned} ですが、接続先は ${result.data.serverRevision} です。`);
    }
    return result.data;
  }
}
