import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { InkStroke, SigmaDocument } from "@/features/document";
import type { SharedCatalogStatus } from "@/lib/runtime/shared-catalog";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { DesktopSharedCatalog } from "./catalog";
import { CatalogCache } from "./catalog-cache";
import { catalogSessionsPort } from "./catalog-port";
import { CollaborationSessions } from "./sessions";
import { assertShareable } from "./shareable";

vi.mock("electron", () => ({ safeStorage: {} }));
/** The limit of one material (16 MiB), which a test can make small enough to pass it quickly. */
const size = vi.hoisted(() => ({ limit: 0, real: 0 }));
vi.mock("@/features/collaboration/model/protocol", async (importOriginal) => {
  const protocol = await importOriginal<typeof import("@/features/collaboration/model/protocol")>();
  size.limit = size.real = protocol.MAX_DOCUMENT_BYTES;
  return Object.defineProperty({ ...protocol }, "MAX_DOCUMENT_BYTES", { get: () => size.limit, enumerable: true });
});
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  size.limit = size.real;
  vi.restoreAllMocks(); vi.unstubAllEnvs();
});

const material = (title: string, letters: number): SigmaDocument => parseSigmaDocument({ ...createBlankDocument(title),
  content: [{ type: "paragraph", id: "text", children: [{ type: "text", text: "あ".repeat(letters) }] }] });
const drawing = (shapes: unknown[], assets: Record<string, unknown> = {}): SigmaDocument => {
  const blank = createBlankDocument("図");
  return parseSigmaDocument({ ...blank, pageLayout: { ...blank.pageLayout, overlay: { overlaySnapshot: { version: 1, assets, shapes } } } });
};
const withPicture = (bytes: number) => drawing([{ id: "shape", type: "image", x: 10, y: 20, props: { assetId: "picture", w: 64, h: 48 } }],
  { picture: { id: "picture", type: "image", props: { w: 64, h: 48, name: "picture.png", isAnimated: false, mimeType: "image/png", fileSize: bytes, src: `data:image/png;base64,${Buffer.alloc(bytes, 7).toString("base64")}` } } });
const freehand = (id: string, points: number) => ({ id, type: "line", x: 0, y: 0,
  props: { kind: "freehand", closed: false, points: Array.from({ length: points }, (_, i) => ({ x: i, y: i })), color: "#111827", size: "m", dash: "solid" } });

describe("what the server takes as one material", () => {
  it("ends at the size of its body", async () => {
    size.limit = 40_000;
    await expect(assertShareable(material("短い", 10_000))).resolves.toBeUndefined();
    await expect(assertShareable(material("長い", 13_400))).rejects.toThrow(/^DOCUMENT_LIMIT$/);
  });
  it("ends at the number of its parts, which many freehand lines reach first", async () => {
    // Each point has three parts. All of these lines are less than 4 MB.
    await expect(assertShareable(drawing([freehand("some", 1_000)]))).resolves.toBeUndefined();
    await expect(assertShareable(drawing(Array.from({ length: 170 }, (_, i) => freehand(`line_${i}`, 1_000))))).rejects.toThrow(/^DOCUMENT_LIMIT$/);
  });
  it("does not count its images and the ink of a notebook, which are sent apart", async () => {
    size.limit = 40_000;
    await expect(assertShareable(withPicture(100_000))).resolves.toBeUndefined();
    const stroke = (id: string): InkStroke => ({ ...createInkStroke(Array.from({ length: 200 }, (_, k) => ({ x: k, y: k, pressure: 0.5, time: k * 8 })),
      "pen", "#222222", 2, { type: "sheet", sectionId: "sheet", leaf: 0, dx: 0, dy: 40 }), id });
    const note = addInkStrokes(parseSigmaDocument({ ...createBlankDocument("手書き"), version: "2.1", content: [{ type: "pageSection", id: "sheet" }] }),
      Array.from({ length: 100 }, (_, i) => stroke(`s${i}`)));
    expect(JSON.stringify(note).length).toBeGreaterThan(size.limit);
    await expect(assertShareable(note)).resolves.toBeUndefined();
  });
});

/** The desktop app with one material, against a server which says yes to everything and writes down what it is asked. */
async function launch(document: SigmaDocument) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-share-size-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const local = new LocalSigmaDocStore(directory);
  await local.initializeWorkspace({ initialDocument: createBlankDocument("ほかの教材") });
  const { file } = await local.createFileFromDocument({ document });
  const sessions = new CollaborationSessions(directory, local, () => {});
  await sessions.initialize();
  cleanups.push(() => sessions.close());
  Object.defineProperty(sessions, "auth", { value: { user: () => ({ id: "owner" }), cancelSignIn: () => {} } });
  vi.spyOn(sessions, "actorId").mockReturnValue("owner");
  const asked: string[] = [];
  vi.spyOn(sessions, "request").mockImplementation(async (route: string) => {
    asked.push(route);
    if (route === "/catalog/capabilities") return { canStartDocumentShare: true, documentShareSource: "free", hierarchySharingEnabled: true, canStartHierarchyShare: true, hierarchyShareSource: "trial" } satisfies SharedCatalogStatus["capabilities"] as never;
    if (route === "/catalog/delta") return { revision: 1, nodes: [], tombstones: [] } as never;
    if (route === "/documents") return { id: randomUUID(), epoch: 1 } as never;
    throw new Error("NETWORK_UNAVAILABLE");
  });
  const catalog = new DesktopSharedCatalog(directory, local, catalogSessionsPort(sessions), () => {});
  const fileId = file!.fileId, workspaceId = file!.workspaceId;
  /** What the server was asked beyond reading. */
  const places = () => asked.filter(route => route === "/documents" || route.startsWith("/catalog/share"));
  return { directory, local, sessions, catalog, fileId, workspaceId, places };
}

describe("a material which is too large", () => {
  it.each(["document", "catalog"])("takes no place on the server, and is not a shared one (%s)", async route => {
    const large = material("大きい", 13_400), app = await launch(large);
    const start = () => route === "document" ? app.sessions.start(app.fileId, large) : app.catalog.start({ kind: "document", fileId: app.fileId });
    size.limit = 40_000;
    for (let attempt = 0; attempt < 2; attempt++) await expect(start()).rejects.toThrow(/^DOCUMENT_LIMIT$/);
    expect(app.places()).toEqual([]);
    expect(app.sessions.has(app.fileId)).toBe(false);
    expect((await fs.readdir(app.sessions.directory)).filter(name => name.startsWith("initialize-"))).toEqual([]);
    // It is as it was, and is shared once it is small enough.
    const kept = (await app.local.loadDocument(app.fileId))!;
    expect(kept.content).toEqual(large.content);
    const smaller = { ...kept, content: material("", 10).content };
    expect((await app.local.saveDocument(app.fileId, smaller, { expectedRevision: 1 })).ok).toBe(true);
    await app.sessions.start(app.fileId, smaller);
    expect(app.places()).toEqual(["/documents"]);
    expect(app.sessions.has(app.fileId)).toBe(true);
  });
  it("is found before any material of its folder or workspace is sent", async () => {
    const app = await launch(material("大きい", 13_400));
    size.limit = 40_000;
    await expect(app.catalog.start({ kind: "workspace", workspaceId: app.workspaceId })).rejects.toThrow(/^DOCUMENT_LIMIT$/);
    expect(app.places()).toEqual([]);
    expect(app.sessions.bindings()).toEqual([]);
    expect((await CatalogCache.open(app.directory, "owner")).data.operations).toEqual({});
  });
  it("does not become a shared one where its place exists already", async () => {
    const large = material("大きい", 13_400), app = await launch(large);
    size.limit = 40_000;
    await expect(app.sessions.initializeCatalogDocument(app.fileId, randomUUID(), randomUUID(), large, true)).rejects.toThrow(/^DOCUMENT_LIMIT$/);
    expect(app.sessions.has(app.fileId)).toBe(false);
  });
});
