import { describe, expect, it, vi } from "vitest";
import { fakeAccountServer } from "../tests/helpers/fake-account-server";
import { runAccountDelete } from "./account";

const shared = { catalogNodeId: "11111111-2222-4333-8444-555555555555", kind: "document" as const, name: "二次関数", members: 1 };

function signedIn(server: ReturnType<typeof fakeAccountServer>) {
  const signOut = vi.fn(async () => {});
  return { signIn: vi.fn(async () => ({ transport: server.transport, signOut })), signOut };
}

describe("sigma account delete", () => {
  it("only shows what would be deleted without --yes, and signs the one-time sign-in out", async () => {
    const server = fakeAccountServer({ owned: [shared], subscription: true });
    const { signIn, signOut } = signedIn(server);
    const result = await runAccountDelete({ yes: false, deleteSharedMaterials: false, cancelSubscription: false }, signIn);
    expect(result).toMatchObject({ ok: true, data: { dryRun: true, ownedSharedMaterials: [shared], needs: { sharedMaterials: true, subscription: true } } });
    expect(server.state.requests.map(request => request.method)).toEqual(["GET"]);
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("asks for the same agreements as the app before sending the deletion", async () => {
    const server = fakeAccountServer({ owned: [shared], subscription: true });
    const { signIn } = signedIn(server);
    const result = await runAccountDelete({ yes: true, deleteSharedMaterials: false, cancelSubscription: true }, signIn);
    expect(result).toMatchObject({ ok: false, code: "OWNED_SHARED_MATERIALS",
      details: { requiredFlags: ["--delete-shared-materials"], ownedSharedMaterials: [shared] } });
    expect(server.state.requests.every(request => request.method === "GET")).toBe(true);
    expect(server.state.deleted).toBe(false);
  });

  it("deletes with --yes and every needed flag, without signing out the deleted account", async () => {
    const server = fakeAccountServer({ owned: [shared], subscription: true });
    const { signIn, signOut } = signedIn(server);
    expect(await runAccountDelete({ yes: true, deleteSharedMaterials: true, cancelSubscription: true }, signIn))
      .toEqual({ ok: true, data: { deleted: true, alreadyDeleted: false } });
    expect(server.state.requests.at(-1)?.body).toEqual({ confirm: "delete-account", deleteSharedMaterials: true, cancelSubscription: true });
    expect(signOut).not.toHaveBeenCalled();
    expect(await runAccountDelete({ yes: true, deleteSharedMaterials: false, cancelSubscription: false }, signedIn(server).signIn))
      .toEqual({ ok: true, data: { deleted: true, alreadyDeleted: true } });
  });

  it("says nothing was deleted and where to ask when the server does not offer deletion", async () => {
    const result = await runAccountDelete({ yes: true, deleteSharedMaterials: false, cancelSubscription: false }, signedIn(fakeAccountServer({ enabled: false })).signIn);
    expect(result).toMatchObject({ ok: false, code: "ACCOUNT_DELETION_UNAVAILABLE", retryable: false });
    expect(result.ok ? "" : result.message + result.nextAction).toContain("何も削除していません");
    expect(result.ok ? "" : result.nextAction).toContain("@chocoschools");
  });

  it("tells an interrupted deletion to be run again", async () => {
    const server = fakeAccountServer();
    const { signIn } = signedIn(server);
    const transport = server.transport;
    let calls = 0;
    const flaky = vi.fn(async () => ({ transport: async (request: Parameters<typeof transport>[0]) => {
      if (request.method === "POST" && calls++ === 0) return { status: 503, body: null, retryAfterMs: 3000 };
      return transport(request);
    }, signOut: async () => {} }));
    expect(await runAccountDelete({ yes: true, deleteSharedMaterials: false, cancelSubscription: false }, flaky))
      .toMatchObject({ ok: false, code: "ACCOUNT_DELETION_INTERRUPTED", retryable: true, details: { retryAfterSeconds: 3 } });
    expect(await runAccountDelete({ yes: true, deleteSharedMaterials: false, cancelSubscription: false }, signIn))
      .toMatchObject({ ok: true, data: { deleted: true } });
  });
});
