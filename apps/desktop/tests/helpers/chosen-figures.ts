import { chartInsertForTable } from "@/components/editor/overlay-canvas/chart-shape-edits";
import { buildInsertShape } from "@/components/editor/overlay-canvas/shapes/create-shape";
import { TABLE_CLICK_CELL } from "@/components/editor/overlay-canvas/shapes/table";
import type { OverlayAsset, OverlayPoint, OverlayShape, OverlayTableShape } from "@/features/document";
import { methanol } from "./chemistry";

/**
 * Figures of every kind on one page, and what is chosen of them. The editor of the material and a note on the iPad show
 * the same frame and the same handles around each choice: `notebook/same-selection.test.tsx` compares what both of them
 * put on the page, and `apps/ipad/tests/browser/same-selection.spec.ts` what the browser makes of it.
 */
type Command = Parameters<typeof buildInsertShape>[0]["command"];
const made = (command: Command, id: string, x: number, y: number, w: number, h: number, more: Partial<OverlayShape> = {}) =>
  ({ ...buildInsertShape({ kind: "insert", command, ...(command === "table" && { tableCellSize: TABLE_CLICK_CELL }) }, { x, y }, { x: x + w, y: y + h }, id)!, ...more }) as OverlayShape;
const PEN = { color: "#1f2937", labelColor: "#1f2937", dash: "solid", size: "m" } as const;
const lined = (id: string, x: number, y: number, points: OverlayPoint[]) => ({ id, type: "line", x, y, rotation: 0,
  props: { kind: "polyline", points, closed: false, fill: "none", arrowheadStart: "none", arrowheadEnd: "none", ...PEN } }) as OverlayShape;

const picture = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" width="160" height="120"><rect width="160" height="120" fill="#ccd"/></svg>');
export const FIGURE_ASSETS = { picture: { id: "picture", type: "image", props: { w: 160, h: 120, name: "図", isAnimated: false, fileSize: 200, mimeType: "image/svg+xml", src: picture } } } as unknown as Record<string, OverlayAsset>;
const table = made("table", "table", 560, 290, 0, 0) as OverlayTableShape;
export const FIGURES: OverlayShape[] = [
  made("rectangle", "rectangle", 60, 110, 180, 110), made("rectangle", "turned", 320, 120, 170, 90, { rotation: Math.PI / 7 }), lined("line", 560, 110, [{ x: 0, y: 0 }, { x: 80, y: 100 }, { x: 180, y: 40 }]),
  made("callout", "callout", 60, 300, 180, 90), { id: "image", type: "image", x: 320, y: 290, rotation: 0, props: { assetId: "picture", w: 160, h: 120 } } as OverlayShape, table,
  made("graph", "graph", 60, 480, 180, 140), made("prism4", "solid", 320, 480, 150, 150), made("rectangle", "locked", 560, 480, 160, 110, { locked: true }),
  made("arc", "arc", 60, 690, 120, 120), made("graph3d", "scene", 320, 690, 180, 160),
  { id: "text", type: "text", x: 560, y: 690, rotation: 0, props: { w: 170, h: 16, color: PEN.color, size: "m", blocks: [{ type: "paragraph", id: "p_text", children: [{ type: "text", text: "図の中の文字" }] }] } } as OverlayShape,
  made("rectangle", "small", 560, 780, 30, 30), made("rectangle", "tiny", 660, 786, 18, 18),
  { ...methanol, id: "structure", x: 560, y: 826 }, buildInsertShape(chartInsertForTable(table, { width: 794, height: 1123 }).tool, { x: 560, y: 900 }, { x: 740, y: 1020 }, "chart")!,
  made("rectangle", "one", 60, 940, 120, 80), made("ellipse", "two", 230, 960, 110, 90, { rotation: .4 }), lined("three", 380, 950, [{ x: 0, y: 0 }, { x: 110, y: 70 }]),
];
/** What is chosen, by the figures in it. `crop`: the picture or the graph is being cut. `edge`: the line of the solid which is chosen by itself. */
export interface Choice { ids: string[]; crop?: boolean; edge?: number }
export const CHOICES: Record<string, Choice> = {
  ...Object.fromEntries(FIGURES.slice(0, -3).map(({ id }) => [id, { ids: [id] }])),
  several: { ids: ["one", "two", "three"] },
  "an edge of a solid": { ids: ["solid"], edge: 9 },
  "a picture being cut": { ids: ["image"], crop: true },
  "a graph being cut": { ids: ["graph"], crop: true },
};
