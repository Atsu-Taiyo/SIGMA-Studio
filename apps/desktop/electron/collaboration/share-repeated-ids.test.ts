import { afterEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/features/document";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { CollaborationSessions } from "./sessions";
import { apparatusFixture } from "../../tests/helpers/apparatus";
import { methanol } from "../../tests/helpers/chemistry";

vi.mock("electron", () => ({ safeStorage: {} }));

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const cellText = (id: string) => ({ type: "paragraph", id, children: [{ type: "text", text: "値" }] });
const table = (shapeId: string, textId: string) => ({ id: shapeId, type: "tableShape", x: 120, y: 520, rotation: 0, props: { w: 240, h: 60, table: {
  version: 1, kind: "plain",
  columns: [{ id: "column_0", width: { mode: "auto" } }],
  rows: [{ id: "row_0", height: { mode: "auto" } }],
  cells: [{ id: "cell_0_0", rowId: "row_0", columnId: "column_0", content: [cellText(textId)] }],
  grid: { borderColor: "#111827", borderWidth: 1 }, defaultCellStyle: {},
} } });
/** What a problem-library import saves: tables with the same track IDs and an extension row named after a block. */
function importedDocument(): SigmaDocument {
  const blank = createBlankDocument("取り込んだ教材");
  return parseSigmaDocument({ ...blank, pageLayout: { ...blank.pageLayout, overlay: { overlaySnapshot: { version: 1, assets: {},
    shapes: [table("shape_1", "text_1"), table("shape_2", "shape_1")],
    extensions: { "sigma.library-source": { version: 1, nativeProblemMapping: [{ id: blank.content[0].id, ordinal: 1, areas: [] }] } },
  } } } });
}
function ids(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((child) => ids(child, found));
  else if (value && typeof value === "object") {
    const id = (value as { id?: unknown }).id;
    if (typeof id === "string") found.push(id);
    Object.values(value).forEach((child) => ids(child, found));
  }
  return found;
}
async function launch() {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-share-ids-"));
  directories.push(directory);
  const local = new LocalSigmaDocStore(directory);
  await local.initializeWorkspace({ initialDocument: createBlankDocument("local") });
  const created = await local.createFileFromDocument({ document: importedDocument() });
  const sessions = new CollaborationSessions(directory, local, () => {});
  await sessions.initialize();
  Object.defineProperty(sessions, "auth", { value: { user: () => ({ id: "owner" }), cancelSignIn: () => {} } });
  vi.spyOn(sessions, "actorId").mockReturnValue("owner");
  const sharedDocumentId = randomUUID();
  // Only the share itself is answered; the first sync stays offline.
  vi.spyOn(sessions, "request").mockImplementation(async (route: string) => {
    if (route === "/documents") return { id: sharedDocumentId, epoch: 1 } as never;
    throw new Error("NETWORK_UNAVAILABLE");
  });
  const fileId = created.file!.fileId;
  return { local, sessions, fileId, sharedDocumentId, document: (await local.loadDocument(fileId))! };
}
function expectShared(sessions: CollaborationSessions, fileId: string, source: SigmaDocument) {
  const shared = sessions.project(fileId)!;
  const all = ids(shared);
  expect(new Set(all).size).toBe(all.length);
  const snapshot = shared.pageLayout!.overlay!.overlaySnapshot as never as { shapes: { id: string; props: { table: { columns: { id: string }[]; cells: { columnId: string; content: { id: string }[] }[] } } }[]; extensions: Record<string, { nativeProblemMapping: unknown[] }> };
  expect(snapshot.shapes.map((shape) => [shape.id, shape.props.table.columns[0].id, shape.props.table.cells[0].columnId, shape.props.table.cells[0].content[0].id])).toEqual([
    ["shape_1", "column_0", "column_0", "text_1"], ["shape_2", "shape_2_column_0", "shape_2_column_0", "shape_2_shape_1"],
  ]);
  expect(snapshot.extensions["sigma.library-source"].nativeProblemMapping).toEqual([{ refId: source.content[0].id, ordinal: 1, areas: [] }]);
  expect(shared.content).toEqual(source.content);
}

it("refuses apparatus before uploading or opening a journal", async () => {
  const app = await launch();
  try {
    app.document.pageLayout!.overlay!.overlaySnapshot!.shapes.push(apparatusFixture);
    await expect(app.sessions.start(app.fileId, app.document)).rejects.toThrow("APPARATUS_SHARING_UNSUPPORTED");
    await expect(app.sessions.initializeCatalogDocument(app.fileId, app.sharedDocumentId, randomUUID(), app.document, true))
      .rejects.toThrow("APPARATUS_SHARING_UNSUPPORTED");
    expect(app.sessions.request).not.toHaveBeenCalled();
    expect(app.sessions.has(app.fileId)).toBe(false);
  } finally { await app.sessions.close(); }
});

it.each(["document", "catalog"])("keeps chemical structures when sharing through the %s", async route => {
  const app = await launch();
  try {
    app.document.pageLayout!.overlay!.overlaySnapshot!.shapes.push(methanol);
    if (route === "document") await app.sessions.start(app.fileId, app.document);
    else await app.sessions.initializeCatalogDocument(app.fileId, app.sharedDocumentId, randomUUID(), app.document, true);
    expect(app.sessions.project(app.fileId)?.pageLayout?.overlay?.overlaySnapshot?.shapes).toContainEqual(methanol);
  } finally { await app.sessions.close(); }
});

it("starts sharing a document imported from the problem library, whose IDs repeat", async () => {
  const app = await launch();
  expect(new Set(ids(app.document)).size).toBeLessThan(ids(app.document).length);
  await app.sessions.start(app.fileId, app.document);
  expectShared(app.sessions, app.fileId, app.document);
  await app.sessions.close();
});

it("shares the same document as part of a folder or workspace", async () => {
  const app = await launch();
  await app.sessions.initializeCatalogDocument(app.fileId, app.sharedDocumentId, randomUUID(), app.document, true);
  expectShared(app.sessions, app.fileId, app.document);
  await app.sessions.close();
});
