import type { NamedIcon } from "@/components/ui/icons";
import { removeShapes, type OverlayBounds, type OverlayShape, type SigmaDocument } from "@/features/document";
import { getShapeBounds, isOverlayRichTextShape, START_TEXT_BOX_WIDTH } from "@/features/drawing";
import { REACTION_TEMPLATE } from "@/lib/inline-math-templates";
import { createId } from "@/lib/id";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import type { PlacedPart } from "./tool-state";

/** What an entry of "挿入" can reach when it is chosen. Add to it when a new entry needs more of the note. */
export interface InsertContext {
  /** The note is a whiteboard rather than pages. */
  board: boolean;
  /** Opens the same shape picker as the tool on the bar. */
  chooseShape(): void;
  /**
   * Puts parts on the paper as things of their own, never into the text: their middle at the middle of the paper in
   * sight, or under the boxes with text which lie there, one step of undo. The first is chosen afterwards and its settings
   * are opened, as the editor of the material opens them after a part is placed.
   */
  place(shapes: OverlayShape[]): void;
  /** Puts a part on the paper in the steps of the editor of the material, which begin with its area (`use-placement.ts`). */
  pull(part: PlacedPart): void;
  /** Asks the app for photos: from the library, from the camera, or pages scanned with it. */
  photo(source: "library" | "camera" | "scan"): void;
  /** Asks for the address of a video. */
  video(): void;
  /** Opens the templates of structural formulas, where one is drawn as well. */
  chemistry(): void;
  /** Opens the shelf of materials, or on it only the `apparatus` for experiments. */
  materials(part?: "apparatus"): void;
}
/** One entry of the "挿入" list at the right of the bar. */
export interface InsertItem {
  /** Its picture and its name, which are those of the same entry of the editor of the material (`components/ui/icons.ts`). */
  icon: NamedIcon;
  /** Left out of the list where it cannot be used (for example on a whiteboard). */
  shown?: (context: Pick<InsertContext, "board">) => boolean;
  run: (context: InsertContext) => void;
}

/** The desktop text tool's box with a single inline formula, outside the body. As wide as the formula in it (`useBoxSizes`). */
export function newFormula(id = createId("overlay_shape"), tex = "") {
  const shape = buildInsertShape({ kind: "insert", command: "text" }, { x: 0, y: 0 }, { x: START_TEXT_BOX_WIDTH, y: 0 }, id);
  if (shape?.type !== "text") throw new Error("Expected a text box");
  shape.props.blocks = [{ type: "paragraph", id: createId("p"), children: [
    { type: "mathInline", id: createId("m_inline"), display: "inline", semanticRole: "expression", tex },
  ] }];
  return shape;
}
/** The note without the box of `newFormula`, when nothing was written in it. */
export function withoutBlankFormula(doc: SigmaDocument, id: string): SigmaDocument {
  const all = inkShapes(doc), box = all.find(shape => shape.id === id);
  const blank = box?.type === "text" && box.props.blocks.every(block => block.type === "paragraph"
    && block.children.every(child => !(child.type === "text" ? child.text : child.tex).trim()));
  return blank ? withInkShapes(doc, removeShapes(all, [id])) : doc;
}

/** The top of a box which covers none of the boxes with text on the paper: where it was to be, or right under them. */
export function underText(shapes: readonly OverlayShape[], { x, y, w, h }: OverlayBounds): number {
  const texts = shapes.filter(isOverlayRichTextShape).map(shape => getShapeBounds(shape)).filter(text => text.x < x + w && text.x + text.w > x);
  return texts.toSorted((a, b) => a.y - b.y).reduce((top, text) => text.y < top + h && text.y + text.h > top ? text.y + text.h + GAP_PX : top, y);
}
const GAP_PX = 8;

/**
 * The entries of "挿入", in the order on the screen: photos and files first, then those of the menu "挿入" of the
 * editor of the material in its order (graphs, 3D, apparatus, structures, tables), then the shelf of materials and videos. The
 * button is on the bar only while this list has entries.
 */
export const INSERT_ITEMS: InsertItem[] = [
  { icon: "photos", run: context => context.photo("library") },
  { icon: "camera", run: context => context.photo("camera") },
  { icon: "scan", run: context => context.photo("scan") },
  { icon: "math", run: context => context.place([newFormula()]) },
  { icon: "reaction", run: context => context.place([newFormula(undefined, REACTION_TEMPLATE.tex)]) },
  { icon: "graph", run: context => context.pull("graph") },
  { icon: "graph3d", run: context => context.pull("graph3d") },
  { icon: "apparatus", run: context => context.materials("apparatus") },
  { icon: "chemistry", run: context => context.chemistry() },
  { icon: "table", run: context => context.pull("table") },
  { icon: "variationTable", run: context => context.pull("variation") },
  { icon: "shape", run: context => context.chooseShape() },
  { icon: "material", run: context => context.materials() },
  { icon: "video", run: context => context.video() },
];
