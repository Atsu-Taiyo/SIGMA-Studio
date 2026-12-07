import { describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { ensurePageLayout } from "@/features/document";
import { createTableShapeProps } from "@/components/editor/overlay-canvas/shapes/table";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

/** Shared sessions validate every binary update before journal append and become read-only on failure. */
describe("pasting tables into a shared document", () => {
  it("passes journal/server validation and accepts the next edit after custom table borders are copied", () => {
    const document = ensurePageLayout(createBlankDocument("共有の表"));
    const props = createTableShapeProps("plain");
    props.table.grid.lineOverrides = [
      { axis: "horizontal", beforeRowId: props.table.rows[1].id, style: { borderStyle: "double" } },
      { axis: "vertical", beforeColumnId: props.table.columns[1].id, style: { visible: false } },
    ];
    document.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: "table_shared_source", type: "tableShape", x: 100, y: 200, props,
    }] } };
    const server = new SharedDocument();
    server.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared-table", epoch: 1 });
    const client = new SharedDocument(server.snapshot());
    try {
      const next = parseSigmaDocument(client.project());
      const snapshot = next.pageLayout!.overlay!.overlaySnapshot!;
      snapshot.shapes.push(...cloneOverlayShapesForPaste(createOverlayClipboardPayload(snapshot.shapes, {}), { x: 20, y: 20 }).shapes);
      client.change(client.project(), JSON.parse(JSON.stringify(next)) as ObjectValue);
      const update = client.difference(server.vector());
      // This is the exact validation used by DesktopCollaborationSessions.update and the server.
      const candidate = server.prepareUpdate(update, parseSigmaDocument);
      candidate.destroy();
      server.applyUpdate(update);
      expect(parseSigmaDocument(server.project()).pageLayout!.overlay!.overlaySnapshot!.shapes).toEqual(snapshot.shapes);
      next.metadata.title = "挿入後も保存できる";
      client.change(client.project(), JSON.parse(JSON.stringify(next)) as ObjectValue);
      const second = client.difference(server.vector());
      const secondCandidate = server.prepareUpdate(second, parseSigmaDocument);
      secondCandidate.destroy();
      server.applyUpdate(second);
      const reopened = new SharedDocument(server.snapshot());
      try {
        expect(parseSigmaDocument(reopened.project()).metadata.title).toBe("挿入後も保存できる");
        expect(parseSigmaDocument(reopened.project()).pageLayout!.overlay!.overlaySnapshot!.shapes).toEqual(snapshot.shapes);
      } finally { reopened.destroy(); }
    } finally { client.destroy(); server.destroy(); }
  });
});

describe("pasting one copy on two devices", () => {
  it("keeps the parts of both pasted 3D figures (MISS R32)", () => {
    const document = ensurePageLayout(createBlankDocument("共有の立体"));
    document.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: "table_on_page", type: "tableShape", x: 10, y: 10, props: createTableShapeProps("plain"),
    }] } };
    // Copied from another shared material, whose figure has its parts under its own id already.
    const elsewhere = new SharedDocument();
    elsewhere.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "elsewhere", epoch: 1 });
    const drawn = parseSigmaDocument(elsewhere.project());
    drawn.pageLayout!.overlay!.overlaySnapshot!.shapes.push({
      id: "graph3d_0c4f3e1a-6b2d-4a8e-9f17-3d5c2b1a0e9f", type: "graph3dShape", x: 20, y: 120,
      props: { w: 320, h: 220, spec: createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape"))) },
    });
    elsewhere.change(elsewhere.project(), JSON.parse(JSON.stringify(drawn)) as ObjectValue);
    const copied = parseSigmaDocument(elsewhere.project()).pageLayout!.overlay!.overlaySnapshot!.shapes.slice(1);
    elsewhere.destroy();
    expect(copied[0].type === "graph3dShape" && copied[0].props.spec.objects[0].id).toBe("graph3d_0c4f3e1a-6b2d-4a8e-9f17-3d5c2b1a0e9f_solid_revolution");
    const payload = createOverlayClipboardPayload(copied, {});
    const origin = new SharedDocument();
    origin.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared-paste", epoch: 1 });
    const vector = origin.vector();
    const pasted = [0, 1].map(() => {
      const device = new SharedDocument(origin.snapshot());
      const next = parseSigmaDocument(device.project());
      next.pageLayout!.overlay!.overlaySnapshot!.shapes.push(...cloneOverlayShapesForPaste(payload).shapes);
      device.change(device.project(), JSON.parse(JSON.stringify(next)) as ObjectValue);
      const shapes = parseSigmaDocument(device.project()).pageLayout!.overlay!.overlaySnapshot!.shapes.slice(1);
      const update = device.difference(vector);
      device.destroy();
      return { shapes, update };
    });
    for (const { update } of pasted) {
      origin.prepareUpdate(update, parseSigmaDocument).destroy();
      origin.applyUpdate(update);
    }
    const merged = parseSigmaDocument(origin.project()).pageLayout!.overlay!.overlaySnapshot!.shapes;
    for (const shape of pasted.flatMap(({ shapes }) => shapes)) {
      expect(shape.type === "graph3dShape" && shape.props.spec.objects.length).toBeGreaterThan(0);
      expect(merged.find(({ id }) => id === shape.id)).toEqual(shape);
    }
    origin.destroy();
  });
});
