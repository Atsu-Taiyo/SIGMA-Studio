import {
  ACCOUNT_DELETE_ROUTE,
  ACCOUNT_DELETION_PREVIEW_ROUTE,
  type AccountDeletionTransport,
  type OwnedSharedMaterial,
} from "@/features/collaboration/model/account-deletion";

/**
 * Behaves like the sharing server's `/account/deletion` and `/account/delete`
 * (SIGMA-Studio-Internal docs/collaboration-account-deletion.md).
 */
export function fakeAccountServer(initial: {
  enabled?: boolean;
  owned?: OwnedSharedMaterial[];
  subscription?: boolean;
  failNext?: number;
} = {}) {
  const state = { enabled: initial.enabled ?? true, owned: initial.owned ?? [], subscription: initial.subscription ?? false,
    deleted: false, failNext: initial.failNext ?? 0, requests: [] as { method: string; route: string; body?: unknown }[] };
  const preview = () => ({
    ownedSharedMaterials: state.owned,
    subscription: { active: state.subscription, status: state.subscription ? "active" : null, proUntil: state.subscription ? "2027-01-17T00:00:00Z" : null },
  });
  const transport: AccountDeletionTransport = async request => {
    state.requests.push(request);
    if (!state.enabled) return { status: 404, body: { error: "NOT_FOUND" } };
    if (state.failNext > 0) { state.failNext--; return { status: 503, body: { error: "UNAVAILABLE" }, retryAfterMs: 2000 }; }
    if (request.method === "GET" && request.route === ACCOUNT_DELETION_PREVIEW_ROUTE) {
      return state.deleted ? { status: 410, body: { error: "ACCOUNT_DELETED" } } : { status: 200, body: preview() };
    }
    if (request.method === "POST" && request.route === ACCOUNT_DELETE_ROUTE) {
      const body = request.body as { confirm?: string; deleteSharedMaterials?: boolean; cancelSubscription?: boolean };
      if (state.deleted) return { status: 200, body: { deleted: true, alreadyDeleted: true } };
      if (body.confirm !== "delete-account") return { status: 400, body: { error: "CONFIRMATION_REQUIRED" } };
      if (state.owned.length && body.deleteSharedMaterials !== true) return { status: 409, body: { error: "OWNED_SHARED_MATERIALS", ...preview() } };
      if (state.subscription && body.cancelSubscription !== true) return { status: 409, body: { error: "SUBSCRIPTION_ACTIVE", ...preview() } };
      state.deleted = true;
      return { status: 200, body: { deleted: true, alreadyDeleted: false } };
    }
    return { status: 404, body: { error: "NOT_FOUND" } };
  };
  return { state, transport };
}

