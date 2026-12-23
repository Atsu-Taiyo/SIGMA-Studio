import { describe, expect, it } from "vitest";
import type { InkStroke, SigmaDocument } from "@/features/document";
import { acceptInkCommit, prepareInkCommit, readSharedNotebook } from "@/features/collaboration/model/ink-commit";
import { placedChunkIds } from "@/features/collaboration/model/ink-units";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { createBlankDocument } from "@/lib/blank-document";
import { settleMergedNotebook, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkServer } from "../../tests/helpers/ink-server-role";
import { applyInkUpdate, readLatestNotebook } from "@/features/collaboration/client/ink-sync";

const material = () => parseSigmaDocument({
  ...createBlankDocument("手書き"), docId: "doc_ink_sync", version: "2.1",
  content: [{ type: "pageSection", id: "s0" }, { type: "paragraph", id: "a", children: [{ type: "text", text: "一" }] }],
});
const at = (id: string, dx: number): InkStroke => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: "s0", leaf: 0, dx, dy: 40 }), id,
});
function write(server: InkServer, change: (document: SigmaDocument) => SigmaDocument) {
  const shared = server.fetch();
  const before = settleMergedNotebook(readSharedNotebook(shared));
  const prepared = prepareInkCommit(shared, before, settleNotebookEdit(change(before), before));
  const response = server.commit(prepared.request);
  if (response.status !== "ok") throw new Error(response.status === "refused" ? response.error : "lost");
  return acceptInkCommit(shared, prepared, response.accepted);
}

describe("reading a shared 2.1 material's body and chunks", () => {
  it("reads the body and every placed chunk page by page, at the set's latest", async () => {
    const server = new InkServer(material());
    for (let i = 0; i < 5; i++) write(server, (document) => addInkStrokes(document, [at(`k${i}`, i * 10)], { choice: { full: new Set(placedChunkIds(document)) } }));
    const pages: (string | undefined)[] = [];
    const notebook = await readLatestNotebook("shared", 1, async (input) => {
      pages.push(input.after);
      // 1 ページに 1 つずつ。本文は最初のページだけに付く。
      return server.chunks({ ...input, maxBytes: 1 });
    });
    expect(pages).toHaveLength(5);
    expect(pages[0]).toBeUndefined();
    expect(notebook.units.size).toBe(5);
    expect([...notebook.revisions.values()]).toEqual([1, 1, 1, 1, 1]);
    expect(allInkStrokes(readSharedNotebook(notebook)).map((stroke) => stroke.id).sort()).toEqual(["k0", "k1", "k2", "k3", "k4"]);
  });

  it("refuses a page from another generation or another document", async () => {
    const server = new InkServer(material());
    write(server, (document) => addInkStrokes(document, [at("k1", 0)]));
    await expect(readLatestNotebook("shared", 2, async (input) => server.chunks(input))).rejects.toThrow("EPOCH_CHANGED");
    await expect(readLatestNotebook("other", 1, async (input) => server.chunks(input))).rejects.toThrow("DOCUMENT_IDENTITY_CHANGED");
  });

  it("applies a chunk update from the socket and takes its seq as the chunk's revision", async () => {
    const server = new InkServer(material());
    write(server, (document) => addInkStrokes(document, [at("k1", 0)]));
    const notebook = await readLatestNotebook("shared", 1, async (input) => server.chunks(input));
    const [chunkId] = notebook.units.keys();
    const before = notebook.units.get(chunkId)!.vector();
    write(server, (document) => addInkStrokes(document, [at("k2", 20)], { chunkId }));
    const unit = server.units.get(chunkId)!;
    const update = toBase64(unit.doc.difference(before));
    expect(applyInkUpdate(notebook as never, { chunkId, update, seq: unit.seq })).toBe(true);
    expect(notebook.revisions.get(chunkId)).toBe(2);
    expect(allInkStrokes(readSharedNotebook(notebook)).map((stroke) => stroke.id)).toEqual(["k1", "k2"]);
    // 知らないまとまりは更新だけでは作らない。
    expect(applyInkUpdate(notebook as never, { chunkId: "ink_chunk_unknown", update, seq: 3 })).toBe(false);
    expect(notebook.units.has("ink_chunk_unknown")).toBe(false);
  });
});
