import { describe, expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import {
  getDefaultPageLayout, normalizeOverlaySnapshot, removeShapes,
  type OverlayArrowShape, type OverlayGeoShape, type OverlayShape,
} from "@/features/document";
import { resolveShapeAnchorPositions } from "@/features/drawing";
import { exportOverlaySvg } from "@/features/rendering/adapters/svg";
import { createBlankDocument } from "./blank-document";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "./editor-clipboard";
import { cropWhiteboardDocumentForPrint } from "./print-renderer";
import { parseSigmaDocument } from "./sigma-doc-schema";

const box: OverlayGeoShape = {
  id: "box", type: "geo", x: 100, y: 50,
  props: { geo: "rectangle", w: 120, h: 80, fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
};
const arrow: OverlayArrowShape = {
  id: "arrow", type: "arrow", x: 220, y: 90,
  props: { start: { x: 0, y: 0 }, end: { x: 180, y: 0 }, arrowheadEnd: "arrow",
    startConnection: { shapeId: "box", rx: 1, ry: 0.5 },
    endConnection: { shapeId: "other", rx: 0, ry: 0.5 },
    fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
};
const shapes = [box, arrow, { ...box, id: "other", x: 400 }];

function board(items: OverlayShape[]) {
  return { ...createBlankDocument("接続"), content: [], pageLayout: {
    ...getDefaultPageLayout("whiteboard"), overlay: { overlaySnapshot: { version: 1 as const, assets: {}, shapes: items } },
  } };
}

describe("connector persistence", () => {
  it("keeps concrete coordinates without links, including on deletion or bad optional metadata", () => {
    const moved = resolveShapeAnchorPositions([box, arrow, { ...box, id: "other", x: 470, y: 150 }]);
    const remaining = removeShapes(moved, ["other"]);
    expect(remaining[1].props).toEqual({ ...arrow.props, endConnection: undefined, end: { x: 250, y: 100 } });
    const parsed = normalizeOverlaySnapshot({ version: 1, assets: {}, shapes: [
      { ...arrow, props: { ...arrow.props, endConnection: { shapeId: "other", rx: 3, ry: null } } },
    ] });
    expect(parsed.shapes[0].props).toEqual({ ...arrow.props, endConnection: undefined });
    const fallback = structuredClone(remaining[1]) as OverlayArrowShape;
    delete fallback.props.startConnection;
    expect(exportOverlaySvg([fallback], {})).toBe(exportOverlaySvg([remaining[1]], {}));
  });

  it("remaps a copied group's internal links without retaining a link to an outside shape", () => {
    const group: OverlayShape = { id: "group", type: "group", x: 100, y: 50, props: { w: 300, h: 80 } };
    const payload = createOverlayClipboardPayload([group, { ...box, parentId: group.id }, { ...arrow, parentId: group.id }], {});
    const copy = cloneOverlayShapesForPaste(payload).shapes;
    const target = copy.find((shape) => shape.type === "geo")!;
    const connector = copy.find((shape) => shape.type === "arrow")!;
    expect(target.id).not.toBe("box");
    expect(connector.parentId).toBe(target.parentId);
    expect(connector.props.startConnection?.shapeId).toBe(target.id);
    expect(connector.props.endConnection).toBeUndefined();
    const resolved = resolveShapeAnchorPositions([...shapes, { ...target, y: target.y + 80 }, connector]);
    expect(resolved.at(-1)?.props).toMatchObject({ start: { x: 0, y: 80 }, end: { x: 180, y: 0 } });
    expect(resolved[1]).toBe(arrow);
  });

  it("links both ends to the new members when duplicating the whole diagram", () => {
    const group: OverlayShape = { id: "group", type: "group", x: 100, y: 50, props: { w: 420, h: 80 } };
    const members = shapes.map(shape => ({ ...shape, parentId: group.id }));
    const payload = createOverlayClipboardPayload([group, ...members], {});
    const copy = cloneOverlayShapesForPaste(payload).shapes;
    const [left, right] = copy.filter(shape => shape.type === "geo");
    const line = copy.find(shape => shape.type === "arrow")!;
    expect(left.id).not.toBe(box.id);
    expect(right.id).not.toBe("other");
    expect(line.props.startConnection?.shapeId).toBe(left.id);
    expect(line.props.endConnection?.shapeId).toBe(right.id);
    expect(line.parentId).toBe(left.parentId);
    expect(line.parentId).toBe(right.parentId);
  });

  it("survives a binary shared update, validation, reopen and a whiteboard print crop", () => {
    const server = new SharedDocument();
    server.initialize(JSON.parse(JSON.stringify(board(shapes))) as ObjectValue, { sharedDocumentId: "connected", epoch: 1 });
    const client = new SharedDocument(server.snapshot());
    try {
      const next = parseSigmaDocument(client.project());
      const snapshot = next.pageLayout!.overlay!.overlaySnapshot!;
      snapshot.shapes[0] = { ...box, y: 10 };
      snapshot.shapes = resolveShapeAnchorPositions(snapshot.shapes);
      client.change(client.project(), JSON.parse(JSON.stringify(next)) as ObjectValue);
      const update = client.difference(server.vector());
      server.prepareUpdate(update, parseSigmaDocument).destroy();
      server.applyUpdate(update);
      const reopened = new SharedDocument(server.snapshot());
      try {
        const restored = parseSigmaDocument(reopened.project());
        const printed = cropWhiteboardDocumentForPrint(restored);
        const [target, line] = printed.pageLayout!.overlay!.overlaySnapshot!.shapes;
        expect(line.props).toMatchObject({ ...arrow.props, start: { x: 0, y: -40 } });
        expect(line.y - 40).toBeCloseTo(target.y + 40);
        expect(exportOverlaySvg(restored.pageLayout!.overlay!.overlaySnapshot!.shapes, {})).toContain('<line x1="220" y1="50"');
      } finally {
        reopened.destroy();
      }
    } finally {
      server.destroy();
      client.destroy();
    }
  });
});
