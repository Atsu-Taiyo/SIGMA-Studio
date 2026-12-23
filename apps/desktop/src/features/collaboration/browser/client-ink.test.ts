import { afterEach, describe, expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { appendSheet, notebookSections, removeSheet, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke, mapInkStrokes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkRoom, memoryStore, roomLink } from "../../../../tests/helpers/ink-room";
import { RendererDocumentSession } from "../renderer/session";
import { BrowserSharedClient } from "./client";

/** 共有の 2.1 の教材を、iPad の受け口 (`BrowserSharedClient` と `RendererDocumentSession`) で書く。 */
const id = "00000000-0000-4000-8000-000000000021";
const actors = ["ipad", "pc"];
const S = (section: string) => ({ type: "pageSection", id: section });
const p = (block: string, text = block) => ({ type: "paragraph", id: block, children: [{ type: "text", text }] });
const material = () => parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_shared_ink", version: "2.1", content: [S("s0"), p("a"), S("s1"), p("b")] });
const at = (stroke: string, section: string) => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: section, leaf: 0, dx: 0, dy: 40 }), id: stroke,
});
const ids = (document: SigmaDocument) => allInkStrokes(document).map(stroke => stroke.id).sort();
const pages = (document: SigmaDocument) => notebookSections(document).map(section => section.id);

const closing: (() => unknown)[] = [];
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close(); });

async function device(room: InkRoom, index = 0, kept = memoryStore()) {
  const { request, links } = roomLink(room, index);
  const client = new BrowserSharedClient({ actorId: actors[index] }, kept.store, request, links);
  const info = await client.open(id);
  const file = info.binding.localFileId;
  const session = new RendererDocumentSession(info, client.bridge);
  client.bridge.onEvent(event => session.receive(event));
  await expect.poll(() => session.writable).toBe(true);
  const edit = (change: (document: SigmaDocument) => SigmaDocument) => {
    const before = session.project();
    session.change(before, settleNotebookEdit(change(before), before));
  };
  return {
    kept, client, session, file, info, edit,
    draw: (stroke: string, section = "s0", layer = false) => edit(document => addInkStrokes(document, [at(stroke, section)], layer ? { layer: {} } : {})),
    erase: (...strokes: string[]) => edit(document => mapInkStrokes(document, stroke => strokes.includes(stroke.id) ? null : stroke)),
    type: (text: string) => edit(document => ({ ...document, content: document.content.map(block => block.id === "a" ? p("a", text) : block) as SigmaDocument["content"] })),
    /** すべて送り、サーバーと同じになるまで待つ。 */
    async sent() {
      await session.writesSaved();
      await client.flush(file, true);
      await expect.poll(() => session.project()).toEqual(room.document());
      await expect.poll(() => session.status).toBe("saved");
      expect(client.bridge.inkState && (await client.bridge.inkState(file))!.pending).toEqual([]);
    },
    /** アプリが落ちた: 何も閉じずに、ここまでの書き込みだけが残る。 */
    dies() {
      session.destroy();
      (client as unknown as { closed: boolean }).closed = true;
      for (const [socket, peer] of [...room.sockets]) if (peer === index) room.sockets.delete(socket);
      kept.free();
    },
    close: () => client.close(),
  };
}
const opened = async (room: InkRoom, index = 0, kept?: ReturnType<typeof memoryStore>) => {
  const made = await device(room, index, kept);
  closing.push(() => made.close());
  return made;
};
const room = (document = material()) => new InkRoom(document, id, actors);

describe("handwriting on a shared material through the iPad's client", () => {
  it("sends strokes, erasures and added and removed pages, and takes them back", async () => {
    const server = room(), ipad = await opened(server);
    ipad.draw("k1"); ipad.draw("k2", "s1");
    await ipad.sent();
    expect(ids(server.document())).toEqual(["k1", "k2"]);
    ipad.erase("k1");
    ipad.edit(appendSheet);
    await ipad.sent();
    expect(ids(server.document())).toEqual(["k2"]);
    expect(pages(server.document())).toHaveLength(3);
    const added = pages(server.document()).at(-1)!;
    ipad.draw("k3", added);
    await ipad.sent();
    // The page goes with its handwriting, and comes back with it.
    ipad.edit(document => removeSheet(document, added));
    await ipad.sent();
    expect(pages(server.document())).toHaveLength(2);
    expect(ids(server.document())).toEqual(["k2"]);
    ipad.session.restore("undo");
    await ipad.sent();
    expect(pages(server.document())).toHaveLength(3);
    expect(allInkStrokes(server.document())).toHaveLength(2);
    expect(server.refused).toEqual([]);
  });

  it("keeps what is written without a connection when the app stops at once, and sends it on the next visit", async () => {
    const server = room(), kept = memoryStore(), ipad = await device(server, 0, kept);
    ipad.draw("before"); await ipad.sent();
    await expect.poll(() => [...kept.texts.keys()].filter(name => name.includes("accepted-")).length).toBe(2);
    server.disconnect(0);
    ipad.draw("offline1"); ipad.type("written offline"); ipad.draw("offline2", "s1");
    ipad.edit(appendSheet);
    const last = pages(ipad.session.project()).at(-1)!;
    ipad.draw("offline3", last);
    ipad.erase("before");
    await ipad.session.writesSaved();
    ipad.dies();
    // Still no connection: the material opens with all of it.
    const again = await device(server, 0, kept);
    expect(ids(again.session.project())).toEqual(["offline1", "offline2", "offline3"]);
    expect(pages(again.session.project())).toHaveLength(3);
    expect(again.session.project().content.find(block => block.id === "a")).toMatchObject(p("a", "written offline"));
    expect(ids(server.document())).toEqual(["before"]);
    again.dies();
    server.offline.clear();
    const online = await opened(server, 0, kept);
    await online.sent();
    expect(ids(server.document())).toEqual(["offline1", "offline2", "offline3"]);
    expect(pages(server.document())).toHaveLength(3);
  });

  it("shows and keeps the rest when a layer came without its handwriting before the connection went", async () => {
    const server = room(), kept = memoryStore(), ipad = await device(server, 0, kept), pc = await opened(server, 1);
    ipad.draw("k1"); await ipad.sent();
    const copied = () => [...kept.texts.keys()].filter(name => name.includes("accepted-chunk")).length;
    await expect.poll(copied).toBe(1);
    const earlier = new Map(kept.texts);
    pc.draw("k2", "s1", true); await pc.sent(); await ipad.sent();
    await expect.poll(copied).toBe(2);
    ipad.dies();
    // The body of the visit was written, the copy of its handwriting was not.
    kept.texts.clear();
    for (const [name, text] of earlier) kept.texts.set(name, text);
    server.disconnect(0);
    const again = await device(server, 0, kept);
    expect(ids(again.session.project())).toEqual(["k1"]);
    again.draw("k3", "s1");
    await again.session.writesSaved();
    expect(ids(again.session.project())).toEqual(["k1", "k3"]);
    server.offline.clear();
    await again.sent();
    closing.push(() => again.close());
    expect(ids(server.document())).toEqual(["k1", "k2", "k3"]);
  });

  it("sends a write again under the same id when the app stopped before its answer came", async () => {
    const server = room(), kept = memoryStore(), ipad = await device(server, 0, kept);
    server.holdReply = 0;
    ipad.draw("k1");
    await ipad.session.writesSaved();
    await expect.poll(() => server.held).toBeTruthy();
    ipad.dies();
    server.holdReply = undefined;
    const again = await opened(server, 0, kept);
    await again.sent();
    expect(server.replayed).toEqual([server.held]);
    expect(ids(server.document())).toEqual(["k1"]);
  });

  it("does not lose the pairing of a page and its handwriting when the app stops between the two writes", async () => {
    const server = room(), kept = memoryStore(), ipad = await device(server, 0, kept);
    ipad.draw("k1"); ipad.draw("k2", "s1", true); await ipad.sent();
    // The edit is in the record with its handwriting. The app stops before the handwriting is queued.
    kept.crash.at = "000000";
    ipad.edit(document => removeSheet(document, "s1"));
    await ipad.session.writesSaved();
    ipad.dies();
    delete kept.crash.at;
    expect(ids(server.document())).toEqual(["k1", "k2"]);
    const again = await opened(server, 0, kept);
    await again.sent();
    expect(pages(server.document())).toEqual(["s0"]);
    expect(ids(server.document())).toEqual(["k1"]);
    expect(server.refused).toEqual([]);
  });

  it.each([false, true])("puts a page's handwriting back when the server keeps the page (a layer of its own: %s)", async (layer) => {
    const server = room(), ipad = await opened(server);
    ipad.draw("k1"); ipad.draw("k2", "s1", layer); await ipad.sent();
    server.remote.refuseUpdates = "SHARED_DOCUMENT_INVALID";
    ipad.edit(document => removeSheet(document, "s1"));
    await ipad.session.writesSaved();
    await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow();
    await expect.poll(() => allInkStrokes(server.document()).length).toBe(2);
    expect(pages(server.document())).toEqual(["s0", "s1"]);
    expect(ipad.session.status).toBe("sync-rejected");
  });

  it("shows the strokes of the others as they come, and what came while it was away", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    ipad.client.visible(ipad.file); pc.client.visible(pc.file);
    await expect.poll(() => server.sockets.size).toBe(2);
    ipad.draw("ipad1"); await ipad.sent();
    await expect.poll(() => ids(pc.session.project())).toEqual(["ipad1"]);
    // Both write at once, in the same layer.
    ipad.draw("ipad2"); pc.draw("pc1"); pc.erase("ipad1");
    await ipad.sent(); await pc.sent(); await ipad.sent();
    expect(ids(server.document())).toEqual(["ipad2", "pc1"]);
    server.disconnect(0);
    pc.draw("pc2", "s1"); pc.draw("pc3"); ipad.draw("ipad3"); ipad.erase("pc1");
    await pc.sent();
    server.offline.clear();
    await ipad.sent(); await pc.sent();
    expect(ids(server.document())).toEqual(["ipad2", "ipad3", "pc2", "pc3"]);
    // While one socket stays open, nothing is read again for a stroke.
    const reads = () => server.asked.filter(line => line.endsWith(" chunks")).length;
    ipad.client.visible(ipad.file);
    await expect.poll(() => server.sockets.size).toBe(2);
    await ipad.sent();
    const before = reads();
    ipad.draw("ipad4"); await ipad.sent(); ipad.draw("ipad5"); await ipad.sent();
    expect(reads()).toBe(before);
  });

  it("keeps the strokes that were written on a page someone else removed", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    pc.draw("pc1", "s1"); await pc.sent();
    server.disconnect(0);
    ipad.draw("mine", "s1");
    await ipad.session.writesSaved();
    pc.edit(document => removeSheet(document, "s1")); await pc.sent();
    server.offline.clear();
    await ipad.client.flush(ipad.file, true);
    await expect.poll(() => ipad.session.stashCount + ids(server.document()).filter(stroke => stroke === "mine").length).toBe(1);
    if (ipad.session.stashCount) {
      await ipad.session.resolveStash(true);
      await ipad.sent();
      expect(allInkStrokes(server.document())).toHaveLength(1);
    }
  });

  it("does not send for a person who may only look any more, and keeps it", async () => {
    const server = room(), ipad = await opened(server);
    await ipad.sent();
    server.viewers.add(0);
    ipad.draw("mine");
    await ipad.session.writesSaved();
    await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow("READ_ONLY");
    expect(ids(server.document())).toEqual([]);
    expect(ids(ipad.session.project())).toEqual(["mine"]);
    server.viewers.clear();
    await ipad.sent();
    expect(ids(server.document())).toEqual(["mine"]);
  });

  it("leaves a host that keeps no handwriting with the body only", async () => {
    const server = room(), web = roomLink(server, 1), ipad = await opened(server);
    ipad.draw("k1"); await ipad.sent();
    const client = new BrowserSharedClient({ actorId: "pc" }, memoryStore(false).store, web.request, web.links);
    closing.push(() => client.close());
    const info = await client.open(id);
    expect(client.bridge.inkState).toBeUndefined();
    await client.flush(info.binding.localFileId, true);
    expect(server.asked.filter(line => line.startsWith("1 "))).toEqual(["1 snapshot", "1 sync"]);
  });
});
