import { afterEach, expect, it, vi } from "vitest";
import type { InlineNode, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { referenceTargetId } from "@/lib/document-reference";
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
