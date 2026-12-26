import { afterEach, describe, expect, it, vi } from "vitest";
import { pruneUnusedOverlayAssets, type OverlayGraph3DShape, type OverlayImageShape, type SigmaDocument } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { addInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { DocumentChangeRefused } from "@/features/document-session/contracts";
import { SharedDocument } from "../model/shared-document";
import { richText } from "../model/rich-text";
import type { ObjectValue } from "../model/value";
import { MAX_DOCUMENT_BYTES, fromBase64, toBase64 } from "../model/protocol";
import { SharedDocument as SharedDocument0547 } from "../../../../tests/fixtures/collaboration-v0.547.0/shared-document";
import type { CollaborationBridge } from "../model/bridge";
import { fitPresenceStateToWireBudget, RendererDocumentSession } from "./session";
import { MAX_PRESENCE_MESSAGE_BYTES } from "../model/presence";
import { methanol } from "../../../../tests/helpers/chemistry";

const sessions: RendererDocumentSession[] = [];
afterEach(() => {
  sessions.splice(0).forEach((session) => session.destroy());
  vi.useRealTimers();
});
const imageSource = "data:image/png;base64,iVBORw0KGgo=";

it.each(["body", "header", "footer"])("synchronizes a pasted chemical structure in the %s to another device", async region => {
  const document = createBlankDocument();
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify(document)), { sharedDocumentId: "shared", epoch: 1 });
  const update = vi.fn(async (_file: string, delta: string) => { peer.applyUpdate(fromBase64(delta)); });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const before = session.project();
  const after = structuredClone(before);
  const layout = after.pageLayout!;
  const target = region === "body" ? layout : region === "header" ? layout.header! : layout.footer!;
  target.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [methanol] } };
  try {
    session.change(before, after);
    expect(await session.writesSaved()).toBe(true);
    const saved = peer.project().pageLayout;
    const overlay = { overlay: { overlaySnapshot: { shapes: [methanol] } } };
    expect(saved).toMatchObject(region === "body" ? overlay : { [region]: overlay });
  } finally { peer.destroy(); }
});

it("refuses with a reason to make a shared 2.0 material 2.1 (handwriting, sections), and writes nothing", () => {
  const document = createBlankDocument();
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const update = vi.fn(async () => {});
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  try {
    const before = session.project();
    const inked = addInkStrokes(before, [createInkStroke([{ x: 1, y: 1 }, { x: 5, y: 5 }], "pen", "#000000", 2)]);
    expect(inked.version).toBe("2.1");
    let refusal: unknown;
    try { session.change(before, inked); } catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(DocumentChangeRefused);
    expect((refusal as Error).message).toBe(createTranslator("ja", "chrome")("collaboration.newerFormatInSharedMaterial"));
    expect(session.project()).toEqual(before);
    // 版を 2.0 のままにした 2.1 の内容 (区間) も、同じ理由で断る。
    const sectioned = { ...before, content: [{ type: "pageSection" as const, id: "page_section_x" }, ...before.content] };
    expect(() => session.change(before, sectioned)).toThrow(DocumentChangeRefused);
    expect(session.project()).toEqual(before);
    expect(update).not.toHaveBeenCalled();
  } finally { peer.destroy(); }
});

it("declines a template on a 2.1 shared note before sending either body or ink", async () => {
  const note = { ...createBlankDocument(), version: "2.1" };
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify(note)), { sharedDocumentId: "shared", epoch: 1 });
  const bridge = { update: vi.fn(), queueInk: vi.fn(), inkState: vi.fn(async () => ({ chunks: [], pending: [], stash: [] })), presence: vi.fn() };
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: note.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    bridge as unknown as CollaborationBridge,
  );
  sessions.push(session);
  await vi.waitFor(() => expect(session.writable).toBe(true));
  const before = session.project();
  expect(() => session.change(before, { ...before, pageLayout: { ...before.pageLayout!, background: "staff" } }))
    .toThrow(createTranslator("ja", "chrome")("collaboration.newerFormatInSharedMaterial"));
  expect(session.project()).toEqual(before);
  expect(bridge.update).not.toHaveBeenCalled();
  expect(bridge.queueInk).not.toHaveBeenCalled();
  peer.destroy();
});

it("follows local forward/reverse selections through peer edits, queued composition and echoes", () => {
  const document = createBlankDocument();
  document.content = [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "abcDEFghi" }] }];
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const update = vi.fn(async () => {});
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const text = richText(peer.getRichFragment("p1", "children")!);
  const point = (offset: number) => ({ blockId: "p1", offset });
  const receive = (edit: () => void) => {
    const vector = peer.vector();
    peer.doc.transact(edit);
    const event = { type: "update" as const, fileId: "file", epoch: 1, update: toBase64(peer.difference(vector)), identity: { actorId: "peer", operationId: "edit", kind: "manual" as const } };
    session.receive(event);
    return event;
  };
  try {
    session.setSelection({ anchor: point(6), head: point(3) });
    const event = receive(() => { text.insert(0, "XX"); text.insert(text.length, "YY"); });
    expect(session.getSelection()).toEqual({ anchor: point(8), head: point(5) });
    session.receive(event); // Echoes must not move it a second time or create local history.
    expect(session.getSelection()).toEqual({ anchor: point(8), head: point(5) });
    expect(session.restore("undo")).toBeNull();
    expect(update).not.toHaveBeenCalled();

    session.setSelection({ anchor: point(5), head: point(8) });
    session.composition(true);
    receive(() => text.delete(0, 2));
    expect(session.getSelection()).toEqual({ anchor: point(5), head: point(8) });
    session.composition(false);
    expect(session.getSelection()).toEqual({ anchor: point(3), head: point(6) });
    receive(() => text.delete(3, 3));
    expect(session.getSelection()).toEqual({ anchor: point(3), head: point(3) });
  } finally { peer.destroy(); }
});

it("asks for the selection right before a peer's edit and an undo, and applies them even when that fails", () => {
  const document = createBlankDocument();
  document.content = [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "abcDEFghi" }] }];
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const text = richText(peer.getRichFragment("p1", "children")!);
  const type = (letter: string) => {
    const vector = peer.vector();
    peer.doc.transact(() => text.insert(0, letter));
    session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(peer.difference(vector)), identity: { actorId: "peer", operationId: letter, kind: "manual" } });
  };
  const shown = () => (session.project().content[0] as { children: { text: string }[] }).children.map((child) => child.text).join("");
  const point = (offset: number) => ({ blockId: "p1", offset });
  const reports: string[] = [];
  let offset = 3;
  const stop = session.subscribeBeforeUpdate(() => {
    reports.push(shown());
    session.setSelection({ anchor: point(offset), head: point(offset + 3) });
  });
  try {
    session.setSelection({ anchor: point(0), head: point(9) });
    type("X");
    expect(reports).toEqual(["abcDEFghi"]);
    expect(session.getSelection()).toEqual({ anchor: point(4), head: point(7) });

    // Held back while text is being converted, and asked for when it is taken in.
    session.composition(true);
    type("Y");
    expect(reports).toHaveLength(1);
    offset = 4;
    session.composition(false);
    expect(reports).toEqual(["abcDEFghi", "XabcDEFghi"]);
    expect(session.getSelection()).toEqual({ anchor: point(5), head: point(8) });

    const before = session.project();
    const after = structuredClone(before);
    after.content = [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "own YXabcDEFghi" }] }];
    session.change(before, after);
    offset = 9;
    session.restore("undo");
    expect(reports.at(-1)).toBe("own YXabcDEFghi");
    expect(shown()).toBe("YXabcDEFghi");
    expect(session.getSelection()).toEqual({ anchor: point(5), head: point(8) });

    stop();
    const reported = vi.fn();
    vi.stubGlobal("queueMicrotask", reported);
    session.subscribeBeforeUpdate(() => { throw new Error("the surface is gone"); });
    type("Z");
    expect(shown()).toBe("ZYXabcDEFghi");
    expect(reported).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    peer.destroy();
  }
});

it("keeps what a peer types at either edge of a selection across paragraphs outside it, in both directions", () => {
  const document = createBlankDocument();
  document.content = [
    { type: "paragraph", id: "p1", children: [{ type: "text", text: "abcde" }] },
    { type: "paragraph", id: "p2", children: [{ type: "text", text: "fghij" }] },
  ];
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const first = richText(peer.getRichFragment("p1", "children")!);
  const second = richText(peer.getRichFragment("p2", "children")!);
  const receive = (edit: () => void) => {
    const vector = peer.vector();
    peer.doc.transact(edit);
    session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(peer.difference(vector)), identity: { actorId: "peer", operationId: "edit", kind: "manual" } });
  };
  const p1 = (offset: number) => ({ blockId: "p1", offset });
  const p2 = (offset: number) => ({ blockId: "p2", offset });
  try {
    // "ab|cde" … "fgh|ij": the peer types X at the start and Y at the end. Neither joins the selection.
    session.setSelection({ anchor: p1(2), head: p2(3) });
    receive(() => { first.insert(2, "X"); second.insert(3, "Y"); });
    expect(session.getSelection()).toEqual({ anchor: p1(3), head: p2(3) });
    expect(first.toString()).toBe("abXcde");
    expect(second.toString()).toBe("fghYij");

    // The same selection made backwards (from the end up to the start).
    session.setSelection({ anchor: p2(3), head: p1(3) });
    receive(() => { first.insert(3, "X"); second.insert(3, "Y"); });
    expect(session.getSelection()).toEqual({ anchor: p2(3), head: p1(4) });

    // A selection that starts at the very end of a paragraph: text the peer adds there stays before it.
    const end = first.length;
    session.setSelection({ anchor: p1(end), head: p2(2) });
    receive(() => first.insert(end, "Z"));
    expect(session.getSelection()).toEqual({ anchor: p1(end + 1), head: p2(2) });
  } finally { peer.destroy(); }
});
function addImage(document: ReturnType<typeof createBlankDocument>) {
  document.pageLayout!.overlay = {
    overlaySnapshot: {
      version: 1,
      shapes: [{ id: "image1", type: "image", x: 10, y: 20, props: { assetId: "asset_local", w: 64, h: 48 } }],
      assets: {
        asset_local: {
          id: "asset_local",
          type: "image",
          props: { w: 64, h: 48, name: "paste.png", isAnimated: false, mimeType: "image/png", src: imageSource, fileSize: 8 },
        },
      },
    },
  };
}
function overlaySource(document: ReturnType<RendererDocumentSession["project"]>): string {
  return document.pageLayout?.overlay?.overlaySnapshot?.assets.asset_local?.props.src ?? "";
}

it("retries a failed image write before saving its reference, without losing queued edits or pixels", async () => {
  const document = createBlankDocument();
  const durable = new SharedDocument();
  durable.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const failure = new Error("ENOSPC: asset write failed");
  const asset = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(imageSource);
  const update = vi.fn(async (_fileId: string, encoded: string) => {
    durable.applyUpdate(Uint8Array.from(Buffer.from(encoded, "base64")));
  });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(durable.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, asset, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const changed = vi.fn();
  const assetChanged = vi.fn();
  session.subscribe(changed);
  session.subscribeAssets(assetChanged);
  const after = structuredClone(session.project());
  addImage(after);
  session.change(session.project(), after);
  const later = structuredClone(session.project());
  later.metadata.title = "Edit made while saving the image";
  session.change(session.project(), later);
  await expect(session.flush()).rejects.toBe(failure);
  expect(session.writable).toBe(false);
  expect(changed).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
  expect(assetChanged).not.toHaveBeenCalled();
  const source = overlaySource(session.project());
  expect(session.resolveAssetSource(source)).toBe(imageSource);

  // A status notification must not hide a renderer's outstanding local failure.
  session.receive({ type: "status", fileId: "file", status: "saved", role: "editor" });
  expect(session.status).toBe("save-error");
  expect(session.writable).toBe(false);
  await session.flush();
  expect(asset).toHaveBeenCalledTimes(2);
  expect(asset.mock.calls[1]).toEqual(asset.mock.calls[0]);
  expect(update).toHaveBeenCalledTimes(2);
  expect(session.writable).toBe(true);
  expect(assetChanged).toHaveBeenCalledOnce();
  expect(session.resolveAssetSource(source)).toBe(source);
  const reopened = new RendererDocumentSession(
    { ...session.info, state: toBase64(durable.snapshot()), status: "saved" },
    { asset, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(reopened);
  expect(reopened.project().metadata.title).toBe(later.metadata.title);
  expect(overlaySource(await reopened.exportDocument())).toBe(imageSource);
  durable.destroy();
});

it("retries an unacknowledged update with the original operation id", async () => {
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const update = vi.fn().mockRejectedValueOnce(new Error("IPC reply lost")).mockResolvedValue(undefined);
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const after = structuredClone(session.project());
  after.metadata.title = "Unsaved title";
  session.change(session.project(), after);
  await expect(session.flush()).rejects.toThrow("IPC reply lost");
  await session.flush();
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
  expect(session.writable).toBe(true);
  shared.destroy();
});

it("keeps pasted pixels visible until the durable asset and journal reference are ready", async () => {
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  let finishAsset!: () => void;
  let finishUpdate!: () => void;
  const assetReady = new Promise<void>((resolve) => { finishAsset = resolve; });
  const updateReady = new Promise<void>((resolve) => { finishUpdate = resolve; });
  const asset = vi.fn(() => assetReady.then(() => imageSource));
  const update = vi.fn(() => updateReady);
  const changed = vi.fn();
  const assetChanged = vi.fn();
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, asset, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  session.subscribe(changed);
  session.subscribeAssets(assetChanged);

  const after = structuredClone(session.project());
  addImage(after);
  const visible = session.change(session.project(), after);
  const staleVisible = structuredClone(visible);
  expect(overlaySource(visible)).toMatch(/^sigma-doc-storage:\/\//);
  expect(session.resolveAssetSource(overlaySource(visible))).toBe(imageSource);
  expect(JSON.stringify(session.shared.project())).toMatch(/sigma-doc-storage:\/\//);
  expect(JSON.stringify(session.shared.project())).not.toContain(imageSource);
  expect(asset).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();

  finishAsset();
  await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(session.resolveAssetSource(overlaySource(session.project()))).toBe(imageSource);
  expect(changed).not.toHaveBeenCalled();

  finishUpdate();
  await vi.waitFor(() => expect(assetChanged).toHaveBeenCalledOnce());
  expect(changed).not.toHaveBeenCalled();
  expect(overlaySource(session.project())).toMatch(/^sigma-doc-storage:\/\//);
  expect(session.resolveAssetSource(overlaySource(session.project()))).toBe(overlaySource(session.project()));

  staleVisible.pageLayout!.overlay!.overlaySnapshot!.shapes[0]!.x = 50;
  session.change(session.project(), staleVisible);
  expect(asset).toHaveBeenCalledOnce();
  expect(JSON.stringify(session.shared.project())).not.toContain(imageSource);
  expect(session.restore("undo")).not.toBeNull();
  expect(session.restore("redo")).not.toBeNull();
  const exported = await session.exportDocument();
  expect(overlaySource(exported)).toBe(imageSource);
  expect(asset).toHaveBeenCalledTimes(2);
  shared.destroy();
});

it("does not publish asset readiness after the session is destroyed", async () => {
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  let finishAsset!: () => void;
  const assetReady = new Promise<void>((resolve) => { finishAsset = resolve; });
  const changed = vi.fn();
  const assetChanged = vi.fn();
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), asset: vi.fn(() => assetReady.then(() => imageSource)), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  session.subscribe(changed);
  session.subscribeAssets(assetChanged);
  const after = structuredClone(session.project());
  addImage(after);
  session.change(session.project(), after);
  session.destroy();
  finishAsset();
  await assetReady;
  await Promise.resolve();
  expect(changed).not.toHaveBeenCalled();
  expect(assetChanged).not.toHaveBeenCalled();
  shared.destroy();
});

it("retries a remotely cached asset without putting its readiness revision in the shared document", async () => {
  const document = createBlankDocument();
  addImage(document);
  document.pageLayout!.overlay!.overlaySnapshot!.assets.asset_local!.props.src = "sigma-doc-storage://asset_remote";
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const asset = vi.fn(async () => imageSource);
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "offline", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), asset, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const changed = vi.fn();
  const assetChanged = vi.fn();
  session.subscribe(changed);
  session.subscribeAssets(assetChanged);
  expect(overlaySource(session.project())).toBe("sigma-doc-storage://asset_remote");

  session.receive({ type: "asset-ready", fileId: "file", assetId: "asset_remote" });
  expect(changed).not.toHaveBeenCalled();
  expect(assetChanged).toHaveBeenCalledOnce();
  expect(overlaySource(session.project())).toBe("sigma-doc-storage://asset_remote");
  expect(session.resolveAssetSource(overlaySource(session.project()))).toBe("sigma-doc-storage://asset_remote?ready=1");
  expect(JSON.stringify(session.shared.project())).not.toContain("?ready=");

  const moved = structuredClone(session.project());
  moved.pageLayout!.overlay!.overlaySnapshot!.shapes[0]!.x = 80;
  session.change(session.project(), moved);
  expect(JSON.stringify(session.shared.project())).not.toContain("?ready=");
  expect(overlaySource(await session.exportDocument())).toBe(imageSource);
  expect(asset).toHaveBeenCalledWith("file", "asset_remote");
  shared.destroy();
});

it("reads an image's own data for parsing, ignoring the readiness query and passing other sources through", async () => {
  const document = createBlankDocument();
  addImage(document);
  document.pageLayout!.overlay!.overlaySnapshot!.assets.asset_local!.props.src = "sigma-doc-storage://asset_remote";
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const asset = vi.fn(async () => imageSource);
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), asset, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  // The renderer can only show this scheme in an <img>; its bytes come from the durable asset.
  expect(await session.readAssetSource("sigma-doc-storage://asset_remote?ready=3")).toBe(imageSource);
  expect(asset).toHaveBeenCalledExactlyOnceWith("file", "asset_remote");
  expect(await session.readAssetSource(imageSource)).toBe(imageSource);
  expect(asset).toHaveBeenCalledOnce();
  shared.destroy();
});

it("reads a just-added image from its local pixels before the durable write is acknowledged", async () => {
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  let finishAsset!: () => void;
  const asset = vi.fn(() => new Promise<string>((resolve) => { finishAsset = () => resolve(imageSource); }));
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), asset, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  const after = structuredClone(session.project());
  addImage(after);
  const visible = session.change(session.project(), after);
  expect(overlaySource(visible)).toMatch(/^sigma-doc-storage:\/\//);
  expect(await session.readAssetSource(overlaySource(visible))).toBe(imageSource);
  expect(asset).toHaveBeenCalledOnce();
  finishAsset();
  shared.destroy();
});

it("shows local edits before persistence completes, retains layout references and ignores echoed updates", async () => {
  const document = createBlankDocument();
  document.content = ["p1", "p2"].map(id => ({ id, type: "paragraph", children: [{ type: "text", text: id }] }));
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  let finishSave!: () => void;
  const pendingSave = new Promise<void>(resolve => { finishSave = resolve; });
  const update = vi.fn(() => pendingSave);
  const commitView = vi.fn((notify: () => void) => notify());
  const session = new RendererDocumentSession({ binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} }, { update, flush: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge, commitView);
  sessions.push(session);
  try {
    const before = session.project();
    const after = structuredClone(before);
    after.content[0] = { id: "p1", type: "paragraph", children: [{ type: "text", text: "Immediate local input" }] };
    const vector = session.shared.vector();
    const visible = session.change(before, after);
    expect(visible.content[0]).toEqual(after.content[0]);
    expect(visible.content[1]).toBe(before.content[1]);
    expect(visible.pageLayout).toBe(before.pageLayout);
    expect(visible.metadata).toBe(before.metadata);
    expect(session.project()).toBe(visible);
    expect(session.status).toBe("local-saving");
    await Promise.resolve();
    expect(update).toHaveBeenCalledOnce();
    const changed = vi.fn();
    session.subscribe(changed);
    const echo = { type: "update" as const, fileId: "file", epoch: 1, update: toBase64(session.shared.difference(vector)), identity: { actorId: "self", operationId: "local-operation", kind: "manual" as const } };
    session.receive(echo);
    session.receive(echo);
    for (const status of ["local-saved", "syncing", "saved"] as const)
      session.receive({ type: "status", fileId: "file", status, role: "editor" });
    session.receive({ type: "roster", fileId: "file", ownClientId: "client-self", participants: [] });
    expect(changed).not.toHaveBeenCalled();
    expect(commitView).not.toHaveBeenCalled();
    expect(session.project()).toBe(visible);
    const peerBefore = peer.project();
    const peerAfter = structuredClone(peerBefore);
    (peerAfter.content as ObjectValue[])[1].children = [{ type: "text", text: "Peer input" }];
    const peerVector = peer.vector();
    peer.change(peerBefore, peerAfter);
    session.receive({ ...echo, update: toBase64(peer.difference(peerVector)), identity: { ...echo.identity, actorId: "peer" } });
    expect(changed).toHaveBeenCalledOnce();
    expect(commitView).toHaveBeenCalledOnce();
    expect(session.project().content[0]).toBe(visible.content[0]);
    expect(JSON.stringify(session.project().content[1])).toContain("Peer input");
    expect(session.project().pageLayout).toBe(before.pageLayout);
    finishSave();
    const exported = await session.exportDocument();
    exported.metadata.title = "Export copy";
    expect(session.project().metadata.title).toBe(before.metadata.title);
    session.receive({ type: "status", fileId: "file", status: "saved", role: "viewer" });
    expect(session.writable).toBe(false);
    expect(commitView).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    finishSave();
    peer.destroy();
  }
});
it("selectively reverts a named AI transaction while retaining newer local and peer changes", async () => {
  const document = createBlankDocument();
  document.content = ["p1", "p2", "p3"].map((id) => ({ id, type: "paragraph", children: [{ type: "text", text: id }] }));
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const update = vi.fn(async () => {});
  const session = new RendererDocumentSession({ binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} }, { update, presence: vi.fn(async () => {}) } as unknown as CollaborationBridge);
  sessions.push(session);
  session.receive({ type: "update", fileId: "file", epoch: 2, update: "invalid", identity: { actorId: "peer", operationId: "new-epoch", kind: "manual" } });
  expect(session.shared.identity().epoch).toBe(1);
  const before = shared.project();
  const after = structuredClone(before);
  (after.content as ObjectValue[])[0].children = [{ type: "text", text: "AI" }];
  const vector = shared.vector();
  shared.change(before, after);
  session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(shared.difference(vector)), identity: { actorId: "self", operationId: "approval", kind: "ai" }, approvalIds: ["proposal"] });
  const localBefore = session.project();
  const localAfter = structuredClone(localBefore);
  localAfter.metadata.title = "Later manual title";
  session.change(localBefore, localAfter);
  const peerBefore = shared.project();
  const peerAfter = structuredClone(peerBefore);
  (peerAfter.content as ObjectValue[])[1].children = [{ type: "text", text: "Peer" }];
  const peerVector = shared.vector();
  shared.change(peerBefore, peerAfter);
  // Same account, different window: no private ownership metadata means remote.
  session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(shared.difference(peerVector)), identity: { actorId: "self", operationId: "other-window-edit", kind: "ai" } });
  expect(await session.restoreOperations(["proposal"])).toBe(true);
  expect(session.project().content[0]).toEqual(document.content[0]);
  expect(JSON.stringify(session.project().content[1])).toContain("Peer");
  expect(session.project().metadata.title).toBe("Later manual title");
  expect(session.restore("undo")?.metadata.title).toBe(document.metadata.title);
  expect(JSON.stringify(session.project().content[1])).toContain("Peer");
  expect(await session.restoreOperations(["proposal"])).toBe(false);
  expect(update).toHaveBeenCalled();
  shared.destroy();
});
describe("the picture of a 3D figure, which comes after its change", () => {
  const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
  /** A part has an id of its own in the whole document. */
  const specOf = (id: string) => JSON.parse(JSON.stringify(spec).replaceAll('"id":"', `"id":"${id}_`)) as typeof spec;
  type Layer = Record<string, [showGrid: boolean, picture?: string]>;
  /** The document with these figures as given, and the others as they are. A picture has an id of its own, and goes with the last shape that shows it. */
  const withFigures = (document: SigmaDocument, layer: Layer, newId?: string): SigmaDocument => {
    const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
    const shapes = new Map((snapshot?.shapes ?? []).map((shape) => [shape.id, shape as OverlayGraph3DShape]));
    const assets = { ...snapshot?.assets };
    for (const [id, [showGrid, picture]] of Object.entries(layer)) {
      const src = `sigma-doc-storage://${picture}`;
      const assetId = Object.values(assets).find(({ props }) => props.src === src)?.id ?? newId ?? `picture-${crypto.randomUUID()}`;
      if (picture) assets[assetId] ??= { id: assetId, type: "image", props: { w: 160, h: 120, name: "図", src, isAnimated: false, mimeType: "image/png", fileSize: 3 } };
      shapes.set(id, {
        id, type: "graph3dShape", x: 0, y: 0,
        props: { w: 160, h: 120, spec: { ...specOf(id), view: { ...spec.view, showGrid } }, ...(picture ? { previewAssetId: assetId } : {}) },
      });
    }
    const overlaySnapshot = pruneUnusedOverlayAssets({ version: 1, shapes: [...shapes.values()], assets });
    return { ...document, pageLayout: { ...document.pageLayout!, overlay: { overlaySnapshot } } };
  };

  function open(layer: Layer) {
    const document = withFigures({ ...createBlankDocument("最初"), content: [{ id: "p1", type: "paragraph", children: [{ type: "text", text: "本文" }] }] }, layer);
    const shared = new SharedDocument();
    shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    return openOn(shared, document);
  }

  /** A device that has the document open. */
  function openOn(shared: SharedDocument, document: SigmaDocument) {
    const session = new RendererDocumentSession(
      { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
      { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
    );
    sessions.push(session);
    const read = (): [title: string, layer: Layer] => {
      const { metadata, pageLayout } = session.project();
      const { shapes, assets } = pageLayout!.overlay!.overlaySnapshot!;
      return [metadata.title, Object.fromEntries((shapes as OverlayGraph3DShape[]).map(({ id, props }) => {
        const src = assets[props.previewAssetId ?? ""]?.props.src;
        return [id, src ? [props.spec.view.showGrid, src.replace("sigma-doc-storage://", "")] : [props.spec.view.showGrid]];
      }))];
    };
    const change = (change: { title?: string; layer?: Layer }, options?: { derived: boolean }) => {
      const before = session.project();
      const titled = change.title === undefined ? before : { ...before, metadata: { ...before.metadata, title: change.title } };
      session.change(before, change.layer ? withFigures(titled, change.layer) : titled, options);
      // As when the next change comes long after this one.
      if (!options) session["undo"].stopCapturing();
    };
    /** A change the user approved, which main writes and sends back. */
    const approve = (layer: Layer, pictureId?: string) => {
      shared.applyUpdate(session.shared.snapshot(), "sync");
      const before = shared.project();
      const vector = shared.vector();
      shared.change(before, JSON.parse(JSON.stringify(withFigures(session.project(), layer, pictureId))) as ObjectValue);
      session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(shared.difference(vector)), identity: { actorId: "self", operationId: "approval", kind: "ai" }, approvalIds: ["proposal"] });
    };
    return {
      session, read, edit: change, approve,
      /** Another device that opens the document as it is. */
      join: () => openOn(shared, document),
      /** Takes in what `device` has written. */
      follow: (device: { session: RendererDocumentSession }) => session.receive({
        type: "update", fileId: "file", epoch: 1, update: toBase64(device.session.shared.difference(session.shared.vector())),
        identity: { actorId: "peer", operationId: crypto.randomUUID(), kind: "manual" },
      }),
      imageIds: () => Object.keys(session.project().pageLayout!.overlay!.overlaySnapshot!.assets),
      take: (layer: Layer) => change({ layer }, { derived: true }),
      undo: () => { expect(session.restore("undo")).not.toBeNull(); return read(); },
      redo: () => { expect(session.restore("redo")).not.toBeNull(); return read(); },
    };
  }

  it("is taken back with that change, and with nothing that was done since", () => {
    const { edit, take, read, undo, redo, session } = open({ a: [true, "a1"], b: [true, "b1"] });
    edit({ layer: { a: [false, "a1"] } });
    edit({ layer: { b: [false, "b1"] } });
    edit({ title: "Z" });
    take({ a: [false, "a2"] });
    take({ b: [false, "b2"] });
    const last = { a: [false, "a2"], b: [false, "b2"] };
    expect(read()).toEqual(["Z", last]);
    for (let round = 0; round < 2; round += 1) {
      expect(undo()).toEqual(["最初", last]);
      expect(undo()).toEqual(["最初", { a: [false, "a2"], b: [true, "b1"] }]);
      expect(undo()).toEqual(["最初", { a: [true, "a1"], b: [true, "b1"] }]);
      expect(session.restore("undo")).toBeNull();
      expect(redo()).toEqual(["最初", { a: [false, "a2"], b: [true, "b1"] }]);
      expect(redo()).toEqual(["最初", last]);
      expect(redo()).toEqual(["Z", last]);
      expect(session.restore("redo")).toBeNull();
    }
  });

  it("finds the change again once it was undone and redone, and keeps what can be redone", () => {
    const { edit, take, read, undo, redo } = open({ a: [true, "a1"] });
    edit({ layer: { a: [false, "a1"] } });
    edit({ title: "Z" });
    undo();
    undo();
    expect(redo()).toEqual(["最初", { a: [false, "a1"] }]);
    take({ a: [false, "a2"] });
    expect(read()).toEqual(["最初", { a: [false, "a2"] }]);
    expect(redo()).toEqual(["Z", { a: [false, "a2"] }]);
    expect(undo()).toEqual(["最初", { a: [false, "a2"] }]);
    expect(undo()).toEqual(["最初", { a: [true, "a1"] }]);
  });

  it("gives way to the one of a change that is done again", () => {
    const { edit, take, undo, redo } = open({ a: [true, "a1"] });
    edit({ layer: { a: [false, "a1"] } });
    take({ a: [false, "a2"] });
    expect(undo()).toEqual(["最初", { a: [true, "a1"] }]);
    // As when the figure is opened and gets a picture that moves.
    take({ a: [true, "moving"] });
    for (let round = 0; round < 2; round += 1) {
      expect(redo()).toEqual(["最初", { a: [false, "a2"] }]);
      expect(undo()).toEqual(["最初", { a: [true, "moving"] }]);
    }
  });

  it("is no step when nothing this session did changed the figure", () => {
    const { edit, take, read, undo, session } = open({ a: [true], b: [true, "b1"] });
    take({ a: [true, "a1"] });
    expect(session.restore("undo")).toBeNull();
    edit({ title: "Z" });
    take({ a: [true, "a2"] });
    expect(read()).toEqual(["Z", { a: [true, "a2"], b: [true, "b1"] }]);
    expect(undo()).toEqual(["最初", { a: [true, "a2"], b: [true, "b1"] }]);
    expect(session.restore("undo")).toBeNull();
  });

  it("leaves the one that two figures had to each of them, whichever picture comes first", () => {
    for (const first of ["a", "b"]) {
      const { edit, take, read, undo, redo, session, imageIds } = open({ a: [true, "old"], b: [true, "old"] });
      edit({ layer: { b: [false, "old"] } });
      edit({ layer: { a: [false, "old"] } });
      for (const id of first === "a" ? ["a", "b"] : ["b", "a"]) take({ [id]: [false, `${id}2`] });
      const last = { a: [false, "a2"], b: [false, "b2"] };
      expect(read()[1]).toEqual(last);
      for (let round = 0; round < 3; round += 1) {
        // Nothing shows the old one any more.
        expect(imageIds()).toHaveLength(2);
        expect(undo()[1]).toEqual({ a: [true, "old"], b: [false, "b2"] });
        expect(undo()[1]).toEqual({ a: [true, "old"], b: [true, "old"] });
        expect(imageIds()).toHaveLength(1);
        expect(session.restore("undo")).toBeNull();
        expect(redo()[1]).toEqual({ a: [true, "old"], b: [false, "b2"] });
        expect(redo()[1]).toEqual(last);
        expect(session.restore("redo")).toBeNull();
      }
    }
  });

  it("comes back for a figure that gets it again when a step is redone, or an approval alone is taken back", async () => {
    const copied = open({ a: [true, "old"] });
    copied.edit({ layer: { a: [false, "old"] } });
    copied.edit({ layer: { copy: [true, "old"] } });
    copied.undo();
    copied.take({ a: [false, "a2"] });
    expect(copied.imageIds()).toHaveLength(1);
    for (let round = 0; round < 2; round += 1) {
      expect(copied.redo()[1]).toEqual({ a: [false, "a2"], copy: [true, "old"] });
      expect(copied.undo()[1]).toEqual({ a: [false, "a2"] });
      expect(copied.imageIds()).toHaveLength(1);
    }

    const approved = open({ a: [true, "old"], b: [true, "old"] });
    approved.approve({ a: [false, "old"] });
    approved.edit({ layer: { b: [false, "old"] } });
    approved.take({ a: [false, "a2"] });
    approved.take({ b: [false, "b2"] });
    expect(await approved.session.restoreOperations(["proposal"])).toBe(true);
    expect(approved.read()[1]).toEqual({ a: [true, "old"], b: [false, "b2"] });
    expect(approved.undo()[1]).toEqual({ a: [true, "old"], b: [true, "old"] });
  });

  it("comes back for an image on the page that was deleted before the picture came", () => {
    const { session, edit, take } = open({ a: [true, "old"] });
    const photo = { id: "photo", type: "image", x: 0, y: 0, props: { w: 160, h: 120, assetId: "" } } as OverlayImageShape;
    /** The photo on the page has the same data as the picture of the figure. */
    const setPhoto = (shown: boolean) => {
      const before = session.project();
      const snapshot = before.pageLayout!.overlay!.overlaySnapshot!;
      const shapes = [...snapshot.shapes.filter(({ id }) => id !== "photo"), ...(shown ? [{ ...photo, props: { ...photo.props, assetId: Object.keys(snapshot.assets)[0]! } }] : [])];
      session.change(before, { ...before, pageLayout: { ...before.pageLayout!, overlay: { overlaySnapshot: { ...snapshot, shapes } } } });
      session["undo"].stopCapturing();
    };
    const readPhoto = () => {
      const { shapes, assets } = session.project().pageLayout!.overlay!.overlaySnapshot!;
      const shape = shapes.find(({ id }) => id === "photo") as OverlayImageShape | undefined;
      return shape && assets[shape.props.assetId]?.props.src;
    };
    setPhoto(true);
    edit({ layer: { a: [false, "old"] } });
    setPhoto(false);
    take({ a: [false, "a2"] });
    for (let round = 0; round < 2; round += 1) {
      session.restore("undo");
      expect(readPhoto()).toBe("sigma-doc-storage://old");
      session.restore("redo");
      expect(readPhoto()).toBeUndefined();
    }
  });

  it("comes back on the device that undoes, when the other one took the last picture", () => {
    const one = open({ a: [true, "old"], b: [true, "old"] });
    const other = one.join();
    const sync = () => { one.follow(other); other.follow(one); };
    one.edit({ layer: { b: [false, "old"] } });
    other.edit({ layer: { a: [false, "old"] } });
    sync();
    other.take({ a: [false, "a2"] });
    sync();
    one.take({ b: [false, "b2"] });
    sync();
    for (let round = 0; round < 2; round += 1) {
      expect(other.undo()[1]).toEqual({ a: [true, "old"], b: [false, "b2"] });
      sync();
      expect(one.undo()[1]).toEqual({ a: [true, "old"], b: [true, "old"] });
      sync();
      expect(other.redo()[1]).toEqual({ a: [false, "a2"], b: [true, "old"] });
      sync();
      expect(one.redo()[1]).toEqual({ a: [false, "a2"], b: [false, "b2"] });
      sync();
      expect(other.read()).toEqual(one.read());
    }
    // What no figure shows goes with the next picture at the latest.
    one.edit({ layer: { b: [true, "b2"] } });
    one.take({ b: [true, "b3"] });
    sync();
    expect(other.read()[1]).toEqual({ a: [false, "a2"], b: [true, "b3"] });
    expect(other.imageIds()).toHaveLength(2);
  });

  it("is not mixed up with one an approval writes under the id of one that is gone", () => {
    const { imageIds, edit, take, read, undo, redo, approve } = open({ a: [true, "old"] });
    const [gone] = imageIds();
    edit({ layer: { a: [false, "old"] } });
    take({ a: [false, "a2"] });
    // The AI's pictures of one figure all have the same id.
    approve({ a: [true, "ai"] }, gone);
    expect(read()[1]).toEqual({ a: [true, "ai"] });
    edit({ layer: { a: [false, "ai"] } });
    take({ a: [false, "a3"] });
    for (let round = 0; round < 2; round += 1) {
      expect(undo()[1]).toEqual({ a: [true, "ai"] });
      expect(undo()[1]).toEqual({ a: [false, "a2"] });
      expect(undo()[1]).toEqual({ a: [true, "old"] });
      expect(redo()[1]).toEqual({ a: [false, "a2"] });
      expect(redo()[1]).toEqual({ a: [true, "ai"] });
      expect(redo()[1]).toEqual({ a: [false, "a3"] });
    }
  });

  it("goes back with the approval that changed the figure, and with no other", async () => {
    const { edit, approve, take, read, session } = open({ a: [true, "a1"], b: [true, "b1"] });
    edit({ layer: { b: [false, "b1"] } });
    approve({ a: [false] });
    edit({ title: "Z" });
    take({ a: [false, "a2"] });
    take({ b: [false, "b2"] });
    expect(await session.restoreOperations(["proposal"])).toBe(true);
    expect(read()).toEqual(["Z", { a: [true, "a1"], b: [false, "b2"] }]);
  });
});
it("tells approval listeners which proposals it applied once the approved change is in the document", () => {
  const document = createBlankDocument();
  document.content = [{ id: "p1", type: "paragraph", children: [{ type: "text", text: "本文" }] }];
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const session = new RendererDocumentSession({ binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} }, { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge);
  sessions.push(session);
  const seen: string[] = [];
  session.subscribe(() => seen.push(`document:${JSON.stringify(session.project().content[0])}`));
  const stop = session.subscribeApprovals((proposalIds) => seen.push(`approved:${proposalIds.join(",")}:${JSON.stringify(session.project().content[0])}`));
  const edit = (text: string) => {
    const before = shared.project();
    const after = structuredClone(before);
    (after.content as ObjectValue[])[0].children = [{ type: "text", text }];
    const vector = shared.vector();
    shared.change(before, after);
    return toBase64(shared.difference(vector));
  };

  // A peer's edit and an approval made in another window (no private approval ids) are not this user's approval.
  session.receive({ type: "update", fileId: "file", epoch: 1, update: edit("相手"), identity: { actorId: "peer", operationId: "peer-edit", kind: "manual" } });
  session.receive({ type: "update", fileId: "file", epoch: 1, update: edit("別の窓"), identity: { actorId: "self", operationId: "other-window", kind: "ai" } });
  expect(seen.filter((entry) => entry.startsWith("approved:"))).toEqual([]);

  const approval = edit("AIの編集");
  seen.length = 0;
  session.receive({ type: "update", fileId: "file", epoch: 1, update: approval, identity: { actorId: "self", operationId: "approval", kind: "ai" }, approvalIds: ["a", "b"] });
  // The document listeners run first, so the editor already shows the approved change.
  expect(seen).toHaveLength(2);
  expect(seen[0]).toMatch(/^document:.*AIの編集/);
  expect(seen[1]).toMatch(/^approved:a,b:.*AIの編集/);

  // The echo of an approval that is already in the document still tells the listeners (the document is unchanged).
  seen.length = 0;
  session.receive({ type: "update", fileId: "file", epoch: 1, update: approval, identity: { actorId: "self", operationId: "approval", kind: "ai" }, approvalIds: ["a", "b"] });
  expect(seen).toEqual([expect.stringMatching(/^approved:a,b:/)]);

  stop();
  seen.length = 0;
  session.receive({ type: "update", fileId: "file", epoch: 1, update: edit("二回目"), identity: { actorId: "self", operationId: "approval-2", kind: "ai" }, approvalIds: ["c"] });
  expect(seen.filter((entry) => entry.startsWith("approved:"))).toEqual([]);
  shared.destroy();
});
it("keeps per-client roster identity separate from actor identity and publishes only while active", async () => {
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const presence = vi.fn(async () => {});
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "actor-self", assets: {} },
    { presence } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  session.setActive(true);
  expect(presence).toHaveBeenCalledWith("file", null);
  session.receive({
    type: "roster",
    fileId: "file",
    ownClientId: "client-a",
    participants: [
      { clientId: "client-a", actorId: "actor-self", role: "editor", profile: { actorId: "actor-self", displayName: "Same Person" }, state: null },
      { clientId: "client-b", actorId: "actor-self", role: "editor", profile: { actorId: "actor-self", displayName: "Same Person" }, state: null },
      { clientId: "client-c", actorId: "actor-viewer", role: "viewer", profile: { actorId: "actor-viewer" }, state: null },
    ],
  });
  expect(session.roster().map((item) => item.clientId)).toEqual(["client-b", "client-c"]);
  session.setActive(false);
  expect(session.roster()).toEqual([]);
  expect(presence).toHaveBeenLastCalledWith("file", null);
  session.receive({
    type: "roster", fileId: "file", ownClientId: "client-a",
    participants: [{ clientId: "late-client", actorId: "late-actor", role: "viewer", profile: { actorId: "late-actor" }, state: null }],
  });
  expect(session.roster()).toEqual([]);
  shared.destroy();
});

it("coalesces overlay previews but sends preview end immediately while preserving selection", async () => {
  vi.useFakeTimers();
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const presence = vi.fn(async () => {});
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "same-actor", assets: {} },
    { presence } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  session.setActive(true);
  await Promise.resolve();
  session.setOverlayPresence({
    selectedShapeIds: ["shape-a", "shape-b"],
    preview: {
      kind: "move",
      shapes: [{ id: "shape-a", x: 10, y: 20, w: 30, h: 40 }],
    },
  });
  await vi.advanceTimersByTimeAsync(50);
  expect(presence).toHaveBeenLastCalledWith("file", expect.objectContaining({
    overlay: expect.objectContaining({ preview: expect.objectContaining({ kind: "move" }) }),
  }));

  session.setOverlayPresence({ selectedShapeIds: ["shape-a", "shape-b"] });
  await Promise.resolve();
  expect(presence).toHaveBeenLastCalledWith("file", {
    overlay: { selectedShapeIds: ["shape-a", "shape-b"] },
  });

  session.receive({
    type: "roster",
    fileId: "file",
    ownClientId: "client-self",
    participants: [{
      clientId: "client-other-window",
      actorId: "same-actor",
      role: "editor",
      profile: { actorId: "same-actor", displayName: "同じ利用者", avatarUrl: "https://lh3.googleusercontent.com/a/photo" },
      state: { overlay: { selectedShapeIds: ["shape-a"] } },
    }],
  });
  expect(session.remoteOverlayPresence()).toEqual([expect.objectContaining({
    clientId: "client-other-window",
    actorId: "same-actor",
    displayName: "同じ利用者",
    selectedShapeIds: ["shape-a"],
    avatarSource: expect.stringMatching(/^sigma-collaboration-profile:/),
  })]);
  shared.destroy();
});

it("fits large overlay presence inside the shared wire budget", () => {
  const id = (index: number) => `shape-${index}-${"x".repeat(180)}`;
  const state = fitPresenceStateToWireBudget({
    selection: {
      anchor: "a".repeat(2048),
      head: "b".repeat(2048),
      anchorBlockId: "p1",
      headBlockId: "p1",
    },
    overlay: {
      selectedShapeIds: Array.from({ length: 100 }, (_, index) => id(index)),
      preview: {
        kind: "rotate",
        shapes: Array.from({ length: 100 }, (_, index) => ({
          id: id(index), x: index, y: index, w: 100, h: 80, rotation: 0.5,
          pivot: { x: index + 20, y: index + 30 },
        })),
      },
    },
  });
  expect(new TextEncoder().encode(JSON.stringify({ type: "awareness", state })).byteLength).toBeLessThanOrEqual(MAX_PRESENCE_MESSAGE_BYTES);
  expect(state.selection).toBeDefined();
  expect(state.overlay?.selectedShapeIds.length ?? 0).toBeGreaterThan(0);
});

// #251: the sharing status shows what waits on this device, and the images that stop syncing.
it("keeps the sync detail main sends with each status, and editing continues while images need the user", () => {
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const detail = { pendingOperations: 2, pendingAssets: 1 };
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "local-saved", actorId: "self", assets: {}, detail },
    { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  shared.destroy();
  expect(session.syncDetail).toEqual(detail);
  const statusChanged = vi.fn();
  session.subscribeStatus(statusChanged);
  const recovery = { pendingOperations: 2, pendingAssets: 0, recovery: { images: [{ assetId: "image-lost", name: "paste.png", reason: "missing" as const }] } };
  session.receive({ type: "status", fileId: "file", status: "needs-recovery", role: "editor", detail: recovery });
  expect(statusChanged).toHaveBeenCalledOnce();
  expect(session.status).toBe("needs-recovery");
  expect(session.syncDetail).toEqual(recovery);
  expect(session.writable).toBe(true);
  session.receive({ type: "status", fileId: "file", status: "saved", role: "editor", detail: { pendingOperations: 0, pendingAssets: 0 } });
  expect(session.syncDetail).toEqual({ pendingOperations: 0, pendingAssets: 0 });
});

it("hands main the repair of a shape lost with its container after the edit, shows it once taken, and undo keeps it (MISS.md R34)", async () => {
  const document = createBlankDocument();
  document.content = [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "本文" }] }];
  const origin = new SharedDocument();
  origin.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  // Two devices add the first shape of the blank page at once; one shape is no longer shown.
  const devices = [new SharedDocument(origin.snapshot()), new SharedDocument(origin.snapshot())];
  devices.forEach((device, index) => {
    const before = device.project();
    const after = structuredClone(before) as ObjectValue & { pageLayout: ObjectValue };
    after.pageLayout.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: `shape_${index}`, type: "geo", x: 10 + index * 200, y: 20, rotation: 0,
      props: { w: 100, h: 60, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
    }] } };
    device.change(before, after);
  });
  devices.forEach((device) => origin.applyUpdate(device.snapshot()));
  const server = new SharedDocument(origin.snapshot());
  const shapeIds = (value: { pageLayout?: { overlay?: { overlaySnapshot?: { shapes: { id: string }[] } } } }) =>
    (value.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).map((shape) => shape.id).sort();
  const writes: string[] = [];
  const update = vi.fn(async (_fileId: string, payload: string) => { writes.push("update"); void payload; });
  const repair = vi.fn(async (_fileId: string, payload: string, _operationId: string, epoch: number) => { writes.push("repair"); void payload; void epoch; });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(origin.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, repair, presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  try {
    expect(shapeIds(session.project())).toHaveLength(1);
    const before = session.project();
    const edited = session.change(before, { ...before, content: [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "本文を直す" }] }] });
    // The repair is not applied here: this window's edits never build on it.
    expect(shapeIds(edited)).toHaveLength(1);
    await vi.waitFor(() => expect(repair).toHaveBeenCalledOnce());
    expect(writes).toEqual(["update", "repair"]);
    expect(repair.mock.calls[0][3]).toBe(1);
    const [[, edit], [, offered]] = [update.mock.calls[0], repair.mock.calls[0]];
    for (const payload of [edit, offered]) {
      const bytes = Uint8Array.from(Buffer.from(payload, "base64"));
      server.prepareUpdate(bytes, () => {}).destroy();
      server.applyUpdate(bytes);
    }
    expect(shapeIds(server.project() as never)).toEqual(["shape_0", "shape_1"]);
    // Main gives it back once the server takes it.
    session.receive({ type: "update", fileId: "file", epoch: 1, update: offered, identity: { operationId: repair.mock.calls[0][2], actorId: "self", kind: "manual" } });
    expect(shapeIds(session.project())).toEqual(["shape_0", "shape_1"]);
    const undone = session.restore("undo")!;
    expect(JSON.stringify(undone.content)).toContain("本文\"");
    expect(shapeIds(undone)).toEqual(["shape_0", "shape_1"]);
  } finally {
    origin.destroy();
    server.destroy();
    devices.forEach((device) => device.destroy());
  }
});

/** About 1 MiB of quotes, twice that in JSON (Internal #46's review wrote 1,049,298 bytes of them). */
const QUOTES = '"'.repeat(1_050_000);
const NEAR_LIMIT_EDITS = [
  // Internal #46's first review: the stored material 64 bytes under the size limit.
  { name: "a short edit on a material 64 bytes under the limit", text: "本文を直す", size: "state" },
  // Its second review: an edit the server takes alone, after which the material's JSON is 61 bytes under the limit.
  { name: "an edit with quotes that leaves the JSON 61 bytes under the limit", text: QUOTES, size: "json" },
] as const;

it.each(NEAR_LIMIT_EDITS)("sends $name, and no repair of a lost shape that does not fit (MISS.md R34)", async ({ text, size }) => {
  const shapeIds = (value: { pageLayout?: { overlay?: { overlaySnapshot?: { shapes: { id: string }[] } } } }) =>
    (value.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).map((shape) => shape.id).sort();
  /** Two devices added the first shape at once on a material with a long paragraph; one shape is no longer shown. */
  const material = (filler: number) => {
    const document = createBlankDocument();
    document.content = [
      { type: "paragraph", id: "p1", children: [{ type: "text", text: "本文" }] },
      { type: "paragraph", id: "p2", children: [{ type: "text", text: "x".repeat(filler) }] },
    ];
    const origin = new SharedDocument();
    origin.doc.clientID = 1;
    origin.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    const seed = origin.snapshot();
    [2, 3].forEach((clientID) => {
      const device = new SharedDocument(seed);
      device.doc.clientID = clientID;
      const before = device.project();
      const after = structuredClone(before) as ObjectValue & { pageLayout: ObjectValue };
      after.pageLayout.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
        id: `shape_${clientID}`, type: "geo", x: clientID * 100, y: 20, rotation: 0,
        props: { w: 100, h: 60, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
      }] } };
      device.change(before, after);
      origin.applyUpdate(device.difference(origin.vector()));
      device.destroy();
    });
    const state = origin.snapshot();
    origin.destroy();
    return state;
  };
  const edit = (value: ObjectValue) => ({
    ...value,
    content: [{ type: "paragraph", id: "p1", children: [{ type: "text", text }] }, ...(value.content as ObjectValue[]).slice(1)],
  });
  /** The stored size, or the JSON's after the edit by 0.547.0's code, which does not repair. */
  const measure = (state: Uint8Array) => {
    if (size === "state") return state.byteLength;
    const replica = new SharedDocument0547(state);
    const before = replica.project();
    replica.change(before, edit(before));
    const bytes = new TextEncoder().encode(JSON.stringify(replica.project())).byteLength;
    replica.destroy();
    return bytes;
  };
  const target = MAX_DOCUMENT_BYTES - (size === "state" ? 64 : 61);
  let filler = 3_000_000;
  let state = material(filler);
  for (let round = 0; round < 3 && measure(state) !== target; round++) {
    filler += target - measure(state);
    state = material(filler);
  }
  expect(measure(state)).toBe(target);
  // The server in use has 0.547.0's copy, which has no repair (MISS.md R34).
  const server = new SharedDocument0547(state);
  expect(shapeIds(server.project() as never)).toEqual(["shape_3"]);
  const update = vi.fn(async (_fileId: string, payload: string) => { void payload; });
  const repair = vi.fn(async () => {});
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: "doc", localFileId: "file" }, state: toBase64(state), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, repair, presence: vi.fn(async () => {}), flush: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  try {
    const before = session.project();
    const edited = session.change(before, edit(before as unknown as ObjectValue) as unknown as typeof before);
    await session.flush();
    // Every operation the app sends, in order, passes the server's check: nothing waits behind a refused repair.
    for (const [, payload] of update.mock.calls) {
      const bytes = Uint8Array.from(Buffer.from(payload, "base64"));
      server.prepareUpdate(bytes, () => {}).destroy();
      server.applyUpdate(bytes);
    }
    expect(update).toHaveBeenCalledTimes(1);
    // The repair does not fit this window's copy either: it is not even handed to main.
    expect(repair).not.toHaveBeenCalled();
    expect(((server.project().content as ObjectValue[])[0].children as ObjectValue[])[0].text).toBe(text);
    // The shape waits for room, on this window too.
    expect(shapeIds(edited)).toEqual(["shape_3"]);
  } finally {
    server.destroy();
  }
}, 180_000);

describe("a drag saved on its way (item 404)", () => {
  const square = {
    id: "square", type: "geo", x: 10, y: 10, rotation: 0,
    props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" },
  } as const;
  function open() {
    const document = createBlankDocument();
    document.pageLayout = { ...document.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [square] } } };
    const peer = new SharedDocument();
    peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    const session = new RendererDocumentSession(
      { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
      { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
    );
    sessions.push(session);
    peer.destroy();
    return session;
  }
  const width = (document: SigmaDocument | null) => (document?.pageLayout?.overlay?.overlaySnapshot?.shapes[0] as { props: { w: number } } | undefined)?.props.w;
  function resize(session: RendererDocumentSession, w: number, historyGroup?: string) {
    const before = session.project();
    const after = structuredClone(before);
    (after.pageLayout!.overlay!.overlaySnapshot!.shapes[0] as { props: { w: number } }).props.w = w;
    session.change(before, after, historyGroup ? { historyGroup } : {});
  }

  // Longer than the shared undo's capture window (500ms). Yjs reads the clock it had when loaded: fake timers do not move it.
  const rest = () => new Promise((resolve) => setTimeout(resolve, 600));

  it("is one step of undo, however long it rested between its saves", async () => {
    const session = open();
    resize(session, 60, "overlay_drag_history_one");
    await rest();
    resize(session, 80, "overlay_drag_history_one");
    expect(width(session.restore("undo"))).toBe(40);
    expect(width(session.restore("redo"))).toBe(80);
  });

  it("leaves another group, and a change without one, steps of their own", async () => {
    const session = open();
    resize(session, 60, "overlay_drag_history_one");
    await rest();
    resize(session, 80, "overlay_drag_history_two");
    await rest();
    resize(session, 100);
    expect(width(session.restore("undo"))).toBe(80);
    expect(width(session.restore("undo"))).toBe(60);
    expect(width(session.restore("undo"))).toBe(40);
  });
});

it("takes what follows from an edit by itself into its step of undo, however late, and leaves what can be redone", async () => {
  function open() {
    const document = createBlankDocument();
    document.content = [{ type: "paragraph", id: "words", children: [{ type: "text", text: "0" }] }];
    document.pageLayout = { ...document.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [
      { id: "ring", type: "geo", x: 10, y: 10, rotation: 0, props: { w: 40, h: 20, geo: "ellipse", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" }, anchor: { type: "block", blockId: "words", dy: 0, line: { index: 0, dy: 0 } } },
    ] } } };
    const peer = new SharedDocument();
    peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    const session = new RendererDocumentSession(
      { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
      { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
    );
    sessions.push(session);
    peer.destroy();
    const ring = (document: SigmaDocument) => document.pageLayout!.overlay!.overlaySnapshot!.shapes[0]!;
    const change = (edit: (document: SigmaDocument) => void, options?: { coalesce: boolean }) => {
      const before = session.project(), after = structuredClone(before);
      edit(after);
      session.change(before, after, options);
    };
    return {
      type: (text: string) => change(after => { after.content = [{ type: "paragraph", id: "words", children: [{ type: "text", text }] }]; }),
      tie: (index: number) => change(after => { ring(after).anchor = { type: "block", blockId: "words", dy: 0, line: { index, dy: 0 } }; }, { coalesce: true }),
      restore: (direction: "undo" | "redo") => session.restore(direction),
      show: () => {
        const document = session.project(), { anchor } = ring(document);
        return [(document.content as Array<{ children: Array<{ text: string }> }>)[0]!.children[0]!.text, anchor?.type === "block" ? anchor.line?.index : undefined];
      },
    };
  }
  // Longer than the shared undo's capture window (500ms). Yjs reads the clock it had when loaded: fake timers do not move it.
  const rest = () => new Promise((resolve) => setTimeout(resolve, 600));

  const { type, tie, restore, show } = open();
  tie(1);
  expect(restore("undo"), "nothing was edited").toBeNull();
  expect(show()).toEqual(["0", 1]);

  type("01");
  await rest();
  tie(2);
  await rest();
  type("012");
  await rest();
  tie(3);
  restore("undo");
  expect(show()).toEqual(["01", 2]);
  tie(4);
  restore("redo");
  // What was written last stays.
  expect(show()).toEqual(["012", 4]);
  restore("undo");
  expect(show()).toEqual(["01", 4]);
  restore("undo");
  expect(show()).toEqual(["0", 1]);
});

describe("two people editing one line while the server hears of it late", () => {
  /** Two real sessions and a server between them. Nothing is delivered until the test says so. */
  function open(line: string) {
    const document = createBlankDocument();
    document.content = [{ type: "paragraph", id: "line", children: [{ type: "text", text: line }] }];
    const server = new SharedDocument();
    server.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    const state = toBase64(server.snapshot());
    const people = ["self", "peer"].map((actorId, index) => {
      const upload: string[] = [], download: string[] = [];
      const session = new RendererDocumentSession(
        { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state, role: "editor", status: "saved", actorId, assets: {} },
        { update: vi.fn(async (_file: string, update: string) => { upload.push(update); }), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
      );
      // Yjs puts the lower client id first where two people write at one spot.
      session.shared.doc.clientID = index + 1;
      sessions.push(session);
      return { session, upload, download, composing: false };
    });
    const textOf = (value: { content?: unknown }) => ((value.content as Array<{ children: Array<{ text: string }> }>)[0]!.children).map(({ text }) => text).join("");
    const show = (index: number) => textOf(people[index]!.session.project());
    const edit = (index: number, change: (characters: string[]) => void) => {
      const { session } = people[index]!;
      const before = session.project(), after = structuredClone(before);
      const characters = [...show(index)];
      change(characters);
      after.content = [{ type: "paragraph", id: "line", children: [{ type: "text", text: characters.join("") }] }];
      session.change(before, after);
    };
    const sendOne = (index: number) => {
      const update = people[index]!.upload.shift();
      if (!update) return;
      server.applyUpdate(fromBase64(update));
      // The sender hears its own edit too, as from the real server.
      people.forEach(({ download }) => download.push(update));
    };
    const receiveOne = (index: number) => {
      const { session, download } = people[index]!;
      const update = download.shift();
      if (update) session.receive({ type: "update", fileId: "file", epoch: 1, update, identity: { actorId: "someone", operationId: crypto.randomUUID(), kind: "manual" } });
    };
    const settle = async () => {
      for (const person of people) { person.composing = false; person.session.composition(false); }
      await Promise.all(people.map(({ session }) => session.writesSaved()));
      while (people.some(({ upload, download }) => upload.length + download.length > 0)) people.forEach((_, index) => { sendOne(index); receiveOne(index); });
      return { self: show(0), peer: show(1), server: textOf(server.project()) };
    };
    return { people, server, show, edit, sendOne, receiveOne, settle, serverText: () => textOf(server.project()) };
  }

  it("shows the same line everywhere once an undo and a redo reach a server that a peer wrote to first", async () => {
    const room = open("同12");
    room.edit(0, (characters) => characters.splice(1, 0, "時"));
    await room.settle();

    room.people[0]!.session.restore("undo");
    room.people[0]!.session.restore("redo");
    // The server has heard of neither, so its line looks like the one the redo brought back.
    expect(room.show(0)).toBe("同時12");
    expect(room.serverText()).toBe("同時12");
    room.edit(1, (characters) => characters.splice(1, 0, "★"));
    await room.people[1]!.session.writesSaved();
    room.sendOne(1);
    room.receiveOne(0);
    // Until the undo and the redo arrive, the server still has the first 「時」, after the peer's text.
    expect(room.show(0)).toBe("同時★12");
    expect(room.serverText()).toBe("同★時12");

    expect(await room.settle()).toEqual({ self: "同時★12", peer: "同時★12", server: "同時★12" });
    room.server.destroy();
  });

  it("sends an edit made just as the one before it has been taken, without waiting for another edit", async () => {
    // The turns between the answer to one write and the end of the queue are where the next edit was left behind.
    for (let turns = 0; turns < 12; turns += 1) {
      const room = open("12");
      room.edit(0, (characters) => characters.push("3"));
      for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
      room.edit(0, (characters) => characters.push("4"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(await room.settle(), `${turns} turns later`).toEqual({ self: "1234", peer: "1234", server: "1234" });
      room.server.destroy();
    }
  });

  it("ends with one line for both and the server, and loses nobody's text, in any order", async () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      let state = seed;
      const next = (limit: number) => {
        state = (state * 48271) % 2147483647;
        return state % limit;
      };
      const room = open("［］");
      const written = new Set<string>();
      const history = seed % 2 === 0;
      let code = 0x4e00;
      for (let step = 0; step < 60; step += 1) {
        const index = next(2);
        const person = room.people[index]!;
        const kind = next(history ? 10 : 7);
        if (kind < 3) {
          const character = String.fromCharCode(code += 1);
          written.add(character);
          room.edit(index, (characters) => characters.splice(1 + next(Math.max(1, characters.length - 1)), 0, character));
        } else if (kind === 3) room.sendOne(index);
        else if (kind === 4 || kind === 5) room.receiveOne(index);
        // While converting Japanese input, what a peer wrote waits; the line is still edited here.
        else if (kind === 6) person.session.composition(person.composing = !person.composing);
        else if (kind === 7) room.edit(index, (characters) => { if (characters.length > 2) characters.splice(1 + next(characters.length - 2), 1); });
        else if (!person.composing) person.session.restore(kind === 8 ? "undo" : "redo");
        await Promise.resolve();
      }
      const { self, peer, server } = await room.settle();
      expect({ seed, peer, server }).toEqual({ seed, peer: self, server: self });
      if (!history) expect([...self].filter((character) => written.has(character)).sort(), `seed ${seed}`).toEqual([...written].sort());
      room.server.destroy();
    }
  });
});
