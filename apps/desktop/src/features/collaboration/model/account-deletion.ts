/**
 * Deleting the signed-in account on the shared server (`GET /account/deletion`, `POST /account/delete`).
 * The desktop app, the web app and the CLI all go through these functions, so they ask the same
 * questions and read the server's answers the same way. Each host only supplies how a request is sent.
 */

export const ACCOUNT_DELETION_PREVIEW_ROUTE = "/account/deletion";
export const ACCOUNT_DELETE_ROUTE = "/account/delete";
export const ACCOUNT_DELETION_CONFIRM = "delete-account";
/** Where the app sends people when deleting fails: the contact in the privacy policy. */
export const ACCOUNT_DELETION_SUPPORT_URL = "https://chocoschools.com/sigma-studio-privacy/";
export const ACCOUNT_DELETION_SUPPORT_CONTACT = "X @chocoschools";

const MAX_LISTED_MATERIALS = 500;

export type OwnedSharedMaterialKind = "workspace" | "folder" | "document";

/** A shared item the user owns that other people are members of. Deleting the account deletes it for them too. */
export interface OwnedSharedMaterial {
  catalogNodeId: string;
  kind: OwnedSharedMaterialKind;
  name: string;
  /** Members other than the user. */
  members: number;
}

export interface AccountDeletionSubscription {
  /** A Stripe subscription that can still bill. Deleting cancels it at once, without a refund. */
  active: boolean;
  status: string | null;
  proUntil: string | null;
}

export interface AccountDeletionPreview {
  ownedSharedMaterials: OwnedSharedMaterial[];
  subscription: AccountDeletionSubscription;
}

/** What the user explicitly agreed to after seeing the preview. */
export interface AccountDeletionConsent {
  deleteSharedMaterials: boolean;
  cancelSubscription: boolean;
}

/**
 * - `unavailable`: the server does not offer deletion yet (404). Nothing was deleted.
 * - `signed-out`: the sign-in expired (401). Nothing was deleted.
 * - `rejected`: the server refused the request (other 4xx). Nothing was deleted.
 * - `interrupted`: the server stopped part way (5xx) or could not be reached. Sending again finishes it.
 */
export type AccountDeletionFailure =
  | { state: "unavailable" }
  | { state: "signed-out" }
  | { state: "rejected"; code: string }
  | { state: "interrupted"; retryAfterMs: number };

export type AccountDeletionPreviewResult =
  | { state: "ready"; preview: AccountDeletionPreview }
  /** 410: this account is already deleted. */
  | { state: "deleted" }
  | AccountDeletionFailure;

export type AccountDeletionResult =
  | { state: "deleted"; alreadyDeleted: boolean }
  /** 409: nothing was deleted. Show `preview` and ask again for what `reason` names. */
  | { state: "confirm"; reason: "OWNED_SHARED_MATERIALS" | "SUBSCRIPTION_ACTIVE"; preview: AccountDeletionPreview }
  | AccountDeletionFailure;

export interface AccountDeletionResponse {
  status: number;
  /** The parsed JSON body, or null when there was none or it was not JSON. */
  body: unknown;
  retryAfterMs?: number;
}

/** Sends one request with the user's own sign-in (never an agent token). Throws when the server cannot be reached. */
export type AccountDeletionTransport = (
  request: { method: "GET" | "POST"; route: string; body?: unknown },
) => Promise<AccountDeletionResponse>;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readMaterial(value: unknown): OwnedSharedMaterial | null {
  const item = record(value);
  if (!item) return null;
  const { catalogNodeId, kind, name, members } = item;
  if (typeof catalogNodeId !== "string" || !/^[0-9a-f-]{36}$/i.test(catalogNodeId)) return null;
  if (kind !== "workspace" && kind !== "folder" && kind !== "document") return null;
  if (typeof members !== "number" || !Number.isInteger(members) || members < 0) return null;
  return { catalogNodeId, kind, name: typeof name === "string" ? name.slice(0, 500) : "", members };
}

/** Reads the preview the server sends with 200 and with 409. Throws on anything else. */
export function readAccountDeletionPreview(value: unknown): AccountDeletionPreview {
  const body = record(value);
  const subscription = record(body?.subscription);
  if (!body || !Array.isArray(body.ownedSharedMaterials) || body.ownedSharedMaterials.length > MAX_LISTED_MATERIALS
    || !subscription || typeof subscription.active !== "boolean") throw new Error("INVALID_ACCOUNT_DELETION_RESPONSE");
  const ownedSharedMaterials = body.ownedSharedMaterials.map(readMaterial);
  if (ownedSharedMaterials.some(item => !item)) throw new Error("INVALID_ACCOUNT_DELETION_RESPONSE");
  const text = (value: unknown) => typeof value === "string" ? value.slice(0, 100) : null;
  return {
    ownedSharedMaterials: ownedSharedMaterials as OwnedSharedMaterial[],
    subscription: { active: subscription.active, status: text(subscription.status), proUntil: text(subscription.proUntil) },
  };
}

function errorCode(body: unknown): string | null {
  const code = record(body)?.error;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null;
}

function failure(response: AccountDeletionResponse): AccountDeletionFailure {
  // The server is not set up for deletion (503 before anything is deleted): the same as not offering it.
  if (response.status === 404 || errorCode(response.body) === "ACCOUNT_DELETION_UNAVAILABLE") return { state: "unavailable" };
  if (response.status === 401) return { state: "signed-out" };
  if (response.status >= 500 || response.status === 429) return { state: "interrupted", retryAfterMs: response.retryAfterMs ?? 0 };
  return { state: "rejected", code: errorCode(response.body) ?? `HTTP_${response.status}` };
}

async function send(transport: AccountDeletionTransport, request: Parameters<AccountDeletionTransport>[0]):
Promise<AccountDeletionResponse | AccountDeletionFailure> {
  try {
    return await transport(request);
  } catch {
    // A request that never got an answer may still have reached the server. Deletion is idempotent.
    return { state: "interrupted", retryAfterMs: 0 };
  }
}

/** What deleting the account would take with it that needs the user's explicit agreement. */
export async function previewAccountDeletion(transport: AccountDeletionTransport): Promise<AccountDeletionPreviewResult> {
  const response = await send(transport, { method: "GET", route: ACCOUNT_DELETION_PREVIEW_ROUTE });
  if ("state" in response) return response;
  if (response.status === 410) return { state: "deleted" };
  if (response.status !== 200) return failure(response);
  try {
    return { state: "ready", preview: readAccountDeletionPreview(response.body) };
  } catch {
    return { state: "rejected", code: "INVALID_ACCOUNT_DELETION_RESPONSE" };
  }
}

/** Deletes the account. Sending it again after `interrupted` finishes the same deletion. */
export async function deleteAccount(transport: AccountDeletionTransport, consent: AccountDeletionConsent): Promise<AccountDeletionResult> {
  const response = await send(transport, {
    method: "POST",
    route: ACCOUNT_DELETE_ROUTE,
    body: {
      confirm: ACCOUNT_DELETION_CONFIRM,
      deleteSharedMaterials: consent.deleteSharedMaterials,
      cancelSubscription: consent.cancelSubscription,
    },
  });
  if ("state" in response) return response;
  if (response.status === 200) {
    const body = record(response.body);
    if (body?.deleted === true) return { state: "deleted", alreadyDeleted: body.alreadyDeleted === true };
    return { state: "rejected", code: "INVALID_ACCOUNT_DELETION_RESPONSE" };
  }
  if (response.status === 409) {
    const reason = errorCode(response.body);
    if (reason === "OWNED_SHARED_MATERIALS" || reason === "SUBSCRIPTION_ACTIVE") {
      try {
        return { state: "confirm", reason, preview: readAccountDeletionPreview(response.body) };
      } catch {
        return { state: "rejected", code: "INVALID_ACCOUNT_DELETION_RESPONSE" };
      }
    }
  }
  return failure(response);
}

/** Which agreements the preview asks for. Without one, deleting needs only the general confirmation. */
export function accountDeletionNeeds(preview: AccountDeletionPreview): { sharedMaterials: boolean; subscription: boolean } {
  return { sharedMaterials: preview.ownedSharedMaterials.length > 0, subscription: preview.subscription.active };
}

/** A `fetch` response read into what the functions above need. Bodies are small JSON. */
export async function readAccountDeletionFetchResponse(response: Response): Promise<AccountDeletionResponse> {
  const text = await response.text().catch(() => "");
  let body: unknown = null;
  if (text.length <= 1024 * 1024) {
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  }
  const retryAfter = response.headers.get("retry-after");
  const seconds = retryAfter && /^\d{1,6}$/.test(retryAfter.trim()) ? Number(retryAfter) * 1000 : 0;
  return { status: response.status, body, retryAfterMs: seconds };
}
