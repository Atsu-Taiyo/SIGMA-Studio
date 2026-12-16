import { afterEach, expect, it, vi } from "vitest";
import type { InlineNode, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { referenceTargetId } from "@/lib/document-reference";
import { applyMarks } from "../model/repeated-references";
import { SharedDocument } from "../model/shared-document";
import { repairIdsForSharing } from "../model/shareable-ids";
import { fromBase64, toBase64 } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import type { CollaborationBridge } from "../model/bridge";
import { RendererDocumentSession } from "./session";

const TARGET = "catalog_99999999-9999-4999-8999-999999999999";
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach((cleanup) => cleanup()));

type TextRun = Extract<InlineNode, { type: "text" }>;
const text = (value: string, format: Partial<TextRun> = {}): TextRun => ({ type: "text", text: value, ...format });
const link = (value: string, mark: string, format: Partial<TextRun> = {}) => text(value, { reference: { kind: "document", id: `${TARGET}#${mark}` }, ...format });
const paragraph = (id: string, ...children: InlineNode[]) => ({ type: "paragraph" as const, id, children });

/** The server's copy, and people who edit it: what one writes reaches the others when it is delivered. */
function share(...content: ReturnType<typeof paragraph>[]) {
  const server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument(), content })) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  cleanups.push(() => server.destroy());
  const join = () => {
    const written: Uint8Array[] = [];
    const session = new RendererDocumentSession(
      { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: server.project().docId as string, localFileId: "file" }, state: toBase64(server.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
      { update: vi.fn(async (_file: string, update: string) => { written.push(fromBase64(update)); }), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
    );
    cleanups.push(() => session.destroy());
    const edit = (change: (document: SigmaDocument) => void) => {
      const after = structuredClone(session.project());
      change(after);
      return session.change(session.project(), after);
    };
    /** Takes what `from` has and this one does not. */
    const receive = (from: SharedDocument) => session.receive({
      type: "update", fileId: "file", epoch: 1, update: toBase64(from.difference(session.shared.vector())),
      identity: { actorId: "peer", operationId: crypto.randomUUID(), kind: "manual" },
    });
    return { session, edit, receive, written };
  };
  return { server, join };
}

const write = (document: SigmaDocument, id: string, ...children: InlineNode[]) => {
  (document.content as ReturnType<typeof paragraph>[]).find((block) => block.id === id)!.children = children;
};
const readReferences = (document: unknown) => [...JSON.stringify(document).matchAll(/"reference":\{"kind":"document","id":"([^"]+)"\}/g)].map(([, id]) => id);
/** Every reference still points to its target, and none repeats an id. */
const expectSeparate = (document: unknown, count: number) => {
  const ids = readReferences(document);
  expect(ids).toHaveLength(count);
  expect(new Set(ids).size).toBe(count);
  expect(new Set(ids.map(referenceTargetId))).toEqual(new Set([TARGET]));
};

it("restores only overwritten references when a mark update changes where formatting runs split", () => {
  const { server } = share(paragraph("p", text("a"), link("bc", "r1"), text("d", { marks: ["bold"] }), text("e")));
  const peer = new SharedDocument(server.snapshot());
  cleanups.push(() => peer.destroy());
  const before = peer.project();
  const after = structuredClone(before) as unknown as SigmaDocument;
  write(after, "p", text("ab"), link("c", "r2"), link("d", "r3", { marks: ["bold"] }), text("e"));
  peer.change(before, after as unknown as ObjectValue);

  expect(applyMarks(server, peer.difference(server.vector()))).toBeDefined();
  expect(server.project().content).toEqual([
    paragraph("p", text("a"), link("b", "r1"), link("c", "r2"), text("d", { marks: ["bold"] }), text("e")),
  ]);
});

it("formatting a part of a reference, and undoing it, keeps a document that can be read and sent", () => {
  const { server, join } = share(paragraph("p", text("これは"), link("鉄則1", "r1"), text("を使う")));
  const { session, edit } = join();
  const formatted = edit((document) => write(document, "p", text("これは"), link("鉄則", "r1", { marks: ["bold"] }), link("1", "r1"), text("を使う")));
  expectSeparate(formatted, 2);
  // The part that was not formatted is the one that stays as it was.
  expect(readReferences(formatted)[1]).toBe(`${TARGET}#r1`);
  server.applyUpdate(session.shared.difference(server.vector()));
  expect(server.project()).toEqual(formatted);
  expect(session.restore("undo")!.content).toEqual([paragraph("p", text("これは"), link("鉄則1", "r1"), text("を使う"))]);
  // One step for the whole edit: the marks are not one of their own.
  expect(session.restore("undo")).toBeNull();
  expect(session.restore("redo")!.content).toEqual(formatted.content);
});

it("text put at the start of a formatted part of a reference can be read and sent, also typed on and undone", () => {
  const { server, join } = share(paragraph("p", text("前"), link("背景四五", "r1"), text("後")));
  const { session, edit, written } = join();
  const runs = () => (session.project().content[0] as ReturnType<typeof paragraph>).children as TextRun[];
  const readText = (list: TextRun[]) => list.map((run) => run.text).join("");
  edit((document) => write(document, "p", text("前"), link("背景四", "r1"), link("五", "r1", { marks: ["bold"] }), text("後")));
  // Plain text inside the first part: where that part goes on, its reference is written once more.
  const parted = edit((document) => write(document, "p", text("前"), link("背景", "r1"), text("と"), link("四", "r1"), runs()[2], text("後")));
  expect(readText(runs())).toBe("前背景と四五後");
  session["undo"].stopCapturing();
  const sent = written.length;
  for (const typed of ["の", "本"]) {
    edit((document) => {
      const children = (document.content[0] as ReturnType<typeof paragraph>).children as TextRun[];
      const at = children.findIndex((run) => run.text.endsWith("五"));
      write(document, "p", ...children.slice(0, at), { ...children[at], text: `${typed}${children[at].text}` }, ...children.slice(at + 1));
    });
    const ids = readReferences(session.project());
    expectSeparate(session.project(), ids.length);
  }
  expect(readText(runs())).toBe("前背景と四の本五後");
  expect(readText(runs().filter((run) => run.marks))).toBe("の本五");
  expect(written.length).toBeLessThanOrEqual(sent + 2);
  server.applyUpdate(session.shared.difference(server.vector()));
  expect(server.project()).toEqual(session.project());
  expect(session.restore("undo")!.content).toEqual(parted.content);
});

it("a paragraph split inside a reference, and copied paragraphs, boxes and problems keep their references", () => {
  const { join } = share(paragraph("p", text("これは"), link("鉄則1", "r1"), text("を使う")));
  const { edit } = join();
  const split = edit((document) => {
    write(document, "p", text("これは"), link("鉄", "r1"));
    document.content.push(paragraph("p2", link("則1", "r1"), text("を使う")));
  });
  expectSeparate(split, 2);
  expect(readReferences(split)[0]).toBe(`${TARGET}#r1`);
  const copied = edit((document) => {
    document.content.unshift(paragraph("copy", text("これは"), link("鉄", "r1")));
    document.content.push(
      { type: "boxBlock", id: "box", styleId: "plain", blocks: [paragraph("in_box", link("鉄則1", "r1"))] } as never,
      { type: "problem", id: "problem", tags: [], prompt: [paragraph("in_problem", link("鉄則1", "r1"))], solution: [], hints: [] } as never,
    );
  });
  expectSeparate(copied, 5);
  // The copy comes first in the document, and the paragraph it was copied from still keeps the mark.
  expect(readReferences(copied)[1]).toBe(`${TARGET}#r1`);
});

it("references to one file of this device, or to one material, can also be repeated", () => {
  const file = { kind: "document" as const, id: "file_1" }, material = { kind: "material" as const, id: "material_1" };
  const content = [paragraph("p", text("A", { reference: file }), text("と"), text("B", { reference: file }), text("M", { reference: material })), paragraph("q", text("N", { reference: material }))];
  const source = JSON.parse(JSON.stringify({ ...createBlankDocument(), content })) as ObjectValue;
  const { document } = repairIdsForSharing(source);
  expect(document.content).toEqual([
    paragraph("p", text("A", { reference: file }), text("と"), text("B", { reference: { ...file, id: "file_1#2" } }), text("M", { reference: material })),
    paragraph("q", text("N", { reference: { ...material, id: "material_1#3" } })),
  ]);
  expect(repairIdsForSharing(source).document).toEqual(document);
  const shared = new SharedDocument();
  shared.initialize(document, { sharedDocumentId: "shared", epoch: 1 });
  expect(shared.project()).toEqual(document);
  shared.destroy();
});

it("two people who format parts of one reference at the same time end with the same readable document", () => {
  // The order of two writes at one place depends on the Yjs client, so both orders are tried.
  for (const [own, theirs] of [[1, 2], [2, 1]]) {
    const { server, join } = share(paragraph("p", link("鉄則1", "r1")));
    const [a, b] = [join(), join()];
    a.session.shared.doc.clientID = own;
    b.session.shared.doc.clientID = theirs;
    a.edit((document) => write(document, "p", link("鉄", "r1"), link("則1", "r1", { marks: ["bold"] })));
    b.edit((document) => write(document, "p", link("鉄則", "r1"), link("1", "r1", { marks: ["italic"] })));
    for (let round = 0; round < 2; round += 1) {
      a.receive(b.session.shared);
      b.receive(a.session.shared);
    }
    expect(a.session.project()).toEqual(b.session.project());
    const ids = readReferences(a.session.project());
    expectSeparate(a.session.project(), ids.length);
    server.applyUpdate(a.session.shared.difference(server.vector()));
    expect(server.project()).toEqual(a.session.project());
  }
});

it("a reference two people moved to different places at once keeps both places, and is no step to undo", async () => {
  const { join } = share(paragraph("p", link("鉄則1", "r1")), paragraph("q", text("次")), paragraph("r", text("末")));
  const [a, b] = [join(), join()];
  a.edit((document) => { write(document, "p"); write(document, "q", text("次"), link("鉄則1", "r1")); });
  b.edit((document) => { write(document, "p"); write(document, "r", text("末"), link("鉄則1", "r1")); });
  await a.session.writesSaved();
  const sent = a.written.length;
  a.receive(b.session.shared);
  expectSeparate(a.session.project(), 2);
  await a.session.writesSaved();
  expect(a.written.length).toBe(sent + 1);
  // The other device sees the same text and writes the same marks, so nothing is left to settle.
  const other = b.session.shared;
  b.receive(a.session.shared);
  expect(b.session.project()).toEqual(a.session.project());
  a.receive(other);
  expect(a.session.project()).toEqual(b.session.project());
  // Undo takes back this device's move alone.
  const undone = a.session.restore("undo")!;
  expect(undone.content[1]).toEqual(paragraph("q", text("次")));
  expectSeparate(undone, 2);
});

it.each(["a", "z"])("undoing a move two people made at once changes no text around it, and the move can be done again (the other place comes %s in the order)", (place) => {
  const second = text("鉄則2", { reference: { kind: "document", id: `${TARGET}#s1` } });
  const { server, join } = share(paragraph("a", text("頭")), paragraph("p", link("鉄則1", "r1"), second), paragraph("q", text("次の後")), paragraph("z", text("末")));
  const [a, b] = [join(), join()];
  a.edit((document) => { write(document, "p"); write(document, "q", text("次"), link("鉄則1", "r1"), second, text("の後")); });
  b.edit((document) => { write(document, "p"); write(document, place, second, link("鉄則1", "r1"), text("の先")); });
  a.receive(b.session.shared);
  const merged = a.session.project();
  expectSeparate(merged, 4);
  // The other person's text is as they wrote it: the marks are on this device's.
  expect(merged.content.find(({ id }) => id === place)).toEqual(paragraph(place, second, link("鉄則1", "r1"), text("の先")));
  const undone = a.session.restore("undo")!;
  expectSeparate(undone, 4);
  const back = (undone.content.find(({ id }) => id === "q") as ReturnType<typeof paragraph>).children as TextRun[];
  expect(back.map((run) => run.text).join("")).toBe("次の後");
  expect(back.filter((run) => run.reference)).toEqual([]);
  expect(undone.content.find(({ id }) => id === place)).toEqual(paragraph(place, second, link("鉄則1", "r1"), text("の先")));
  expect(a.session.restore("redo")!.content).toEqual(merged.content);
  b.receive(a.session.shared);
  expect(b.session.project()).toEqual(a.session.project());
  server.applyUpdate(a.session.shared.difference(server.vector()));
  expect(server.project()).toEqual(a.session.project());
});

it("undoing a reference takes it off the parts that got marks of their own, and off no other text", () => {
  const { join } = share(paragraph("p", link("鉄則1", "r1")), paragraph("q", text("これを使う")), paragraph("r", text("末尾の文")), paragraph("s", text("後")));
  const [a, b] = [join(), join()];
  const read = (document: SigmaDocument, id: string) => (document.content.find((block) => block.id === id) as ReturnType<typeof paragraph>).children as TextRun[];
  const readAll = (document: SigmaDocument, id: string) => read(document, id).map((run) => run.text).join("");
  // A text gets a reference while the other person formats a part of it.
  a.edit((document) => write(document, "q", link("これを使う", "r2")));
  b.edit((document) => write(document, "q", text("これ"), text("を", { marks: ["bold"] }), text("使う")));
  a.receive(b.session.shared);
  expectSeparate(a.session.project(), 4);
  a.session["undo"].stopCapturing();
  // Both move a reference, and this device's takes the place of a text.
  a.edit((document) => { write(document, "p"); write(document, "r", text("末尾"), link("鉄則1", "r1")); });
  b.edit((document) => { write(document, "p"); write(document, "s", text("後"), link("鉄則1", "r1")); });
  a.receive(b.session.shared);
  const both = a.session.project();
  expectSeparate(both, 5);
  const unmoved = a.session.restore("undo")!;
  expectSeparate(unmoved, 5);
  expect(readAll(unmoved, "r")).toBe("末尾の文");
  expect(read(unmoved, "r").filter((run) => run.reference)).toEqual([]);
  expect(read(unmoved, "s")).toEqual([text("後"), link("鉄則1", "r1")]);
  const unlinked = a.session.restore("undo")!;
  expectSeparate(unlinked, 2);
  expect(readAll(unlinked, "q")).toBe("これを使う");
  expect(read(unlinked, "q").filter((run) => run.reference)).toEqual([]);
  expect(read(unlinked, "q").filter((run) => run.marks).map((run) => run.text)).toEqual(["を"]);
  a.session.restore("redo");
  expect(a.session.restore("redo")!.content).toEqual(both.content);
  b.receive(a.session.shared);
  expect(b.session.project()).toEqual(a.session.project());
});

it("the text after a reference does not become one when its writer undoes it, with marks of the other person on it", () => {
  const { join } = share(paragraph("q", text("次の後")));
  const [a, b] = [join(), join()];
  b.edit((document) => write(document, "q", text("次"), text("鉄則1"), text("の後")));
  b.session["undo"].stopCapturing();
  a.receive(b.session.shared);
  // One makes the text a reference while the other formats a part of it, and the marks arrive with that edit.
  b.edit((document) => write(document, "q", text("次"), link("鉄則1", "r1"), text("の後")));
  a.edit((document) => write(document, "q", text("次鉄"), text("則", { marks: ["bold"] }), text("1の後")));
  a.receive(b.session.shared);
  b.receive(a.session.shared);
  expectSeparate(b.session.project(), 3);
  const read = () => (b.session.project().content[0] as ReturnType<typeof paragraph>).children as TextRun[];
  expect(read().at(-1)).toEqual(text("の後"));
  b.session.restore("undo");
  expect(read().at(-1)).toEqual(text("の後"));
  expect(b.session.restore("undo")!.content).toEqual([paragraph("q", text("次"), text("の後"))]);
  a.receive(b.session.shared);
  expect(a.session.project()).toEqual(b.session.project());
});

it("marks stay with the reference they are on when a later step put another one before it", () => {
  const other = text("背景2", { reference: { kind: "document", id: `${TARGET}#s1` } });
  const { join } = share(paragraph("p", link("鉄則1", "r1")), paragraph("q", text("次の後")), paragraph("z", text("末")));
  const [a, b] = [join(), join()];
  a.edit((document) => { write(document, "p"); write(document, "q", text("次"), link("鉄則1", "r1"), text("の後")); });
  const moved = a.session.project();
  a.session["undo"].stopCapturing();
  a.edit((document) => write(document, "q", text("次"), other, link("鉄則1", "r1"), text("の後")));
  b.edit((document) => { write(document, "p"); write(document, "z", link("鉄則1", "r1")); });
  a.receive(b.session.shared);
  const merged = a.session.project();
  expectSeparate(merged, 3);
  const mark = readReferences(merged.content[1])[1];
  expect(a.session["undo"].undoStack).toHaveLength(2);
  const undone = a.session.restore("undo")!;
  expect(undone.content[1]).toEqual(paragraph("q", ...(moved.content[1] as ReturnType<typeof paragraph>).children.map((run) => run.type === "text" && run.reference ? { ...run, reference: { ...run.reference, id: mark } } : run)));
  const back = (a.session.restore("undo")!.content[1] as ReturnType<typeof paragraph>).children as TextRun[];
  expect(back.map((run) => run.text).join("")).toBe("次の後");
  expect(back.filter((run) => run.reference)).toEqual([]);
  a.session.restore("redo");
  expect(a.session.restore("redo")!.content).toEqual(merged.content);
});

it("an undo that brings back a mark another reference has got since gives it a new one, and can be redone", () => {
  const { join } = share(paragraph("p", link("鉄則1", "r1")));
  const [a, b] = [join(), join()];
  a.edit((document) => write(document, "p", link("鉄則", "r1", { marks: ["bold"] }), link("1", "r1")));
  b.receive(a.session.shared);
  // The other person formats the part that kept the mark.
  b.edit((document) => { const [first, second] = (document.content[0] as ReturnType<typeof paragraph>).children as TextRun[]; write(document, "p", first, { ...second, marks: ["italic"] }); });
  a.receive(b.session.shared);
  const before = a.session.project();
  expectSeparate(before, 2);
  const undone = a.session.restore("undo")!;
  expectSeparate(undone, 2);
  expect(JSON.stringify(undone)).not.toContain("bold");
  expectSeparate(a.session.restore("redo")!, 2);
  expect(JSON.stringify(a.session.project())).toContain("bold");
  b.receive(a.session.shared);
  expect(b.session.project()).toEqual(a.session.project());
});

// A sync waits for this, and the time it took grew with the cube of the pieces: these 4,000 took more than a minute.
it("marks go in at once, however many pieces of text the material is in", () => {
  const pieces = Array.from({ length: 4_000 }, (_, index) => text("あ", index % 2 ? { marks: ["bold"] } : {}));
  const { server } = share(paragraph("marked", link("鉄則", "a")), paragraph("long", ...pieces, link("解説", "b"), text("の続き")));
  const marking = new SharedDocument(server.snapshot()), vector = marking.vector(), before = marking.project();
  const marked = structuredClone(before) as unknown as SigmaDocument;
  write(marked, "marked", link("鉄則", "a2"));
  write(marked, "long", ...pieces, link("解説", "b2"), text("の続き"));
  marking.change(before, marked as unknown as ObjectValue);
  cleanups.push(() => marking.destroy());

  // Meanwhile the second reference was taken off here: the mark must not bring it back.
  const current = server.project(), edited = structuredClone(current) as unknown as SigmaDocument;
  write(edited, "long", ...pieces, text("解説の続き"));
  server.change(current, edited as unknown as ObjectValue);
  expect(applyMarks(server, marking.difference(vector))).toBeDefined();
  expect(readReferences(server.project())).toEqual([`${TARGET}#a2`]);
}, 20_000);
