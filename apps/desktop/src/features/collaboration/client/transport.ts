import type { SaveState } from "../model/protocol";
import { readRefusalCode, readRefusalReason } from "../model/refusal-reason";

/** Bounded reads apply to decoded response bytes, including chunked/compressed bodies. */
export async function readResponseBytes(response: Response, limit: number, onReadError?: (error: unknown) => never): Promise<Uint8Array> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > limit) {
    await response.body?.cancel();
    throw new Error("RESPONSE_LIMIT");
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read().catch(error => {
        if (onReadError) return onReadError(error);
        throw error;
      });
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("RESPONSE_LIMIT");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function readResponseJson<T>(response: Response, limit: number, onReadError?: (error: unknown) => never): Promise<T> {
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json" && !type?.endsWith("+json")) {
    await response.body?.cancel();
    throw new Error("INVALID_RESPONSE_TYPE");
  }
  // Only stream reads use the host's transport classifier. Decoding and JSON validation must fail closed.
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readResponseBytes(response, limit, onReadError))) as T;
}

export function retryAfterMilliseconds(value: string | null, now = Date.now()): number {
  if (!value) return 0;
  const seconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}

/**
 * What a refusal of the document's images names (#251). A server that predates these fields sends only
 * the code, so every field is optional.
 */
export interface AssetRefusalDetails {
  /** `sigma-doc-storage://` image ids the document would refer to that the server never received. */
  missingAssetIds?: string[];
  /** Ids of the objects whose `src` is no image reference of this document at all. */
  invalidAssetReferences?: string[];
  /** The refused operation of the batch (newer servers name it for any refusal of an edit). */
  operationId?: string;
}

/**
 * What a refusal says beyond its code, for the people looking into it. The code alone (most refusals are
 * `INVALID_REQUEST`) does not say which check failed, and the server keeps few of its own logs.
 */
export interface RefusalDetails extends AssetRefusalDetails {
  retryAt?: string | null;
  /**
   * Which check refused the request (e.g. `custom@content.#.children`), rebuilt by `readRefusalReason` from
   * the codes and field names this app knows: never the server's text as it came. It comes with
   * `INVALID_REQUEST`: a code that already names the check (`MISSING_PRECONDITION`) comes without one, and
   * so does every refusal from a server that predates it.
   */
  reason?: string;
  /** The document request that was refused (`updates`, `sync`, `approve`, `assets`…), as the server logs it. */
  action?: string;
  /** The ink chunks a combined ink write (`ink/commit`) was refused for (SigmaDoc 2.1). */
  chunkIds?: string[];
}

export class CollaborationHttpError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs = 0, readonly details: RefusalDetails = {}) { super(message); }
}

/** The segment the server names a document request by: `/documents/<id>/<action>/…`. */
function documentAction(route: string | undefined): string | undefined {
  const action = route && /^\/documents\/[^/?#]+\/([a-z][a-z-]{0,39})(?:[/?#]|$)/.exec(route)?.[1];
  return action || undefined;
}

/** The name of a shared image: its content (SHA-256) when the share began with it, or a UUID when it was added later. */
export const ASSET_ID = /^[A-Za-z0-9_-]{1,180}$/;
function boundedIds(value: unknown, pattern: RegExp): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && pattern.test(item)).slice(0, 100) : undefined;
}

/** `route`: the request's path, so the refusal says which request it answered. */
export async function responseError(response: Response, route?: string): Promise<CollaborationHttpError> {
  const value = await readResponseJson<unknown>(response, 64 * 1024).catch(() => null);
  const body = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const code = body.error;
  const retryAt = typeof body.retryAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(body.retryAt)
    && Number.isFinite(Date.parse(body.retryAt)) ? body.retryAt : body.retryAt === null ? null : undefined;
  const missingAssetIds = boundedIds(body.missingAssetIds, ASSET_ID);
  const invalidAssetReferences = boundedIds(body.invalidAssetReferences, /^[^\0]{0,200}$/);
  const chunkIds = boundedIds(body.chunkIds, /^[A-Za-z0-9_-]{1,120}$/);
  const operationId = typeof body.operationId === "string" && /^[0-9a-f-]{36}$/i.test(body.operationId) ? body.operationId : undefined;
  const reason = readRefusalReason(body.reason);
  const action = documentAction(route);
  return new CollaborationHttpError(
    // Only a code this app knows: anything else the server put there is shown and logged as `HTTP_<status>`.
    readRefusalCode(code, response.status),
    response.status, retryAfterMilliseconds(response.headers.get("retry-after")),
    {
      ...(missingAssetIds ? { missingAssetIds } : {}), ...(invalidAssetReferences ? { invalidAssetReferences } : {}), ...(operationId ? { operationId } : {}),
      ...(reason ? { reason } : {}), ...(action ? { action } : {}), ...(retryAt !== undefined ? { retryAt } : {}),
      ...(chunkIds ? { chunkIds } : {}),
    },
  );
}

/**
 * The server refused the request itself (400/409/413): resending it unchanged gets the same answer until
 * the request or the server changes. A shared document whose oldest unsent edit is refused cannot send
 * any later edit either, so this is told apart from being unreachable (network, 5xx, 429) and from
 * access (401/403) — e.g. a server whose document schema is older than this app (MISS.md R20).
 */
export function isServerRejection(error: unknown): error is CollaborationHttpError {
  return error instanceof CollaborationHttpError && [400, 409, 413].includes(error.status);
}

/**
 * Raised on this device instead of resending edits the server already refused for their images, and
 * that could not be repaired automatically (#251). Nothing changes until the user edits, adds an image
 * or retries, so asking again would only get the same 400.
 */
export const ASSET_RECOVERY_REQUIRED = "ASSET_RECOVERY_REQUIRED";

/**
 * The server refused an edit for the images it refers to (#251): an image it never received
 * (`MISSING_ASSET`, the only code older servers send) or a `src` that is no image of the document.
 */
export function isAssetRefusal(error: unknown): error is CollaborationHttpError {
  return error instanceof CollaborationHttpError && error.status === 400
    && ["MISSING_ASSET", "INVALID_ASSET_REFERENCE", ASSET_RECOVERY_REQUIRED].includes(error.message);
}

/**
 * The server refused unsent edits of a shared document for something other than their images
 * (`INVALID_REQUEST` for a rule this app does not know, MISS.md R21; a payload too large; an operation
 * id it holds with other content). The same edits get the same answer until they, the app or the
 * server change. A changed epoch or missing access is not this: the document's state says so instead.
 */
export function isEditRefusal(error: unknown): error is CollaborationHttpError {
  return isServerRejection(error) && error.details.action === "updates" && !isAssetRefusal(error)
    && syncFailureStatus(error) === "sync-rejected";
}

/**
 * Raised on this device instead of sending again edits the server refused (`isEditRefusal`) and that one
 * merged update did not get through either. It repeats the server's answer, so the edits keep saying
 * why they wait, without asking the server again.
 */
export class HeldRefusal extends CollaborationHttpError {}

/** The server will not store this image (type, size, or an id it holds with other bytes). */
export function isAssetUploadRefusal(error: unknown): error is CollaborationHttpError {
  return error instanceof CollaborationHttpError && [400, 409, 413, 415].includes(error.status);
}

/** The save state a failed synchronization leaves a shared document in. */
export function syncFailureStatus(error: unknown): SaveState {
  if (/EPOCH/.test(String(error))) return "epoch-error";
  if (
    (error instanceof CollaborationHttpError && [401, 403].includes(error.status))
    || /ACCESS|MEMBERSHIP|READ_ONLY|DOCUMENT_UNAVAILABLE|AUTH_REQUIRED|ACCOUNT_CHANGED/.test(String(error))
  )
    return "permission-error";
  return isServerRejection(error) ? "sync-rejected" : "offline";
}

/** Equal jitter avoids synchronized clients; server Retry-After remains a minimum. */
export function retryDelay(failures: number, error?: unknown): number {
  const ceiling = Math.min(60_000, 10_000 * 2 ** Math.min(Math.max(0, failures - 1), 4));
  return Math.max(ceiling / 2 + Math.random() * ceiling / 2,
    error instanceof CollaborationHttpError ? error.retryAfterMs : 0);
}
