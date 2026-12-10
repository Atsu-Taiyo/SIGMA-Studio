import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { TRUSTED_MATERIAL_ORIGINS } from "@/lib/material-link";
import { downloadMaterial, MaterialLinkReceiver, type MaterialDownload } from "./material-link";

const material: SigmaDocument = {
  version: "2.0", docId: "published", metadata: { title: "東京大学 理系 2022年度 第5問" },
  content: [{ type: "paragraph", id: "p", children: [{ type: "text", text: "本文" }] }],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
};
const body = JSON.stringify(material);
const SHARED_IMAGE = "sigma-doc-storage://0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
/** A published material that still points at a shared image instead of carrying it. */
const withSharedImage = JSON.stringify({
  ...material,
  pageLayout: { overlay: { overlaySnapshot: {
    version: 1,
    shapes: [{ id: "shape_image", type: "image", x: 0, y: 0, props: { assetId: "asset_shared", w: 100, h: 80 } }],
    assets: { asset_shared: { id: "asset_shared", type: "image", props: { w: 100, h: 80, name: "x.png", isAnimated: false, mimeType: "image/png", src: SHARED_IMAGE, fileSize: 10 } } },
  } } },
});

let server: http.Server;
let origin: string;
let other: http.Server;
let otherOrigin: string;
const requests: string[] = [];
const otherRequests: string[] = [];

function routes(request: http.IncomingMessage, response: http.ServerResponse): void {
  requests.push(`${request.url} ${request.headers["user-agent"] ?? ""} ${request.headers.cookie ?? ""}`);
  const send = (status: number, headers: http.OutgoingHttpHeaders, content?: string | Buffer) => { response.writeHead(status, headers); response.end(content); };
  switch (request.url) {
    case "/m/ok.sigma": return send(200, { "Content-Type": "text/plain; charset=utf-8" }, `﻿${body}`);
    case "/m/shared-image.sigma": return send(200, {}, withSharedImage);
    case "/m/moved.sigma": return send(301, { Location: "/m/ok.sigma" });
    case "/m/away.sigma": return send(302, { Location: `${otherOrigin}/m/ok.sigma` });
    case "/m/page.sigma": return send(307, { Location: "/m/index.html" });
    case "/m/no-location.sigma": return send(302, {});
    case "/m/loop.sigma": return send(302, { Location: "/m/loop.sigma" });
    case "/m/missing.sigma": return send(404, { "Content-Type": "text/html" }, "<h1>Not Found</h1>");
    case "/m/error.sigma": return send(500, {}, "boom");
    case "/m/declared-large.sigma": return send(200, { "Content-Length": "4096" }, "x".repeat(4096));
    case "/m/streamed-large.sigma": {
      response.writeHead(200, { "Transfer-Encoding": "chunked" });
      for (let index = 0; index < 8; index += 1) response.write("x".repeat(1024));
      return void response.end();
    }
    case "/m/html.sigma": return send(200, { "Content-Type": "text/html" }, "<!doctype html><p>SPA fallback</p>");
    case "/m/unrelated.sigma": return send(200, {}, '{"unrelated":true}');
    case "/m/latin1.sigma": return send(200, {}, Buffer.from([0x7b, 0xff, 0x7d]));
    case "/m/hang.sigma": return void response.writeHead(200).flushHeaders();
    default: return send(404, {});
  }
}

beforeAll(async () => {
  server = http.createServer(routes);
  other = http.createServer((request, response) => { otherRequests.push(request.url ?? ""); response.end(body); });
  await Promise.all([server, other].map((item) => new Promise<void>((resolve) => item.listen(0, "127.0.0.1", resolve))));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  otherOrigin = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await Promise.all([server, other].map((item) => new Promise((resolve) => item.close(resolve))));
});

const download = (path: string, options: Partial<Parameters<typeof downloadMaterial>[1]> = {}) =>
  downloadMaterial(new URL(`${origin}${path}`), { trustedOrigins: [origin], userAgent: "SigmaStudio/test", maxBytes: 2048, ...options });

describe("downloadMaterial", () => {
  it("reads a SigmaDoc whatever its Content-Type, without cookies, naming itself", async () => {
    requests.length = 0;
    const result = await download("/m/ok.sigma");
    expect(result).toEqual({
      ok: true, url: `${origin}/m/ok.sigma`, fileName: "ok.sigma",
      material: { document: expect.objectContaining({ metadata: expect.objectContaining({ title: material.metadata.title }) }), recoveryIssues: [] },
    });
    // A new local material: never the published id, so nothing on this PC is overwritten.
    expect(result.ok && result.material.document.docId).toMatch(/^doc_/);
    expect(requests).toEqual(["/m/ok.sigma SigmaStudio/test "]);
  });

  it("drops shared-storage images before the material is saved or drawn", async () => {
    const result = await download("/m/shared-image.sigma", { maxBytes: 8192 });
    if (!result.ok) throw new Error(result.reason);
    expect(JSON.stringify(result.material.document)).not.toContain("sigma-doc-storage:");
    expect(result.material.document.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id)).toEqual(["shape_image"]);
    expect(result.material.recoveryIssues).toEqual([expect.objectContaining({ kind: "overlayAsset", id: "asset_shared" })]);
  });

  it("follows a redirect within the trusted origin and checks every hop", async () => {
    expect(await download("/m/moved.sigma")).toMatchObject({ ok: true, url: `${origin}/m/ok.sigma` });
    otherRequests.length = 0;
    expect(await download("/m/away.sigma")).toEqual({ ok: false, reason: "redirect", host: new URL(origin).host });
    expect(otherRequests).toEqual([]);
    expect(await download("/m/page.sigma")).toMatchObject({ ok: false, reason: "redirect" });
    expect(await download("/m/no-location.sigma")).toMatchObject({ ok: false, reason: "redirect" });
    requests.length = 0;
    expect(await download("/m/loop.sigma")).toMatchObject({ ok: false, reason: "redirect" });
    expect(requests).toHaveLength(4);
  });

  it("follows a redirect to another trusted origin", async () => {
    expect(await download("/m/away.sigma", { trustedOrigins: [origin, otherOrigin] })).toMatchObject({ ok: true, url: `${otherOrigin}/m/ok.sigma` });
  });

  it("names HTTP failures, oversized and unreadable files", async () => {
    expect(await download("/m/missing.sigma")).toMatchObject({ ok: false, reason: "notFound" });
    expect(await download("/m/error.sigma")).toMatchObject({ ok: false, reason: "http" });
    expect(await download("/m/declared-large.sigma")).toMatchObject({ ok: false, reason: "tooLarge" });
    expect(await download("/m/streamed-large.sigma")).toMatchObject({ ok: false, reason: "tooLarge" });
    expect(await download("/m/html.sigma")).toMatchObject({ ok: false, reason: "format" });
    expect(await download("/m/unrelated.sigma")).toMatchObject({ ok: false, reason: "format" });
    expect(await download("/m/latin1.sigma")).toMatchObject({ ok: false, reason: "format" });
  });

  it("reports unreachable and stalled servers as network failures", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const closedOrigin = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise((resolve) => closed.close(resolve));
    expect(await downloadMaterial(new URL(`${closedOrigin}/a.sigma`), { trustedOrigins: [closedOrigin] })).toMatchObject({ ok: false, reason: "network" });
    expect(await download("/m/hang.sigma", { timeoutMs: 200 })).toMatchObject({ ok: false, reason: "network" });
  });
});

describe("MaterialLinkReceiver", () => {
  const link = (url: string) => `sigma-studio://open?url=${encodeURIComponent(url)}`;

  it("leaves other links to the caller", () => {
    const deliver = vi.fn();
    const receiver = new MaterialLinkReceiver({ trustedOrigins: TRUSTED_MATERIAL_ORIGINS, deliver, download: vi.fn() });
    expect(receiver.receive("sigma-studio://share/document/12345678-1234-4234-8234-123456789012")).toBe(false);
    expect(receiver.receive("https://sigma.chocoschools.com/a.sigma")).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("refuses untrusted or unsafe URLs without any request, telling where they came from", () => {
    const deliver = vi.fn();
    const fetchSpy = vi.fn();
    const receiver = new MaterialLinkReceiver({ trustedOrigins: TRUSTED_MATERIAL_ORIGINS, deliver, download: fetchSpy });
    expect(receiver.receive(link("https://example.com/a.sigma"))).toBe(true);
    expect(receiver.receive(link("file:///etc/passwd.sigma"))).toBe(true);
    expect(receiver.receive(link("http://sigma.chocoschools.com/a.sigma"))).toBe(true);
    expect(receiver.receive(link("https://sigma.chocoschools.com/notes.txt"))).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(deliver.mock.calls.map(([value]) => [value.error, value.source.host])).toEqual([
      ["origin", "example.com"], ["scheme", ""], ["scheme", "sigma.chocoschools.com"], ["path", "sigma.chocoschools.com"],
    ]);
    expect(deliver.mock.calls.every(([value]) => value.material === undefined)).toBe(true);
  });

  it("refuses an open link with a missing, empty or repeated url, showing why instead of ignoring it", () => {
    const deliver = vi.fn();
    const downloadSpy = vi.fn();
    const receiver = new MaterialLinkReceiver({ trustedOrigins: TRUSTED_MATERIAL_ORIGINS, deliver, download: downloadSpy });
    const url = "https://sigma.chocoschools.com/math/a/a.sigma";
    for (const value of [
      "sigma-studio://open", "sigma-studio://open?url=", `sigma-studio://open?url=${encodeURIComponent(url)}&url=${encodeURIComponent(url)}`,
    ]) expect(receiver.receive(value), value).toBe(true);
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(deliver.mock.calls.map(([value]) => value)).toEqual(Array.from({ length: 3 }, () => (
      { filePath: "material.sigma", error: "invalid", source: { url: "", host: "" } }
    )));
  });

  it("downloads a trusted link once while in flight or just received, then delivers it as a new material", async () => {
    let finish!: (value: MaterialDownload) => void;
    const downloadSpy = vi.fn(() => new Promise<MaterialDownload>((resolve) => { finish = resolve; }));
    const deliver = vi.fn();
    let now = 10_000;
    const receiver = new MaterialLinkReceiver({ trustedOrigins: TRUSTED_MATERIAL_ORIGINS, deliver, download: downloadSpy, now: () => now });
    const url = "https://sigma.chocoschools.com/math/a/a.sigma";
    expect(receiver.receive(link(url))).toBe(true);
    expect(receiver.receive(link(url))).toBe(true);
    expect(downloadSpy).toHaveBeenCalledOnce();
    const linked = { document: material, recoveryIssues: [] };
    finish({ ok: true, material: linked, url, fileName: "a.sigma" });
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce());
    expect(deliver).toHaveBeenCalledWith({ filePath: "a.sigma", material: linked, source: { url, host: "sigma.chocoschools.com" } });
    // A page that keeps navigating to the link does not pile up copies.
    now += 1_500;
    expect(receiver.receive(link(url))).toBe(true);
    expect(downloadSpy).toHaveBeenCalledOnce();
    // Another material is not held back, and a later click is a new request (a new local copy).
    expect(receiver.receive(link("https://sigma.chocoschools.com/math/b/b.sigma"))).toBe(true);
    expect(downloadSpy).toHaveBeenCalledTimes(2);
    now += 600;
    expect(receiver.receive(link(url))).toBe(true);
    expect(downloadSpy).toHaveBeenCalledTimes(3);
  });

  it("delivers download failures and unexpected errors as reasons", async () => {
    const deliver = vi.fn();
    const downloads = [
      Promise.resolve<MaterialDownload>({ ok: false, reason: "tooLarge", host: "sigma.chocoschools.com" }),
      Promise.reject(new Error("boom")),
    ];
    const receiver = new MaterialLinkReceiver({ trustedOrigins: TRUSTED_MATERIAL_ORIGINS, deliver, download: () => downloads.shift()! });
    receiver.receive(link("https://sigma.chocoschools.com/a.sigma"));
    receiver.receive(link("https://sigma.chocoschools.com/b.sigma"));
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2));
    expect(deliver.mock.calls.map(([value]) => [value.filePath, value.error, value.source.host])).toEqual([
      ["a.sigma", "tooLarge", "sigma.chocoschools.com"], ["b.sigma", "network", "sigma.chocoschools.com"],
    ]);
  });
});
