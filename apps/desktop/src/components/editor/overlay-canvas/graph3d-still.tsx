import { useContext, useMemo } from "react";

import type { OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";
import { Graph3DStaticLabelOverlay } from "@/features/rendering/adapters/react";
import { createGraph3DSceneSvg } from "@/features/rendering/adapters/svg/graph3d-scene-svg";
import { createCurrentLocaleTranslator } from "@/lib/i18n";

import { PrintedSurfaceContext } from "./printed-surface-context";

const tShape = createCurrentLocaleTranslator("shape");

/** Line widths are fixed in px, so the drawing is made at the density of the pictures AI tools store. */
const PRINTED_SCENE_SCALE = 2;

/** The figure was changed after its stored picture was made. */
export function isGraph3DPictureStale(shape: OverlayGraph3DShape, picture: OverlayAsset | undefined): boolean {
  return Boolean(picture && shape.props.previewSourceHash !== getGraph3DPreviewSourceHash(shape.props.spec));
}

/** A 3D figure where no live view draws it: its stored picture, or the canvas's note that one is due. */
export function Graph3DStill({ shape, picture }: {
  shape: OverlayGraph3DShape;
  picture: OverlayAsset | undefined;
}) {
  const printed = useContext(PrintedSurfaceContext);
  const { spec, w, h } = shape.props;
  const stale = isGraph3DPictureStale(shape, picture);
  // Paper cannot wait for the live view, so the figure itself is drawn instead of the note.
  const drawn = useMemo(
    () => printed && (!picture || stale) ? drawScene(spec, w, h) : null,
    [h, picture, printed, spec, stale, w],
  );
  const src = drawn ?? picture?.props.src;

  if (!src) {
    return printed ? null : (
      <div className="overlay-graph3d-placeholder" aria-label={tShape("graph3d.aria")}>
        <span aria-hidden="true">3D</span>
      </div>
    );
  }
  return (
    <>
      {/* Derived data URLs are already canonical local assets; Next image optimization cannot improve them. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        alt={picture?.props.name ?? tShape("graph3d.aria")}
        draggable={false}
        src={src}
        style={{ display: "block", width: "100%", height: "100%", objectFit: "cover" }}
      />
      <Graph3DStaticLabelOverlay spec={spec} width={w} height={h} />
      {stale && !printed && <span className="overlay-graph3d-stale">{tShape("graph3d.previewWaiting")}</span>}
    </>
  );
}

/** Null when the figure is too large to draw without a GPU; the caller then prints what it has. */
function drawScene(spec: OverlayGraph3DShape["props"]["spec"], w: number, h: number): string | null {
  const svg = createGraph3DSceneSvg(spec, { width: w * PRINTED_SCENE_SCALE, height: h * PRINTED_SCENE_SCALE })?.svg;
  return svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null;
}
