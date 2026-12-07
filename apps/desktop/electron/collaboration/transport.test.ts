import { afterEach, expect, it, vi } from "vitest";
import { CollaborationHttpError, readResponseBytes, readResponseJson, responseError, retryAfterMilliseconds, retryDelay, syncFailureStatus } from "./transport";

afterEach(() => vi.restoreAllMocks());

it("cancels an unbounded chunked body immediately on overflow", async () => {
  const cancel = vi.fn();
  let reads = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { reads++; controller.enqueue(new Uint8Array(1024)); }, cancel,
  }, { highWaterMark: 0 });
  await expect(readResponseBytes(new Response(stream), 2048)).rejects.toThrow("RESPONSE_LIMIT");
  expect(reads).toBe(3);
  expect(cancel).toHaveBeenCalledOnce();
});

it("counts UTF-8 bytes and rejects non-JSON responses without reading them", async () => {
  await expect(readResponseJson(Response.json({ text: "あいう" }), 12)).rejects.toThrow("RESPONSE_LIMIT");
  const cancel = vi.fn();
  await expect(readResponseJson(new Response(new ReadableStream({ cancel }), { headers: { "content-type": "text/html" } }), 1024)).rejects.toThrow("INVALID_RESPONSE_TYPE");
  expect(cancel).toHaveBeenCalledOnce();
});

it("preserves HTTP status and retry deadlines without exposing arbitrary server text", async () => {
  const error = await responseError(Response.json({ error: "RATE_LIMIT" }, { status: 429, headers: { "Retry-After": "120" } }));
  expect(error).toMatchObject({ status: 429, retryAfterMs: 120_000, message: "RATE_LIMIT" });
  expect((await responseError(Response.json({ error: "private request content" }, { status: 502 }))).message).toBe("HTTP_502");
  expect(retryAfterMilliseconds("Thu, 01 Oct 2026 10:00:02 GMT", Date.parse("2026-10-01T10:00:00Z"))).toBe(2000);
  expect(retryAfterMilliseconds("invalid")).toBe(0);
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  expect([1, 2, 3, 10].map(n => retryDelay(n))).toEqual([7500, 15000, 30000, 45000]);
  expect(retryDelay(1, new CollaborationHttpError("RATE_LIMIT", 429, 120_000))).toBe(120_000);
});

// A code-shaped word is not enough to be shown or logged: only codes this app knows are kept as they came.
it("keeps a refusal's code only when this app knows it", async () => {
  const codeOf = async (error: unknown, status: number) => (await responseError(Response.json({ error }, { status }))).message;
  expect(await codeOf("INVALID_REQUEST", 400)).toBe("INVALID_REQUEST");
  expect(await codeOf("ACCESS_DENIED", 403)).toBe("ACCESS_DENIED");
  expect(await codeOf("AUTH_PROVIDER_UNAVAILABLE", 503)).toBe("AUTH_PROVIDER_UNAVAILABLE");
  expect(await codeOf("TANAKA_TARO", 400)).toBe("HTTP_400");
  expect(await codeOf("HANAKO_YAMADA_0312", 409)).toBe("HTTP_409");
  expect(await codeOf("HTTP_400", 403)).toBe("HTTP_403");
});

// MISS.md R20: a refused edit blocks every later one; showing it as "Offline" hid a week-long stall.
it("tells a server refusing the document's edits apart from being offline", () => {
  expect(syncFailureStatus(new CollaborationHttpError("INVALID_REQUEST", 400))).toBe("sync-rejected");
  expect(syncFailureStatus(new CollaborationHttpError("SCHEMA_MISMATCH", 409))).toBe("sync-rejected");
  expect(syncFailureStatus(new CollaborationHttpError("PAYLOAD_LIMIT", 413))).toBe("sync-rejected");
  expect(syncFailureStatus(new CollaborationHttpError("EPOCH_MISMATCH", 409))).toBe("epoch-error");
  expect(syncFailureStatus(new CollaborationHttpError("FORBIDDEN", 403))).toBe("permission-error");
  expect(syncFailureStatus(new Error("READ_ONLY"))).toBe("permission-error");
  expect(syncFailureStatus(new CollaborationHttpError("HTTP_502", 502))).toBe("offline");
  expect(syncFailureStatus(new CollaborationHttpError("RATE_LIMIT", 429))).toBe("offline");
  expect(syncFailureStatus(new TypeError("fetch failed"))).toBe("offline");
});

// The server names the check that refused a request (a code, a schema path or a function name, never the
// material). The app keeps what it can check, with the request the refusal answered, and ignores anything else.
it("keeps the reason the server gives for a refusal and the request it refused", async () => {
  const route = "/documents/77777777-7777-4777-8777-777777777777/updates";
  const named = await responseError(Response.json({ error: "INVALID_REQUEST", reason: "custom@content.#.children" }, { status: 400 }), route);
  expect(named).toMatchObject({ message: "INVALID_REQUEST", status: 400, details: { reason: "custom@content.#.children", action: "updates" } });
  expect((await responseError(Response.json({ error: "INVALID_REQUEST" }, { status: 400 }), route)).details).toEqual({ action: "updates" });
  expect((await responseError(Response.json({ error: "INVALID_REQUEST", reason: "第2問の解答" }, { status: 400 }), route)).details.reason).toBeUndefined();
  expect((await responseError(Response.json({ error: "INVALID_REQUEST", reason: { code: "custom" } }, { status: 400 }))).details).toEqual({});
  expect((await responseError(Response.json({ error: "INVALID_REQUEST", reason: "x".repeat(301) }, { status: 400 }))).details.reason).toBeUndefined();
  expect((await responseError(Response.json({ error: "PROPOSAL_CONFLICT" }, { status: 409 }), "/documents/abc/approve")).details.action).toBe("approve");
  // Only codes and field names this app knows are kept; function names are left out.
  const reasonOf = async (reason: string) => (await responseError(Response.json({ error: "INVALID_REQUEST", reason }, { status: 400 }), route)).details.reason;
  expect(await reasonOf("custom@*.#.*.*.* in validateDraft < approve")).toBe("custom@*.#.*.*.*");
  expect(await reasonOf("invalid_value@content.#.hanakoYamada")).toBe("invalid_value@content.#.*");
  expect(await reasonOf("taro.tanaka@example.com")).toBeUndefined();
  expect(await reasonOf("TANAKA_TARO")).toBeUndefined();
  expect(await reasonOf("Error in TanakaTaro")).toBe("Error");
  expect((await responseError(Response.json({ error: "INVALID_ASSET" }, { status: 400 }), "/documents/abc/assets/img_1")).details.action).toBe("assets");
  expect((await responseError(Response.json({ error: "FORBIDDEN" }, { status: 403 }), "/catalog/nodes")).details.action).toBeUndefined();
});
