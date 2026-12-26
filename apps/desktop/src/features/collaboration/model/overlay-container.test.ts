import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import type { OverlayShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { placedChunkIds, splitInkForSharing, withOverlayContainer } from "./ink-units";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * 2.1 の共有の教材の図形の入れ物 (`pageLayout.overlay.overlaySnapshot.shapes`)。最初の状態から必ずあり、サーバーは
 * 入れ物を作る・置き換える・消す更新を断る。入れ物の取り合い (MISS.md R34) が起きないので、2 台が同時に最初の図形や
 * 手書きの層を足しても、置き直しを待たずに両方残る。
 */
const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
const material = (): SigmaDocument => parseSigmaDocument({
  ...createBlankDocument("入れ物"), docId: "doc_container", version: "2.1",
  content: [{ type: "pageSection", id: "s0" }, { type: "paragraph", id: "a", children: [{ type: "text", text: "a" }] }],
});
const square = (id: string): OverlayShape => ({
  id, type: "geo", x: 10, y: 10, rotation: 0,
  props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" },
} as OverlayShape);
const layer = (chunkId: string): OverlayShape => ({ id: `ink_layer_${chunkId}`, type: "inkLayer", x: 0, y: 0, props: { chunkId } } as OverlayShape);

/** サーバーの最初の状態: 端末が作る 2.1 の本文 (splitInkForSharing は入れ物を入れる)。 */
function start(document: SigmaDocument = material()): SharedDocument {
  const room = new SharedDocument();
  room.initialize(json(splitInkForSharing(document).document), { sharedDocumentId: "shared", epoch: 1 });
  return room;
}
const shapesOf = (room: SharedDocument) => (room.project() as unknown as SigmaDocument).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
/** 図形を一覧の最後に足す更新 (端末の書き込み)。 */
function add(room: SharedDocument, shape: OverlayShape): Uint8Array {
  const before = room.vector();
  const value = room.project() as unknown as SigmaDocument;
  const overlay = value.pageLayout?.overlay ?? {};
  const snapshot = overlay.overlaySnapshot ?? { version: 1, assets: {}, shapes: [] };
  room.change(room.project(), json({ ...value, pageLayout: { ...value.pageLayout, overlay: { ...overlay, overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, shape] } } } }));
  return room.difference(before);
}
/** サーバー役: 入れ物を変える更新を断り、それ以外を当てる。 */
function receive(server: SharedDocument, update: Uint8Array): "accepted" | "OVERLAY_CONTAINER_CHANGED" {
  if (server.changesOverlayContainer(update)) return "OVERLAY_CONTAINER_CHANGED";
  server.applyUpdate(update);
  return "accepted";
}

describe("the shape container of a shared 2.1 material", () => {
  it("is in the first state the device builds, and an existing container is kept as it is", () => {
    expect(material().pageLayout?.overlay?.overlaySnapshot).toBeUndefined();
    expect(start().hasOverlayContainer()).toBe(true);
    const drawn = withOverlayContainer({ ...material(), pageLayout: { ...material().pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [square("q")] } } } });
    expect(withOverlayContainer(drawn)).toBe(drawn);
    const blank = new SharedDocument();
    blank.initialize(json(material()), { sharedDocumentId: "shared", epoch: 1 });
    expect(blank.hasOverlayContainer()).toBe(false);
  });

  it("keeps both first shapes two devices add at once, without waiting for a repair", () => {
    const server = start();
    const [a, b] = [new SharedDocument(server.snapshot()), new SharedDocument(server.snapshot())];
    const [ua, ub] = [add(a, square("from_a")), add(b, square("from_b"))];
    expect(receive(server, ua)).toBe("accepted");
    expect(receive(server, ub)).toBe("accepted");
    expect(shapesOf(server).map((shape) => shape.id).sort()).toEqual(["from_a", "from_b"]);
    expect(server.lostOverlayShapeIds().size).toBe(0);
  });

  it("keeps the shapes of a device that was offline for several writes", () => {
    const server = start();
    const offline = new SharedDocument(server.snapshot());
    const online = new SharedDocument(server.snapshot());
    const held = [add(offline, square("off_1")), add(offline, square("off_2")), add(offline, square("off_3"))];
    for (const id of ["on_1", "on_2"]) {
      const update = add(online, square(id));
      expect(receive(server, update)).toBe("accepted");
    }
    for (const update of held) expect(receive(server, update)).toBe("accepted");
    expect(shapesOf(server).map((shape) => shape.id).sort()).toEqual(["off_1", "off_2", "off_3", "on_1", "on_2"]);
  });

  it("keeps a shape and the first ink layer added at the same time", () => {
    const server = start();
    const [a, b] = [new SharedDocument(server.snapshot()), new SharedDocument(server.snapshot())];
    const [ua, ub] = [add(a, layer("ink_chunk_x")), add(b, square("figure"))];
    expect(receive(server, ub)).toBe("accepted");
    expect(receive(server, ua)).toBe("accepted");
    const document = server.project() as unknown as SigmaDocument;
    expect(placedChunkIds(document)).toEqual(["ink_chunk_x"]);
    expect(shapesOf(server).map((shape) => shape.id).sort()).toEqual(["figure", "ink_layer_ink_chunk_x"]);
  });

  it("tells the updates that make, replace or remove the container from the ones that only edit inside it", () => {
    const server = start();
    const edit = (change: (value: SigmaDocument) => SigmaDocument) => {
      const room = new SharedDocument(server.snapshot());
      const before = room.vector();
      room.change(room.project(), json(change(room.project() as unknown as SigmaDocument)));
      return room.difference(before);
    };
    const overlayOf = (value: SigmaDocument) => value.pageLayout!.overlay!;
    // 中の変更は通る: 図形を足す、用紙を変える、一覧の外の欄 (assets) を変える。
    expect(server.changesOverlayContainer(add(new SharedDocument(server.snapshot()), square("q")))).toBe(false);
    expect(server.changesOverlayContainer(edit((value) => ({ ...value, pageLayout: { ...value.pageLayout!, preset: "B5" } })))).toBe(false);
    // 入れ物を消す・置き換える更新は断る。
    expect(server.changesOverlayContainer(edit((value) => ({ ...value, pageLayout: { ...value.pageLayout!, overlay: undefined } })))).toBe(true);
    expect(server.changesOverlayContainer(edit((value) => {
      const { overlaySnapshot: _gone, ...rest } = overlayOf(value);
      void _gone;
      return { ...value, pageLayout: { ...value.pageLayout!, overlay: rest } };
    }))).toBe(true);
    const replaced = new SharedDocument(server.snapshot());
    const before = replaced.vector();
    replaced.doc.transact(() => {
      const pageLayout = replaced.doc.getMap("document").get("pageLayout") as Y.Map<Y.Map<Y.Map<unknown>>>;
      pageLayout.get("overlay")!.get("overlaySnapshot")!.set("shapes", new Y.Array());
    });
    expect(server.changesOverlayContainer(replaced.difference(before))).toBe(true);
    // 入れ物の無い教材で入れ物を作る更新も、同時に作って負ける更新も、入れ物を変える更新になる。
    const old = new SharedDocument();
    old.initialize(json(material()), { sharedDocumentId: "shared", epoch: 1 });
    const [a, b] = [new SharedDocument(old.snapshot()), new SharedDocument(old.snapshot())];
    const [ua, ub] = [add(a, square("from_a")), add(b, square("from_b"))];
    expect(old.changesOverlayContainer(ua)).toBe(true);
    old.applyUpdate(ua);
    expect(old.changesOverlayContainer(ub)).toBe(true);
    expect(server.hasOverlayContainer()).toBe(true);
  });
});
