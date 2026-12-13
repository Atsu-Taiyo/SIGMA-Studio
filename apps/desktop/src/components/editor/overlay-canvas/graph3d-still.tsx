import { useContext, useMemo } from "react";

import type { OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";
import { Graph3DStaticLabelOverlay } from "@/features/rendering/adapters/react";
import {
  drawGraph3DStill,
  drawGraph3DStillAsAuthored,
  findGraph3DMissingParts,
  type Graph3DStillDrawing,
} from "@/features/rendering/adapters/svg/graph3d-still-drawing";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { FIGURE_PROBLEMS_ATTRIBUTE } from "@/lib/figure-problems";

import { describeGraph3DStillProblems } from "./graph3d-still-problems";
import { PrintedSurfaceContext } from "./printed-surface-context";

const tShape = createCurrentLocaleTranslator("shape");

/** Line widths are fixed in px, so the drawing is made at the density of the pictures AI tools store. */
const PRINTED_SCENE_SCALE = 2;

/** Earlier versions could store a picture taken of a figure already out of the page: 3px wide. */
const MIN_PICTURE_SIDE = 8;

const showsNothing = (picture: OverlayAsset) => Math.min(picture.props.w, picture.props.h) < MIN_PICTURE_SIDE;

/** The figure was changed after its stored picture was made, or the picture shows nothing of it. */
export function isGraph3DPictureStale(shape: OverlayGraph3DShape, picture: OverlayAsset | undefined): boolean {
  return Boolean(picture && (
    showsNothing(picture) || shape.props.previewSourceHash !== getGraph3DPreviewSourceHash(shape.props.spec)
  ));
}

/** How paper draws the figure instead of showing its picture, or null to show the picture. */
function choosePrintedDrawing(shape: OverlayGraph3DShape, picture: OverlayAsset | undefined): typeof drawGraph3DStill | null {
  if (picture && !isGraph3DPictureStale(shape, picture)) return null;
  // Without a hash, the older format, nothing says whether the picture is still the figure.
  const undated = picture && !showsNothing(picture) && shape.props.previewSourceHash === undefined;
  return undated ? drawGraph3DStillAsAuthored : drawGraph3DStill;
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
  const draw = choosePrintedDrawing(shape, picture);
  const printing = useMemo(
    () => printed ? printFigure(spec, w, h, draw) : null,
    [draw, h, printed, spec, w],
  );
  const src = printing?.src ?? picture?.props.src;
  // An up-to-date picture can lack a part as well, but it is not an earlier one.
  const keptPicture = !stale || printing?.src ? null : draw === drawGraph3DStillAsAuthored ? "undated" : "older";
  const problems = printing ? describeGraph3DStillProblems(printing.problems, { keptPicture }, tShape) : [];
  // Never shown: `PagedRenderSurface` reads it off the page and reports it outside the paper.
  const report = problems.length > 0 && (
    <span hidden {...{ [FIGURE_PROBLEMS_ATTRIBUTE]: JSON.stringify(problems) }} />
  );

  if (!src) {
    return printed ? report : (
      <div className="overlay-graph3d-placeholder" aria-label={tShape("graph3d.aria")}>
        <span aria-hidden="true">3D</span>
      </div>
    );
  }
  return (
    <>
      {report}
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

/** Without a drawing (`src` null) the figure is printed as it was stored, or not at all. */
function printFigure(
  spec: OverlayGraph3DShape["props"]["spec"],
  w: number,
  h: number,
  draw: typeof drawGraph3DStill | null,
): { src: string | null; problems: Graph3DStillDrawing["problems"] } {
  if (!draw) return { src: null, problems: findGraph3DMissingParts(spec) };
  const { svg, problems } = draw(spec, { width: w * PRINTED_SCENE_SCALE, height: h * PRINTED_SCENE_SCALE });
  return { src: svg && `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, problems };
}
