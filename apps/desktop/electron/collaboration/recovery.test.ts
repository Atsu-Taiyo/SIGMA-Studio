import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { inkSetOf, sharedTextPositions, splitInkForSharing, type InkSet } from "@/features/collaboration/model/ink-units";
import type { SigmaDocument } from "@/features/document";
import { addInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { CollaborationSessions } from "./sessions";
vi.mock("electron", () => ({ safeStorage: {} }));
const directories: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(directories.splice(0).map(p => fs.rm(p, { recursive: true, force: true }))); });
async function fixture(remoteImage = false) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-recovery-")); directories.push(directory);
  const document = createBlankDocument("recover me");
  if (remoteImage) document.pageLayout!.overlay = { overlaySnapshot: { version: 1,
    shapes: [{ id: "image1", type: "image", x: 10, y: 20, props: { assetId: "asset1", w: 64, h: 48 } }],
    assets: { asset1: { id: "asset1", type: "image", props: { w: 64, h: 48, name: "image.png", isAnimated: false, mimeType: "image/png", src: "sigma-doc-storage://asset1", fileSize: 8 } } },
  } };
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const state = toBase64(shared.snapshot()); shared.destroy();
  const local = new LocalSigmaDocStore(directory);
  const server = { locked: true, failDelete: false };
  const recovered = async () => (await local.listFiles()).filter(f => f.docId.startsWith("doc_recovered_"));
  const connect = () => {
    const sessions = new CollaborationSessions(directory, local, vi.fn());
    const actor = vi.spyOn(sessions, "actorId").mockReturnValue("actor");
    const request = vi.spyOn(sessions, "request").mockImplementation(async <T>(route: string): Promise<T> => {
      if (route === "/billing/locked") return (server.locked ? [{ id: "shared", title: "recover me" }] : []) as T;
      if (route === "/documents/shared/recovery") return { state } as T;
      if (route === "/documents/shared/delete") {
        const files = await recovered(); expect(files).toHaveLength(1);
        expect((await local.loadDocument(files[0].fileId))?.metadata.title).toBe("recover me");
        if (server.failDelete) throw new Error("NETWORK_ERROR");
        server.locked = false; return {} as T;
      }
      throw new Error(`Unexpected request: ${route}`);
    });
    return { sessions, actor, request };
  };
  return { ...connect(), connect, local, server, recovered };
}
it("deletes online only after local readback, and repeated recovery creates no extra files", async () => {
  const f = await fixture();
  expect(await f.sessions.recoverLocked()).toEqual({ saved: 1, failed: 0 });
  expect(f.server.locked).toBe(false);
  expect(await f.sessions.recoverLocked()).toEqual({ saved: 0, failed: 0 });
  expect(await f.recovered()).toHaveLength(1);
});
it("reuses the verified copy when retrying a failed deletion after recreating the session", async () => {
  const f = await fixture(); f.server.failDelete = true;
  expect(await f.sessions.recoverLocked()).toEqual({ saved: 0, failed: 1 });
  expect(f.server.locked).toBe(true); expect(await f.recovered()).toHaveLength(1);
  f.server.failDelete = false;
  expect(await f.connect().sessions.recoverLocked()).toEqual({ saved: 1, failed: 0 });
  expect(await f.recovered()).toHaveLength(1);
});
it.each(["save", "readback"])("keeps online documents when local %s fails", async failure => {
  const f = await fixture();
  if (failure === "save") vi.spyOn(f.local, "createFileFromDocument").mockRejectedValue(new Error("DISK_FULL"));
  else vi.spyOn(f.local, "loadDocument").mockResolvedValue(null);
  expect(await f.sessions.recoverLocked()).toEqual({ saved: 0, failed: 1 });
  expect(f.server.locked).toBe(true);
  expect(f.request).not.toHaveBeenCalledWith("/documents/shared/delete", {});
});
it("does not delete under a different account after saving", async () => {
  const f = await fixture(); const original = f.local.createFileFromDocument.bind(f.local);
  vi.spyOn(f.local, "createFileFromDocument").mockImplementation(async input => { const result = await original(input); f.actor.mockReturnValue("other"); return result; });
  await expect(f.sessions.recoverLocked()).rejects.toThrow("ACCOUNT_CHANGED");
  expect(f.server.locked).toBe(true);
  expect(f.request).not.toHaveBeenCalledWith("/documents/shared/delete", {});
});

it("keeps online documents when an image cannot be downloaded", async () => {
  const f = await fixture(true);
  vi.spyOn(f.sessions as unknown as { requestRaw(route: string): Promise<Response> }, "requestRaw").mockRejectedValue(new Error("ASSET_UNAVAILABLE"));
  expect(await f.sessions.recoverLocked()).toEqual({ saved: 0, failed: 1 });
  expect(await f.recovered()).toHaveLength(0);
  expect(f.request).not.toHaveBeenCalledWith("/documents/shared/delete", {});
});
it("serializes simultaneous recovery requests", async () => {
  const f = await fixture();
  expect(await Promise.all([f.sessions.recoverLocked(), f.sessions.recoverLocked()])).toEqual([{ saved: 1, failed: 0 }, { saved: 0, failed: 0 }]);
  expect(await f.recovered()).toHaveLength(1);
});

/**
 * 2.1 の手書きのある共有教材 (docs/sigmadoc-21-server-changes.md)。本文の状態には線が無く、線はまとまりの状態にある。
 * 手元に作ったものの線が、サーバーの組と ID・本数・hash まで揃ったときだけ移せたことにし、サーバーの削除を求める。
 */
describe("a locked 2.1 material with handwriting", () => {
  const strokeAt = (id: string, dx: number) => ({
    ...createInkStroke([{ x: 0, y: 0, pressure: 0.5, time: 0 }, { x: 30, y: 0, pressure: 0.5, time: 8 }], "pen", "#222222", 2,
      { type: "sheet", sectionId: "s0", leaf: 0, dx, dy: 20 }), id,
  });
  async function inkFixture() {
    const f = await fixture();
    const base = parseSigmaDocument({ ...createBlankDocument("recover me"), version: "2.1",
      content: [{ type: "pageSection", id: "s0" }, { type: "paragraph", id: "a", children: [{ type: "text", text: "本文" }] }] });
    // 不透明度の違う 2 つの層 (まとまり 2 つ、ページ 2 枚)。
    const material = addInkStrokes(addInkStrokes(base, [strokeAt("one", 0)]), [strokeAt("two", 40)], { layer: { opacity: 0.5 } });
    const { document: bodyValue } = splitInkForSharing(material);
    const body = new SharedDocument();
    body.initialize(JSON.parse(JSON.stringify(bodyValue)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    const { units } = splitInkForSharing(material, sharedTextPositions(body));
    const chunks = units.map((unit) => {
      const room = new SharedDocument();
      room.initialize(JSON.parse(JSON.stringify(unit)) as ObjectValue, { sharedDocumentId: `shared:${unit.id}`, epoch: 1 });
      const state = toBase64(room.snapshot()); room.destroy();
      return { id: unit.id, state };
    });
    // サーバーの GET recovery の形: 組の本文と ink: { set, pending }。まとまりは recovery/chunks から 1 つずつのページで。
    const response: { state: string; revision: number; ink?: { set: (InkSet & { revision: number }) | null; pending: boolean }; chunks: { id: string; state: string }[] } = {
      state: toBase64(body.snapshot()), revision: 3, ink: { set: { revision: 5, ...inkSetOf(material.ink!.chunks) }, pending: false }, chunks,
    };
    body.destroy();
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async <T>(route: string, ...rest: unknown[]): Promise<T> => {
      if (route === "/documents/shared/recovery") return { state: response.state, revision: response.revision, ...(response.ink ? { ink: response.ink } : {}) } as T;
      const page = /^\/documents\/shared\/recovery\/chunks\?set=5(?:&after=(.+))?$/.exec(route);
      if (page) {
        const at = page[1] ? response.chunks.findIndex((chunk) => chunk.id === decodeURIComponent(page[1])) + 1 : 0;
        return { chunks: response.chunks.slice(at, at + 1), ...(at + 1 < response.chunks.length ? { next: response.chunks[at].id } : {}) } as T;
      }
      return original(route, ...(rest as [])) as Promise<T>;
    });
    return { ...f, response, material };
  }
  const strokeIds = (document: SigmaDocument | null | undefined) => (document?.ink?.chunks ?? []).flatMap((chunk) => chunk.strokes.map((stroke) => stroke.id)).sort();

  it("moves the strokes along and deletes online only when they match the set", async () => {
    const f = await inkFixture();
    expect(f.response.chunks).toHaveLength(2);
    expect(await f.sessions.recoverLocked()).toEqual({ saved: 1, failed: 0 });
    expect(f.request).toHaveBeenCalledWith(`/documents/shared/recovery/chunks?set=5&after=${encodeURIComponent(f.response.chunks[0].id)}`);
    expect(f.server.locked).toBe(false);
    const [file] = await f.recovered();
    expect(strokeIds(await f.local.loadDocument(file.fileId))).toEqual(["one", "two"]);
  });

  it("keeps the online material when the recovery has only the body", async () => {
    const f = await inkFixture();
    delete f.response.ink;
    expect(await f.sessions.recoverLocked()).toEqual({ saved: 0, failed: 1 });
    expect(f.server.locked).toBe(true);
    expect(f.request).not.toHaveBeenCalledWith("/documents/shared/delete", {});
  });

  it.each([
    ["a chunk is missing", (r: { chunks: { id: string; state: string }[] }) => { r.chunks = r.chunks.slice(1); }],
    ["the set is still pending", (r: { ink?: { set: unknown; pending: boolean } }) => { r.ink = { set: null, pending: true }; }],
    ["a chunk is older than the set", (r: { ink?: { set: (InkSet & { revision: number }) | null } }) => {
      r.ink!.set = { ...r.ink!.set!, chunks: r.ink!.set!.chunks.map((c) => ({ ...c, strokes: c.strokes + 1 })) };
    }],
  ])("keeps the online material when %s", async (_name, spoil) => {
    const f = await inkFixture();
    spoil(f.response as never);
    expect(await f.sessions.recoverLocked()).toEqual({ saved: 0, failed: 1 });
    expect(f.server.locked).toBe(true);
    expect(f.request).not.toHaveBeenCalledWith("/documents/shared/delete", {});
  });

  it("keeps the online material when the local copy reads back without a stroke", async () => {
    const f = await inkFixture();
    const load = f.local.loadDocument.bind(f.local);
    vi.spyOn(f.local, "loadDocument").mockImplementation(async (fileId) => {
      const saved = await load(fileId);
      return saved && { ...saved, ink: { chunks: saved.ink!.chunks.map((chunk) => ({ ...chunk, strokes: chunk.strokes.slice(1) })) } };
    });
    expect(await f.sessions.recoverLocked()).toEqual({ saved: 0, failed: 1 });
    expect(f.server.locked).toBe(true);
  });
});
