import type { Graph3DCamera } from "@/features/document";
import type { Graph3DMeshGeometry } from "@/features/drawing";
import { createGraph3DProjector, type Graph3DProjectedPoint } from "@/features/rendering/core";

/** Pixels on the longer side of the comparison, whatever size the figure is drawn at. */
const VIEW_SIDE = 320;
/** Two surfaces this close along the view, as a share of the shape's own depth, are the same one. */
const SAME_DEPTH = 0.1;

interface View {
  width: number;
  height: number;
  /** Distance to the nearest surface at each pixel, Infinity where nothing is drawn. */
  depth: Float64Array;
  /** How deep the whole shape is. */
  span: number;
}

/**
 * How differently two meshes of one shape look from the figure's camera: the share of the pixels
 * either of them covers where the other shows nothing as near within one pixel. 0 is the same picture.
 *
 * Distance is compared, not only the silhouette: through a hole in the front of a bowl one sees the
 * back of it, so the silhouette of a bowl full of holes is the silhouette of a good one.
 */
export function measureGraph3DShapeDrift(
  left: Graph3DMeshGeometry,
  right: Graph3DMeshGeometry,
  camera: Graph3DCamera,
  size: { width: number; height: number },
): number {
  const scale = VIEW_SIDE / Math.max(size.width, size.height);
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  const a = viewMesh(left, camera, width, height);
  const b = viewMesh(right, camera, width, height);
  const tolerance = Math.max(a.span, b.span) * SAME_DEPTH;
  let covered = 0;
  let astray = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const depthA = a.depth[y * width + x]!;
      const depthB = b.depth[y * width + x]!;
      if (depthA === Infinity && depthB === Infinity) continue;
      covered += 1;
      if (
        (depthA !== Infinity && !hasSurfaceNear(b, x, y, depthA, tolerance))
        || (depthB !== Infinity && !hasSurfaceNear(a, x, y, depthB, tolerance))
      ) astray += 1;
    }
  }
  return covered === 0 ? 0 : astray / covered;
}

function hasSurfaceNear(view: View, x: number, y: number, depth: number, tolerance: number): boolean {
  for (let row = Math.max(0, y - 1); row <= Math.min(view.height - 1, y + 1); row += 1) {
    for (let column = Math.max(0, x - 1); column <= Math.min(view.width - 1, x + 1); column += 1) {
      if (Math.abs(view.depth[row * view.width + column]! - depth) <= tolerance) return true;
    }
  }
  return false;
}

function viewMesh(mesh: Graph3DMeshGeometry, camera: Graph3DCamera, width: number, height: number): View {
  const projector = createGraph3DProjector(camera, width, height);
  const points = mesh.positions.map((point) => projector.project(point));
  const depth = new Float64Array(width * height).fill(Infinity);
  const cover = (x: number, y: number, distance: number) => {
    const index = y * width + x;
    if (distance < depth[index]!) depth[index] = distance;
  };
  for (const [first, second, third] of mesh.triangles) {
    const a = points[first];
    const b = points[second];
    const c = points[third];
    if (a && b && c) coverTriangle(a, b, c, width, height, cover);
  }
  if (mesh.triangles.length === 0) {
    for (const [from, to] of mesh.lineSegments) {
      const a = points[from];
      const b = points[to];
      if (a && b) coverLine(a, b, width, height, cover);
    }
  }
  let near = Infinity;
  let far = -Infinity;
  for (const point of points) {
    if (!point) continue;
    near = Math.min(near, point.depth);
    far = Math.max(far, point.depth);
  }
  return { width, height, depth, span: far > near ? far - near : 0 };
}

type Cover = (x: number, y: number, depth: number) => void;

function coverTriangle(
  a: Graph3DProjectedPoint,
  b: Graph3DProjectedPoint,
  c: Graph3DProjectedPoint,
  width: number,
  height: number,
  cover: Cover,
): void {
  const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (area === 0) return;
  const right = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
  for (let y = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))); y <= bottom; y += 1) {
    for (let x = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))); x <= right; x += 1) {
      const dx = x + 0.5 - a.x;
      const dy = y + 0.5 - a.y;
      const towardB = (dx * (c.y - a.y) - dy * (c.x - a.x)) / area;
      const towardC = ((b.x - a.x) * dy - (b.y - a.y) * dx) / area;
      if (towardB < 0 || towardC < 0 || towardB + towardC > 1) continue;
      cover(x, y, a.depth + towardB * (b.depth - a.depth) + towardC * (c.depth - a.depth));
    }
  }
}

function coverLine(
  a: Graph3DProjectedPoint,
  b: Graph3DProjectedPoint,
  width: number,
  height: number,
  cover: Cover,
): void {
  // A segment running far off the picture is walked coarsely; its visible part is what it meets there.
  const steps = Math.min((width + height) * 4, Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y))));
  for (let step = 0; step <= steps; step += 1) {
    const x = Math.floor(a.x + (b.x - a.x) * step / steps);
    const y = Math.floor(a.y + (b.y - a.y) * step / steps);
    if (x >= 0 && x < width && y >= 0 && y < height) cover(x, y, a.depth + (b.depth - a.depth) * step / steps);
  }
}
