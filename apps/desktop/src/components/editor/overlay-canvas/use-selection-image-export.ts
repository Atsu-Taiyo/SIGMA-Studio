"use client";

import { useEffect, useState } from "react";
import { createOverlayReferenceScope, type OverlayAsset, type OverlayShape } from "@/features/document";
import { expandShapeIdsWithGroupMembers, getBoundsUnion, getGraphRenderLayout, getShapesVisualBounds, resolveShapeAnchorPositions } from "@/features/drawing";
import { useMathRenderEnvironment } from "@/features/rendering/adapters/react";
import type { MathRenderEnvironment } from "@/lib/math-environment";
import { exportOverlaySvg } from "@/features/rendering/adapters/svg";
import { downloadBlobInBrowser, downloadGeneratedFile } from "@/lib/download-file";
import type { Translate } from "@/lib/i18n";
import { prepareSvgForImage, readAsDataUrl } from "@/lib/svg-embedded-styles";
import { copyCapturedImageToClipboard } from "../region-capture/region-capture-client";

type ImageAction = "exportPng" | "exportSvg" | "copyImage";

async function embeddedAssets(shapes: OverlayShape[], assets: Record<string, OverlayAsset>, resolve: (source: string) => Promise<string>) {
  const result: Record<string, OverlayAsset> = Object.create(null);
  for (const shape of shapes) {
    if (shape.type !== "image" || result[shape.props.assetId]) continue;
    const asset = assets[shape.props.assetId];
    if (!asset) throw Error("missing image");
    let src = await resolve(asset.props.src);
    if (src.startsWith("blob:")) src = await readAsDataUrl(src);
    if (!src.startsWith("data:image/")) throw Error("unresolved image");
    result[asset.id] = { ...asset, props: { ...asset.props, src } };
  }
  return result;
}

async function rasterize(svg: string, width: number, height: number) {
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await image.decode();
  const scale = Math.min(2, 4096 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("canvas");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw Error("png");
  return { blob, width: canvas.width, height: canvas.height, fileName: "SIGMA.png" };
}

/** The selected shapes alone, as an SVG which stands by itself: its pictures, styles and fonts are inside. */
export async function selectionSvg(selected: readonly OverlayShape[], all: OverlayShape[], assets: Record<string, OverlayAsset>,
  resolve: (source: string) => Promise<string>, mathEnvironment: MathRenderEnvironment) {
  const ids = new Set(expandShapeIdsWithGroupMembers(all, selected.map(s => s.id)));
  const resolved = resolveShapeAnchorPositions(all);
  const shapes = resolved.filter(s => ids.has(s.id));
  const ink = getShapesVisualBounds(shapes, resolved);
  if (!ink) throw Error("empty bounds");
  // Graph axes and tick labels can extend beyond the selectable plot.
  const bounds = getBoundsUnion([ink, ...shapes.flatMap(shape =>
    shape.type === "graph2dShape" ? [getGraphRenderLayout(shape).renderBounds] : [])]) ?? ink;
  const size = { offsetX: bounds.x - 8, offsetY: bounds.y - 8, width: Math.ceil(bounds.w + 16), height: Math.ceil(bounds.h + 16) };
  const source = exportOverlaySvg(shapes, await embeddedAssets(shapes, assets, resolve), size, {
    mathEnvironment, referenceScope: createOverlayReferenceScope(all),
  });
  if (!source) throw Error("empty selection");
  return { svg: await prepareSvgForImage(source), width: size.width, height: size.height };
}

export function useSelectionImageExport(t: Translate<"shape">) {
  const mathEnvironment = useMathRenderEnvironment();
  const [imageMessage, setMessage] = useState<string | null>(null);
  useEffect(() => {
    if (!imageMessage) return;
    const timer = window.setTimeout(() => setMessage(null), 4500);
    return () => window.clearTimeout(timer);
  }, [imageMessage]);

  async function exportSelectionImage(action: ImageAction, selected: OverlayShape[], all: OverlayShape[],
    assets: Record<string, OverlayAsset>, resolve: (source: string) => Promise<string>) {
    setMessage(null);
    try {
      const { svg, width, height } = await selectionSvg(selected, all, assets, resolve, mathEnvironment);
      if (action === "exportSvg") {
        // SVG is a document. Keep the native media-only download bridge restricted to binary files.
        downloadBlobInBrowser(new Blob([svg], { type: "image/svg+xml" }), "SIGMA.svg");
      } else {
        const image = await rasterize(svg, width, height);
        if (action === "copyImage") {
          if (!await copyCapturedImageToClipboard(image)) throw Error("clipboard");
        } else {
          await downloadGeneratedFile(image.blob, image.fileName);
        }
      }
      setMessage(t(action === "copyImage" ? "menu.imageCopied" : "menu.imageExported"));
    } catch {
      setMessage(t("menu.imageExportFailed"));
    }
  }
  return { exportSelectionImage, imageMessage };
}
