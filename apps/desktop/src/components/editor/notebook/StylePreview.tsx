import { useEffect, useLayoutEffect, useState } from "react";
import type { OverlayAsset, OverlayShape } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { applyStylePatchToShape } from "../overlay-canvas/style-patch";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { OVERLAY_STYLE_PREVIEW_EVENT, type OverlaySelectionStylePatch, type OverlayStylePreviewEvent } from "../page-overlay-types";

/** The figures as they will look, while a color or an opacity is dragged. The note changes once, when it is let go. */
export function StylePreview({ canvas, shapes, assets }: { canvas: HTMLElement; shapes: readonly OverlayShape[]; assets: Record<string, OverlayAsset> }) {
  const [style, setStyle] = useState<OverlaySelectionStylePatch | null>(null);
  useEffect(() => {
    const show = (e: Event) => setStyle((e as OverlayStylePreviewEvent).detail.style);
    window.addEventListener(OVERLAY_STYLE_PREVIEW_EVENT, show);
    return () => window.removeEventListener(OVERLAY_STYLE_PREVIEW_EVENT, show);
  }, []);
  useLayoutEffect(() => {
    if (!style) return;
    const elements = shapes.flatMap(s => findOverlayShapeElement(canvas, s.id) ?? []);
    for (const el of elements) el.style.visibility = "hidden";
    return () => { for (const el of elements) el.style.removeProperty("visibility"); };
  }, [canvas, style, shapes]);
  return style && <div className="notebook-reshaped">{shapes.map(s =>
    <OverlayShapeReadOnlyView key={s.id} shape={{ ...applyStylePatchToShape(s, style), id: "preview-" + s.id }} assets={assets}/>)}</div>;
}
