"use client";

import { createContext } from "react";

/**
 * True on the surface the PDF, its preview and the thumbnails are cut from (`PagedRenderSurface`).
 *
 * Only for a figure that would otherwise stand in for itself: the canvas shows a 3D figure without
 * a picture as 「3D」 until the live view draws it, and paper has no "until". Anything that can be
 * kept off paper by not painting it belongs in the paged-render rules of
 * `task-and-command-overlays.css` instead, because a branch here may change the layout.
 */
export const PrintedSurfaceContext = createContext(false);
