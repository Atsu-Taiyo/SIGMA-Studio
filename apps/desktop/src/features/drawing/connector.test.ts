import { describe, expect, it } from "vitest";

import type { OverlayArrowShape, OverlayGeoShape, OverlayLineShape, OverlayShape } from "@/features/document";
import { resolveShapeAnchorPositions } from "./anchor-position";
import { connectorEndpoint, dragConnectorEndpoint, resolveConnectorEndpoints, snapConnectorEndpointAngle } from "./connector";
import { findConnectionGuide } from "./connector-snap";
import { getShapeSnapPoints } from "./shape-snap-points";

const box: OverlayGeoShape = {
  id: "box", type: "geo", x: 100, y: 50,
  props: { geo: "rectangle", w: 120, h: 80, fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
};
const arrow: OverlayArrowShape = {
  id: "arrow", type: "arrow", x: 10, y: 20,
  props: { start: { x: 0, y: 0 }, end: { x: 50, y: 40 }, arrowheadEnd: "arrow",
    fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
};

describe("connector geometry", () => {
  it("offers handles before attaching, prefers a midpoint and follows its target during drag and after rotation", () => {
    expect(findConnectionGuide([box], { x: 87, y: 90 }, 8)?.active).toBeUndefined();
    const guide = findConnectionGuide([box], { x: 98, y: 93 }, 8)!;
    expect(guide.points).toHaveLength(4);
    expect(guide.active).toEqual({ x: 100, y: 90, connection: { shapeId: "box", rx: 0, ry: 0.5 } });
    const linked = dragConnectorEndpoint(arrow, "end", guide.active!);
    const shapes: OverlayShape[] = [linked, box];
    expect(resolveConnectorEndpoints(shapes)).toBe(shapes);
    const preview = resolveConnectorEndpoints(shapes, new Set(["box"]), { x: -300, y: 40 });
    expect(getShapeSnapPoints(preview[0])?.slice(0, 2)).toEqual([{ x: 10, y: 20 }, { x: -200, y: 130 }]);
    expect(resolveConnectorEndpoints(shapes, new Set(["box", "arrow"]), { x: 30, y: 40 })).toBe(shapes);
    const resized = { ...box, x: 200, rotation: Math.PI / 2, props: { ...box.props, w: 200 } };
    const resolved = resolveShapeAnchorPositions([linked, resized]);
    expect(getShapeSnapPoints(resolved[0])?.[1]).toEqual({ x: 300, y: -10 });
    expect(resolveShapeAnchorPositions(resolved)).toBe(resolved);
    expect(arrow.props.end).toEqual({ x: 50, y: 40 });
  });

  it("uses the outline away from a midpoint, and detaches only the dragged end", () => {
    const a = findConnectionGuide([box], { x: 97, y: 70 }, 8)!.active!;
    expect(a.connection).toEqual({ shapeId: "box", rx: 0, ry: 0.25 });
    const b = findConnectionGuide([box], { x: 220, y: 115 }, 8)!.active!;
    const linked = dragConnectorEndpoint(dragConnectorEndpoint(arrow, "start", a), "end", b);
    const detached = dragConnectorEndpoint(linked, "end", { x: 500, y: 100 });
    const [next] = resolveConnectorEndpoints([detached, { ...box, flipX: true, y: 20 }]);
    expect(getShapeSnapPoints(next)?.slice(0, 2)).toEqual([{ x: 220, y: 40 }, { x: 500, y: 100 }]);
    expect(detached.props.endConnection).toBeUndefined();
    expect(linked.props.endConnection).toBeDefined();
    expect(resolveConnectorEndpoints([linked])[0]).toBe(linked);
  });

  it("keeps an end which is held with Shift to every 15 degrees, seen on the page from the point beside it", () => {
    const line = { id: "line", type: "line", x: 10, y: 20, props: { kind: "polyline", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }], fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" } } as OverlayLineShape;
    const angle = (from: { x: number; y: number }, to: { x: number; y: number }) => Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
    // The last one is seen from the corner at (110, 20), and the first one from there as well.
    const end = { x: 170, y: 58 }, held = snapConnectorEndpointAngle(line, "end", end);
    expect(angle({ x: 110, y: 20 }, held)).toBeCloseTo(30, 9);
    expect(Math.hypot(held.x - 110, held.y - 20)).toBeCloseTo(Math.hypot(end.x - 110, end.y - 20), 9);
    expect(angle({ x: 110, y: 20 }, snapConnectorEndpointAngle(line, "start", { x: 10, y: 24 }))).toBeCloseTo(180, 9);
    // One which is turned keeps to the angles of the page as well.
    const turned = { ...line, rotation: .3 }, [, corner] = getShapeSnapPoints(turned)!, there = snapConnectorEndpointAngle(turned, "end", { x: corner.x + 60, y: corner.y + 38 });
    expect(angle(corner, there)).toBeCloseTo(30, 9);
  });

  it("snaps to actual polygon edges and ellipse outlines and ignores hidden shapes and connectors", () => {
    const triangle = { ...box, props: { ...box.props, geo: "triangle" as const } };
    expect(findConnectionGuide([triangle], { x: 100, y: 50 }, 8)).toBeNull();
    expect(findConnectionGuide([triangle], { x: 130, y: 90 }, 8)?.active).toMatchObject({ x: 130, y: 90 });
    const ellipse = { ...box, props: { ...box.props, geo: "ellipse" as const } };
    expect(findConnectionGuide([ellipse], { x: 100, y: 50 }, 8)).toBeNull();
    expect(findConnectionGuide([ellipse], { x: 196, y: 82 + 40 }, 8)?.active?.x).toBeCloseTo(196, 0);
    expect(findConnectionGuide([{ ...box, hidden: true }, arrow], { x: 100, y: 90 }, 8)).toBeNull();
  });

  it("keeps the connection on a resized closed path, excluding the selection padding", () => {
    const polygon: OverlayLineShape = {
      id: "polygon", type: "line", x: 100, y: 50,
      props: {
        points: [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 80 }],
        closed: true, kind: "polyline", dash: "solid", color: "black", size: "m",
      },
    };
    const point = findConnectionGuide([polygon], { x: 161, y: 88 }, 8)!.active!;
    expect(point.connection).toEqual({ shapeId: "polygon", rx: 1, ry: 0.5 });
    const linked = dragConnectorEndpoint(arrow, "end", point);
    const scaled = { ...polygon, props: {
      ...polygon.props, points: polygon.props.points.map(({ x, y }) => ({ x: x * 2, y: y * 2 })),
    } };
    const [next] = resolveShapeAnchorPositions([linked, scaled]);
    expect(getShapeSnapPoints(next)?.[1]).toEqual({ x: 220, y: 130 });
  });

  it("keeps the opposite tip still on a transformed arrow when its pivot changes", () => {
    const turned = { ...arrow, rotation: Math.PI / 2, flipX: true };
    const linked = dragConnectorEndpoint(turned, "start", { x: -80, y: 30 });
    const [start, end] = getShapeSnapPoints(linked)!;
    expect(start.x).toBeCloseTo(-80);
    expect(start.y).toBeCloseTo(30);
    expect(end.x).toBeCloseTo(15);
    expect(end.y).toBeCloseTo(15);
  });

  it("changes only the adjacent leg of a right-angle polyline, and never binds its middle handle", () => {
    const line: OverlayLineShape = {
      id: "line", type: "line", x: 0, y: 0,
      props: { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 90 }],
        closed: false, kind: "polyline", dash: "solid", color: "black", size: "m" },
    };
    expect(connectorEndpoint(line, { type: "line", index: 1 })).toBeNull();
    expect(connectorEndpoint(line, { type: "line", index: 2 })).toBe("end");
    const linked = dragConnectorEndpoint(line, "end", findConnectionGuide([box], { x: 100, y: 90 }, 8)!.active!);
    const [next] = resolveConnectorEndpoints([linked, { ...box, x: 150, y: 85 }]);
    expect(next.props).toMatchObject({ points: [{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 125 }] });
  });
});
