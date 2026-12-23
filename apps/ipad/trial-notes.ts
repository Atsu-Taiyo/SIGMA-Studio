import type { InkPin, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { isInk, isPlainInk, type InkLine } from "@/features/drawing";
import { formatHex6, parseHexColor } from "@/lib/color";
import { inkOpacity } from "@/lib/notebook-ink";
import { withImportedInk } from "@/lib/notebook-ink-import";
import { TEXT_INSET_PX, withoutBreak } from "@/lib/notebook-pages";

/**
 * Notes written by the first builds for testers, 1.0 (1) to 1.0 (12).
 *
 * Those builds named the first block of each sheet in `pageLayout.sections` and kept every stroke as a line with
 * `props.ink`. The settled form of version 2.1 has `pageSection` blocks and `ink` instead (docs/sigma-doc-schema.md),
 * and nothing else reads the first form: the desktop app refuses it. Such a note is turned into the settled form as it
 * is read, before anything checks it, and written that way once it is changed by hand.
 *
 * Nothing drawn is left out. What a stroke was fixed to may be gone, and then it keeps its place on the paper. What
 * the settled form does not take for handwriting stays as an ordinary line: strokes put into the text or drawn in a
 * header, and those given an arrow head, a filling or a rough line.
 */
export function fromTrial(file: unknown): unknown {
  if (!isRecord(file) || !isRecord(file.pageLayout) || !Array.isArray(file.content)) return file;
  const { sections, ...layout } = file.pageLayout;
  const regions = [layout, layout.header, layout.footer];
  if (sections === undefined && !regions.some(region => shapesOf(region).some(isInk))) return file;
  // The form is not checked yet: what is wrong in it is refused right after this, as in any other file.
  const doc = { ...file, pageLayout: layout } as unknown as SigmaDocument;
  for (const key of ["header", "footer"] as const) {
    if (shapesOf(layout[key]).some(isInk)) doc.pageLayout = { ...doc.pageLayout!, [key]: withShapes(layout[key], shape => isInk(shape) ? asLine(shape) : shape) };
  }
  const content = sheets(doc, Array.isArray(sections) ? sections.filter(isRecord) : []);
  const cut: SigmaDocument = { ...doc, content };
  if (content.some(isPageSection)) cut.version = requiredSigmaDocVersion(cut);
  if (content !== doc.content) cut.pageLayout = keepOnPaper(doc.pageLayout, new Set(content.flatMap((block, i) => i > 1 && isPageSection(content[i - 1]) ? [block.id] : [])));
  const shapes = shapesOf(cut.pageLayout);
  if (!shapes.some(isInk)) return cut;
  const groups = new Set(shapes.flatMap(shape => shape.type === "group" ? [shape.id] : []));
  const papers = new Set(cut.content.flatMap(block => isPageSection(block) ? [block.id] : []));
  const board = layout.preset === "whiteboard", seen = new Set<string>();
  const lines = shapes.map((shape, i) => {
    if (!isInk(shape)) return shape;
    const line = asInk(shape, pin => pin.type === "figure" ? !groups.has(pin.shapeId) : !board && (pin.type !== "sheet" || papers.has(pin.sectionId)));
    // Two strokes of the same name cannot be told apart.
    const named = seen.has(line.id) ? { ...line, id: `${line.id}_${i}` } : line;
    seen.add(named.id);
    return named;
  });
  // The names of the chunks come from the note, so that it is the same each time it is read.
  return withImportedInk(cut, lines, lines.map((_, i) => `ink_chunk_${cut.docId}_${i}`));
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function shapesOf(region: unknown): OverlayShape[] {
  const overlay = isRecord(region) ? region.overlay : undefined, snapshot = isRecord(overlay) ? overlay.overlaySnapshot : undefined;
  return isRecord(snapshot) && Array.isArray(snapshot.shapes) ? snapshot.shapes.filter(shape => isRecord(shape) && isRecord(shape.props)) as unknown as OverlayShape[] : [];
}

function withShapes(region: unknown, change: (shape: OverlayShape) => OverlayShape) {
  const held = region as { overlay: { overlaySnapshot: Json } };
  return { ...held, overlay: { ...held.overlay, overlaySnapshot: { ...held.overlay.overlaySnapshot, shapes: shapesOf(region).map(change) } } };
}

/** The body with the start of each sheet in it. The break which began a sheet is said by that start now. */
function sheets(doc: SigmaDocument, sections: Json[]): SigmaBlock[] {
  const { content } = doc;
  if (content.some(isPageSection) || doc.pageLayout?.preset === "whiteboard") return content;
  const [first, ...others] = sections;
  // A note whose pages nobody had changed was one sheet with this name. Its pages were counted from the first one.
  const whole = "page_section_" + doc.docId;
  if (!first && !JSON.stringify(doc.pageLayout).includes(JSON.stringify(whole))) return content;
  const start = ({ id, background }: Json) => ({ type: "pageSection", id, ...(background !== undefined && { background }) }) as SigmaBlock;
  const starts = new Map(others.map(section => [section.startBlockId, section]));
  return [start(first ?? { id: whole }), ...content.flatMap((block, i) => {
    const section = i ? starts.get(block.id) : undefined;
    if (!section) return [block];
    starts.delete(block.id);
    return [start(section), withoutBreak(block)];
  })];
}

/**
 * The text of a sheet after the first one began at the very top of the paper, and starts a little lower now. What was
 * laid on the paper there, as the page of a PDF or a box from Goodnotes, is held by the first block and stays.
 */
function keepOnPaper(layout: SigmaDocument["pageLayout"], first: ReadonlySet<string>): SigmaDocument["pageLayout"] {
  const higher = (shape: OverlayShape): OverlayShape => {
    const { anchor } = shape;
    return anchor?.type === "block" && anchor.reserveSpace === false && first.has(anchor.blockId)
      ? { ...shape, anchor: { ...anchor, dy: anchor.dy - TEXT_INSET_PX } } : shape;
  };
  return shapesOf(layout).some(shape => higher(shape) !== shape) ? withShapes(layout, higher) as SigmaDocument["pageLayout"] : layout;
}

/** The stroke as an ordinary line, where it was drawn. */
function asLine(shape: InkLine): OverlayShape {
  const { ink: _ink, ...props } = shape.props;
  return { ...shape, props };
}

/** The stroke as the settled form takes it. */
function asInk(shape: InkLine, holds: (pin: InkPin) => boolean): OverlayShape {
  const { ink, points, color, strokeOpacity } = shape.props, pin = pinOf(ink.pin);
  const { anchor, ...line } = shape;
  // Handwriting put into the text is a figure there. A pin says more than an anchor.
  if (!isPlainInk(shape) || (anchor && !pin) || !fits(shape)) return asLine(shape);
  const parsed = parseHexColor(color);
  // How much shows through is a matter of the pen now. A stroke of another strength, as from Goodnotes, says so on its layer.
  const strength = isFiniteNumber(strokeOpacity) ? Math.min(1, strokeOpacity / inkOpacity(ink.brush)) : 1;
  return {
    ...line,
    ...(strength < .99 && { opacity: Math.round((shape.opacity ?? 1) * strength * 1000) / 1000 }),
    props: {
      ...line.props, color: parsed ? formatHex6(parsed.rgb) : "#000000",
      ink: { brush: ink.brush, width: ink.width, ...(pin && holds(pin) && { pin }), ...(ink.samples && ink.samples.length >= points.length * 4 && { samples: ink.samples }) },
    },
  };
}

const PENS = new Set(["pen", "pencil", "fountain", "highlighter", "tape"]);
/** The points of a stroke are packed into one value (`features/drawing/ink-data.ts`), which has its limits. */
function fits({ x, y, props: { ink, points } }: InkLine): boolean {
  const within = (value: number) => Number.isFinite(value) && Math.abs(value) < 1e8;
  return PENS.has(ink.brush) && ink.width > 0 && ink.width <= 256 && points.length > 0 && points.length < 65_536
    && points.every(point => within(x + point.x) && within(y + point.y));
}

/** What the stroke is fixed to, or nothing when that cannot be read. */
function pinOf(value: unknown): InkPin | undefined {
  if (!isRecord(value)) return;
  const { type, blockId, mathInlineId, shapeId, sectionId, offset, leaf, dx, dy, rx, ry, edge } = value;
  const named = (id: unknown): id is string => typeof id === "string" && !!id;
  const counted = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  const moved = isFiniteNumber(dx) && isFiniteNumber(dy), within = isFiniteNumber(rx) && isFiniteNumber(ry);
  if (type === "text" && named(blockId) && counted(offset) && moved) return { type, blockId, offset, dx, dy, ...(edge === true && { edge }) };
  if (type === "formula" && named(mathInlineId) && within) return { type, mathInlineId, rx, ry };
  if (type === "figure" && named(shapeId) && within) return { type, shapeId, rx, ry };
  if (type === "sheet" && named(sectionId) && counted(leaf) && moved) return { type, sectionId, leaf, dx, dy };
}
