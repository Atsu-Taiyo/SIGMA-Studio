"use client";
import dynamic from "next/dynamic";

export const OverlayCanvasEditor = dynamic(() => import("../OverlayCanvasEditorClient"), {
  ssr: false,
  loading: () => <div className="overlay-canvas-loading" aria-hidden="true" />,
});

/** Draws with WebGL, so it is loaded like the canvas whose work it finishes. */
export const Graph3DPictureFinisher = dynamic(
  () => import("../overlay-canvas/graph3d-picture-finisher").then((module) => module.Graph3DPictureFinisher),
  { ssr: false },
);
