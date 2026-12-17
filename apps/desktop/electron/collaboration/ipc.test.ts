import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { registerCollaborationIpc } from "./ipc";
import type { CollaborationSessions } from "./sessions";
import type { DesktopSharedCatalog } from "./catalog";
vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
afterEach(() => vi.clearAllMocks());

function handler(name: string) {
  const callback = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === `collaboration:${name}`)![1];
  const frame = {};
  return (...args: unknown[]) => callback({ senderFrame: frame, sender: { mainFrame: frame } } as Parameters<typeof callback>[0], ...args);
}

it("allows cleanup cancellation without configuration, while sign-in still fails", async () => {
  registerCollaborationIpc({ auth: null } as unknown as CollaborationSessions);
  expect(handler("cancel-sign-in")).not.toThrow();
  await expect(handler("sign-in-google")()).rejects.toThrow("COLLABORATION_NOT_CONFIGURED");
  expect(() => handler("agent-tokens-list")("account")).toThrow("COLLABORATION_NOT_CONFIGURED");
});

it("limits agent token requests to the current account and validates IPC inputs", () => {
  const actorId = vi.fn<() => string | null>(() => "account");
  const list = vi.fn();
  const create = vi.fn();
  const revoke = vi.fn();
  const revokeAll = vi.fn();
  const targets = vi.fn();
  registerCollaborationIpc({
    auth: {}, actorId, listAgentTokens: list, createAgentToken: create, revokeAgentToken: revoke, revokeAllAgentTokens: revokeAll,
  } as unknown as CollaborationSessions, { listAgentTokenTargets: targets } as unknown as DesktopSharedCatalog);
  const input = { label: "  Claude Duet  ", access: "read", expiresInDays: 365, nodeIds: ["catalog-node"] };
  expect(() => handler("agent-tokens-list")("previous-account")).toThrow("ACCOUNT_CHANGED");
  expect(() => handler("agent-tokens-revoke-all")("previous-account")).toThrow("ACCOUNT_CHANGED");
  expect(() => handler("agent-tokens-create")("account", { ...input, expiresInDays: 366 })).toThrow("INVALID_AGENT_TOKEN_INPUT");
  expect(() => handler("agent-tokens-create")("account", { ...input, label: " " })).toThrow("INVALID_AGENT_TOKEN_INPUT");
  expect(() => handler("agent-tokens-create")("account", { ...input, nodeIds: ["../catalog"] })).toThrow("INVALID_AGENT_TOKEN_INPUT");
  const nodeIds = Array.from({ length: 100 }, (_, index) => `node-${index}`);
  expect(() => handler("agent-tokens-create")("account", { ...input, nodeIds: [...nodeIds, "extra"] })).toThrow("INVALID_AGENT_TOKEN_INPUT");
  expect(() => handler("agent-tokens-revoke")("account", "../catalog")).toThrow("INVALID_AGENT_TOKEN_INPUT");
  expect(list).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
  expect(revokeAll).not.toHaveBeenCalled();
  handler("agent-tokens-list")("account");
  handler("agent-tokens-create")("account", { ...input, nodeIds });
  handler("agent-tokens-revoke")("account", "token-id");
  handler("agent-tokens-revoke-all")("account");
  handler("agent-tokens-targets")("account");
  expect(list).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledExactlyOnceWith({ ...input, nodeIds, label: "Claude Duet" });
  expect(revoke).toHaveBeenCalledExactlyOnceWith("token-id");
  expect(revokeAll).toHaveBeenCalledOnce();
  expect(targets).toHaveBeenCalledExactlyOnceWith("account");
  actorId.mockReturnValue(null);
  expect(() => handler("agent-tokens-targets")("account")).toThrow("AUTH_REQUIRED");
});

// MISS.md R34: a window's repair of a lost shape reaches main checked like an edit.
it("passes a window's repair on to main, checked like an edit", () => {
  const repair = vi.fn(async () => {});
  registerCollaborationIpc({ auth: {}, repair } as unknown as CollaborationSessions);
  const operationId = "11111111-1111-4111-8111-111111111111";
  expect(() => handler("repair")("file", "AAAA", "not-an-id", 1)).toThrow();
  expect(() => handler("repair")("file", "AAAA", operationId, 0)).toThrow();
  expect(() => handler("repair")("file", "A".repeat(3_000_001), operationId, 1)).toThrow();
  expect(repair).not.toHaveBeenCalled();
  void handler("repair")("file", "AAAA", operationId, 1, "journal-1");
  expect(repair).toHaveBeenCalledExactlyOnceWith("file", "AAAA", operationId, 1, "journal-1");
});

it("takes a window's title fields with its page: closed, reloaded or crashed", () => {
  const titleEditing = vi.fn(), windowGone = vi.fn();
  registerCollaborationIpc({ auth: {}, addWriter: vi.fn(), removeWriter: vi.fn() } as unknown as CollaborationSessions,
    { titleEditing, windowGone } as unknown as DesktopSharedCatalog);
  const callback = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === "collaboration:title-editing")![1];
  const frame = {};
  const sender = Object.assign(new EventEmitter(), { id: 7, mainFrame: frame });
  const visit = "11111111-1111-4111-8111-111111111111";
  void callback({ senderFrame: frame, sender } as unknown as Parameters<typeof callback>[0], "file", visit, true);
  void callback({ senderFrame: frame, sender } as unknown as Parameters<typeof callback>[0], "file", visit, false);
  expect(titleEditing.mock.calls).toEqual([[7, "file", visit, true], [7, "file", visit, false]]);
  for (const event of ["did-navigate", "render-process-gone", "destroyed"]) sender.emit(event);
  expect(windowGone.mock.calls).toEqual([[7], [7], [7]]);
});

// These tests isolate handler behavior; sender authorization is tested in trusted-ipc.test.ts.
vi.mock("../trusted-ipc", async () => ({ ipcMain: (await import("electron")).ipcMain }));

it("limits account deletion to the account the window shows and takes only the two agreements", async () => {
  const actorId = vi.fn<() => string | null>(() => "account");
  const previewAccountDeletion = vi.fn(async () => ({ state: "deleted" as const }));
  const deleteAccount = vi.fn(async () => ({ state: "deleted" as const, alreadyDeleted: false }));
  const status = vi.fn(async () => ({}));
  registerCollaborationIpc({ auth: {}, actorId, previewAccountDeletion, deleteAccount } as unknown as CollaborationSessions,
    { status } as unknown as DesktopSharedCatalog);
  await expect(handler("account-deletion-preview")("previous-account")).rejects.toThrow("ACCOUNT_CHANGED");
  await expect(handler("delete-account")("previous-account", { deleteSharedMaterials: true, cancelSubscription: true })).rejects.toThrow("ACCOUNT_CHANGED");
  await expect(handler("delete-account")("account", { deleteSharedMaterials: "yes", cancelSubscription: true })).rejects.toThrow("INVALID_ACCOUNT_DELETION_INPUT");
  await expect(handler("delete-account")("account", { deleteSharedMaterials: true, cancelSubscription: true, extra: 1 })).rejects.toThrow("INVALID_ACCOUNT_DELETION_INPUT");
  expect(deleteAccount).not.toHaveBeenCalled();
  await handler("account-deletion-preview")("account");
  await handler("delete-account")("account", { deleteSharedMaterials: false, cancelSubscription: true });
  expect(deleteAccount).toHaveBeenCalledExactlyOnceWith({ deleteSharedMaterials: false, cancelSubscription: true });
  // The catalog learns at once that this device is signed out.
  expect(status).toHaveBeenCalledTimes(2);
});
