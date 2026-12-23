"use client";

import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import type { ClientPoint } from "./caret-focus";

export interface OverlayPreviewProgress {
  bounds: DOMRect;
  start: ClientPoint;
  current: ClientPoint;
}

/** Owns the native pointer lifecycle while a static preview becomes an editable overlay. */
export function useOverlayPreviewHandoff(
  onComplete: (bounds: DOMRect, start: ClientPoint, end: ClientPoint, targetShapeId?: string) => void,
  onActivate: (bounds: DOMRect, start: ClientPoint, targetShapeId?: string) => void,
  onProgress?: (progress: OverlayPreviewProgress | null) => void,
) {
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { cleanupRef.current?.(); cleanupRef.current = null; }, []);

  return useCallback((event: ReactPointerEvent<HTMLDivElement>, bounds: DOMRect, targetShapeId?: string) => {
    event.preventDefault();
    event.stopPropagation();
    cleanupRef.current?.();
    const start = { x: event.clientX, y: event.clientY };
    const pointerId = event.pointerId;
    const pointerType = event.pointerType;
    const matches = (native: PointerEvent) => native.pointerId === pointerId || (native.pointerType === "mouse" && pointerType === "mouse");
    const finish = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      if (cleanupRef.current === finish) cleanupRef.current = null;
      onProgress?.(null);
    };
    function move(native: PointerEvent) {
      if (!matches(native)) return;
      onProgress?.({ bounds, start, current: { x: native.clientX, y: native.clientY } });
      native.preventDefault();
      native.stopPropagation();
    }
    function up(native: PointerEvent) {
      if (!matches(native)) return;
      try {
        if (native.type === "pointerup") onComplete(bounds, start, { x: native.clientX, y: native.clientY }, targetShapeId);
        native.preventDefault();
        native.stopPropagation();
      } finally {
        finish();
      }
    }
    cleanupRef.current = finish;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    onProgress?.({ bounds, start, current: start });
    flushSync(() => onActivate(bounds, start, targetShapeId));
  }, [onActivate, onComplete, onProgress]);
}
