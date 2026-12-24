import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OverlayPoint, OverlayShape, SigmaDocument } from "@/features/document";
import { getPageMetrics } from "@/features/document/application/page-layout";
import { hitTestSolidEdgeAtPagePoint, inkPoint, isInk, isOverlayRichTextShape, isSolidShape, resolveConnectorEndpoints, type InkLine } from "@/features/drawing";
import { getRenderableShapesInVisualStackOrder } from "@/features/rendering/core";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { createId } from "@/lib/id";
import { notebookSections } from "@/lib/notebook";
import { addShapes } from "@/lib/notebook-pages";
import { copyReferences, referencesToCopy, type CopiedReferences } from "@/lib/object-references";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { copyVideos, videosToCopy, type VideoRow } from "@/lib/notebook-video";
import { chartInsertForTable } from "../overlay-canvas/chart-shape-edits";
import { isShapeLockedInTree, normalizeOverlayGroups } from "../overlay-canvas/grouping";
import { pickOnSurface } from "../overlay-canvas/pick-shape-at-point";
import { placementArea, selectionBox } from "../overlay-canvas/figure-placement";
import type { PreparedOverlayPaste } from "../overlay-canvas/paste-shapes";
import { unlockVisibleShape } from "../overlay-canvas/selection-command-model";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { actOnFigures, chosenUnits, lockedFigures, movesFigures, type FigureRequest } from "./figure-actions";
import { isFigure, lassoTakes, shapesArea, shiftFigure, withGroups, withoutShapes, type Area, type Figure } from "./figures";
import { applyReshaping, type Reshaping } from "./grips";
import { anchorInk, canvasSpace, isMarker, resolveCanvasFigures, resolveCanvasInk, strokesAround } from "./ink-geometry";
import { onePhoto } from "./photos";
import { withLines } from "./snap";
import { fittedBox, followsItsText } from "./text-format";
import { textBoxRoom } from "./use-text-boxes";

type Commit = (change: (doc: SigmaDocument) => SigmaDocument, options?: { coalesce: true } | { historyGroup: string }) => boolean;
type Asset = Parameters<typeof createOverlayClipboardPayload>[1][string];

/** What was copied in this app. It stays for the next note as well. */
let copied: { payload: ReturnType<typeof createOverlayClipboardPayload>; area: Area; references?: CopiedReferences; videos: Readonly<Record<string, VideoRow>> } | undefined;
export const hasCopied = () => !!copied;

interface Chosen {
  ids: readonly string[];
  /** What the lasso went around, until something in it is changed. */
  region?: Area & { polygon?: readonly OverlayPoint[] };
  /** Where the figures are drawn, from when they were chosen or changed, and what a line among them is joined to. Ink which hangs on something is stored where it was written. */
  places: ReadonlyMap<string, OverlayPoint>;
  /** A finger chose it, to move it and to size it. The pencil goes on writing (`loose` in `useInkGestures`). */
  byFinger?: boolean;
  /** An edge of the one solid which is chosen (`takeEdge`). */
  edge?: number;
}
const NOTHING: Chosen = { ids: [], places: new Map() };
const DUPLICATE_PX = 24;
/** So near a line of a solid a tap takes that edge. The pen needs as little as the pointer in the editor of the material. */
const EDGE_PX = { touch: 12, pen: 6 };
const placesOf = (shapes: readonly OverlayShape[]) => new Map(shapes.map(s => [s.id, { x: s.x, y: s.y }]));

/** The editor hangs a figure without an anchor on the text next to it, as when it is dragged there. */
function free<T extends OverlayShape>(shape: T): T {
  if (!shape.anchor || shape.anchor.type === "shape" || isInk(shape)) return shape;
  const next = { ...shape };
  delete next.anchor;
  return next;
}

/** Ink and figures which were chosen together, and all that is done with them. Each is one step of undo. */
export function useSelection({ canvas, doc, board, paperOnly, commit, allInk, photos = false }: {
  canvas: HTMLElement | null; doc: SigmaDocument; board: boolean;
  /** Photos are chosen in their own frame (on the tablet). */
  photos?: boolean;
  /** Ink is fixed to the paper, and not to the text next to it. */
  paperOnly: boolean;
  commit: Commit;
  /** The ink on the page, that written a moment ago included. */
  allInk(): InkLine[];
}) {
  const [{ ids, region, places, byFinger = false, edge: taken }, set] = useState<Chosen>(NOTHING);
  const chosenIds = useMemo(() => new Set(ids), [ids]);
  const assets = (doc.pageLayout?.overlay?.overlaySnapshot?.assets ?? {}) as Record<string, Asset>;
  const chosen = useMemo(() => {
    if (!ids.length) return [];
    const all = inkShapes(doc), near = withLines(all, chosenIds);
    return resolveConnectorEndpoints(all.filter(s => near.has(s.id)).map(s => {
      const at = places.get(s.id);
      return at && (at.x !== s.x || at.y !== s.y) ? { ...s, ...at } : s;
    })).filter(s => chosenIds.has(s.id));
  }, [doc, ids.length, chosenIds, places]);
  /** The frame lies around what was chosen, also when the lasso went around more. Where it took nothing, around all it went around. */
  const area = useMemo(() => shapesArea(chosen) ?? region, [region, chosen]);
  /** A locked figure is chosen to be copied or unlocked, and stays where and as it is. */
  const locked = useMemo(() => {
    const units = chosenUnits(chosen, chosenIds);
    return units.length > 0 && units.every(s => isShapeLockedInTree(chosen, s));
  }, [chosen, chosenIds]);
  const solid = !locked && chosen.length === 1 && isSolidShape(chosen[0]) ? chosen[0] : undefined;
  /** The edge which is styled by itself, in the words of the editor of the material. */
  const edge = solid && taken !== undefined ? { shapeId: solid.id, index: taken } : undefined;
  /** What goes along on the page while it is dragged: labels and ink which hang on a figure. */
  const moving = useMemo(() => {
    if (!ids.length || locked) return [];
    const all = inkShapes(doc), goes = new Set(ids);
    for (let before = 0; before !== goes.size;) {
      before = goes.size;
      for (const s of all) {
        const pin = isInk(s) ? s.props.ink.pin : undefined;
        if ((s.anchor?.type === "shape" && goes.has(s.anchor.shapeId)) || (pin?.type === "figure" && goes.has(pin.shapeId))) goes.add(s.id);
      }
    }
    return Array.from(goes);
  }, [doc, ids, locked]);

  /** Where shapes are drawn now. */
  const drawn = (d: SigmaDocument, shapes: OverlayShape[], of: ReadonlySet<string>) => canvas
    ? resolveCanvasFigures(canvas, resolveCanvasInk(canvas, shapes, notebookSections(d)), of) : shapes;
  /** All that is seen besides handwriting, where it is drawn now, what is in front last. */
  const standing = () => {
    const all = getRenderableShapesInVisualStackOrder(inkShapes(doc).filter(s => !isInk(s)));
    return drawn(doc, all, new Set(all.map(s => s.id)));
  };
  /** Some of the figures where they are drawn now, those in front last. */
  const inOrder = (some: (all: OverlayShape[]) => OverlayShape[]): Figure[] => {
    const all = inkShapes(doc).filter(s => !isInk(s)), of = new Map(some(all).map(s => [s.id, s]));
    return drawn(doc, getRenderableShapesInVisualStackOrder(all).flatMap(s => of.get(s.id) ?? []), new Set(of.keys())).filter(isFigure);
  };
  const figures = () => inOrder(all => all.filter(s => isFigure(s) && !(s.parentId && isShapeLockedInTree(all, s))));
  /** What a press looks through, one after the other: a locked figure is taken only where there is no other. */
  const takeable = () => [figures(), inOrder(all => lockedFigures(all, getPageMetrics(doc.pageLayout).page))];
  const choose = (next: Iterable<string>, around?: Chosen["region"], finger = false) => {
    const taken = withGroups(inkShapes(doc), next), of = new Set(taken), near = withLines(inkShapes(doc), of);
    const places = placesOf(drawn(doc, inkShapes(doc).filter(s => near.has(s.id)), near));
    // What is chosen once more, as after its text was edited, stays the finger's, and an edge of it stays chosen.
    set(now => {
      const same = now.ids.length === of.size && now.ids.every(id => of.has(id));
      return { ids: taken, region: around, places, byFinger: finger || (now.byFinger && same), edge: same && !around ? now.edge : undefined };
    });
  };
  /** The figure which a press takes, judged as in the editor of the material. Handwriting is never taken. */
  const at = (point: OverlayPoint, pointerType: string, among: readonly (readonly Figure[])[] = takeable(), eligible?: (shape: OverlayShape) => boolean): Figure | undefined => {
    if (!canvas) return;
    const space = canvasSpace(canvas);
    for (const some of among) {
      const hit = pickOnSurface(canvas, some.slice().reverse(), point, space.screen(point), { pointerType, includeInk: false, scale: space.scale, eligible });
      if (hit && isFigure(hit)) return hit;
    }
  };
  const clear = () => set(now => now === NOTHING ? now : NOTHING);
  const edgeAt = (point: OverlayPoint, pointerType: string): number | undefined => solid && canvas
    ? hitTestSolidEdgeAtPagePoint(solid, point, EDGE_PX[pointerType === "touch" ? "touch" : "pen"] / canvasSpace(canvas).scale) ?? undefined : undefined;
  /**
   * A tap on a line of the solid which is chosen takes that edge, as in the editor of the material: the kind and the
   * width of a line are then given to it alone. Beside the lines the whole solid is taken again.
   */
  const takeEdge = (point: OverlayPoint, pointerType: string): boolean => {
    const index = edgeAt(point, pointerType);
    if (!solid || (index === undefined && !edge)) return false;
    set(now => ({ ...now, edge: index }));
    return true;
  };
  /** A step back or forward comes. What is still there after it is chosen again, where it is drawn then. */
  const again = useRef(false);
  useLayoutEffect(() => {
    if (!again.current) return;
    again.current = false;
    const there = new Set(inkShapes(doc).map(s => s.id));
    choose(ids.filter(id => there.has(id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only the step itself, which is another note.
  }, [doc]);

  /** Give ink the owner of the place where it is now. The parts of one drawing get the same one. */
  const reposition = (strokes: readonly InkLine[], others: OverlayShape[], fixed = paperOnly): InkLine[] => {
    if (board || !canvas) return strokes.slice();
    const sections = notebookSections(doc), placed: InkLine[] = [];
    for (const s of strokes) {
      const points = s.props.points.map(p => inkPoint(s, p));
      const pin = anchorInk(canvas, points, sections, { fixed, marker: isMarker(s.props.ink.brush),
        around: fixed ? [] : [...placed, ...strokesAround(canvas, points, others, sections)] });
      placed.push({ ...s, anchor: undefined, props: { ...s.props, ink: { ...s.props.ink, pin } } });
    }
    return placed;
  };
  /** Ink which hangs on a figure of the same change goes on hanging on it. All else belongs to what is next to it now. */
  const settle = (shapes: readonly OverlayShape[], others: OverlayShape[], fixed?: boolean): OverlayShape[] => {
    const own = new Set(shapes.map(s => s.id));
    const loose = shapes.filter(isInk).filter(({ props: { ink: { pin } } }) => fixed !== undefined || pin?.type !== "figure" || !own.has(pin.shapeId));
    const placed = new Map(reposition(loose, others, fixed).map(s => [s.id, s]));
    return shapes.map(s => placed.get(s.id) ?? free(s));
  };
  /** Change all that is chosen at once. `move`: it is in another place or has another size afterwards. */
  const change = (by: (shape: OverlayShape) => OverlayShape, { move = false, fixed }: { move?: boolean; fixed?: boolean } = {}) => {
    if (locked) return;
    let after: OverlayShape[] = [];
    const done = commit(d => {
      const near = withLines(inkShapes(d), chosenIds), all = drawn(d, inkShapes(d), near);
      let next = all.filter(s => chosenIds.has(s.id)).map(by);
      if (move || fixed !== undefined) next = settle(next, all.filter(s => !chosenIds.has(s.id)), fixed);
      const changed = new Map(next.map(s => [s.id, s]));
      const together = all.map(s => changed.get(s.id) ?? s);
      // Lines which are joined to a figure go along with it, and a group lies around its members.
      const shapes = next.some(s => s.type === "group") ? normalizeOverlayGroups(together) : resolveConnectorEndpoints(together);
      after = shapes.filter(s => near.has(s.id));
      return withInkShapes(d, shapes);
    });
    if (done) set(now => ({ ...now, places: placesOf(after), region: move ? undefined : now.region }));
  };
  /** Copies which are new on the paper, each hanging on what it lies next to. On a board nothing hangs on text, and what is written there has no owner. */
  const settleCopies = (copies: readonly OverlayShape[]): OverlayShape[] => board
    ? copies.map(s => free(isInk(s) ? { ...s, props: { ...s.props, ink: { ...s.props.ink, pin: undefined } } } : s))
    : settle(copies, inkShapes(doc));
  /** Copies of shapes, with everything which belongs together among them. */
  const add = (payload: ReturnType<typeof createOverlayClipboardPayload>, offset: OverlayPoint, { references, videos }: { references?: CopiedReferences; videos: Readonly<Record<string, VideoRow>> }) => {
    const { shapes, assets, shapeIds } = cloneOverlayShapesForPaste(payload, offset, { dropBlockAnchors: payload.sourceDocId !== doc.docId });
    const placed = settleCopies(shapes);
    // The copies have the references and the videos of what they were copied from.
    commit(d => copyVideos(copyReferences(addShapes(d, placed, assets), references, shapeIds), videos, shapeIds));
    set(now => ({ ids: placed.map(s => s.id), places: placesOf(placed), byFinger: now.byFinger }));
  };
  const payload = () => createOverlayClipboardPayload(locked ? chosen.map(unlockVisibleShape) : chosen, assets, doc.docId);
  /** Asked before one box with text is changed. Afterwards it becomes as high as its lines are then, in the same step of undo. */
  const following = (asText = false) => {
    const [box] = chosen, follow = canvas && (asText || chosen.length === 1) && isOverlayRichTextShape(box) ? followsItsText(canvas, box, asText) : undefined;
    return () => follow?.(size => commit(d => fittedBox(d, new Map([[box.id, size]]), x => board ? Infinity : textBoxRoom(x, d.pageLayout)), { coalesce: true }));
  };
  /** What the editor of the material does with figures, done to those which are chosen (`figure-actions.ts`). */
  const act = (request: FigureRequest) => {
    const follow = request.type === "text" || request.type === "place" ? following(request.type === "text") : undefined;
    let result: ReturnType<typeof actOnFigures> = { shapes: [] };
    const done = commit(d => {
      const all = drawn(d, inkShapes(d), withLines(inkShapes(d), chosenIds));
      result = actOnFigures(all, chosenIds, request, edge);
      if (!movesFigures(request)) return withInkShapes(d, result.shapes);
      const before = new Set(all);
      // A line which only follows the figure it is joined to goes on hanging where it does.
      const settled = new Map(settle(result.shapes.filter(s => !before.has(s) && chosenIds.has(s.id)), result.shapes.filter(s => before.has(s))).map(s => [s.id, s]));
      return withInkShapes(d, result.shapes.map(s => settled.get(s.id) ?? s));
    }, request.type === "graphCrop" ? { historyGroup: request.group } : request.type === "place" && request.more ? { coalesce: true } : undefined);
    if (!done) return;
    follow?.();
    const { shapes, ids: units } = result, stays = ["text", "style", "arrange", "kind"].includes(request.type);
    const next = units && [...withGroups(shapes, units), ...shapes.filter(s => isInk(s) && chosenIds.has(s.id)).map(s => s.id)];
    set(now => ({ ids: next ?? now.ids, places: placesOf(shapes), region: stays ? now.region : undefined, byFinger: now.byFinger, edge: request.type === "kind" ? undefined : now.edge }));
  };

  /** What the editor of the material makes of one figure and the pictures of the note. It stays chosen. */
  const remake = (id: string, by: (shapes: OverlayShape[], assets: Record<string, Asset>) => { shapes: OverlayShape[]; assets: Record<string, Asset> }) => {
    let made: ReturnType<typeof by> = { shapes: [], assets: {} };
    const done = commit(d => {
      const all = drawn(d, inkShapes(d), new Set([id]));
      if (!all.some(s => s.id === id)) return d;
      made = by(all, (d.pageLayout?.overlay?.overlaySnapshot?.assets ?? {}) as Record<string, Asset>);
      const next = withInkShapes(d, made.shapes), overlay = next.pageLayout!.overlay!;
      return { ...next, pageLayout: { ...next.pageLayout!, overlay: { ...overlay, overlaySnapshot: { ...overlay.overlaySnapshot!, assets: made.assets } } } };
    });
    if (done) set({ ids: withGroups(made.shapes, [id]), places: placesOf(made.shapes) });
    return done;
  };

  return {
    chosen, chosenIds, locked, moving, area, region, byFinger, edge, assets, figures, takeable, standing, at, choose, clear, takeEdge, change, act, remake,
    /** A chart of the table which is chosen, as the editor of the material makes it. It is chosen instead of the table. */
    chart() {
      const [table] = chosen;
      if (chosen.length !== 1 || table.type !== "tableShape" || !canvas) return;
      const { tool, start, end } = chartInsertForTable(table, { width: canvas.offsetWidth, height: canvas.offsetHeight });
      const made = buildInsertShape(tool, start, end, createId("overlay_shape"));
      if (made && commit(d => addShapes(d, [made], {}))) set({ ids: [made.id], places: placesOf([made]) });
    },
    /** The edge which a tap there would take, where no other figure lies over it. Left out when no solid is chosen by itself. */
    edgeUnder: solid && ((point: OverlayPoint, pointerType: string) => {
      const index = edgeAt(point, pointerType), over = index === undefined ? undefined : at(point, pointerType);
      return over && over.id !== solid.id ? undefined : index;
    }),
    /** Everything on the page, where it is drawn now. */
    onPage: () => drawn(doc, inkShapes(doc), new Set(inkShapes(doc).map(s => s.id))),
    /** The sheet these figures lie on, from whose edges numbers are measured. A board has none. */
    sheetOf(shapes: OverlayShape[]) {
      if (board || !canvas) return;
      const { stride } = canvasSpace(canvas), page = Math.max(0, Math.floor((selectionBox(shapes).y + .5) / stride));
      return placementArea(getPageMetrics(doc.pageLayout), { x: 0, y: page * stride });
    },
    /** What the line of the lasso takes. `polygon` is left out for a rectangle, which needs no picture of its own. */
    lasso(line: readonly OverlayPoint[], polygon?: readonly OverlayPoint[]) {
      const left = Math.min(...line.map(p => p.x)), top = Math.min(...line.map(p => p.y));
      const shapes = [...allInk(), ...figures()].filter(s => lassoTakes(line, s)), taken = shapes.map(s => s.id);
      // A photo is chosen as itself, in its own frame.
      if (photos && onePhoto(shapes)) { choose(taken); return; }
      choose(taken, { left, top, width: Math.max(...line.map(p => p.x)) - left, height: Math.max(...line.map(p => p.y)) - top, polygon });
    },
    /** All which a tap there takes: the figure under the tip, and its group. */
    under(point: OverlayPoint, pointerType: string, among?: readonly (readonly Figure[])[]): string[] {
      const hit = at(point, pointerType, among);
      return hit ? withGroups(inkShapes(doc), [hit.id]) : [];
    },
    /** A tap takes the figure under the tip. Anywhere else it lets go of what is chosen. */
    tap(point: OverlayPoint, pointerType: string): boolean {
      const hit = at(point, pointerType);
      if (hit && chosenIds.has(hit.id) && takeEdge(point, pointerType)) return true;
      if (hit) choose([hit.id], undefined, pointerType === "touch"); else if (area) clear(); else return false;
      return true;
    },
    move: (dx: number, dy: number) => change(s => isInk(s) ? { ...s, x: s.x + dx, y: s.y + dy } : shiftFigure(s, dx, dy, chosenIds), { move: true }),
    reshape(by: Reshaping) {
      if ("turn" in by) { act({ type: "turn", by: by.turn, middle: by.middle }); return; }
      const follow = following();
      change(s => applyReshaping(s, by, chosenIds), { move: true });
      follow();
    },
    /** Before a step back or forward: figures stay chosen, with their settings open. Handwriting is let go. */
    stay: () => again.current = chosen.length > 0 && !chosen.some(isInk),
    remove() { if (locked) return; commit(d => withoutShapes(d, ids)); clear(); },
    duplicate: () => add(payload(), { x: DUPLICATE_PX, y: DUPLICATE_PX }, { references: referencesToCopy(doc, ids), videos: videosToCopy(doc, ids) }),
    copy() { const from = shapesArea(chosen); if (from) copied = { payload: payload(), area: from, references: referencesToCopy(doc, ids), videos: videosToCopy(doc, ids) }; },
    /** What was laid out as a paste of the editor of the material: new figures, and writing among them. */
    insert({ shapes, assets }: PreparedOverlayPaste): boolean {
      const placed = settleCopies(shapes);
      return !!commit(d => addShapes(d, placed, assets));
    },
    /** What was copied, with its middle at the point. */
    paste(at: OverlayPoint) {
      if (!copied) return;
      const { left, top, width, height } = copied.area;
      add(copied.payload, { x: Math.max(0, at.x - width / 2) - left, y: Math.max(0, at.y - height / 2) - top }, copied);
    },
  };
}
export type Selection = ReturnType<typeof useSelection>;
