import { findApparatus } from "@/features/apparatus/catalog";

export function titrationShapes(blockId: string, x: number, y: number) {
  const { shapes } = findApparatus("titration")!.content.overlaySnapshot;
  return shapes.map(shape => ({
    ...shape, anchor: { type: "block" as const, blockId,
      dx: shape.x - shapes[0].x + x, dy: shape.y - shapes[0].y + y },
  }));
}
