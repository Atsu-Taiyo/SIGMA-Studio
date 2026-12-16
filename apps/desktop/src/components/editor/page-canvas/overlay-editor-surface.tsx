"use client";
import dynamic from "next/dynamic";

// The page already imports this module for the preview and remote presence. A dynamic
// wrapper would unmount those shapes for an empty fallback on the first pointerdown.
export { default as OverlayCanvasEditor } from "../OverlayCanvasEditorClient";

/** The offscreen WebGL finisher does not replace anything visible. */
export const Graph3DPictureFinisher = dynamic(
  () => import("../overlay-canvas/graph3d-picture-finisher").then((module) => module.Graph3DPictureFinisher),
  { ssr: false },
);
