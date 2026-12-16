import { afterEach, describe, expect, it, vi } from "vitest";
import type { InlineNode, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "../model/shared-document";
import { fromBase64, toBase64 } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import type { CollaborationBridge } from "../model/bridge";
import { RendererDocumentSession } from "./session";

/**
 * A change that cannot be written may fail when a part of it is already in the shared document. Nothing of it may stay
 * (MISS.md R39): not here, where the material could not be read again, and not in what the others get.
 */
const limits = vi.hoisted(() => ({ update: 2 * 1024 * 1024 }));
vi.mock("../model/protocol", async (importOriginal) => ({
  ...await importOriginal<typeof import("../model/protocol")>(),
  MAX_DOCUMENT_BYTES: 50_000,
  get MAX_UPDATE_BYTES() { return limits.update; },
}));

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach((cleanup) => cleanup()));

const IMAGE = "data:image/png;base64,iVBORw0KGgo=";
const text = (value: string): InlineNode => ({ type: "text", text: value });
const formula = (id: string): InlineNode => ({ type: "mathInline", id, tex: "x^2", display: "inline" });
const paragraph = (id: string, ...children: InlineNode[]) => ({ type: "paragraph" as const, id, children });
const overlayImage = (id: string) => ({
  overlaySnapshot: { version: 1, shapes: [{ id, type: "image", x: 0, y: 0, props: { w: 10, h: 10, assetId: `asset-${id}` } }], assets: { [`asset-${id}`]: { id: `asset-${id}`, type: "image", props: { w: 10, h: 10, name: "図", src: IMAGE, isAnimated: false, mimeType: "image/png", fileSize: 8 } } } },
});

type Draft = { content: ReturnType<typeof paragraph>[]; pageLayout?: { overlay?: unknown } };
const write = (document: Draft, id: string, ...children: InlineNode[]) => { document.content.find((block) => block.id === id)!.children = children; };

function share() {
  const server = new SharedDocument();
  const content = [paragraph("a", text("はじめ"), formula("m")), paragraph("b", text("つぎ"))];
  server.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument(), content })) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const sent: Uint8Array[] = [];
  const asset = vi.fn(async () => "");
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: server.project().docId as string, localFileId: "file" }, state: toBase64(server.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async (_file: string, update: string) => { sent.push(fromBase64(update)); }), asset, presence: vi.fn(async () => {}), flush: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  cleanups.push(() => server.destroy(), () => session.destroy());
  const edit = (change: (document: Draft) => void) => {
    const after = structuredClone(session.project());
    change(after as unknown as Draft);
    return session.change(session.project(), after);
  };
  /** Gives the server what was sent. */
  const deliver = async () => {
    await session.flush();
    sent.splice(0).forEach((update) => server.applyUpdate(update));
    return server.project() as unknown as SigmaDocument;
  };
  return { server, session, sent, asset, edit, deliver };
}

/** Each one changes `a` first, and then what cannot be written. */
const failures: [string, (document: Draft) => void][] = [
  ["a formula that is there twice", (document) => write(document, "b", text("つぎ"), formula("m"))],
  ["text that cannot be read", (document) => write(document, "b", { type: "widget", text: "?" } as unknown as InlineNode)],
  ["a block that cannot be read", (document) => { document.content.splice(1, 0, { type: "widget", id: "w" } as unknown as ReturnType<typeof paragraph>); }],
  ["a value that cannot be read", (document) => { Object.assign(document.content[1]!, { align: 5 }); }],
  ["more than a material can hold", (document) => write(document, "b", text("あ".repeat(20_000)))],
];

describe.each(failures)("a change that fails on %s", (_name, fail) => {
  const failing = (document: Draft) => { write(document, "a", text("変えた"), formula("m")); document.content.push(paragraph("new", text(""))); fail(document); };

  it("leaves the material as it was, here and for the others", async () => {
    const { session, sent, edit, deliver } = share();
    const first = session.project();
    const before = edit((document) => write(document, "b", text("つぎの文")));
    // That one is still on its way out.
    expect(sent).toHaveLength(1);
    expect(() => edit(failing)).toThrow();

    expect(session.project()).toBe(before);
    await session.flush();
    // What has to go out for the next edits to fit has none of the text in it.
    expect(sent.slice(1).every((update) => update.byteLength < 10_000)).toBe(true);
    expect(await deliver()).toEqual(before);

    const after = edit((document) => write(document, "a", text("あとの文")));
    expect(after.content).toEqual([paragraph("a", text("あとの文")), paragraph("b", text("つぎの文"))]);
    expect(await deliver()).toEqual(after);
    // Typing went on: it is the same step as what came before the failure.
    expect(session.restore("undo")).toEqual(first);
    expect(await deliver()).toEqual(first);
  });

  it("is no step of undo, and leaves what can be undone and redone", async () => {
    const { session, edit, deliver } = share();
    const first = session.project();
    const second = edit((document) => write(document, "b", text("2つめ")));
    session.restore("undo");
    const third = session.restore("redo")!;
    expect(third).toEqual(second);
    const fourth = edit((document) => write(document, "b", text("3つめ")));
    session.restore("undo");

    expect(() => edit(failing)).toThrow();
    expect(session.restore("redo")).toEqual(fourth);
    expect(() => edit(failing)).toThrow();
    expect(session.restore("undo")).toEqual(second);
    expect(session.restore("undo")).toEqual(first);
    expect(session.restore("undo")).toBeNull();
    expect(await deliver()).toEqual(first);
  });
});

it("takes back an image with the change it came in, so that the same image can be put in again", async () => {
  const { session, asset, edit, deliver } = share();
  expect(() => edit((document) => {
    document.pageLayout = { ...document.pageLayout, overlay: overlayImage("i") };
    write(document, "b", { type: "widget", text: "?" } as unknown as InlineNode);
  })).toThrow();
  await session.flush();
  expect(asset).not.toHaveBeenCalled();

  const after = edit((document) => { document.pageLayout = { ...document.pageLayout, overlay: overlayImage("i") }; });
  expect(await deliver()).toEqual(after);
  expect(asset).toHaveBeenCalledTimes(1);
});

function peerEdit(server: SharedDocument, value: string) {
  const before = server.project();
  const next = structuredClone(before);
  write(next as unknown as Draft, "b", text(value));
  const vector = server.vector();
  server.change(before, next);
  return {
    type: "update" as const, fileId: "file", epoch: 1, update: toBase64(server.difference(vector)),
    identity: { actorId: "peer", operationId: crypto.randomUUID(), kind: "manual" as const },
  };
}

it.each(["undo", "redo"] as const)("keeps both histories and sends nothing when %s fails after changing the text", async direction => {
  const { session, edit, sent, deliver } = share();
  const first = session.project();
  const second = edit(doc => write(doc, "b", text("変更")));
  await deliver();
  if (direction === "redo") {
    session.restore("undo");
    await deliver();
  }
  const before = session.project();
  const point = { blockId: "b", offset: 1 };
  session.setSelection({ anchor: point, head: point });
  const vector = session.shared.vector();
  const failed = vi.fn();
  session.subscribeUpdateFailure(failed);
  const project = vi.spyOn(session.shared, "project").mockImplementationOnce(() => { throw new Error("DOCUMENT_LIMIT"); });
  expect(session.restore(direction)).toBeNull();
  expect(project).toHaveBeenCalled();
  expect(failed).toHaveBeenCalledExactlyOnceWith(direction);
  expect(session.getSelection()).toEqual({ anchor: point, head: point });
  expect(session.project()).toBe(before);
  expect(session.shared.vector()).toEqual(vector);
  expect(session.shared.project()).toEqual(before);
  expect(sent).toHaveLength(0);
  expect(await deliver()).toEqual(before);
  const expected = direction === "undo" ? first : second;
  expect(session.restore(direction)).toEqual(expected);
  expect(await deliver()).toEqual(expected);
  expect(session.restore(direction === "undo" ? "redo" : "undo")).toEqual(before);
  expect(await deliver()).toEqual(before);
});

it("rejects an unreadable peer update even in a viewer, then accepts the same update again", async () => {
  const { session, server, sent, deliver } = share();
  session.role = "viewer";
  const before = session.project();
  const failed = vi.fn();
  const changed = vi.fn();
  session.subscribeUpdateFailure(failed);
  session.subscribe(changed);
  const event = peerEdit(server, "相手の変更");
  vi.spyOn(session.shared, "project").mockImplementationOnce(() => { throw new Error("DOCUMENT_LIMIT"); });
  session.receive(event);
  expect(failed).toHaveBeenCalledExactlyOnceWith("receive");
  expect(changed).not.toHaveBeenCalled();
  expect(session.project()).toBe(before);
  expect(session.shared.project()).toEqual(before);
  session.receive(event);
  expect(changed).toHaveBeenCalledOnce();
  expect(session.project()).toEqual(await deliver());
  expect(sent).toHaveLength(0);
});

it("rolls back a partially applied approval including its marks, selection and history while draining IME updates", async () => {
  const { session, server, edit, sent, deliver } = share();
  edit(doc => write(doc, "a", text("自分の変更")));
  await deliver();
  session.restore("undo");
  const before = await deliver();
  const point = { blockId: "b", offset: 1 };
  session.setSelection({ anchor: point, head: point });
  const event = { ...peerEdit(server, "相手の変更"), identity: { actorId: "self", operationId: "ai", kind: "ai" as const }, approvalIds: ["a1"] };
  const failed = vi.fn();
  const approved = vi.fn();
  session.subscribeUpdateFailure(failed);
  session.subscribeApprovals(approved);
  session.composition(true);
  session.receive({ ...event, marks: toBase64(new Uint8Array([1])) });
  session.composition(false);
  expect(failed).toHaveBeenCalledExactlyOnceWith("receive");
  expect(approved).not.toHaveBeenCalled();
  expect(session.project()).toEqual(before);
  expect(session.getSelection()).toEqual({ anchor: point, head: point });
  expect(await session.restoreOperations(["a1"])).toBe(false);
  expect(sent).toHaveLength(0);
  expect(session.restore("redo")!.content[0]).toEqual(paragraph("a", text("自分の変更")));
  session.receive(event);
  expect(approved).toHaveBeenCalledExactlyOnceWith(["a1"]);
  expect(await deliver()).toEqual(session.project());
  expect(await session.restoreOperations(["a1"])).toBe(true);
  expect(session.project().content[1]).toEqual(before.content[1]);
  expect(await deliver()).toEqual(session.project());
});

it("can redo an insertion after a peer temporarily fills the space the text needs", async () => {
  const { session, server, edit, sent, deliver } = share();
  const long = text("あ".repeat(10_000));
  edit(doc => write(doc, "a", long));
  await deliver();
  session.restore("undo");
  await deliver();
  session.receive(peerEdit(server, "い".repeat(10_000)));
  const before = session.project();
  const failed = vi.fn();
  session.subscribeUpdateFailure(failed);
  expect(session.restore("redo")).toBeNull();
  expect(failed).toHaveBeenCalledExactlyOnceWith("redo");
  expect(sent).toHaveLength(0);
  expect(session.project()).toBe(before);
  expect(session.shared.project()).toEqual(before);
  session.receive(peerEdit(server, "短くした"));
  expect(session.restore("redo")!.content).toEqual([paragraph("a", long), paragraph("b", text("短くした"))]);
  expect(await deliver()).toEqual(session.project());
});

it("keeps every selected approval when reversing the second step fails", async () => {
  const { session, server, sent, deliver } = share();
  const first = session.project();
  for (const id of ["one", "two"]) {
    session.receive({ ...peerEdit(server, id), identity: { actorId: "self", operationId: id, kind: "ai" }, approvalIds: [id] });
  }
  const before = session.project();
  const failed = vi.fn();
  session.subscribeUpdateFailure(failed);
  const undo = session["undo"];
  const run = undo.undo.bind(undo);
  vi.spyOn(undo, "undo").mockImplementationOnce(run).mockImplementationOnce(() => {
    run();
    throw new Error("interrupted");
  });
  expect(await session.restoreOperations(["one", "two"])).toBe(false);
  expect(failed).toHaveBeenCalledExactlyOnceWith("undo");
  expect(sent).toHaveLength(0);
  expect(session.project()).toBe(before);
  expect(session.shared.project()).toEqual(before);
  expect(await session.restoreOperations(["one", "two"])).toBe(true);
  expect(await deliver()).toEqual(first);
});

it("keeps a later peer edit waiting across a failed delivery of its prerequisite", async () => {
  const { session, server, sent, deliver } = share();
  const first = peerEdit(server, "つぎ1");
  const second = peerEdit(server, "つぎ12");
  session.receive(second);
  const before = session.project();
  const failed = vi.fn();
  session.subscribeUpdateFailure(failed);
  session.composition(true);
  session.receive({ ...first, marks: toBase64(new Uint8Array([1])) });
  session.receive(first);
  expect(session.project()).toBe(before);
  session.composition(false);
  expect(failed).toHaveBeenCalledExactlyOnceWith("receive");
  expect(session.project().content[1]).toEqual(paragraph("b", text("つぎ12")));
  expect(sent).toHaveLength(0);
  expect(session.project()).toEqual(await deliver());
});

it("does not queue an undo too large for main to record", async () => {
  const { session, server, edit, sent, deliver } = share();
  session.receive(peerEdit(server, "長".repeat(1_000)));
  const original = session.project();
  const short = edit(doc => write(doc, "b", text("短")));
  await deliver();
  const failed = vi.fn();
  session.subscribeUpdateFailure(failed);
  const normal = limits.update;
  try {
    limits.update = 1024;
    expect(session.restore("undo")).toBeNull();
    expect(failed).toHaveBeenCalledExactlyOnceWith("undo");
    expect(session.project()).toBe(short);
    expect(sent).toHaveLength(0);
  } finally {
    limits.update = normal;
  }
  expect(session.restore("undo")).toEqual(original);
  expect(await deliver()).toEqual(original);
});

it("reports a failed update delivered before the editor subscribed just once", () => {
  const { session, server } = share();
  const before = session.project();
  session.receive({ ...peerEdit(server, "変更"), marks: toBase64(new Uint8Array([1])) });
  expect(session.project()).toBe(before);
  const failed = vi.fn();
  session.subscribeUpdateFailure(failed)();
  session.subscribeUpdateFailure(failed);
  expect(failed).toHaveBeenCalledExactlyOnceWith("receive");
});
