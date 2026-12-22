import type { Graph3DDerivedImage } from "@/components/editor/Graph3DSettingsPanel";
import type {
  Graph3DCamera,
  Graph3DObject,
  OverlayAsset,
  OverlayGraph3DShape,
  OverlayShape,
  OverlayShapeId,
} from "@/features/document";
import { getShapeBounds } from "@/features/drawing";

import { createOverlayAssetId, createOverlayShapeId } from "./ids";

/**
 * The changes of a 3D material, the same on every surface that edits one: the canvas of the editor of the material
 * (`use-graph3d-controller.ts`) and the note. Each returns `current` itself when nothing changes.
 */
type Spec = OverlayGraph3DShape["props"]["spec"];

const findGraph3D = (current: readonly OverlayShape[], shapeId: OverlayShapeId) =>
  current.find((shape): shape is OverlayGraph3DShape => shape.id === shapeId && shape.type === "graph3dShape");

export function setGraph3DSpec(current: OverlayShape[], shapeId: OverlayShapeId, spec: Spec): OverlayShape[] {
  if (!findGraph3D(current, shapeId)) return current;
  return current.map((shape) => shape.id === shapeId && shape.type === "graph3dShape"
    ? { ...shape, props: { ...shape.props, spec } }
    : shape);
}

export function setGraph3DCamera(current: OverlayShape[], shapeId: OverlayShapeId, camera: Graph3DCamera): OverlayShape[] {
  const shape = findGraph3D(current, shapeId);
  return shape ? setGraph3DSpec(current, shapeId, { ...shape.props.spec, camera }) : current;
}

export function setGraph3DObjectTransform(
  current: OverlayShape[],
  shapeId: OverlayShapeId,
  objectId: string,
  transform: Partial<Pick<Graph3DObject, "rotation" | "translation" | "scale">>,
): OverlayShape[] {
  const shape = findGraph3D(current, shapeId);
  if (!shape) return current;
  return setGraph3DSpec(current, shapeId, {
    ...shape.props.spec,
    objects: shape.props.spec.objects.map((object) => (object.id === objectId ? { ...object, ...transform } : object)),
  });
}

/** A picture of one part of a 3D material (`onInsertImage`), as an image and its asset. */
export function graph3DImageShape(image: Graph3DDerivedImage): { shape: OverlayShape; asset: OverlayAsset } {
  const asset: OverlayAsset = {
    id: createOverlayAssetId(),
    type: "image",
    props: {
      w: image.width,
      h: image.height,
      name: image.name,
      isAnimated: false,
      mimeType: "image/svg+xml",
      src: image.dataUrl,
      // The picture is drawn here, not read off disk: its bytes are the data URL itself.
      fileSize: image.dataUrl.length,
    },
  };
  return {
    asset,
    shape: { id: createOverlayShapeId(), type: "image", x: 0, y: 0, rotation: 0, props: { assetId: asset.id, w: image.width, h: image.height } },
  };
}

/** Another 3D material of the same size as `source` (`onInsertSpec`). */
export function graph3DCopyShape(source: OverlayShape | undefined, spec: Spec): OverlayShape {
  const size = source?.type === "graph3dShape" ? { w: source.props.w, h: source.props.h } : { w: 240, h: 200 };
  return { id: createOverlayShapeId(), type: "graph3dShape", x: 0, y: 0, rotation: 0, props: { ...size, spec } };
}

/**
 * Puts something derived from a 3D material next to the material it came from.
 *
 * Beside it when the page has the width, under it otherwise, and always carrying the source's
 * block anchor so the new shape travels with the same paragraph. Position lives in both `x`/`y`
 * and the anchor offset: writing only one of them makes the shape jump back on the next save.
 */
export function placeBesideGraph3D(
  source: OverlayGraph3DShape,
  built: OverlayShape,
  page: { width: number; height: number },
  gap: number,
): OverlayShape {
  const size = getShapeBounds(built);
  const fitsBeside = source.x + source.props.w + gap + size.w <= page.width;
  // Clamping happens before the anchor offsets are worked out, not after: `fitShapesWithinPage`
  // moves `x`/`y` alone, and a block-anchored shape whose offset disagrees with its cached
  // position snaps back the first time the anchor is resolved again.
  const x = Math.max(0, Math.min(
    source.x + (fitsBeside ? source.props.w + gap : 0),
    Math.max(0, page.width - size.w),
  ));
  const offsetX = x - source.x;
  const offsetY = fitsBeside ? 0 : source.props.h + gap;
  const blockAnchor = source.anchor?.type === "block" ? source.anchor : null;
  const y = blockAnchor
    ? source.y + offsetY
    : Math.max(0, Math.min(source.y + offsetY, Math.max(0, page.height - size.h)));
  const anchor = blockAnchor
    ? {
        ...blockAnchor,
        ...(typeof blockAnchor.dx === "number" ? { dx: blockAnchor.dx + offsetX } : {}),
        dy: blockAnchor.dy + offsetY,
        ...(blockAnchor.line
          ? { line: { ...blockAnchor.line, dy: blockAnchor.line.dy + offsetY } }
          : {}),
      }
    : undefined;
  return {
    ...built,
    x,
    y,
    ...(anchor ? { anchor } : {}),
    ...(source.parentId ? { parentId: source.parentId } : {}),
  } as OverlayShape;
}
