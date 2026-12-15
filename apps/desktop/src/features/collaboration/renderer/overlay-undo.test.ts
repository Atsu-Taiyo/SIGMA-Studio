import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { serializeDocumentText } from "@/lib/document-text-transfer";
import { getPrintableDocument } from "@/lib/print-renderer";
import { pruneUnusedDocumentOverlayAssets, type SigmaDocument } from "@/features/document";
import { getOverlayPreviewSvg } from "@/features/rendering/adapters/svg";
import type { CollaborationBridge } from "../model/bridge";
import { fromBase64, MAX_DOCUMENT_BYTES, toBase64 } from "../model/protocol";
import { SharedDocument } from "../model/shared-document";
import type { ObjectValue } from "../model/value";
import { RendererDocumentSession } from "./session";

const square = {
  id: "square", type: "geo", x: 10, y: 10, rotation: 0,
  props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" },
};
const image = { id: "picture", type: "image", x: 30, y: 30, props: { assetId: "pic", w: 80, h: 64 } };
const figures = [
  { ...square, id: "other", x: 100 },
  image,
  {
    type: "graph2dShape", id: "graph", x: 35, y: 42,
    props: {
      w: 260, h: 200, boundsMode: "plot",
      spec: {
        title: "quadratic", kind: "cartesian", width: 260, height: 200,
        viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" },
        axes: { grid: true }, curves: [{ id: "curve", expr: "x^2", color: "#111111" }],
      },
    },
  },
  { ...image, id: "tex", props: { ...image.props, tikz: {
    source: "\\tikz{\\draw(0,0)--(1,1);}", environment: { packages: "", libraries: "", preamble: "" },
  } } },
];
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const snapshot = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot;
const ids = (doc: SigmaDocument) => snapshot(doc)?.shapes.map(shape => shape.id).sort() ?? [];
const json = (doc: SigmaDocument): ObjectValue => JSON.parse(JSON.stringify(doc));

function room() {
  const blank = createBlankDocument();
  const server = new SharedDocument();
  server.initialize(json(blank), { sharedDocumentId: "shared", epoch: 1 });
  function device(actorId: string) {
    const updates: Uint8Array[] = [];
    const asset = vi.fn(async () => {});
    const repair = vi.fn(async () => {});
    const session = new RendererDocumentSession(
      { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: blank.docId, localFileId: "file" },
        state: toBase64(server.snapshot()), role: "editor", status: "saved", actorId, assets: {} },
      { asset, repair, presence: vi.fn(async () => {}), update: async (_file: string, bytes: string) => {
        updates.push(fromBase64(bytes, MAX_DOCUMENT_BYTES));
      } } as unknown as CollaborationBridge,
    );
    return {
      session, asset, repair,
      add(figure: typeof figures[number]) {
        const before = session.project();
        const layer = snapshot(before) ?? { version: 1, shapes: [], assets: {} };
        const assets = figure.type === "image" ? { pic: { type: "image", id: "pic", props: {
          src: png, name: "plot.png", w: 80, h: 64, isAnimated: false, mimeType: "image/png", fileSize: 68,
        } } } : {};
        session.change(before, parseSigmaDocument({
          ...before, pageLayout: { ...before.pageLayout, overlay: { updatedAt: new Date().toISOString(), overlaySnapshot: {
            ...layer, shapes: [...layer.shapes, figure], assets: { ...layer.assets, ...assets },
          } } },
        }));
      },
      async take() {
        expect(await session.writesSaved()).toBe(true);
        expect(updates).toHaveLength(1);
        return updates.shift()!;
      },
      receive() {
        session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(server.difference(session.shared.vector())),
          identity: { actorId: "peer", operationId: crypto.randomUUID(), kind: "manual" } });
      },
    };
  }
  const a = device("a"), b = device("b");
  function commit(bytes: Uint8Array) {
    const candidate = server.prepareUpdate(bytes, parseSigmaDocument);
    expect(candidate.hasNewlyLostOverlayShapes(server)).toBe(false);
    candidate.destroy();
    server.applyUpdate(bytes);
  }
  function check(expected: string[]) {
    a.receive();
    b.receive();
    const reopened = new SharedDocument(server.snapshot());
    try {
      const saved = parseSigmaDocument(reopened.project());
      expect(ids(saved)).toEqual(expected);
      for (const { session, repair } of [a, b]) {
        expect(snapshot(session.project())).toEqual(snapshot(saved));
        expect(repair).not.toHaveBeenCalled();
      }
    } finally {
      reopened.destroy();
    }
  }
  return { a, b, server, commit, check, destroy() { a.session.destroy(); b.session.destroy(); server.destroy(); } };
}

describe.each(figures)("first shape undo alongside $id", figure => {
  it.each(["offline", "online", "onlineA", "onlineB", "seen"])("%s keeps the other writer's figure", async mode => {
    const { a, b, commit, check, destroy } = room();
    try {
      a.add(square);
      commit(await a.take());
      b.receive();
      b.add(figure);
      const added = await b.take();
      const other = snapshot(b.session.project())!;
      if (figure.type === "image") expect(b.asset).toHaveBeenCalledOnce();
      if (mode === "offline" || mode === "seen") commit(added);
      if (mode === "seen") a.receive();
      a.session.restore("undo");
      const undone = await a.take();
      if (mode === "offline") a.receive(); // reconnect before sending the queued undo
      if (mode === "online") commit(Y.mergeUpdates([added, undone]));
      else {
        if (mode === "onlineB") commit(added);
        commit(undone);
        if (mode === "onlineA") commit(added);
      }
      check([figure.id]);
      expect(snapshot(a.session.project())?.assets).toEqual(other.assets);
      expect(snapshot(a.session.project())?.shapes).toEqual(other.shapes.slice(1));
      a.session.restore("redo");
      commit(await a.take());
      check(["square", figure.id].sort());
      a.session.restore("undo");
      commit(await a.take());
      check([figure.id]);
      a.add({ ...square, id: "next" });
      commit(await a.take());
      check(["next", figure.id].sort());
    } finally {
      destroy();
    }
  });
});

it("keeps an empty image layer across normalization, write and reload without exporting it", async () => {
  const { a, server, commit, destroy } = room();
  try {
    const blank = a.session.project();
    a.add(image);
    commit(await a.take());
    const undone = a.session.restore("undo")!;
    commit(await a.take());
    expect(snapshot(undone)).toEqual({ version: 1, shapes: [], assets: {} });
    expect(undone.pageLayout?.overlay?.updatedAt).toBeUndefined();
    for (const key of ["entities", "placements"]) {
      expect(server.doc.getMap(key).has("picture")).toBe(false);
      expect(server.doc.getMap(key).has("pic")).toBe(false);
    }
    const before = server.project();
    const saved = json(pruneUnusedDocumentOverlayAssets(parseSigmaDocument(before)));
    server.change(before, saved);
    const reopened = new SharedDocument(server.snapshot());
    try {
      const doc = parseSigmaDocument(reopened.project());
      expect(snapshot(doc)).toEqual(snapshot(undone));
      expect(getOverlayPreviewSvg(doc.pageLayout?.overlay)).toBeUndefined();
      expect(serializeDocumentText(doc)).toBe(serializeDocumentText(blank));
      expect(getPrintableDocument(doc, "teacher")).toEqual(getPrintableDocument(blank, "teacher"));
      expect(snapshot(doc)).toEqual(snapshot(undone));
    } finally {
      reopened.destroy();
    }
    a.session.restore("redo");
    commit(await a.take());
    expect(ids(parseSigmaDocument(server.project()))).toEqual(["picture"]);
    a.session.restore("undo");
    commit(await a.take());
    expect(snapshot(parseSigmaDocument(server.project()))).toEqual(snapshot(undone));
    a.add(square);
    commit(await a.take());
    expect(ids(parseSigmaDocument(server.project()))).toEqual(["square"]);
  } finally {
    destroy();
  }
});
