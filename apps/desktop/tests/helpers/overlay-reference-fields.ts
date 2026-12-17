import type { OverlayLineShape } from "../../src/features/document/overlay-model";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `overlay-model.ts` の、図形 ID を値に持つ欄 (図形自身の `id` は除く)。図形への固定は `anchor.shapeId`。
 *
 * 図形どうしの参照を表にした検査 (流す形・ビューア) は、表の行とこれを突き合わせる。図形のモデルに参照を
 * 足して表に載せないと落ちるので、新しい参照が流す形や `visibleParts` で紙面と同じになるかを確かめ忘れない。
 */
export function shapeReferenceFieldsInOverlayModel(): string[] {
  // happy-dom の環境では `URL` が差し替わるので、パスは node の関数で組む。
  const modelPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/features/document/overlay-model.ts");
  const source = readFileSync(modelPath, "utf8");
  const fields = new Set<string>();
  for (const declaration of source.split(/[;\n]/u)) {
    for (const match of declaration.matchAll(/(\w+)\??:\s*([^;{}]*?(?:OverlayShapeId|OverlayConnection))/gu)) {
      const [, name] = match;
      if (name === "id") continue;
      fields.add(name === "shapeId" ? "anchor.shapeId" : name);
    }
  }
  return [...fields].sort();
}

/** Attach one end at the target's top left. Across paragraphs keep the last measured position
 * (the print fixture places the second paragraph 1000px below the first). */
export function connectedLine(field: "startConnection" | "endConnection", otherParagraph: boolean): OverlayLineShape {
  const attached = { x: -180, y: otherParagraph ? 900 : -100 };
  const free = { x: 0, y: 0 };
  return {
    id: "referrer", type: "line", x: 210, y: 120, anchor: { type: "block", blockId: "p_a", dx: 210, dy: 120 },
    props: {
      points: field === "startConnection" ? [attached, free] : [free, attached],
      [field]: { shapeId: "target", rx: 0, ry: 0 },
      closed: false, dash: "solid", color: "black", size: "m",
    },
  };
}
