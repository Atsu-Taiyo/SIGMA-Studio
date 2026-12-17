"use client";

import { useId, useMemo } from "react";
import type { BoxBlockNode, SigmaBlock } from "@/features/document";
import { resolveBoxFrame } from "@/lib/box-blocks";
import { mathLineFonts } from "@/features/rendering/core";
import { mathLineFontSheet } from "../math-line-font-sheet";

// Let the same preset/override resolver that paints a box supply its text face.
const boxFontCache = new WeakMap<BoxBlockNode, string | undefined>();
function boxBodyFamily(box: BoxBlockNode) {
  if (!boxFontCache.has(box)) boxFontCache.set(box, resolveBoxFrame(box).bodyFontFamily);
  return boxFontCache.get(box);
}

export function useMathLineFonts(content: readonly SigmaBlock[]) {
  const scope = useId();
  const css = useMemo(() => mathLineFontSheet(scope, mathLineFonts(content, boxBodyFamily)), [content, scope]);
  return { scope, css };
}
