// @vitest-environment jsdom
import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { FLUSH_OVERLAY_CHANGES_EVENT } from "@/components/editor/page-overlay-types";
import { registerInlineMathDraftCommit } from "@/components/tiptap/inline-math-draft-commit";
import { findApparatus } from "@/features/apparatus/catalog";
import { methanol } from "../../../desktop/tests/helpers/chemistry";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { PageBackground, SigmaDocument } from "@/features/document";
import { appendSheet, convertToSections, notebookSections, setSheetBackground } from "@/lib/notebook";
import { allInkStrokes, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { InkRoom, memoryStore, roomLink } from "../../../desktop/tests/helpers/ink-room";
import { opened } from "../../sections";
import type { NativeSide } from "../native-side";
import { id, ipadActor, material, nativeSide, p, page, pcActor, S, stroke } from "./native-room";

const room = (document = material("2.1")) => new InkRoom(document, id, [ipadActor, pcActor]);
const names = (document?: SigmaDocument) => document && allInkStrokes(document).map(line => line.id).sort();
const typed = (text: string, block = "a") => (document: SigmaDocument) =>
  ({ ...document, content: document.content.map(one => one.id === block ? p(block, text) : one) as SigmaDocument["content"] });
const closing: (() => unknown)[] = [];
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close(); });
async function launch(side: NativeSide) {
  const made = await page(side);
  closing.push(() => { side.fails.clear(); return made.close(); });
  return made;
}
/** The material on the service is another version of it, as after someone put an earlier one back. */
function restore(server: InkRoom, document: SigmaDocument) {
  const body = new SharedDocument(), kept = room({ ...document, ink: undefined }).remote.body.project();
  body.initialize(JSON.parse(JSON.stringify(kept)) as ObjectValue, { sharedDocumentId: id, epoch: server.remote.epoch + 1 });
  server.replace(body);
}
/** All is sent, and the screen, the service and the app agree: no stroke waits on this iPad. */
async function settled(ipad: Awaited<ReturnType<typeof page>>, side: NativeSide) {
  await ipad.view.renderer.writesSaved();
  await ipad.client.flush(ipad.view.info.binding.localFileId, true);
  await expect.poll(() => ipad.view.renderer.project()).toEqual(side.room.document());
  await expect.poll(() => side.strokes.size).toBe(0);
}

describe("handwriting on a shared material of version 2.1", () => {
  it("goes to the service, and the app lets the strokes go once the journal has them", async () => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    ipad.write(stroke("k1", "s0"), stroke("k2", "s1"));
    expect([...side.strokes.keys()]).toEqual(["k1", "k2"]);
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k1", "k2"]);
    ipad.erase("k1"); ipad.change(appendSheet);
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k2"]);
    expect(notebookSections(server.document())).toHaveLength(3);
    expect(side.draft).toBeUndefined(); expect(ipad.notices).toEqual([]);
  });

  it("writes nothing by looking, and brings the starts of the pages with the first edit", async () => {
    const server = room(material("2.1", [p("a"), p("b")])), side = nativeSide(server), ipad = await launch(side);
    const sheet = notebookSections(ipad.document)[0]!.id;
    await settled(ipad, side);
    expect(notebookSections(server.document())).toEqual([]);
    ipad.write(stroke("k1", sheet));
    await settled(ipad, side);
    expect(notebookSections(server.document()).map(section => section.id)).toEqual([sheet]);
    expect(names(server.document())).toEqual(["k1"]);
  });

  it("keeps what was written without a connection through the end of the app, and sends it later", async () => {
    const server = room(), side = nativeSide(server), first = await page(side);
    await settled(first, side);
    server.disconnect(0);
    first.write(stroke("k1", "s0"));
    await expect.poll(() => side.strokes.size).toBe(0);
    // The app ends in the moment after the pencil left the glass: only the app has this one.
    side.strokes.set("k2", JSON.stringify(stroke("k2", "s1")));
    first.dies();
    const offline = await page(side);
    await expect.poll(() => names(offline.document)).toEqual(["k1", "k2"]);
    await expect.poll(() => side.strokes.size).toBe(0);
    offline.dies();
    server.offline.clear();
    const ipad = await launch(side);
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k1", "k2"]);
  });

});

/** The paper of one page, as the page's menu sets it. */
const ruled = (background: PageBackground, at = 1) => (document: SigmaDocument) => setSheetBackground(convertToSections(document), notebookSections(convertToSections(document))[at]!.id, background);
const papers = (document: SigmaDocument) => notebookSections(document).map(section => section.background);
/** The service has said which versions it takes. */
const heard = (side: NativeSide) => expect.poll(() => side.room.asked.length && side.called.filter(method => method === "request").length).toBeGreaterThan(1);
/** Someone else moves the material. */
async function moves(server: InkRoom, target: "2.1" | "2.2") {
  const { request, links } = roomLink(server, 1), other = new BrowserSharedClient({ actorId: pcActor }, memoryStore().store, request, links);
  closing.push(() => other.close());
  await other.upgrade((await other.open(id)).binding.localFileId, target);
}

describe("the papers which are drawn for one sheet, on a shared material", () => {
  it.each(["cornell", "halves", "checklist", "staff"] as const)("asks before the material moves to 2.2 for everyone, and then puts %s on the page", async paper => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await heard(side);
    ipad.write(stroke("k1", "s0"), stroke("k2", "s1"));
    expect(ipad.change(ruled(paper))).toBe(false);
    expect(ipad.view).toMatchObject({ move: "asked", moveFor: "paper" });
    expect(server.remote.epoch).toBe(1);
    await ipad.open.move();
    expect(ipad.view.move).toBeUndefined();
    await settled(ipad, side);
    expect(server.remote.epoch).toBe(2);
    expect(server.document().version).toBe("2.2");
    expect(papers(server.document())).toEqual([undefined, paper]);
    expect(names(server.document())).toEqual(["k1", "k2"]);
    // The choice is one step to undo. The material stays in 2.2, and takes these papers like any other from now on.
    ipad.view.session.restore("undo");
    await settled(ipad, side);
    expect(papers(server.document())).toEqual([undefined, undefined]); expect(server.document().version).toBe("2.2");
    expect(ipad.change(ruled("staff", 0))).toBe(true);
    await settled(ipad, side);
    expect(papers(server.document())).toEqual(["staff", undefined]);
    expect(ipad.notices).toEqual([]); expect(side.draft).toBeUndefined(); expect(side.notes).toEqual([]);
  });

  it("leaves the material as it is when the person does not want that, and asks again the next time", async () => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await heard(side);
    ipad.change(ruled("cornell"));
    ipad.open.stay();
    expect(ipad.view.move).toBeUndefined();
    ipad.write(stroke("k1", "s1"));
    expect(ipad.change(ruled("lines"))).toBe(true);
    await settled(ipad, side);
    expect(server.remote.epoch).toBe(1);
    expect(server.document().version).toBe("2.1"); expect(papers(server.document())).toEqual([undefined, "lines"]);
    expect(names(server.document())).toEqual(["k1"]);
    expect(ipad.notices).toEqual([]); expect(side.draft).toBeUndefined();
    ipad.change(ruled("cornell"));
    expect(ipad.view).toMatchObject({ move: "asked", moveFor: "paper" });
  });

  it("does not take them on a service without 2.2, and says so", async () => {
    const server = room(), side = nativeSide(server);
    server.versions = ["2.0", "2.1"];
    const ipad = await launch(side);
    await heard(side);
    expect(ipad.change(ruled("cornell"))).toBe(false);
    expect(ipad.view.move).toBeUndefined();
    expect(ipad.notices.map(({ message }) => message)).toEqual(["この用紙は、共有の教材ではまだ使えません"]);
    expect(ipad.change(ruled("lines"))).toBe(true);
    await settled(ipad, side);
    expect(papers(server.document())).toEqual([undefined, "lines"]);
  });

  it("asks once the service has said what it takes, and says that it could not when there is no answer", async () => {
    const server = room(), side = nativeSide(server), first = await launch(side);
    await settled(first, side); await first.close(); closing.pop();
    server.disconnect(0);
    const ipad = await launch(side);
    expect(ipad.change(ruled("cornell"))).toBe(false);
    await expect.poll(() => ipad.notices.map(({ message }) => message)).toEqual([expect.stringContaining("操作を完了できませんでした")]);
    expect(ipad.view.move).toBeUndefined();
    server.offline.clear();
    expect(ipad.change(ruled("cornell"))).toBe(false);
    await expect.poll(() => ipad.view.move).toBe("asked");
    await ipad.open.move();
    await settled(ipad, side);
    expect(papers(server.document())).toEqual([undefined, "cornell"]);
  });

  it("goes on by itself when someone else moves it first", async () => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => server.sockets.size).toBe(1);
    await heard(side);
    ipad.write(stroke("k1", "s0")); await settled(ipad, side);
    ipad.change(ruled("halves"));
    await moves(server, "2.2");
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    expect(ipad.view.move).toBeUndefined();
    await settled(ipad, side);
    expect(papers(server.document())).toEqual([undefined, "halves"]); expect(names(server.document())).toEqual(["k1"]);
  });

  it.each([["cornell", "2.2"], ["lines", "2.1"]] as const)("moves a material of version 2.0 no further than %s needs, or leaves it", async (paper, version) => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await heard(side);
    ipad.change(ruled(paper, 0));
    expect(ipad.view).toMatchObject({ move: "asked", moveFor: "paper" });
    ipad.open.stay();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(side.draft).toBeUndefined(); expect(ipad.notices).toEqual([]);
    ipad.change(ruled(paper, 0));
    await ipad.open.move();
    await settled(ipad, side);
    expect(server.remote.epoch).toBe(2);
    expect(server.document().version).toBe(version); expect(papers(server.document())).toEqual([paper]);
  });

  it("asks again when someone else moved it, and not as far", async () => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => server.sockets.size).toBe(1);
    await heard(side);
    ipad.change(ruled("cornell", 0));
    await moves(server, "2.1");
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    await expect.poll(() => ipad.view.move).toBe("asked");
    await ipad.open.move();
    await settled(ipad, side);
    expect(server.remote.epoch).toBe(3);
    expect(papers(server.document())).toEqual(["cornell"]);
  });
});

describe("a shared material of version 2.0", () => {
  it("asks once before it moves, and then takes what was written and chosen", async () => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => side.called.filter(method => method === "request").length).toBeGreaterThan(1);
    ipad.write(stroke("k1"), stroke("k2"));
    expect(ipad.view.move).toBe("asked");
    // A paper which 2.0 does not have, chosen before the answer.
    ipad.change(document => ({ ...document, pageLayout: { ...document.pageLayout!, background: "lines" } }));
    expect(server.remote.epoch).toBe(1); expect([...side.strokes.keys()]).toEqual(["k1", "k2"]);
    await ipad.open.move();
    expect(ipad.view.move).toBeUndefined();
    await settled(ipad, side);
    expect(server.remote.epoch).toBe(2);
    expect(names(server.document())).toEqual(["k1", "k2"]);
    expect(server.document()).toMatchObject({ version: "2.1", pageLayout: { background: "lines" } });
    expect(side.draft).toBeUndefined(); expect(side.notes).toEqual([]);
    ipad.write(stroke("k3"));
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k1", "k2", "k3"]);
  });

  it("stays as it is when the person says so, and the handwriting goes into the draft", async () => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => side.called.filter(method => method === "request").length).toBeGreaterThan(1);
    ipad.write(stroke("k1"));
    ipad.open.stay();
    ipad.write(stroke("k2"));
    await expect.poll(() => names(side.draft)).toEqual(["k1", "k2"]);
    await expect.poll(() => side.strokes.size).toBe(0);
    expect(ipad.view.move).toBeUndefined();
    expect(ipad.notices.at(-1)).toMatchObject({ kind: "info", draft: id });
    expect(side.draft).toMatchObject({ version: "2.1", metadata: { title: "講義（iPadの下書き）" } });
    expect(side.draft!.docId).not.toBe("doc_shared_ink");
    // Text goes to the material as before.
    ipad.change(document => ({ ...document, content: [p("a", "typed"), p("b")] as SigmaDocument["content"] }));
    await settled(ipad, side);
    expect(server.document()).toMatchObject({ version: "2.0", content: [p("a", "typed"), p("b")] });
    expect(server.remote.epoch).toBe(1);
  });

  it("asks the same for a page which 2.0 cannot hold, and keeps it in the draft", async () => {
    const plain = material("2.0"), columns = { ...plain, pageLayout: { ...plain.pageLayout!, flow: { ...plain.pageLayout!.flow, columnCount: 2 } } } as SigmaDocument;
    const server = room(columns), side = nativeSide(server), ipad = await launch(side);
    await heard(side);
    expect(ipad.change(appendSheet)).toBe(false);
    expect(ipad.view).toMatchObject({ move: "asked", moveFor: "ink" });
    ipad.open.stay();
    await expect.poll(() => side.draft && notebookSections(side.draft)).toHaveLength(2);
    expect(server.document().version).toBe("2.0");
  });

  it("goes on with the draft on a service without 2.1, and for a person who may not write", async () => {
    const server = room(material("2.0")), side = nativeSide(server);
    server.versions = undefined;
    const ipad = await launch(side);
    await expect.poll(() => side.called.filter(method => method === "request").length).toBeGreaterThan(1);
    ipad.write(stroke("k1"));
    await expect.poll(() => names(side.draft)).toEqual(["k1"]);
    expect(ipad.view.move).toBeUndefined();
    await ipad.close(); closing.pop();
    // The draft is not offered to a material which cannot take it.
    const again = await launch(side);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(again.view.draft).toBeFalsy();
  });

  it("says that it could not move, and tries again", async () => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => side.called.filter(method => method === "request").length).toBeGreaterThan(1);
    ipad.write(stroke("k1"));
    server.disconnect(0);
    await ipad.open.move();
    expect(ipad.view).toMatchObject({ move: "failed", waiting: false });
    expect([...side.strokes.keys()]).toEqual(["k1"]);
    server.offline.clear();
    await ipad.open.move();
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k1"]);
  });

  it("does not move while something is not on the disk, and writes that again when it is asked to move again", async () => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await heard(side);
    ipad.write(stroke("k1"));
    side.fails.add("journalPut");
    ipad.change(typed("written before"));
    await ipad.open.move();
    expect(ipad.view).toMatchObject({ move: "failed", waiting: false });
    expect(server.remote.epoch).toBe(1);
    side.fails.clear();
    await ipad.open.move();
    await settled(ipad, side);
    expect(server.document()).toMatchObject({ version: "2.1", content: expect.arrayContaining([p("a", "written before")]) });
    expect(names(server.document())).toEqual(["k1"]); expect(side.notes).toEqual([]);
  });

  it("goes on by itself when someone else moves it, and the question goes away", async () => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => server.sockets.size).toBe(1);
    await expect.poll(() => ipad.view.renderer.status).toBe("saved");
    await expect.poll(() => side.called.filter(method => method === "request").length).toBeGreaterThan(1);
    ipad.write(stroke("k1"));
    expect(ipad.view.move).toBe("asked");
    restore(server, material("2.1"));
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    expect(ipad.view.move).toBeUndefined();
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k1"]);
    expect(side.notes).toEqual([]);
  });
});

describe("the draft of an earlier time", () => {
  /** A draft as an earlier version of the app left it: on a page of the material, and on one which was added in the draft. */
  const draft = () => {
    const paged = appendSheet(opened(material("2.1"))), added = notebookSections(paged).at(-1)!.id;
    return { ...withInkShapes(paged, [...inkShapes(paged), stroke("d1", "s0"), stroke("d2", added)]), docId: "doc_draft" };
  };
  const file = `draft/${ipadActor}/${id}`;

  it("goes into the material when the person wants it, on pages of its own where its page is not there", async () => {
    const server = room(), side = nativeSide(server);
    side.files.set(file, JSON.stringify(draft()));
    const ipad = await launch(side);
    await expect.poll(() => ipad.view.draft).toBe(true);
    await ipad.open.takeDraft();
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["d1", "d2"]);
    expect(notebookSections(server.document())).toHaveLength(3);
    // The page which the draft had added is nowhere else: the rest of the draft stays as a note only if it has more.
    expect(side.draft).toBeUndefined();
    expect(side.notes).toEqual([]);
  });

  it("asks a material of 2.0 to move first", async () => {
    const server = room(material("2.0")), side = nativeSide(server);
    const plain = opened({ ...material("2.0"), version: "2.1" });
    side.files.set(file, JSON.stringify({ ...withInkShapes(plain, [stroke("d1", notebookSections(plain)[0]!.id)]), docId: "doc_draft" }));
    const ipad = await launch(side);
    await expect.poll(() => ipad.view.draft).toBe(true);
    await ipad.open.takeDraft();
    expect(ipad.view.move).toBe("asked"); expect(server.remote.epoch).toBe(1);
    await ipad.open.move();
    await expect.poll(() => names(server.document())).toEqual(["d1"]);
    await expect.poll(() => side.draft).toBeUndefined();
  });

  it("becomes a note when it is to stay on this iPad, or when it has more than handwriting", async () => {
    const server = room(), side = nativeSide(server);
    side.files.set(file, JSON.stringify(draft()));
    const ipad = await launch(side);
    await expect.poll(() => ipad.view.draft).toBe(true);
    await ipad.open.keepDraft();
    expect(side.notes.map(({ note }) => names(note))).toEqual([["d1", "d2"]]);
    expect(names(server.document())).toEqual([]);
    await ipad.close(); closing.pop();
    const typed = draft();
    side.files.set(file, JSON.stringify({ ...typed, content: typed.content.map(block => block.id === "a" ? p("a", "typed in the draft") : block) }));
    const again = await launch(side);
    await expect.poll(() => again.view.draft).toBe(true);
    await again.open.takeDraft();
    await settled(again, side);
    expect(names(server.document())).toEqual(["d1", "d2"]);
    expect(side.draft).toBeUndefined();
    expect(side.notes).toHaveLength(2);
    expect(JSON.stringify(side.notes[1])).toContain("typed in the draft");
    expect(JSON.stringify(server.document())).not.toContain("typed in the draft");
  });

  it("is let go quietly when all of it is in the material already", async () => {
    const server = room(), side = nativeSide(server);
    const known = opened(material("2.1"));
    side.files.set(file, JSON.stringify({ ...withInkShapes(known, [stroke("d1", "s0")]), docId: "doc_draft" }));
    server.seed(withInkShapes(known, [stroke("d1", "s0")]));
    const ipad = await launch(side);
    await expect.poll(() => side.draft).toBeUndefined();
    expect(ipad.view.draft).toBeFalsy(); expect(side.notes).toEqual([]);
  });
});

describe("a shared material whose version changes under the iPad", () => {
  const picture = "data:image/png;base64,AAAA";
  /** The person puts a picture on the paper. */
  const pictured = (document: SigmaDocument) => {
    const { shapes, assets } = document.pageLayout?.overlay?.overlaySnapshot ?? { shapes: [], assets: {} };
    return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...document.pageLayout?.overlay, overlaySnapshot: { version: 1,
      shapes: [...shapes, { id: "shape_mine", type: "image", x: 10, y: 20, props: { assetId: "mine", w: 20, h: 10 } }],
      assets: { ...assets, mine: { id: "mine", type: "image", props: { w: 20, h: 10, name: "mine", isAnimated: false, mimeType: "image/png", fileSize: 3, src: picture } } },
    } } } } as SigmaDocument;
  };
  const read = (document: SigmaDocument) => ({
    words: document.content.flatMap(block => "children" in block ? (block.children as { text?: string }[]).map(({ text }) => text) : []), strokes: names(document),
    pictures: Object.values(document.pageLayout?.overlay?.overlaySnapshot?.assets ?? {}).map(({ props }) => (props as { src?: string }).src),
  });
  const notes = (side: NativeSide) => side.notes.map(({ note }) => read(note));
  /** What one goes on with after the last version: the page as it is on the service, without anything of the note. */
  const untouched = { words: ["a", "b"], strokes: [], pictures: [] };
  async function connected() {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => server.sockets.size).toBe(1);
    await settled(ipad, side);
    return { server, side, ipad };
  }

  it("keeps all that is written until that moment in one note, however long the disk takes", async () => {
    const { server, side, ipad } = await connected(), { renderer } = ipad.view, states = new Set<string>();
    renderer.subscribeStatus(() => { states.add(renderer.status); });
    const written = side.hold("journalPut");
    ipad.change(typed("first")); ipad.write(stroke("k1", "s1")); ipad.change(pictured); ipad.change(typed("last", "b"));
    restore(server, material("2.1"));
    await expect.poll(() => ipad.view.waiting).toBe(true);
    written();
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    expect(notes(side)).toEqual([{ words: ["first", "last"], strokes: ["k1"], pictures: [picture] }]);
    expect(states).not.toContain("save-error"); expect(ipad.notices).toEqual([]);
    expect(read(ipad.document)).toEqual(untouched);
    ipad.write(stroke("k2", "s0"));
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k2"]);
  });

  it("sends what it has when only the connection was ended", async () => {
    const { server, side, ipad } = await connected(), answered = side.hold("request");
    ipad.change(typed("not sent yet")); ipad.write(stroke("k1", "s0"));
    await ipad.view.renderer.writesSaved();
    for (const socket of [...server.sockets.keys()]) socket.end(4409);
    await expect.poll(() => ipad.view.waiting).toBe(true);
    answered();
    await expect.poll(() => ipad.view.waiting).toBe(false);
    await settled(ipad, side);
    expect(read(server.document())).toEqual({ words: ["not sent yet", "b"], strokes: ["k1"], pictures: [] });
    expect(side.notes).toEqual([]);
  });

  /** The disk of the iPad takes nothing for a while, or no more. What was written is on the screen only. */
  it.each([
    ["until then", "another version", ["journalPut"]],
    ["at that moment", "another version", []],
    ["any more", "another version", ["journalPut", "journalGet"]],
    ["any more, nor handwriting", "another version", ["journalPut", "inkWrite", "inkRemove"]],
    ["any more", "the same version", ["journalPut"]],
  ])("keeps what the screen has in one note when the app could not write %s, and goes on with %s", async (when, version, fails) => {
    const { server, side, ipad } = await connected();
    fails.forEach(method => side.fails.add(method));
    const written = when === "at that moment" ? side.hold("journalPut") : undefined;
    ipad.change(typed("first")); ipad.write(stroke("k1", "s1")); ipad.change(pictured); ipad.change(typed("last", "b"));
    if (when === "until then") {
      expect(await ipad.view.renderer.writesSaved()).toBe(false);
      side.fails.clear();
    }
    if (version === "another version") restore(server, material("2.1"));
    else for (const socket of [...server.sockets.keys()]) socket.end(4409);
    if (written) {
      await expect.poll(() => ipad.view.waiting).toBe(true);
      written(new Error("JOURNAL_UNAVAILABLE"));
    }
    await expect.poll(() => side.notes.length && !ipad.view.waiting).toBe(true);
    expect(ipad.view.info.binding.epoch).toBe(server.remote.epoch);
    expect(notes(side)).toEqual([{ words: ["first", "last"], strokes: ["k1"], pictures: [picture] }]);
    expect(read(ipad.document)).toEqual(untouched);
    side.fails.clear();
    ipad.write(stroke("k2", "s0")); ipad.change(typed("written on"));
    await settled(ipad, side);
    expect(read(server.document())).toEqual({ words: ["written on", "b"], strokes: ["k2"], pictures: [] });
    expect(side.notes).toHaveLength(1);
  });

  it("stays on the screen with what was written while it cannot go on, says once why, and goes on by itself later", async () => {
    const { server, side, ipad } = await connected();
    const offline = expect.stringContaining("共有教材を取得できませんでした"), full = "このiPadに保存できません。書いた分はこの画面に残っています。空き容量を確かめてください。";
    for (const method of ["journalPut", "inkWrite", "noteKeep"]) side.fails.add(method);
    ipad.change(typed("on the screen only"));
    server.offline.add(0);
    restore(server, material("2.1"));
    // Without a connection, and then without a place for the note.
    for (const [method, told] of [["request", [offline]], ["noteKeep", [offline, full]], ["noteKeep", [offline, full]]] as const) {
      await expect.poll(() => side.called).toContain(method);
      await expect.poll(() => ipad.view.waiting).toBe(false);
      expect(read(ipad.document).words).toEqual(["on the screen only", "b"]);
      // What would be written now could be lost as well.
      expect(ipad.view.session.writable).toBe(false);
      expect(ipad.notices.map(({ message }) => message)).toEqual(told);
      side.called.length = 0; server.offline.clear();
      window.dispatchEvent(new Event("online"));
    }
    side.fails.clear();
    await expect.poll(() => ipad.view.waiting).toBe(false);
    window.dispatchEvent(new Event("online"));
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    expect(notes(side).map(({ words }) => words)).toEqual([["on the screen only", "b"]]);
    expect(read(ipad.document)).toEqual(untouched);
    expect(ipad.view.session.writable).toBe(true); expect(ipad.notices).toHaveLength(2);
  });

  it("says each time why the person cannot go on without what the service refuses", async () => {
    const { server, side, ipad } = await connected();
    server.remote.refuseUpdates = "SHARED_DOCUMENT_INVALID";
    ipad.change(typed("refused"));
    await expect.poll(() => ipad.view.refused).toBe(true);
    side.fails.add("noteKeep");
    for (const time of [1, 2]) {
      await ipad.open.leaveRefused();
      expect(ipad.notices.map(({ message }) => message)).toEqual(Array(time).fill(expect.stringContaining("このiPadに保存できません")));
      expect(ipad.view).toMatchObject({ refused: true, waiting: false });
      expect(read(ipad.document).words).toEqual(["refused", "b"]);
    }
  });

  it("goes on when the material could not be moved either, as something was not on the disk", async () => {
    const server = room(material("2.0")), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => server.sockets.size).toBe(1);
    await heard(side);
    ipad.write(stroke("k1"));
    const written = side.hold("journalPut");
    ipad.change(typed("on the screen only"));
    const moving = ipad.open.move();
    restore(server, material("2.1"));
    await expect.poll(() => ipad.view.info.status).toBe("epoch-error");
    side.fails.add("journalPut"); written(new Error("JOURNAL_UNAVAILABLE"));
    await moving;
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    expect(notes(side).map(({ words }) => words)).toEqual([["on the screen only", "b"]]);
    side.fails.clear();
    await settled(ipad, side);
    // The stroke waited with the app for a version which takes it.
    expect(names(server.document())).toEqual(["k1"]); expect(ipad.view.move).toBeUndefined();
  });

  it.each(["another version comes", "the person goes on without what the service refuses"])("takes what the window still holds along when %s", async how => {
    const { server, side, ipad } = await connected();
    // A formula in an open field, and a figure which was moved a moment ago. The tools keep the strokes for the version which comes.
    const asked: unknown[] = [], moved = (event: Event) => { asked.push((event as CustomEvent).detail); ipad.change(typed("figure", "b")); };
    closing.push(registerInlineMathDraftCommit({} as Editor, () => { ipad.change(typed("formula")); }), () => window.removeEventListener(FLUSH_OVERLAY_CHANGES_EVENT, moved));
    window.addEventListener(FLUSH_OVERLAY_CHANGES_EVENT, moved);
    if (how === "another version comes") {
      restore(server, material("2.1"));
      await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    } else {
      server.remote.refuseUpdates = "SHARED_DOCUMENT_INVALID";
      ipad.change(typed("refused"));
      await expect.poll(() => ipad.view.refused).toBe(true);
      await ipad.open.leaveRefused();
      server.remote.refuseUpdates = undefined;
    }
    expect(notes(side).map(({ words }) => words)).toEqual([["formula", "figure"]]);
    expect(read(ipad.document)).toEqual(untouched);
    expect(asked).toEqual([{ strokesWait: true }]);
  });

  it("leaves an open field of another material alone when it is behind that one", async () => {
    const { server, ipad } = await connected();
    let closed = 0;
    closing.push(registerInlineMathDraftCommit({} as Editor, () => { closed++; }));
    ipad.behind();
    restore(server, material("2.1"));
    await expect(ipad.client.flush(ipad.view.info.binding.localFileId, true)).rejects.toThrow("EPOCH_CHANGED");
    expect([ipad.view.renderer.status, closed]).toEqual(["epoch-error", 0]);
    ipad.inFront();
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
  });

  it("follows it, and keeps what was not sent as a note", async () => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => server.sockets.size).toBe(1);
    ipad.write(stroke("k1", "s0"));
    await settled(ipad, side);
    server.disconnect(0);
    ipad.write(stroke("k2", "s1"));
    await expect.poll(() => side.strokes.size).toBe(0);
    restore(server, material("2.1"));
    server.offline.clear();
    window.dispatchEvent(new Event("online"));
    await expect.poll(() => ipad.view.info.binding.epoch, { timeout: 3000 }).toBe(2);
    expect(side.notes.map(({ note }) => names(note))).toEqual([["k1", "k2"]]);
    ipad.write(stroke("k3", "s0"));
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k3"]);
  });

  it("holds the strokes which are written while the new version is on its way", async () => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await expect.poll(() => server.sockets.size).toBe(1);
    await settled(ipad, side);
    // The pencil writes in the moment in which the screen waits.
    let waited = false;
    const unsubscribe = ipad.open.subscribe(() => {
      if (!ipad.view.waiting || waited) return;
      waited = true;
      ipad.write(stroke("k1", "s0"));
      expect(names(ipad.document)).toEqual([]);
    });
    restore(server, material("2.1"));
    await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
    unsubscribe();
    expect(waited).toBe(true); expect(ipad.view.waiting).toBe(false);
    await settled(ipad, side);
    expect(names(server.document())).toEqual(["k1"]);
  });

  it("keeps what the service refuses as a note when the person says so", async () => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await settled(ipad, side);
    server.remote.refuseUpdates = "SHARED_DOCUMENT_INVALID";
    ipad.change(document => ({ ...document, content: document.content.map(block => block.id === "a" ? p("a", "refused") : block) as SigmaDocument["content"] }));
    await expect.poll(() => ipad.view.refused).toBe(true);
    server.remote.refuseUpdates = undefined;
    await ipad.open.leaveRefused();
    expect(ipad.view.refused).toBe(false);
    expect(JSON.stringify(side.notes)).toContain("refused");
    expect(JSON.stringify(ipad.document)).not.toContain("refused");
    ipad.write(stroke("k1", "s0"));
    await settled(ipad, side);
  });
});

describe("PC body edits on an iPad", () => {
  it("resumes receiving edits when the input method ended in a different tab", async () => {
    const server = room(), side = nativeSide(server), ipad = await launch(side);
    await settled(ipad, side);
    window.dispatchEvent(new CompositionEvent("compositionstart"));
    ipad.behind();
    window.dispatchEvent(new CompositionEvent("compositionend"));
    const before = server.remote.body.project(), after = typed("PC で変更")(before as unknown as SigmaDocument);
    server.remote.body.change(before, after as unknown as ObjectValue);
    ipad.inFront();
    await ipad.client.flush(ipad.view.info.binding.localFileId, true);
    expect(ipad.client.document(ipad.view.info).content[1]).toMatchObject(p("a", "PC で変更"));
    expect(ipad.document.content[1]).toMatchObject(p("a", "PC で変更"));
  });

  it.each([false, true])("takes the new epoch on return and reopens its chemistry offline (unsent ink: %s)", async ink => {
    const server = room(), side = nativeSide(server), ipad = await page(side);
    try {
      await settled(ipad, side);
      server.offline.add(0);
      if (ink) {
        ipad.write(stroke("local", "s0"));
        await ipad.view.renderer.writesSaved();
      }
      window.dispatchEvent(new Event("sigma-background"));
      await expect.poll(() => server.sockets.size).toBe(0);
      await ipad.view.renderer.flush();
      const formula = (id: string, tex: string) => ({ type: "mathInline", id, tex, display: "inline" });
      const example = material("2.1", [S("s0"), { type: "problem", id: "q", tags: [], lead: [], hints: [], solution: [],
        prompt: [{ ...p("a"), children: [{ type: "text", text: "PC の問題" }, formula("water", "\\ce{H2O}"), formula("math", "x^2")] }] }]);
      const { shapes } = findApparatus("元素分析")!.content.overlaySnapshot;
      restore(server, withInkShapes(example, [methanol, ...shapes]));
      server.offline.clear();
      window.dispatchEvent(new Event("sigma-front"));
      await expect.poll(() => ipad.view.info.binding.epoch).toBe(2);
      expect(ipad.document.content).toEqual(example.content);
      expect(side.notes.map(({ note }) => names(note))).toEqual(ink ? [["local"]] : []);
      await settled(ipad, side);
    } finally { await ipad.close(); }
    server.offline.add(0);
    const reopened = await launch(side);
    expect(reopened.document.content[1]).toMatchObject({ type: "problem", prompt: [{
      children: [{ text: "PC の問題" }, { tex: "\\ce{H2O}" }, { tex: "x^2" }],
    }] });
    expect(inkShapes(reopened.document)).toContainEqual(methanol);
    expect(inkShapes(reopened.document)).toContainEqual(expect.objectContaining({
      type: "text", props: expect.objectContaining({ blocks: [expect.objectContaining({
        children: [expect.objectContaining({ tex: "\\ce{CuO}" })],
      })] }),
    }));
    expect(names(reopened.document)).toEqual([]);
  });
});
