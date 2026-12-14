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
vi.mock("../model/protocol", async (importOriginal) => ({ ...await importOriginal<typeof import("../model/protocol")>(), MAX_DOCUMENT_BYTES: 50_000 }));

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
