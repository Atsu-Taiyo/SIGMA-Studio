import { describe, expect, it } from "vitest";
import { fakeAccountServer } from "../../../../tests/helpers/fake-account-server";
import {
  deleteAccount,
  previewAccountDeletion,
  readAccountDeletionFetchResponse,
  type AccountDeletionTransport,
  type OwnedSharedMaterial,
} from "./account-deletion";

const shared: OwnedSharedMaterial = { catalogNodeId: "11111111-2222-4333-8444-555555555555", kind: "workspace", name: "数学科", members: 3 };

describe("account deletion", () => {
  it("deletes an account with nothing that needs agreement, and the same request again answers deleted", async () => {
    const server = fakeAccountServer();
    expect(await previewAccountDeletion(server.transport)).toEqual({ state: "ready", preview: expect.objectContaining({ ownedSharedMaterials: [] }) });
    const consent = { deleteSharedMaterials: false, cancelSubscription: false };
    expect(await deleteAccount(server.transport, consent)).toEqual({ state: "deleted", alreadyDeleted: false });
    expect(server.state.requests.at(-1)?.body).toEqual({ confirm: "delete-account", ...consent });
    expect(await deleteAccount(server.transport, consent)).toEqual({ state: "deleted", alreadyDeleted: true });
    expect(await previewAccountDeletion(server.transport)).toEqual({ state: "deleted" });
  });

  it("asks again for shared materials with members, then for the subscription, deleting nothing until both are agreed", async () => {
    const server = fakeAccountServer({ owned: [shared], subscription: true });
    const preview = await previewAccountDeletion(server.transport);
    expect(preview).toEqual({ state: "ready", preview: {
      ownedSharedMaterials: [shared], subscription: { active: true, status: "active", proUntil: "2027-01-17T00:00:00Z" },
    } });
    expect(await deleteAccount(server.transport, { deleteSharedMaterials: false, cancelSubscription: true }))
      .toEqual({ state: "confirm", reason: "OWNED_SHARED_MATERIALS", preview: expect.objectContaining({ ownedSharedMaterials: [shared] }) });
    expect(await deleteAccount(server.transport, { deleteSharedMaterials: true, cancelSubscription: false }))
      .toMatchObject({ state: "confirm", reason: "SUBSCRIPTION_ACTIVE" });
    expect(server.state.deleted).toBe(false);
    expect(await deleteAccount(server.transport, { deleteSharedMaterials: true, cancelSubscription: true })).toEqual({ state: "deleted", alreadyDeleted: false });
  });

  it("reports a server without deletion (404) and other refusals as nothing deleted", async () => {
    const closed = fakeAccountServer({ enabled: false });
    expect(await previewAccountDeletion(closed.transport)).toEqual({ state: "unavailable" });
    expect(await deleteAccount(closed.transport, { deleteSharedMaterials: true, cancelSubscription: true })).toEqual({ state: "unavailable" });
    const refusing: AccountDeletionTransport = async () => ({ status: 403, body: { error: "AGENT_TOKEN_FORBIDDEN" } });
    expect(await deleteAccount(refusing, { deleteSharedMaterials: false, cancelSubscription: false })).toEqual({ state: "rejected", code: "AGENT_TOKEN_FORBIDDEN" });
    const unconfigured: AccountDeletionTransport = async () => ({ status: 503, body: { error: "ACCOUNT_DELETION_UNAVAILABLE" } });
    expect(await deleteAccount(unconfigured, { deleteSharedMaterials: false, cancelSubscription: false })).toEqual({ state: "unavailable" });
    const expired: AccountDeletionTransport = async () => ({ status: 401, body: { error: "AUTH_REQUIRED" } });
    expect(await previewAccountDeletion(expired)).toEqual({ state: "signed-out" });
  });

  it("treats 5xx and an unreachable server as interrupted, and sending again finishes", async () => {
    const server = fakeAccountServer({ failNext: 1 });
    const consent = { deleteSharedMaterials: false, cancelSubscription: false };
    expect(await deleteAccount(server.transport, consent)).toEqual({ state: "interrupted", retryAfterMs: 2000 });
    expect(await deleteAccount(async () => { throw new TypeError("fetch failed"); }, consent)).toEqual({ state: "interrupted", retryAfterMs: 0 });
    expect(await deleteAccount(server.transport, consent)).toEqual({ state: "deleted", alreadyDeleted: false });
  });

  it("rejects malformed answers instead of showing them", async () => {
    const odd: AccountDeletionTransport = async () => ({ status: 200, body: { ownedSharedMaterials: [{ catalogNodeId: "../x", kind: "document", members: 1 }], subscription: { active: false } } });
    expect(await previewAccountDeletion(odd)).toEqual({ state: "rejected", code: "INVALID_ACCOUNT_DELETION_RESPONSE" });
    const notDeleted: AccountDeletionTransport = async () => ({ status: 200, body: { deleted: false } });
    expect(await deleteAccount(notDeleted, { deleteSharedMaterials: false, cancelSubscription: false })).toEqual({ state: "rejected", code: "INVALID_ACCOUNT_DELETION_RESPONSE" });
  });

  it("reads fetch responses with Retry-After and without JSON", async () => {
    expect(await readAccountDeletionFetchResponse(new Response("oops", { status: 503, headers: { "Retry-After": "5" } })))
      .toEqual({ status: 503, body: null, retryAfterMs: 5000 });
    expect(await readAccountDeletionFetchResponse(Response.json({ deleted: true }))).toEqual({ status: 200, body: { deleted: true }, retryAfterMs: 0 });
  });
});
