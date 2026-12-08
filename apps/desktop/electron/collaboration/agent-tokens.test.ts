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
  await expect(sessions.listAgentTokens()).resolves.toEqual({ tokens: [token], unreadable: 0 });
  await expect(sessions.revokeAgentToken(token.id)).resolves.toEqual(revoked);
  await expect(sessions.listAgentTokens()).resolves.toEqual({ tokens: [revoked], unreadable: 0 });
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
  { ...token, id: "token-2", expiresAt: "2027-02-30T01:00:00Z" },
  { ...token, id: "token-2", nodeIds: [123] },
  { ...token, id: "token-2", access: "admin" },
  { ...token, id: "../catalog" },
  { ...token, id: undefined },
  "token-2",
])("leaves out one malformed token, counts it, and keeps the others manageable", async malformed => {
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValue(Response.json({ tokens: [token, malformed] }));
  const listed = await sessions.listAgentTokens();
  expect(listed).toEqual({ tokens: [token], unreadable: 1 });
  expect(JSON.stringify(listed)).not.toContain("../catalog");
});

it("rejects a list response that is not a list", async () => {
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json({ tokens: { 0: token } }));
  fetch.mockResolvedValueOnce(Response.json([token]));
  await expect(sessions.listAgentTokens()).rejects.toThrow(/^INVALID_AGENT_TOKEN_RESPONSE$/);
  await expect(sessions.listAgentTokens()).rejects.toThrow(/^INVALID_AGENT_TOKEN_RESPONSE$/);
});

// The server keeps any name of 1 to 64 characters (Internal #40), including ones the issue form refuses.
const oddNames = [
  { ...token, id: "token-space", label: " " },
  { ...token, id: "token-ideographic", label: "\u3000" },
  { ...token, id: "token-empty", label: "" },
  { ...token, id: "token-missing", label: undefined },
  { ...token, id: "token-long", label: "🐢".repeat(65) },
];

it("lists tokens whatever name the server kept", async () => {
  const { sessions, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json({ tokens: [token, ...oddNames] }));
  const listed = await sessions.listAgentTokens();
  expect(listed.unreadable).toBe(0);
  expect(listed.tokens.map(item => [item.id, item.label])).toEqual([
    [token.id, token.label], ["token-space", " "], ["token-ideographic", "\u3000"], ["token-empty", ""], ["token-missing", ""],
    ["token-long", "🐢".repeat(64)],
  ]);
});

it("revokes a token whatever name the server kept", async () => {
  const { sessions, fetch } = fixture();
  const revokedAt = "2026-12-06T02:00:00Z";
  fetch.mockResolvedValueOnce(Response.json({ token: { ...oddNames[1], revokedAt } }));
  await expect(sessions.revokeAgentToken("token-ideographic")).resolves.toMatchObject({ id: "token-ideographic", label: "\u3000", revokedAt });
});

it("revokes all tokens whatever names the server kept", async () => {
  const { sessions, fetch } = fixture();
  const revokedAt = "2026-12-06T02:00:00Z";
  fetch.mockResolvedValueOnce(Response.json({ tokens: [token, ...oddNames].map(item => ({ ...item, revokedAt })) }));
  const revokedAll = await sessions.revokeAllAgentTokens();
  expect(revokedAll.unreadable).toBe(0);
  expect(revokedAll.tokens).toHaveLength(6);
  expect(revokedAll.tokens.every(item => item.revokedAt === revokedAt)).toBe(true);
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
  await expect(sessions.revokeAllAgentTokens()).resolves.toEqual({ tokens: [revoked], unreadable: 0 });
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
