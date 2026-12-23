// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { notebookSections, removeSheet } from "@/lib/notebook";
import { allInkStrokes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkRoom, memoryStore, roomLink } from "../../../desktop/tests/helpers/ink-room";
import { ownNoteOf, readNote, sharingServices, startError } from "../../shared/sharing";
import type { NativeSide } from "../native-side";
import { id, ipadActor, material, nativeSide, p, page, pcActor, S, stroke } from "./native-room";

const PNG = `data:image/png;base64,${btoa("a picture")}`;
const names = (document: SigmaDocument) => allInkStrokes(document).map(({ id }) => id).sort();
const closing: (() => unknown)[] = [];
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close(); });
/** The app answers `noteRead` with this file. */
function file(note: object, { name = "講義ノート", strokes = [] as object[] } = {}) {
  const asked: Record<string, unknown>[] = [];
  Object.assign(window, { webkit: { messageHandlers: { sigmaShared: { postMessage: async (message: Record<string, unknown>) => {
    asked.push(message);
    return { json: JSON.stringify(note), name, strokes: strokes.map(line => JSON.stringify(line)), mark: "mark" };
  } } } } });
  closing.push(() => { delete (window as { webkit?: unknown }).webkit; });
  return asked;
}

describe("a note which is to be shared", () => {
  it("has the name of its file, and the strokes which the file does not have yet", async () => {
    const asked = file(material("2.1"), { strokes: [stroke("late", "s1")] });
    const { document, mark } = await readNote(ipadActor, { session: "screen" });
    expect(asked).toEqual([{ method: "noteRead", actorId: ipadActor, session: "screen" }]);
    expect(mark).toBe("mark");
    expect(document.metadata.title).toBe("講義ノート");
    expect(names(document)).toEqual(["late"]);
    expect(document.docId).toBe("doc_shared_ink");
  });
  it("stays 2.0 when it is a material of the desktop app without handwriting, and is 2.1 with a stroke which waits", async () => {
    file(material("2.0"));
    expect((await readNote(ipadActor, { id: "h1" })).document.version).toBe("2.0");
    file(material("2.0"), { strokes: [stroke("late")] });
    const { document } = await readNote(ipadActor, { id: "h1" });
    expect(document.version).toBe("2.1"); expect(names(document)).toEqual(["late"]);
    expect(() => parseSigmaDocument(document)).not.toThrow();
  });
  it("keeps the title which the paper prints", async () => {
    const note = material("2.1"), header = { enabled: true, heightMm: 10, blocks: [{ type: "paragraph", id: "h", children: [{ type: "text", text: "{title}" }] }] };
    file({ ...note, pageLayout: { ...note.pageLayout, header } });
    expect((await readNote(ipadActor, { id: "h1" })).document.metadata.title).toBe("講義");
    file({ ...note, pageLayout: { ...note.pageLayout, header: { ...header, enabled: false } } });
    expect((await readNote(ipadActor, { id: "h1" })).document.metadata.title).toBe("講義ノート");
  });
});

describe("a shared material which becomes a note again", () => {
  const room = (document = material("2.1")) => new InkRoom(document, id, [ipadActor, pcActor]);
  const launch = async (side: NativeSide) => { const made = await page(side); closing.push(() => made.close()); return made; };
  const pictured = () => {
    const blank = createBlankDocument("講義"), src = "sigma-doc-storage://photo";
    return parseSigmaDocument({ ...blank, docId: "doc_shared_ink", version: "2.1", content: [S("s0"), p("a"), S("s1"), p("b")], pageLayout: { ...blank.pageLayout, overlay: { overlaySnapshot: { version: 1,
      shapes: [{ id: "photo", type: "image", x: 30, y: 40, props: { w: 100, h: 80, assetId: "asset_photo" } }],
      assets: { asset_photo: { id: "asset_photo", type: "image", props: { src, w: 100, h: 80, name: "photo.png", isAnimated: false, mimeType: "image/png", fileSize: 9 } } } } } } });
  };

  it("has what others wrote a moment ago, its images inside, and strokes whose page is gone on a page of their own", async () => {
    const server = room(pictured()), side = nativeSide(server), ipad = await launch(side);
    server.assets.set("photo", PNG);
    ipad.write(stroke("k1", "s0"));
    await ipad.client.flush(ipad.view.info.binding.localFileId, true);
    // This iPad writes on a page which someone else takes away.
    const { request, links } = roomLink(server, 1), pc = new BrowserSharedClient({ actorId: pcActor }, memoryStore().store, request, links);
    closing.push(() => pc.close());
    const theirs = await pc.open(id), change = async (edit: (document: SigmaDocument) => SigmaDocument) => {
      const before = server.document();
      server.remote.body.change(JSON.parse(JSON.stringify({ ...before, ink: undefined })), JSON.parse(JSON.stringify({ ...edit(before), ink: undefined })));
      await pc.flush(theirs.binding.localFileId, true);
    };
    side.room.offline.add(0);
    for (const socket of [...server.sockets.keys()]) socket.end(1006);
    ipad.write(stroke("k2", "s1"));
    await ipad.view.renderer.writesSaved();
    await change(document => removeSheet(document, "s1"));
    side.room.offline.clear();
    await ipad.client.flush(ipad.view.info.binding.localFileId, true).catch(() => {});
    await expect.poll(() => ipad.view.renderer.stashCount).toBe(1);

    const note = await ownNoteOf(ipad.client, ipad.view.info);
    expect(names(note)).toEqual(["k1", "k2"]);
    expect(notebookSections(note)).toHaveLength(2);
    expect(JSON.stringify(note)).toContain(PNG);
    expect(JSON.stringify(note)).not.toContain("sigma-doc-storage://");
    expect(note.docId).toBe("doc_shared_ink");
    // The material itself is as it was.
    expect(names(server.document())).toEqual(["k1"]);
  });

  it("is not made while the service, or an image of it, cannot be reached", async () => {
    const server = room(pictured()), side = nativeSide(server), ipad = await launch(side);
    // An image which the service does not have is no reason to wait.
    expect(JSON.stringify(await ownNoteOf(ipad.client, ipad.view.info))).toContain("sigma-doc-storage://photo");
    const asset = vi.spyOn(ipad.client.bridge, "asset").mockRejectedValue(new Error("NETWORK_UNAVAILABLE"));
    await expect(ownNoteOf(ipad.client, ipad.view.info)).rejects.toThrow("NETWORK_UNAVAILABLE");
    asset.mockRestore();
    side.room.offline.add(0);
    await expect(ownNoteOf(ipad.client, ipad.view.info)).rejects.toThrow();
  });
});

describe("the services of the sharing dialog", () => {
  const user = { actorId: ipadActor, email: "a@example.test", displayName: "a" };
  it("says who is signed in, waits for the connection, and tells no connection from a refusal", async () => {
    const now = { account: { configured: true, user: null as typeof user | null }, client: null as BrowserSharedClient | null };
    const { services: { catalog, auth } } = sharingServices({ now: () => now, end: async () => {} });
    expect(await auth.info()).toMatchObject({ configured: true, user: null });
    expect(await catalog.status()).toMatchObject({ state: "signed-out", actorId: null });
    now.account = { configured: true, user };
    expect(await catalog.status()).toMatchObject({ state: "loading", actorId: null });
    now.client = { user } as BrowserSharedClient;
    let answer: () => unknown = () => { throw new Error("NETWORK_UNAVAILABLE"); };
    Object.assign(window, { webkit: { messageHandlers: { sigmaShared: { postMessage: async () => answer() } } } });
    closing.push(() => { delete (window as { webkit?: unknown }).webkit; });
    expect(await catalog.status()).toMatchObject({ state: "offline", actorId: ipadActor });
    answer = () => ({ status: 403, type: "application/json", body: '{"error":"FORBIDDEN"}' });
    expect(await catalog.status()).toMatchObject({ state: "error", actorId: ipadActor });
    answer = () => ({ status: 200, type: "application/json", body: '{"canStartDocumentShare":true}' });
    expect(await catalog.status()).toMatchObject({ state: "ready", actorId: ipadActor, capabilities: { canStartDocumentShare: true } });
    // Another person signed in: nothing is asked for the one before.
    now.account = { configured: true, user: { ...user, actorId: pcActor } };
    await expect(catalog.invite({ kind: "document", catalogNodeId: "n" as never }, "editor")).rejects.toThrow("AUTH_REQUIRED");
  });
  it("tells a note which is too large from the limit of the plan", () => {
    expect((startError(new Error("DOCUMENT_LIMIT")) as Error).message).toBe("TOO_LARGE_TO_SHARE");
    expect((startError(new Error("PAYLOAD_LIMIT")) as Error).message).toBe("TOO_LARGE_TO_SHARE");
    expect((startError(new Error("FREE_DOCUMENT_LIMIT")) as Error).message).toBe("FREE_DOCUMENT_LIMIT");
  });
});
