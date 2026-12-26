import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Graph3DSettingsPanel, type SelectedOverlayGraph3D } from "@/components/editor/Graph3DSettingsPanel";
import { dispatchGraph3DAnimationPreview } from "@/components/editor/graph3d-animation-preview";
import type { OverlayAsset, OverlayGraph3DShape, OverlayShape, SigmaDocument } from "@/features/document";
import { getGraph3DPreviewSourceHash, getShapeBounds } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import { addShapes } from "@/lib/notebook-pages";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { storeGraph3DPicture } from "../editor-shell/graph3d-picture-document";
import {
  createGraph3DPictureAsset, isGraph3DPictureWanted, judgeGraph3DCapture, readGraph3DPicture, requestMovingGraph3DPicture,
  type Graph3DPictureRequests,
} from "../overlay-canvas/graph3d-picture";
import {
  graph3DCopyShape, graph3DImageShape, placeBesideGraph3D, setGraph3DCamera, setGraph3DObjectTransform, setGraph3DSpec,
} from "../overlay-canvas/graph3d-shape-edits";
import { Graph3DInteractivePreview } from "../overlay-canvas/shape-interactive-body";
import { glassOver } from "../page-canvas/paper-glass";

type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { historyGroup?: string; coalesce?: boolean }) => boolean;

/** As far from the figure as the editor of the material puts what it derives from it. */
const BESIDE_GAP = 16;
/** How long the figure may take to give its picture once the panel is closed. A moving one takes seconds. */
const PICTURE_LIMIT_MS = 15_000;

const isGraph3D = (shape: OverlayShape | undefined): shape is OverlayGraph3DShape => shape?.type === "graph3dShape";
const snapshotOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot;

/**
 * The settings of a 3D figure on the paper: the panel of the editor of the material, and over the figure the same
 * live view that the editor of the material opens for editing, turned with a finger as there. The paper is drawn
 * still, so the view is put over the figure while the panel is open, on the glass over the paper (`paper-glass.ts`)
 * where the gestures of the paper do not see it; its picture is written to the figure as the editor of the material
 * writes it, and once the panel is closed the view stays, not to be touched, until the figure has its picture.
 */
export function NotebookGraph3DSettings({ doc, shapeId, drawn, canvas, commit, close, chosen, undo, redo, touch }: {
  doc: SigmaDocument; shapeId: string;
  /** The figure where it is drawn now. A figure hung on the text is drawn away from its own place. */
  drawn(): OverlayShape | undefined;
  canvas: HTMLElement; commit: Change; close(): void;
  /** Something was put beside the figure, to be chosen instead of it. */
  chosen(id: string): void;
  undo(): void; redo(): void;
  /** On the iPad: the help under the figure speaks of fingers. */
  touch: boolean;
}) {
  const tShape = useT("shape");
  const [closing, setClosing] = useState(false);
  /** All changes made while the panel is open are one step of undo. */
  const group = useMemo(() => createId("graph3d_settings"), []);
  /** The figures changed here that still want a picture of them (`Graph3DPictureRequests`). */
  const requests = useRef<Graph3DPictureRequests>(new Map());
  const latest = useRef(doc);
  useEffect(() => { latest.current = doc; }, [doc]);
  const figureNow = () => inkShapes(latest.current).find((s): s is OverlayGraph3DShape => s.id === shapeId && isGraph3D(s));
  const wanted = () => {
    const figure = figureNow(), snapshot = snapshotOf(latest.current);
    return !!figure && !!snapshot && isGraph3DPictureWanted(figure, snapshot.assets, snapshot, requests.current);
  };

  // Opened for editing: a figure that moves on the page gets a moving picture.
  useEffect(() => {
    const figure = figureNow(), snapshot = snapshotOf(latest.current);
    if (figure && snapshot) requestMovingGraph3DPicture(figure, snapshot.assets, requests.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the editor of the material asks when editing opens.
  }, []);

  // Closed: the view goes once the figure has its picture, or when it gives none in time.
  useEffect(() => {
    if (!closing) return;
    if (!wanted()) { close(); return; }
    const timer = window.setTimeout(close, PICTURE_LIMIT_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `wanted` reads the note as it is; `doc` is when to look again.
  }, [close, closing, doc]);
  const figure = inkShapes(doc).find((s): s is OverlayGraph3DShape => s.id === shapeId && isGraph3D(s));
  if (!figure) return null;

  const change = (by: (shapes: OverlayShape[]) => OverlayShape[]) => commit(d => {
    const before = inkShapes(d), after = by(before);
    if (after === before) return d;
    const changed = after.find(s => s.id === shapeId);
    if (isGraph3D(changed)) requests.current.set(shapeId, changed);
    return withInkShapes(d, after);
  }, { historyGroup: group });
  const putBeside = (built: { shape: OverlayShape; asset?: OverlayAsset }) => {
    const placed = placeBesideGraph3D(figure, built.shape, { width: canvas.offsetWidth, height: canvas.offsetHeight }, BESIDE_GAP);
    if (commit(d => addShapes(d, [placed], built.asset ? { [built.asset.id]: built.asset } : {}))) chosen(placed.id);
  };
  const store = (dataUrl: string, size: { width: number; height: number }, hash: string, options: { animated: boolean; complete: boolean }) => {
    const current = figureNow(), snapshot = snapshotOf(latest.current);
    if (!current || !snapshot || !wanted()) return;
    // Encoding finishes after the frame was drawn: a newer edit may be current already.
    if (hash !== getGraph3DPreviewSourceHash(current.props.spec)) return;
    const capture = { ...size, ...options };
    const verdict = judgeGraph3DCapture(current, readGraph3DPicture(current, snapshot.assets), capture);
    if (verdict === "retake") return;
    requests.current.delete(shapeId);
    if (verdict === "keep") return;
    // Derived from the figure, not something done: it goes into the step that changed the figure.
    commit(d => storeGraph3DPicture(d, current, createGraph3DPictureAsset(dataUrl, capture, tShape)), { coalesce: true });
  };

  const detail: SelectedOverlayGraph3D = {
    shapeId,
    spec: figure.props.spec,
    size: { width: figure.props.w, height: figure.props.h },
    onSpecChange: spec => change(s => setGraph3DSpec(s, shapeId, spec)),
    onAnimationPreview: (overrides, playing) => dispatchGraph3DAnimationPreview({ shapeId, overrides, playing }),
    onInsertImage: image => putBeside(graph3DImageShape(image)),
    onInsertSpec: spec => putBeside({ shape: graph3DCopyShape(figure, spec) }),
    onClose: () => setClosing(true),
  };
  const shown = drawn(), box = isGraph3D(shown) ? getShapeBounds(shown) : undefined;
  const live = isGraph3D(shown) ? { ...shown, props: { ...shown.props, spec: figure.props.spec } } : undefined;
  return <>
    {!closing && <Graph3DSettingsPanel selectedOverlayGraph3D={detail} onClose={() => setClosing(true)} onUndo={undo} onRedo={redo}
      fitVisibleViewport videoExport={false}/>}
    {box && live && createPortal(
      <div className="notebook-graph3d-live graph3d-shape overlay-graph3d-shape" data-notebook-control="" data-closing={closing || undefined}
        style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
        <div className="overlay-graph3d-live-window" data-testid="notebook-graph3d-live">
          <Graph3DInteractivePreview shape={live} interactive={!closing} touch={touch}
            onCameraChange={(_, camera) => change(s => setGraph3DCamera(s, shapeId, camera))}
            onObjectRotationChange={(_, objectId, rotation) => change(s => setGraph3DObjectTransform(s, shapeId, objectId, { rotation }))}
            onObjectTransformChange={(_, objectId, transform) => change(s => setGraph3DObjectTransform(s, shapeId, objectId, transform))}
            onPreviewReady={(_, dataUrl, size, hash, options) => store(dataUrl, size, hash, options)}
            isPictureWanted={wanted}/>
        </div>
      </div>, glassOver(canvas))}
  </>;
}
