import { useContext, useMemo } from "react";

import type { OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { Graph3DStaticLabelOverlay } from "@/features/rendering/adapters/react";
import {
  drawGraph3DStill,
  drawGraph3DStillAsAuthored,
  findGraph3DMissingParts,
  type Graph3DStillDrawing,
} from "@/features/rendering/adapters/svg/graph3d-still-drawing";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { FIGURE_PROBLEMS_ATTRIBUTE } from "@/lib/figure-problems";

import { useAssetSource } from "../document-session-context";
import {
  isGraph3DPictureDue,
  placeGraph3DPicture,
  readGraph3DPictureState,
  type Graph3DPictureState,
} from "./graph3d-picture";
import { describeGraph3DStillProblems } from "./graph3d-still-problems";
import { PrintedSurfaceContext } from "./printed-surface-context";

const tShape = createCurrentLocaleTranslator("shape");

/** Line widths are fixed in px, so the drawing is made at the density of the pictures AI tools store. */
const PRINTED_SCENE_SCALE = 2;

/** How paper draws the figure instead of showing its picture, or null to show the picture. */
const PRINTED_DRAWING: Record<Graph3DPictureState, typeof drawGraph3DStill | null> = {
  none: drawGraph3DStill,
  undated: drawGraph3DStillAsAuthored,
  older: drawGraph3DStill,
  reshaped: drawGraph3DStillAsAuthored,
  current: null,
};

/** A 3D figure where no live view draws it: its stored picture, or the canvas's note that one is due. */
export function Graph3DStill({ shape, picture: stored }: {
  shape: OverlayGraph3DShape;
  picture: OverlayAsset | undefined;
}) {
  const printed = useContext(PrintedSurfaceContext);
  const { spec, w, h } = shape.props;
  const state = readGraph3DPictureState(shape, stored);
  const picture = state === "none" ? undefined : stored;
  // Paper cannot wait for the live view, so the figure itself is drawn instead of the note.
  const draw = PRINTED_DRAWING[state];
  const printing = useMemo(
    () => printed ? printFigure(spec, w, h, draw) : null,
    [draw, h, printed, spec, w],
  );
  const pictureSource = useAssetSource(picture?.props.src);
  // The PDF output puts in the images itself, by the address the document has for them.
  const src = printing ? printing.src ?? picture?.props.src : pictureSource;
  // An up-to-date picture can lack a part as well, but it is not an earlier one.
  const keptPicture = printing?.src || state === "none" || state === "current" ? null : state === "older" ? "older" : "undated";
  // `judgeGraph3DCapture`: a picture does not give way to one that lacks a part.
  const lacksPart = printing?.problems.some(({ kind }) => kind === "missing" || kind === "unseen");
  const redrawnBy = !isGraph3DPictureDue(state, spec) || (picture && lacksPart) ? null : picture ? "changing" : "selecting";
  const problems = printing
    ? describeGraph3DStillProblems(printing.problems, { keptPicture, redrawnBy }, tShape)
    : [];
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
  // A drawing is made for the box; a stored picture may be of the box before it was reshaped.
  const place = !printing?.src && picture ? placeGraph3DPicture(shape.props, picture.props) : null;
  const drawn = (
    <>
      {/* Derived data URLs are already canonical local assets; Next image optimization cannot improve them. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        alt={picture?.props.name ?? tShape("graph3d.aria")}
        draggable={false}
        src={src}
        style={{ display: "block", width: "100%", height: "100%", objectFit: "cover" }}
      />
      <Graph3DStaticLabelOverlay spec={spec} width={place?.w ?? w} height={place?.h ?? h} />
    </>
  );
  return (
    <>
      {report}
      {place ? (
        <div style={{ position: "absolute", left: place.x, top: place.y, width: place.w, height: place.h }}>{drawn}</div>
      ) : drawn}
      {state === "older" && !printed && <span className="overlay-graph3d-stale">{tShape("graph3d.earlierPicture")}</span>}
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
