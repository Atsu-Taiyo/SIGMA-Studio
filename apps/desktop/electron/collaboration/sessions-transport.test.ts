import { afterEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { CollaborationSessions } from "./sessions";
import { CollaborationHttpError } from "./transport";

vi.mock("electron", () => ({ safeStorage: {} }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
function fixture() {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const account = new AbortController();
  let actor = "account-before";
  const sessions = new CollaborationSessions("/unused-transport-fixture", {} as LocalSigmaDocStore, () => {});
  Object.defineProperty(sessions, "auth", { value: {
    cancelSignIn: () => {}, config: { apiUrl: "https://sync.example.test" }, user: () => ({ id: actor }),
    accountSignal: () => account.signal, authorization: async () => "Bearer fixture",
  } });
  return { sessions, account, switchActor: () => { actor = "account-after"; } };
}
it("cancels active requests with the account lifetime and never follows redirects", async () => {
  const { sessions, account } = fixture();
  const started = Promise.withResolvers<void>();
  const request = vi.fn((_url: URL, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    started.resolve();
  }));
  vi.stubGlobal("fetch", request);
  const pending = sessions.request("/catalog/capabilities");
  const rejected = expect(pending).rejects.toThrow("ACCOUNT_CHANGED");
  await started.promise;
  account.abort();
  await rejected;
  expect(request.mock.calls[0][1].redirect).toBe("error");
});
it("rejects an old account response even if the transport completes after cancellation", async () => {
  const { sessions, account, switchActor } = fixture();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", vi.fn(() => { started.resolve(); return response.promise; }));
  const pending = sessions.request("/catalog/capabilities");
  const rejected = expect(pending).rejects.toThrow("ACCOUNT_CHANGED");
  await started.promise;
  account.abort(); switchActor();
  response.resolve(Response.json({ privateOldAccount: true }));
  await rejected;
});

it.each([
  { name: "deletion preview", run: (sessions: CollaborationSessions) => sessions.previewAccountDeletion(),
    response: () => new Response(null, { status: 410 }) },
  { name: "deletion confirmation", run: (sessions: CollaborationSessions) => sessions.deleteAccount({
    deleteSharedMaterials: false, cancelSubscription: false,
  }), response: () => Response.json({ deleted: true }) },
])("keeps the current sign-in when a previous account's $name completes", async ({ run, response }) => {
  const { sessions, account, switchActor } = fixture();
  const signOut = vi.spyOn(sessions, "signOut").mockResolvedValue(undefined);
  const started = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", vi.fn(() => { started.resolve(); return settled.promise; }));

  const pending = run(sessions);
  await started.promise;
  account.abort();
  switchActor();
  settled.resolve(response());

  await expect(pending).rejects.toThrow("ACCOUNT_CHANGED");
  expect(signOut).not.toHaveBeenCalled();
});

it("retains the HTTP status and Retry-After on a server error", async () => {
  const { sessions } = fixture();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "RATE_LIMIT" }, { status: 429, headers: { "Retry-After": "90" } })));
  await expect(sessions.request("/catalog/delta", {})).rejects.toMatchObject({ status: 429, retryAfterMs: 90_000 });
  await expect(sessions.request("/catalog/delta", {})).rejects.toBeInstanceOf(CollaborationHttpError);
});

it.each(["headers", "body"])("preserves normal shutdown cancellation while reading %s", async phase => {
  const { sessions } = fixture();
  const started = Promise.withResolvers<void>();
  const aborted = new DOMException("This operation was aborted", "AbortError");
  vi.stubGlobal("fetch", vi.fn((_url: URL, options: RequestInit) => {
    if (phase === "headers") return new Promise<Response>((_resolve, reject) => {
      options.signal!.addEventListener("abort", () => reject(aborted), { once: true });
      started.resolve();
    });
    return Promise.resolve(new Response(new ReadableStream({ start(controller) {
      options.signal!.addEventListener("abort", () => controller.error(aborted), { once: true });
      started.resolve();
    } }), { headers: { "Content-Type": "application/json" } }));
  }));
  const pending = sessions.request("/catalog/capabilities");
  const rejected = expect(pending).rejects.toBe(aborted);
  await started.promise;
  await sessions.close();
  await rejected;
});

// MISS.md R21: a refused sync is logged with the server's code and reason only as far as this app knows
// their words; a code-shaped word it does not know is the HTTP status.
it("logs a refused sync with only the codes and words this app knows", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-sync-failed-log-"));
  try {
    const sessions = new CollaborationSessions(root, {} as LocalSigmaDocStore, () => {});
    const log = (sessions as unknown as { logSaveFailure(event: string, fileId: string, error: unknown): void }).logSaveFailure.bind(sessions);
    log("shared-document-sync-failed", "file_1", new CollaborationHttpError("TANAKA_TARO", 400, 0, { action: "updates", reason: "custom@content.#.hanakoYamada in TanakaTaro" }));
    log("shared-document-sync-failed", "file_1", new CollaborationHttpError("HANAKO_YAMADA", 409, 0, { action: "updates" }));
    log("shared-document-sync-failed", "file_1", new CollaborationHttpError("INVALID_REQUEST", 400, 0, { action: "updates", reason: "custom@content" }));
    const ledger = await fs.readFile(path.join(root, "data", "logs", "ledger.log"), "utf8");
    const entries = ledger.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entries.map(({ error, status, reason }) => ({ error, status, reason }))).toEqual([
      { error: "HTTP_400", status: 400, reason: "custom@content.#.*" },
      { error: "HTTP_409", status: 409, reason: "HTTP_409" },
      { error: "INVALID_REQUEST", status: 400, reason: "custom@content" },
    ]);
    for (const text of ["TANAKA", "HANAKO", "hanako", "Tanaka"]) expect(ledger).not.toContain(text);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
