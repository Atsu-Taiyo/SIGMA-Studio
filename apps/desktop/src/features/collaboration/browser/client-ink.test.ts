import { afterEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { appendSheet, convertToSections, notebookSections, removeSheet, setSheetBackground, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke, mapInkStrokes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkRoom, memoryStore, roomLink } from "../../../../tests/helpers/ink-room";
import { inkIntentOf } from "../model/ink-commit";
import { SharedDocument } from "../model/shared-document";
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
afterEach(async () => {
  vi.useRealTimers();
  for (const close of closing.splice(0).reverse()) await close();
});

async function device(room: InkRoom, index = 0, kept = memoryStore(), { request, links }: ReturnType<typeof roomLink> = roomLink(room, index)) {
  const client = new BrowserSharedClient({ actorId: actors[index] }, kept.store, request, links);
  const info = await client.open(id);
  const file = info.binding.localFileId;
  let session = new RendererDocumentSession(info, client.bridge);
  client.bridge.onEvent(event => session.receive(event));
  await expect.poll(() => session.writable).toBe(true);
  const edit = (change: (document: SigmaDocument) => SigmaDocument) => {
    const before = session.project();
    const next = change(before);
    session.change(before, before.version === "2.0" ? next : settleNotebookEdit(next, before));
  };
  return {
    kept, client, get session() { return session; }, file, info, edit,
    /** 画面が、サーバーの版の新しいセッションに替わる (`useShared` と同じ順)。 */
    async follow() {
      session.setInputPaused(true);
      await session.writesSaved();
      const next = await client.follow(file);
      session.destroy();
      session = new RendererDocumentSession(next, client.bridge);
      await expect.poll(() => session.writable).toBe(true);
      return next;
    },
    draw: (stroke: string, section = "s0", layer = false) => edit(document => addInkStrokes(document, [at(stroke, section)], layer ? { layer: {} } : {})),
    erase: (...strokes: string[]) => edit(document => mapInkStrokes(document, stroke => strokes.includes(stroke.id) ? null : stroke)),
    type: (text: string) => edit(document => ({ ...document, content: document.content.map(block => block.id === "a" ? p("a", text) : block) as SigmaDocument["content"] })),
    /** すべて送り、サーバーと同じになるまで待つ。 */
    async sent() {
      await session.writesSaved();
      await client.flush(file, true);
      await expect.poll(() => session.project()).toEqual(room.document());
      await expect.poll(() => session.status).toBe("saved");
      expect((await client.bridge.inkState!(file))?.pending ?? []).toEqual([]);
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
const opened = async (room: InkRoom, index = 0, kept?: ReturnType<typeof memoryStore>, link?: ReturnType<typeof roomLink>) => {
  const made = await device(room, index, kept, link);
  closing.push(() => made.close());
  return made;
};
const room = (document = material()) => new InkRoom(document, id, actors);
const plain = () => parseSigmaDocument({ ...createBlankDocument("本文だけ"), docId: "doc_shared_ink", content: [p("a"), p("b")] });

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
    ipad.client.visible(null);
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

  it("does not write the copy for a visit without a connection with every stroke, and has all of it when the material goes away", async () => {
    const server = room(), kept = memoryStore(), copies: string[] = [], { ink } = kept.store;
    kept.store.ink = (actor, material, epoch) => {
      const store = ink!(actor, material, epoch);
      return { ...store, write: async (name, text) => { if (name.startsWith("accepted-")) copies.push(name); await store.write(name, text); } };
    };
    const ipad = await opened(server, 0, kept);
    for (let i = 0; i < 12; i++) { ipad.draw(`k${i}`); await ipad.sent(); }
    expect(copies.length).toBeLessThan(6);
    ipad.client.visible(null);
    server.disconnect(0);
    await expect.poll(() => [...kept.texts].filter(([name]) => name.includes("accepted-chunk")).length).toBe(1);
    ipad.dies(); closing.pop();
    const again = await opened(server, 0, kept);
    expect(ids(again.session.project())).toHaveLength(12);
  });

  it("shows and keeps the rest when a layer came without its handwriting before the connection went", async () => {
    const server = room(), kept = memoryStore(), ipad = await device(server, 0, kept), pc = await opened(server, 1);
    ipad.draw("k1"); await ipad.sent();
    const copied = () => { ipad.client.visible(null); return [...kept.texts.keys()].filter(name => name.includes("accepted-chunk")).length; };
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
    const reads = () => server.asked.filter(([, what]) => what === "chunks").length;
    ipad.client.visible(ipad.file);
    await expect.poll(() => server.sockets.size).toBe(2);
    await ipad.sent();
    const before = reads();
    ipad.draw("ipad4"); await ipad.sent(); ipad.draw("ipad5"); await ipad.sent();
    expect(reads()).toBe(before);
  });

  it("reads a stroke on a page nobody had written on, which came while it was reading the others", async () => {
    const server = room(), link = roomLink(server, 0);
    let arrives = () => {}, late = Promise.resolve();
    const ipad = await opened(server, 0, undefined, { ...link, request: async <T>(route: string, body?: unknown) => {
      const answer = await link.request<T>(route, body);
      if (route.endsWith("/chunks")) await late;
      return answer;
    } }), pc = await opened(server, 1);
    late = new Promise(resolve => { arrives = resolve; });
    closing.push(() => arrives());
    const before = server.asked.length;
    ipad.client.visible(ipad.file);
    await expect.poll(() => server.asked.slice(before)).toContainEqual([0, "chunks"]);
    pc.draw("pc1"); await pc.sent();
    arrives();
    await expect.poll(() => ids(ipad.session.project())).toEqual(["pc1"]);
  });

  it.each([["with", ["pc1"]], ["without", []]])("sets aside the strokes that were written on a page someone else removed, %s strokes of theirs on it", async (_, theirs) => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    for (const stroke of theirs) { pc.draw(stroke, "s1"); await pc.sent(); }
    await ipad.sent();
    server.disconnect(0);
    // The first one was tried and waits as it was made; the others are made when their turn comes.
    ipad.draw("tried", "s1"); await ipad.session.writesSaved();
    await expect.poll(async () => (await ipad.client.bridge.inkState!(ipad.file))?.pending.length).toBe(1);
    await ipad.client.flush(ipad.file, true).catch(() => {});
    ipad.draw("waits", "s1"); ipad.draw("other", "s0"); await ipad.session.writesSaved();
    pc.edit(document => removeSheet(document, "s1")); await pc.sent();
    server.offline.clear();
    await ipad.client.flush(ipad.file, true);
    await expect.poll(() => ipad.session.stashCount).toBe(2);
    await expect.poll(() => ids(server.document())).toEqual(["other"]);
    expect(ids(ipad.session.project())).toEqual(["other"]);
    await ipad.session.resolveStash(true);
    await ipad.sent();
    expect(allInkStrokes(server.document())).toHaveLength(3);
    expect(notebookSections(server.document())).toHaveLength(2);
  });

  it("sends a stroke once whose answer was lost, asks about it when its page went away meanwhile, and has it again when the page is back", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    await ipad.sent();
    server.holdReply = 0;
    ipad.draw("mine", "s1"); await ipad.session.writesSaved();
    await expect.poll(() => ids(server.document())).toEqual(["mine"]);
    // Someone moves the page away under it without having seen it.
    pc.edit(document => ({ ...document, content: document.content.filter(block => block.id !== "s1") }));
    await expect.poll(() => pages(server.document())).toEqual(["s0"]);
    server.holdReply = undefined;
    // The wait for whoever removed the page is not sat through.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    ipad.client.visible(ipad.file);
    await expect.poll(async () => (await ipad.client.bridge.inkState!(ipad.file))?.pending).toEqual([]);
    // The service has it once. Nobody sees it over another page.
    expect([ids(server.remote.check()), ids(server.document()), ids(ipad.session.project()), ipad.session.stashCount]).toEqual([["mine"], [], [], 0]);
    await vi.advanceTimersByTimeAsync(4000);
    await expect.poll(() => ipad.session.stashCount).toBe(1);
    await expect.poll(() => ids(server.remote.check())).toEqual([]);

    pc.session.restore("undo");
    await expect.poll(() => pages(ipad.session.project())).toEqual(["s0", "s1"]);
    await vi.advanceTimersByTimeAsync(4000);
    await expect.poll(() => ipad.session.stashCount).toBe(0);
    await expect.poll(() => allInkStrokes(server.document()).map(({ pin }) => pin)).toEqual([at("mine", "s1").pin]);
    expect(ipad.session.project()).toEqual(server.document());
  });

  // MISS.md R43. The strokes are read after the body, so the removal can also come with them.
  it.each(["while it was away", "while it was closed", "as it opens"])("goes on when someone removed the first page from the text that was written on it here, %s", async (when) => {
    const server = room(), kept = memoryStore(), pc = await opened(server, 1);
    let ipad = await device(server, 0, kept);
    ipad.draw("k1", "s0"); ipad.draw("k2", "s1"); await ipad.sent(); await pc.sent();
    server.disconnect(0);
    ipad.edit(document => ({ ...document, content: [document.content[0], p("mine"), ...document.content.slice(1)] as SigmaDocument["content"] }));
    ipad.draw("k3", "s1");
    await ipad.session.writesSaved();
    const remove = async () => { pc.edit(document => removeSheet(document, "s0")); await pc.sent(); };
    if (when !== "as it opens") await remove();
    server.offline.clear();
    if (when !== "while it was away") {
      ipad.dies();
      const { request, links } = roomLink(server, 0);
      let gone = when !== "as it opens";
      ipad = await device(server, 0, kept, { links, request: async (route, body) => {
        if (!gone && route.endsWith("/chunks")) { gone = true; await remove(); }
        return request(route, body);
      } });
    }
    const last = ipad;
    closing.push(() => last.close());
    await ipad.client.flush(ipad.file, true);
    await ipad.sent(); await pc.sent();
    const shared = server.document(), [first, mine] = shared.content;
    expect([first.type, mine.id, pages(shared).at(-1), pages(shared).length]).toEqual(["pageSection", "mine", "s1", 2]);
    expect(ids(shared)).toEqual(["k2", "k3"]);
    expect(pc.session.project()).toEqual(ipad.session.project());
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
    expect(server.asked.filter(([from]) => from === 1)).toEqual([[1, "snapshot"], [1, "sync"]]);
  });
});

describe("a shared material whose version changes", () => {
  it("moves a 2.0 material to 2.1 for everyone, and then takes handwriting", async () => {
    const server = room(plain()), ipad = await opened(server), pc = await opened(server, 1);
    pc.client.visible(pc.file);
    await expect.poll(() => server.sockets.size).toBe(1);
    expect(ipad.session.project().version).toBe("2.0");
    ipad.type("written before");
    await expect(ipad.client.versions()).resolves.toContain("2.1");
    await ipad.client.upgrade(ipad.file, "2.1");
    expect((await ipad.follow()).binding.epoch).toBe(2);
    expect(ipad.session.project()).toMatchObject({ version: "2.1", content: [p("a", "written before"), p("b")] });
    ipad.edit(convertToSections);
    ipad.draw("k1", pages(ipad.session.project())[0]!);
    await ipad.sent();
    expect(ids(server.document())).toEqual(["k1"]);
    // The other device hears of it, and goes on with the new version.
    await expect.poll(() => pc.session.status).toBe("epoch-error");
    await pc.follow();
    await pc.sent();
    expect(ids(pc.session.project())).toEqual(["k1"]);
    expect([...ipad.kept.copies, ...pc.kept.copies]).toEqual([]);
  });

  it("moves it once when the answer is lost, or when two people do it together", async () => {
    const server = room(plain()), ipad = await opened(server), pc = await opened(server, 1);
    server.holdReply = 0;
    await Promise.all([ipad.client.upgrade(ipad.file, "2.1"), pc.client.upgrade(pc.file, "2.1")]);
    server.holdReply = undefined;
    await ipad.follow(); await pc.follow();
    expect(server.remote.epoch).toBe(2);
    ipad.edit(appendSheet); await ipad.sent(); await pc.sent();
    expect(pages(pc.session.project())).toHaveLength(2);
  });

  it("does not move it on a service that takes 2.0 only", async () => {
    const server = room(plain()), ipad = await opened(server);
    server.versions = undefined;
    await expect(ipad.client.versions()).resolves.toEqual([]);
    await expect(ipad.client.upgrade(ipad.file, "2.1")).rejects.toThrow("SERVER_UPGRADE_REQUIRED");
    expect(server.remote.epoch).toBe(1);
    ipad.type("still 2.0"); await ipad.sent();
  });

  it("moves a 2.1 material to 2.2 when all of this device is sent, and the service copies text and handwriting itself", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    pc.draw("theirs", "s1"); await pc.sent(); await ipad.sent();
    pc.client.visible(pc.file);
    await expect.poll(() => server.sockets.size).toBe(1);
    ipad.draw("k1"); ipad.type("written before"); ipad.draw("k2", "s1");
    const cornell = (document: SigmaDocument) => setSheetBackground(document, "s1", "cornell");
    // Before that the paper does not go in, whatever the service takes.
    expect(() => ipad.edit(cornell)).toThrow();
    ipad.session.setInputPaused(true);
    await ipad.session.writesSaved();
    await ipad.client.upgrade(ipad.file, "2.2");
    expect(server.upgrading).toEqual([["protocol", "operationId", "fromRevision", "epoch", "version"]]);
    expect((await ipad.follow()).binding.epoch).toBe(2);
    expect(ipad.session.project()).toMatchObject({ version: "2.2" });
    expect(ids(ipad.session.project())).toEqual(["k1", "k2", "theirs"]);
    expect(ipad.session.project().content.find(block => block.id === "a")).toMatchObject(p("a", "written before"));
    ipad.edit(cornell); ipad.draw("k3", "s1");
    await ipad.sent();
    await expect.poll(() => pc.session.status).toBe("epoch-error");
    await pc.follow();
    await pc.sent();
    expect(pc.session.project()).toEqual(ipad.session.project());
    expect(notebookSections(pc.session.project()).map(section => section.background)).toEqual([undefined, "cornell"]);
    expect(ids(pc.session.project())).toEqual(["k1", "k2", "k3", "theirs"]);
    expect([...ipad.kept.copies, ...pc.kept.copies]).toEqual([]);
  });

  it("moves a 2.0 material to 2.2 at once", async () => {
    const server = room(plain()), ipad = await opened(server);
    ipad.type("written before");
    await ipad.client.upgrade(ipad.file, "2.2");
    expect((await ipad.follow()).binding.epoch).toBe(2);
    ipad.edit(document => setSheetBackground(convertToSections(document), pages(convertToSections(document))[0]!, "staff"));
    ipad.draw("k1", pages(ipad.session.project())[0]!);
    await ipad.sent();
    expect(server.document()).toMatchObject({ version: "2.2", content: [{ background: "staff" }, p("a", "written before"), p("b")] });
  });

  it("moves it to 2.2 once when the answer is lost, when others write meanwhile, or when two people do it together", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    ipad.draw("k1"); await ipad.sent(); pc.draw("theirs", "s1"); await pc.sent();
    server.holdReply = 0;
    // The text on the service changes between the last read and the request.
    server.beforeUpgrade = () => { server.beforeUpgrade = undefined; server.remote.bodySeq++; };
    await Promise.all([ipad.client.upgrade(ipad.file, "2.2"), pc.client.upgrade(pc.file, "2.2")]);
    server.holdReply = undefined;
    await ipad.follow(); await pc.follow();
    expect(server.remote.epoch).toBe(2);
    expect(ids(server.document())).toEqual(["k1", "theirs"]);
    await ipad.sent(); await pc.sent();
    expect([...ipad.kept.copies, ...pc.kept.copies]).toEqual([]);
    // It is there already: nothing is asked of the service again.
    const asked = server.upgrading.length;
    await ipad.client.upgrade(ipad.file, "2.2");
    expect(server.upgrading).toHaveLength(asked); expect(server.remote.epoch).toBe(2);
  });

  it("does not move it to 2.2 on a service without it, without a connection, or while strokes wait for a page", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    server.versions = ["2.0", "2.1"];
    await expect(ipad.client.upgrade(ipad.file, "2.2")).rejects.toThrow("SERVER_UPGRADE_REQUIRED");
    server.versions.push("2.2");
    ipad.draw("k1");
    server.disconnect(0);
    await expect(ipad.client.upgrade(ipad.file, "2.2")).rejects.toThrow();
    // The page goes elsewhere while this device writes on it.
    ipad.draw("k2", "s1");
    await ipad.session.writesSaved();
    pc.edit(document => removeSheet(document, "s1")); await pc.sent();
    server.offline.clear();
    await ipad.client.flush(ipad.file, true);
    await expect.poll(() => ipad.session.stashCount).toBe(1);
    await expect(ipad.client.upgrade(ipad.file, "2.2")).rejects.toThrow("DOCUMENT_BUSY");
    expect(server.remote.epoch).toBe(1);
    await ipad.session.resolveStash(true);
    await ipad.client.upgrade(ipad.file, "2.2");
    await ipad.follow();
    expect(allInkStrokes(server.document())).toHaveLength(2);
    expect(ipad.kept.copies).toEqual([]);
  });

  it("goes on in 2.2 after someone else moved it there, and keeps what was not sent in a document of its own", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    ipad.draw("k1"); await ipad.sent(); await pc.sent();
    server.disconnect(0);
    ipad.draw("k2");
    await ipad.session.writesSaved();
    await pc.client.upgrade(pc.file, "2.2");
    server.offline.clear();
    await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow("EPOCH_CHANGED");
    await ipad.follow();
    expect(ids(ipad.kept.copies[0]!)).toEqual(["k1", "k2"]);
    expect(ipad.session.project().version).toBe("2.2");
    ipad.draw("k3"); await ipad.sent();
    expect(ids(server.document())).toEqual(["k1", "k3"]);
  });

  // The service sends a new connection what others write from the start, also before its own first word, which says the epoch.
  it.each([["no stroke", []], ["a stroke", ["pc1"]]])("leaves its handwriting of 2.1 as it is when it is back in 2.2, with %s before the service's first word", async (_, early) => {
    const server = room(), link = roomLink(server, 0);
    let answers = () => {}, greets = () => {}, late = Promise.resolve();
    const ipad = await opened(server, 0, undefined, { ...link, request: async <T>(route: string, body?: unknown) => { await late; return link.request<T>(route, body); } });
    const pc = await opened(server, 1);
    ipad.client.visible(ipad.file); pc.client.visible(pc.file);
    ipad.draw("k1"); await ipad.sent();
    server.disconnect(0);
    ipad.draw("k2");
    await ipad.session.writesSaved();
    await pc.client.upgrade(pc.file, "2.2");
    await pc.follow();
    pc.client.visible(pc.file);
    // The connection is back, and no request of this device has been answered yet.
    late = new Promise(resolve => { answers = resolve; });
    const greeted = new Promise<void>(resolve => { greets = resolve; });
    closing.push(() => { greets(); answers(); });
    server.greeting = index => index === 0 ? greeted : undefined;
    server.offline.clear();
    ipad.client.visible(null); ipad.client.visible(ipad.file);
    await expect.poll(() => [...server.sockets.values()]).toContain(0);
    for (const stroke of early) { pc.draw(stroke); await pc.sent(); }
    expect(ids(ipad.session.project())).toEqual(["k1", "k2"]);
    greets();
    await expect.poll(() => ipad.session.status).toBe("epoch-error");
    pc.draw("pc2"); await pc.sent();
    expect(ids(ipad.session.project())).toEqual(["k1", "k2"]);
    answers();
    await ipad.follow();
    expect(ids(ipad.kept.copies[0]!)).toEqual(["k1", "k2"]);
    ipad.client.visible(ipad.file);
    ipad.draw("k3"); await ipad.sent();
    expect(ids(server.document())).toEqual(["k1", "k3", ...early, "pc2"]);
  });

  /** 共有の過去の版に戻された: 同じ教材の、新しい世代。 */
  const restore = (server: InkRoom, document: SigmaDocument) => {
    const next = new InkRoom({ ...document, ink: undefined }, id, actors).remote.body;
    const body = new SharedDocument();
    body.initialize(JSON.parse(JSON.stringify(next.project())), { sharedDocumentId: id, epoch: server.remote.epoch + 1 });
    server.replace(body);
  };

  it.each(["open", "closed"])("keeps what was not sent in a document of its own when an earlier version was put back (%s)", async (state) => {
    const server = room(), kept = memoryStore(), ipad = await device(server, 0, kept);
    ipad.draw("k1"); await ipad.sent();
    ipad.client.visible(null);
    server.disconnect(0);
    ipad.draw("k2", "s1"); ipad.type("not sent");
    await ipad.session.writesSaved();
    if (state === "closed") ipad.dies();
    restore(server, material());
    server.offline.clear();
    const now = state === "closed" ? await opened(server, 0, kept) : ipad;
    if (state === "open") {
      closing.push(() => ipad.close());
      await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow("EPOCH_CHANGED");
      expect(ipad.session.writable).toBe(false);
      await ipad.follow();
    }
    expect(kept.copies).toHaveLength(1);
    expect(ids(kept.copies[0]!)).toEqual(["k1", "k2"]);
    expect(kept.copies[0]!.content.find(block => block.id === "a")).toMatchObject(p("a", "not sent"));
    expect(ids(now.session.project())).toEqual([]);
    now.draw("k3"); await now.sent();
    expect(ids(server.document())).toEqual(["k3"]);
    expect([...kept.texts.keys()].filter(name => name.includes("/1/"))).toEqual([]);
  });

  it.each(["an earlier version was put back", "the server refuses an edit"])("takes what is written until it goes on with the server's version, and nothing after that: %s", async (why) => {
    const server = room(), ipad = await opened(server), page = ipad.session.project();
    const write = (stroke: string) => ipad.client.bridge.queueInk!(ipad.file, inkIntentOf(page, addInkStrokes(page, [at(stroke, "s0")])));
    const draw = (picture: string) => ipad.client.bridge.asset(ipad.file, picture, "data:image/png;base64,AAAA");
    await ipad.sent();
    if (why === "an earlier version was put back") {
      restore(server, material());
      await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow("EPOCH_CHANGED");
    } else {
      server.remote.refuseUpdates = "SHARED_DOCUMENT_INVALID";
      ipad.type("refused");
      await ipad.session.writesSaved();
      await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow();
    }
    await write("k1"); await draw("00000000-0000-4000-8000-00000000000a");
    const next = ipad.client.follow(ipad.file);
    // It would be in neither the copy nor the server's version, or bring the former record back into the journal.
    for (const late of [write("k2"), draw("00000000-0000-4000-8000-00000000000b"), ipad.client.bridge.update(ipad.file, "", crypto.randomUUID(), "manual", 1)])
      await expect(late).rejects.toThrow("EPOCH_CHANGED");
    await next;
    expect(ipad.kept.copies.map(ids)).toEqual([["k1"]]);
    expect(ipad.kept.records.get(`ipad/${id}`)).toMatchObject({ epoch: server.remote.epoch, outbox: [], assets: {} });
  });

  it("keeps what the screen has when the journal could not take it, with the strokes that wait for a page", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    await ipad.sent();
    server.disconnect(0);
    ipad.draw("k1", "s1"); await ipad.session.writesSaved();
    pc.edit(document => removeSheet(document, "s1")); await pc.sent();
    server.offline.clear();
    await ipad.client.flush(ipad.file, true);
    await expect.poll(() => ipad.session.stashCount).toBe(1);
    restore(server, material());
    ipad.kept.crash.at = "record";
    ipad.type("on the screen only");
    expect(await ipad.session.writesSaved()).toBe(false);
    ipad.kept.crash.at = undefined;
    const document = ipad.session.project();
    expect(ids(document)).toEqual([]);
    await ipad.client.follow(ipad.file, { shown: { document, assets: {} } });
    expect(ipad.kept.copies.map(ids)).toEqual([["k1"]]);
    expect(ipad.kept.copies[0]!.content).toContainEqual(p("a", "on the screen only"));
  });

  it("goes on with the server's version when the server refuses an edit, and keeps this device's", async () => {
    const server = room(), ipad = await opened(server);
    ipad.draw("k1"); await ipad.sent();
    server.remote.refuseUpdates = "SHARED_DOCUMENT_INVALID";
    ipad.type("refused"); ipad.draw("k2");
    await ipad.session.writesSaved();
    await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow();
    expect(ipad.session.status).toBe("sync-rejected");
    server.remote.refuseUpdates = undefined;
    await ipad.follow();
    expect(ids(ipad.kept.copies[0]!)).toEqual(["k1", "k2"]);
    expect(ipad.kept.copies[0]!.content.find(block => block.id === "a")).toMatchObject(p("a", "refused"));
    expect(ids(ipad.session.project())).toEqual(["k1"]);
    ipad.draw("k3"); await ipad.sent();
    expect(ids(server.document())).toEqual(["k1", "k3"]);
  });

  it("stays as it was when the server's version cannot be had", async () => {
    const server = room(), ipad = await opened(server);
    server.remote.refuseUpdates = "SHARED_DOCUMENT_INVALID";
    ipad.type("refused");
    await ipad.session.writesSaved();
    await expect(ipad.client.flush(ipad.file, true)).rejects.toThrow();
    server.disconnect(0);
    await expect(ipad.client.follow(ipad.file)).rejects.toThrow();
    expect(ipad.kept.copies).toEqual([]);
    expect(ipad.kept.records.get(`ipad/${id}`)!.outbox).toHaveLength(1);
  });
});

describe("PC edits while the iPad still has an open socket", () => {
  it("shows the new body even if the message for its first ink layer never arrived", async () => {
    const server = room(), ipad = await opened(server), pc = await opened(server, 1);
    ipad.client.visible(ipad.file);
    await expect.poll(() => server.sockets.size).toBe(1);
    await ipad.sent();
    server.offline.add(0);
    pc.draw("first"); await pc.sent();
    pc.type("PC の本文"); await pc.sent();
    server.offline.clear();
    await ipad.client.flush(ipad.file, true);
    await expect.poll(() => ipad.session.project().content[1]).toMatchObject(p("a", "PC の本文"));
    await expect.poll(() => ids(ipad.session.project())).toEqual(["first"]);
  });
});
