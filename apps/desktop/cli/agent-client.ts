import { AsyncLocalStorage } from "node:async_hooks";
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stdin } from "node:process";
import { z } from "zod";
import { CollaborationHttpError, readResponseJson, responseError } from "@/features/collaboration/client/transport";
import { durableWrite } from "../electron/collaboration/journal";
import type { parseSharedImage } from "../electron/collaboration/shared-assets";

declare const __SIGMA_CLI_COLLABORATION_URL__: string | null;
declare const __SIGMA_CLI_SERVER_REVISION__: string | null;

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
  constructor(readonly code: string, message: string, readonly nextAction?: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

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

async function tracked<T>(request: () => Promise<T>): Promise<T> {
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

function agentServerOrigin(): string {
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

function configuredServerRevision(): string {
  const configured = process.env.SIGMA_COLLABORATION_REVISION
    ?? (typeof __SIGMA_CLI_SERVER_REVISION__ === "string" ? __SIGMA_CLI_SERVER_REVISION__ : null);
  const revision = ServerRevisionSchema.safeParse(configured);
  if (!revision.success) {
    throw new AgentCliError("SERVER_REVISION_REQUIRED", "この CLI と互換性を確認したサーバーの revision を SIGMA_COLLABORATION_REVISION に指定してください。");
  }
  return revision.data;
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
    }).catch(() => { throw new AgentCliError("SERVER_UNAVAILABLE", "共同編集サーバーに接続できません。"); });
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

  whoami(): Promise<AgentIdentity> {
    return tracked(() => this.#whoami());
  }

  async #whoami(): Promise<AgentIdentity> {
    const expected = configuredServerRevision();
    const response = await this.json<unknown>("/agent/whoami", 64 * 1024).catch((error: unknown) => {
      // A server deployed before agent tokens (Internal #40) has no such route and answers 404.
      if (error instanceof CollaborationHttpError && error.status === 404 && ["NOT_FOUND", "HTTP_404"].includes(error.message)) {
        noteRequest(new AgentCliError("AGENT_TOKENS_UNSUPPORTED", "接続先の共同編集サーバーはエージェント用トークンにまだ対応していません。サーバーが更新されるまで、この CLI は使えません。"), "whoami");
      }
      throw error;
    });
    const result = IdentitySchema.safeParse(response);
    if (!result.success) throw new AgentCliError("INVALID_AGENT_RESPONSE", "共同編集サーバーの認証応答が不正です。");
    if (result.data.serverRevision !== expected) {
      throw new AgentCliError("SERVER_REVISION_MISMATCH", `この CLI が使うサーバー revision は ${expected} です。接続先は ${result.data.serverRevision} です。互換のある CLI を使ってください。`);
    }
    return result.data;
  }
}
