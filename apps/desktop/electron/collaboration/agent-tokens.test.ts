import { afterEach, expect, it, vi } from "vitest";
import type { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { CollaborationSessions } from "./sessions";

vi.mock("electron", () => ({ safeStorage: {} }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const secret = `sga_${Buffer.alloc(32, 7).toString("base64url")}`;
const token = {
  id: "token-1", label: "Grok Bot", access: "write", nodeIds: ["catalog-node-1"],
  createdAt: "2026-12-06T01:00:00Z", expiresAt: "2027-03-06T01:00:00+00:00",
  lastUsedAt: null, revokedAt: null,
};
const input = { label: token.label, access: "write" as const, nodeIds: token.nodeIds, expiresInDays: 90 };

function fixture() {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const account = new AbortController();
  const sessions = new CollaborationSessions("/unused-agent-token-fixture", {} as LocalSigmaDocStore, () => {});
  Object.defineProperty(sessions, "auth", { value: {
    config: { apiUrl: "https://sync.example.test" },
    user: () => ({ id: "account" }),
    accountSignal: () => account.signal,
    authorization: async () => "Bearer fixture-supabase-session",
  } });
  const fetch = vi.fn<(route: URL, init: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", fetch);
  return { sessions, fetch };
}

it("calls the JWT-authenticated management routes and only exposes a secret for issuance", async () => {
  const { sessions, fetch } = fixture();
  const revoked = { ...token, revokedAt: "2026-12-06T02:00:00Z" };
  fetch
    .mockResolvedValueOnce(Response.json({ token, secret }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ tokens: [{ ...token, secret }], secret }))
    .mockResolvedValueOnce(Response.json({ token: { ...revoked, secret }, secret }))
    .mockResolvedValueOnce(Response.json({ tokens: [revoked] }));
  await expect(sessions.createAgentToken(input)).resolves.toEqual({ token, secret });
  await expect(sessions.listAgentTokens()).resolves.toEqual([token]);
  await expect(sessions.revokeAgentToken(token.id)).resolves.toEqual(revoked);
  await expect(sessions.listAgentTokens()).resolves.toEqual([revoked]);
  expect(fetch.mock.calls.map(([url, options]) => ({
    url: url.href, method: options.method ?? "GET", body: options.body,
    authorization: new Headers(options.headers).get("Authorization"), redirect: options.redirect,
  }))).toEqual([
    { url: "https://sync.example.test/agent-tokens", method: "POST", body: JSON.stringify(input), authorization: "Bearer fixture-supabase-session", redirect: "error" },
    { url: "https://sync.example.test/agent-tokens", method: "GET", body: undefined, authorization: "Bearer fixture-supabase-session", redirect: "error" },
    { url: "https://sync.example.test/agent-tokens/token-1/revoke", method: "POST", body: "{}", authorization: "Bearer fixture-supabase-session", redirect: "error" },
    { url: "https://sync.example.test/agent-tokens", method: "GET", body: undefined, authorization: "Bearer fixture-supabase-session", redirect: "error" },
  ]);
});

it.each([
  { ...token, expiresAt: "2027-02-30T01:00:00Z" },
  { ...token, nodeIds: [123] },
  { ...token, access: "admin" },
  { ...token, label: "🐢".repeat(65) },
  { ...token, id: "../catalog" },
])("rejects malformed list metadata before delivering it to IPC", async malformed => {
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValue(Response.json({ tokens: [token, malformed] }));
  await expect(sessions.listAgentTokens()).rejects.toThrow(/^INVALID_AGENT_TOKEN_RESPONSE$/);
});

it("rejects invalid issuance and malformed JSON without echoing the secret", async () => {
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json({ token, secret: `${secret.slice(0, -1)}B` }));
  fetch.mockResolvedValueOnce(new Response(`"${secret}`, { headers: { "Content-Type": "application/json" } }));
  await expect(sessions.createAgentToken(input)).rejects.toThrow(/^INVALID_AGENT_TOKEN_RESPONSE$/);
  await expect(sessions.createAgentToken(input)).rejects.toThrow(/^INVALID_AGENT_TOKEN_RESPONSE$/);
});

it("requires revocation to return the requested token with its revocation date", async () => {
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json({ token }));
  fetch.mockResolvedValueOnce(Response.json({ token: { ...token, id: "different", revokedAt: token.createdAt } }));
  await expect(sessions.revokeAgentToken(token.id)).rejects.toThrow("INVALID_AGENT_TOKEN_RESPONSE");
  await expect(sessions.revokeAgentToken(token.id)).rejects.toThrow("INVALID_AGENT_TOKEN_RESPONSE");
});

it("posts bulk revocation using the same authenticated transport and checks the updated list", async () => {
  const { sessions, fetch } = fixture();
  const revoked = { ...token, revokedAt: token.createdAt };
  fetch.mockResolvedValueOnce(Response.json({ tokens: [{ ...revoked, secret }] }));
  fetch.mockResolvedValueOnce(Response.json({ tokens: [token] }));
  await expect(sessions.revokeAllAgentTokens()).resolves.toEqual([revoked]);
  await expect(sessions.revokeAllAgentTokens()).rejects.toThrow("INVALID_AGENT_TOKEN_RESPONSE");
  expect(fetch).toHaveBeenNthCalledWith(1, new URL("https://sync.example.test/agent-tokens/revoke-all"), expect.objectContaining({
    method: "POST", body: "{}", headers: new Headers({ Authorization: "Bearer fixture-supabase-session", "Content-Type": "application/json" }),
  }));
});

it("preserves the service token-limit error", async () => {
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValue(Response.json({ error: "AGENT_TOKEN_LIMIT" }, { status: 409 }));
  await expect(sessions.createAgentToken(input)).rejects.toMatchObject({ message: "AGENT_TOKEN_LIMIT", status: 409 });
});

it("reports a sharing server from before agent tokens as a missing route", async () => {
  // The deployed server answers any route it does not know with 404 NOT_FOUND (checked against revision 2ef4a415).
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValue(Response.json({ error: "NOT_FOUND" }, { status: 404 }));
  await expect(sessions.listAgentTokens()).rejects.toMatchObject({ message: "NOT_FOUND", status: 404 });
});
