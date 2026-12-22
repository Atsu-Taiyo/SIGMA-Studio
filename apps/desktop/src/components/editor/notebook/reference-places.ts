import type { SigmaDocument } from "@/features/document";
import { inkShapes } from "@/features/drawing";
import { parseShareLink } from "@/features/collaboration/model/share-link";
import { inkMembers, safeWebUrl, type ReferencePlace, type ReferenceInput } from "@/lib/object-references";
import { notebookSections } from "@/lib/notebook";
import { findBlockElement } from "../page-canvas/comment-geometry";
import type { Area } from "./figures";
import { notebookHost, sendToTablet } from "./host";
import { canvasSpace, resolveCanvasFigures, resolveCanvasInk } from "./ink-geometry";
import { shapesArea } from "./use-selection";

/** A place copied with “Copy this place”. It stays for the next note as well, as copied figures do. */
export interface CopiedPlace { docId: string; title?: string; place: ReferencePlace; label?: string; row: ReferenceInput }
let copiedPlace: Omit<CopiedPlace, "row"> | undefined;

export function copyPlace(doc: SigmaDocument, place: ReferencePlace, label?: string) {
  copiedPlace = { docId: doc.docId, title: doc.metadata.title, place, ...(label && { label }) };
}
/** The copied place as a row of `doc`: in another note it names the note it is in. */
export function copiedPlaceFor(doc: SigmaDocument): CopiedPlace | undefined {
  if (!copiedPlace) return;
  const { docId, title, place, label } = copiedPlace;
  const row: ReferenceInput = { kind: "place", ...place, ...(label && { label }), ...(docId !== doc.docId && { note: docId, ...(title && { noteTitle: title }) }) };
  return { ...copiedPlace, row };
}
export const forgetCopiedPlace = () => { copiedPlace = undefined; };

/** A link that was copied elsewhere, as a reference: a web page, or a place of a shared note. */
export function rowFromLink(value: string): ReferenceInput | undefined {
  const web = safeWebUrl(value);
  if (web) return { kind: "url", url: web };
  const shared = parseShareLink(value);
  if (!shared || shared.target.kind !== "document" || shared.token) return;
  const note = `catalog_${shared.target.catalogNodeId}`, at = shared.location;
  const place: ReferencePlace = at?.type === "overlayShape" && at.shapeIds.length === 1 ? { shapeId: at.shapeIds[0] }
    : at?.type === "block" || at?.type === "inlineMath" ? { blockId: at.blockId } : {};
  return { kind: "place", note, ...place };
}

/** Where a place of this note is drawn now. */
export function areaOfPlace(canvas: HTMLElement, doc: SigmaDocument, place: ReferencePlace): { area: Area; shapeIds: string[] } | undefined {
  const space = canvasSpace(canvas);
  const ids = place.shapeId ? [place.shapeId] : place.ink ? inkMembers(doc, place.ink) : [];
  if (ids.length) {
    const wanted = new Set(ids), shapes = inkShapes(doc).filter(s => wanted.has(s.id));
    const area = shapesArea(resolveCanvasFigures(canvas, resolveCanvasInk(canvas, shapes, notebookSections(doc)), wanted));
    return area && { area, shapeIds: shapes.map(s => s.id) };
  }
  const blockId = place.blockId ?? notebookSections(doc).find(s => s.id === place.sectionId)?.startBlockId;
  const element = blockId ? findBlockElement(canvas, blockId) : null;
  if (!element) return;
  const box = space.box(element.getBoundingClientRect());
  return { area: { left: box.x, top: box.y, width: box.w, height: place.sectionId ? 1 : box.h }, shapeIds: [] };
}

/** Where the page was before going to a reference. One press goes back there. */
export interface BackPoint { docId: string; top: number; left: number }
const scrollerOf = (canvas: HTMLElement) => canvas.closest<HTMLElement>(".editor-canvas");
export function hereNow(canvas: HTMLElement, doc: SigmaDocument): BackPoint | undefined {
  const scroller = scrollerOf(canvas);
  return scroller ? { docId: doc.docId, top: scroller.scrollTop, left: scroller.scrollLeft } : undefined;
}
export function scrollBack(canvas: HTMLElement, point: BackPoint) {
  scrollerOf(canvas)?.scrollTo({ top: point.top, left: point.left, behavior: "smooth" });
}
/** Bring `area` to the middle of the screen. */
export function scrollToArea(canvas: HTMLElement, area: Area) {
  const scroller = scrollerOf(canvas);
  if (!scroller) return;
  const { screen, scale } = canvasSpace(canvas), view = scroller.getBoundingClientRect();
  const at = screen({ x: area.left + area.width / 2, y: area.top });
  const top = at.y - view.top - Math.min(view.height / 3, Math.max(0, view.height / 2 - area.height * scale / 2));
  scroller.scrollBy({ top, left: at.x - view.left - view.width / 2, behavior: "smooth" });
}

/** Another note is opened first. When it is open, it shows the place, or goes back to where it was. */
export type NoteTarget = { place: ReferencePlace } | { scroll: BackPoint };
let waiting: { docId: string; target: NoteTarget; back?: BackPoint } | undefined;
export function openNote(note: string, target: NoteTarget, back?: BackPoint) {
  waiting = { docId: note, target, back };
  window.dispatchEvent(new CustomEvent("sigma-open-note", { detail: { note } }));
}
/** What to show in `doc`, now that it is open, and where to go back to from there. */
export function takeWaitingPlace(doc: SigmaDocument): { target: NoteTarget; back?: BackPoint } | undefined {
  if (waiting?.docId !== doc.docId) return;
  const found = waiting;
  waiting = undefined;
  return found;
}
/** A shared note was opened for `note` (`catalog_…`): its document is `docId`. */
export function noteOpenedAs(note: string, docId: string) {
  if (waiting?.docId === note) waiting = { ...waiting, docId };
}
/** The note could not be opened. */
export function forgetWaitingNote(note: string) {
  if (waiting?.docId === note) waiting = undefined;
}

export function openWebPage(url: string) {
  const safe = safeWebUrl(url);
  if (!safe) return;
  if (notebookHost()) sendToTablet({ action: "reference", operation: "link", id: safe });
  else window.open(safe, "_blank", "noopener,noreferrer");
}
