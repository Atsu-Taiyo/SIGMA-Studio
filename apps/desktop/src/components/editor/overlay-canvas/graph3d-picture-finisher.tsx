"use client";

import { useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { OverlayAsset, OverlayGraph3DShape, OverlaySnapshot } from "@/features/document";
import { buildGraph3DSceneGeometry, getGraph3DPreviewSourceHash, isGraph3DSceneComplete } from "@/features/drawing";
import { Graph3DPreview } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";

import { OwnSurfacesContext } from "../editor-input-context";
import { LEAVE_OVERLAY_EVENT } from "../page-overlay-types";
import {
  createGraph3DPictureAsset,
  GRAPH3D_BORDER_PX,
  isGraph3DTooDenseToDrawUnasked,
  isSameGraph3DFigure,
  judgeGraph3DCapture,
  readGraph3DPicture,
  type Graph3DPictureRequests,
} from "./graph3d-picture";

/** How long a figure may take to give a picture, from when it is drawn. A moving one takes seconds. */
const FINISH_LIMIT_MS = 15_000;

/**
 * Takes the pictures that a canvas still owed when its author went back to the text: each figure is drawn
 * out of sight, one at a time, until there is one. A figure that gives none in time, or whose document
 * is being closed, loses its outdated picture instead, so that it gets one where it is next drawn. That
 * shows as a blank figure until then, which is why it is the last resort.
 *
 * `snapshots` are the figure layers no canvas has open. `onStore` writes a picture, or null to drop the
 * outdated one, to the figure if the document still has it as it was drawn. It returns false when the
 * document takes no edits now, which leaves the request for later.
 */
export function Graph3DPictureFinisher({ requests, snapshots, onStore }: {
  requests: Graph3DPictureRequests;
  snapshots: readonly (OverlaySnapshot | undefined)[];
  onStore: (figure: OverlayGraph3DShape, picture: OverlayAsset | null) => boolean;
}) {
  const tShape = useT("shape");
  const ownSurfaces = useContext(OwnSurfacesContext);
  const [, answered] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    const giveUpAll = () => {
      for (const figure of requests.values()) if (canDraw(figure)) onStore(figure, null);
    };
    ownSurfaces?.addEventListener(LEAVE_OVERLAY_EVENT, giveUpAll);
    return () => ownSurfaces?.removeEventListener(LEAVE_OVERLAY_EVENT, giveUpAll);
  }, [onStore, ownSurfaces, requests]);

  const next = findRequestedFigure(requests, snapshots);
  if (!next) return null;
  const { figure, picture } = next;
  const answer = (stored?: OverlayAsset | null) => {
    if (stored !== undefined && !onStore(figure, stored)) return;
    requests.delete(figure.id);
    answered();
  };
  return createPortal(
    <AfterTextFocus key={`${figure.id} ${figure.props.w} ${figure.props.h} ${getGraph3DPreviewSourceHash(figure.props.spec)}`}>
      <UnseenGraph3DFigure
        figure={figure}
        onPicture={(dataUrl, size, sourceHash, options) => {
          if (sourceHash !== getGraph3DPreviewSourceHash(figure.props.spec)) return;
          const capture = { ...size, ...options };
          const verdict = judgeGraph3DCapture(figure, picture, capture);
          if (verdict !== "retake") answer(verdict === "store" ? createGraph3DPictureAsset(dataUrl, capture, tShape) : undefined);
        }}
        onTimeout={() => answer(canDraw(figure) ? null : undefined)}
      />
    </AfterTextFocus>,
    document.body,
  );
}

/**
 * Drawing a figure holds up the page, and the click that left the canvas gives the text its focus only two
 * frames later (`focusUnderlyingEditorAtPoint`). What is typed before that is lost, so the drawing must not
 * make it longer. These frames are asked for after those, and so come after them.
 */
function AfterTextFocus({ children }: { children: ReactNode }) {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setFocused(true));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return focused ? children : null;
}

function UnseenGraph3DFigure({ figure, onPicture, onTimeout }: {
  figure: OverlayGraph3DShape;
  onPicture: NonNullable<ComponentProps<typeof Graph3DPreview>["onPreviewReady"]>;
  onTimeout: () => void;
}) {
  const onTimeoutRef = useRef(onTimeout);
  useEffect(() => {
    onTimeoutRef.current = onTimeout;
  }, [onTimeout]);
  // Effects of a parent run after its child's, so the time to compute the figure does not count.
  useEffect(() => {
    const timer = setTimeout(() => onTimeoutRef.current(), FINISH_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);
  // A figure that was changed again or undone is taken away with a picture still due: it has no use.
  const goneRef = useRef(false);
  useLayoutEffect(() => {
    goneRef.current = false;
    return () => { goneRef.current = true; };
  }, []);
  return (
    <div
      aria-hidden="true"
      className="overlay-graph3d-unseen"
      data-testid="overlay-graph3d-unseen"
      style={{ width: figure.props.w - GRAPH3D_BORDER_PX, height: figure.props.h - GRAPH3D_BORDER_PX }}
    >
      <Graph3DPreview
        spec={figure.props.spec}
        isPictureWanted={() => !goneRef.current}
        onPreviewReady={(...taken) => { if (!goneRef.current) onPicture(...taken); }}
      />
    </div>
  );
}

/** The first figure that is in the document as its author left it. */
function findRequestedFigure(requests: Graph3DPictureRequests, snapshots: readonly (OverlaySnapshot | undefined)[]) {
  for (const requested of requests.values()) {
    if (isGraph3DTooDenseToDrawUnasked(requested.props.spec)) continue;
    for (const snapshot of snapshots) {
      const figure = snapshot?.shapes.find(({ id }) => id === requested.id);
      if (figure?.type === "graph3dShape" && isSameGraph3DFigure(figure, requested)) {
        return { figure, picture: readGraph3DPicture(figure, snapshot!.assets) };
      }
    }
  }
  return null;
}

/** Whether the figure, if it loses its picture, is sure to get one of all its parts. */
function canDraw({ props: { spec } }: OverlayGraph3DShape): boolean {
  return !isGraph3DTooDenseToDrawUnasked(spec) && isGraph3DSceneComplete(buildGraph3DSceneGeometry(spec));
}
