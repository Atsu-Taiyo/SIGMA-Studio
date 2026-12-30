import { readStylesheet as readFileSync } from "../../../../tests/helpers/read-stylesheet";

import { describe, expect, it } from "vitest";

import { keepMoveWithinReach, OFF_PAPER_REACH_PX, resolveOverlayBleed } from "./overlay-bleed";

describe("resolveOverlayBleed", () => {
  const paperWidth = 1000;
  const box = (x: number, y: number, w = 100, h = 50) => ({ x, y, w, h });

  it("keeps room for shapes that stick out of the paper, the same on both sides", () => {
    expect(resolveOverlayBleed([box(-90.25, 20), box(942.5, -18.75)], paperWidth)).toEqual({ x: 90.25, top: 18.75 });
    expect(resolveOverlayBleed([box(-12, 0), box(964, 0)], paperWidth)).toEqual({ x: 64, top: 0 });
  });

  it("keeps no room for shapes inside the paper or on later pages", () => {
    expect(resolveOverlayBleed([box(0, 0), box(900, 5000)], paperWidth)).toEqual({ x: 0, top: 0 });
  });

  it("keeps room for a shape just off the paper, so it can still be grabbed", () => {
    expect(resolveOverlayBleed([box(10, -50 - OFF_PAPER_REACH_PX)], paperWidth)).toEqual({ x: 0, top: 50 + OFF_PAPER_REACH_PX });
  });

  it("does not push page one down for a shape lost far away from the paper", () => {
    // Two 19 px lines 1,136 px above page one opened a gap of the same height over the page.
    expect(resolveOverlayBleed([box(329, -1161, 2, 19), box(442, -1142, 2, 19)], paperWidth)).toEqual({ x: 0, top: 0 });
    expect(resolveOverlayBleed([box(-3000, 10), box(4000, 10)], paperWidth)).toEqual({ x: 0, top: 0 });
    // It does not take the room from a neighbor that only sticks out.
    expect(resolveOverlayBleed([box(329, -1161, 2, 19), box(10, -20)], paperWidth)).toEqual({ x: 0, top: 20 });
  });

  it("stops a move before the canvas would stop making room for the shape", () => {
    const shape = box(100, 200);
    expect(keepMoveWithinReach([shape], { x: -5000, y: -5000 }, paperWidth)).toEqual({ x: -248, y: -298 });
    expect(keepMoveWithinReach([shape], { x: 5000, y: 0 }, paperWidth)).toEqual({ x: 948, y: 0 });
    for (const offset of [{ x: 0, y: -5000 }, { x: -5000, y: 0 }, { x: 5000, y: 0 }]) {
      const kept = keepMoveWithinReach([shape], offset, paperWidth);
      const moved = { ...shape, x: shape.x + kept.x, y: shape.y + kept.y };
      const bleed = resolveOverlayBleed([moved], paperWidth);
      expect(bleed.x + bleed.top).toBeGreaterThan(0);
    }
    expect(keepMoveWithinReach([shape], { x: -120, y: 700 }, paperWidth)).toEqual({ x: -120, y: 700 });
  });

  it("lets a shape already off the paper come back, and never moves it by itself", () => {
    const near = box(100, -140);
    expect(keepMoveWithinReach([near], { x: 0, y: -10 }, paperWidth)).toEqual({ x: 0, y: 0 });
    expect(keepMoveWithinReach([near], { x: 0, y: 30 }, paperWidth)).toEqual({ x: 0, y: 30 });
    expect(keepMoveWithinReach([box(100, -1142)], { x: 0, y: -10 }, paperWidth)).toEqual({ x: 0, y: -10 });
  });

  it("keeps the measured canvas page-sized inside the expanded event surface", () => {
    const editorSource = readFileSync(
      new URL("../OverlayCanvasEditorClient.tsx", import.meta.url),
      "utf8",
    );
    const pointerStartSource = readFileSync(
      new URL("../overlay-canvas/use-pointer-start.ts", import.meta.url), "utf8",
    );
    const pointerLifecycleSource = readFileSync(
      new URL("../overlay-canvas/use-pointer-lifecycle.ts", import.meta.url), "utf8",
    );
    const pointerSessionSource = readFileSync(
      new URL("../overlay-canvas/use-pointer-session.ts", import.meta.url), "utf8",
    );
    const interactionSource = [editorSource, pointerStartSource, pointerLifecycleSource, pointerSessionSource].join("\n");
    const styles = readFileSync(
      new URL("../../../app/globals.css", import.meta.url),
      "utf8",
    );
    const surfaceStart = editorSource.indexOf("ref={bleedSurfaceRef}");
    const canvasStart = editorSource.indexOf("ref={canvasRef}", surfaceStart);
    const firstCanvasChild = editorSource.indexOf("<input", canvasStart);
    const eventSurfaceProps = editorSource.slice(surfaceStart, canvasStart);
    const canvasProps = editorSource.slice(canvasStart, firstCanvasChild);
    const pagePointStart = editorSource.indexOf("const pagePointFromClient");
    const pagePointSource = editorSource.slice(
      pagePointStart,
      editorSource.indexOf("const focusOverlayCanvas", pagePointStart),
    );
    const surfaceStyleStart = styles.indexOf(".overlay-canvas-bleed-surface {");
    const surfaceStyles = styles.slice(
      surfaceStyleStart,
      styles.indexOf("}", surfaceStyleStart) + 1,
    );
    const canvasStyleStart = styles.indexOf("\n.overlay-canvas-editor {") + 1;
    const canvasStyles = styles.slice(canvasStyleStart, styles.indexOf("}", canvasStyleStart) + 1);
    const whiteboardStyleStart = styles.indexOf(".whiteboard-canvas > .overlay-canvas-bleed-surface,");
    const whiteboardStyles = styles.slice(
      whiteboardStyleStart,
      styles.indexOf("}", whiteboardStyleStart) + 1,
    );

    expect(surfaceStart).toBeGreaterThanOrEqual(0);
    expect(canvasStart).toBeGreaterThan(surfaceStart);
    expect(firstCanvasChild).toBeGreaterThan(canvasStart);
    expect(eventSurfaceProps).toContain('className="overlay-canvas-bleed-surface"');
    expect(eventSurfaceProps).toContain("onPointerDown={handleCanvasPointerDown}");
    expect(eventSurfaceProps).toContain("onPointerMove={handlePointerMove}");
    expect(eventSurfaceProps).toContain("onPointerUp={handlePointerUp}");
    expect(eventSurfaceProps).toContain("tabIndex={-1}");
    expect(canvasProps).toContain('"overlay-canvas-editor"');
    expect(canvasProps).toContain('currentTool.kind === "insert" ? "inserting" : ""');
    expect(canvasProps).not.toContain("onPointerDown=");
    expect(editorSource).not.toContain("overlay-page-coordinate-space");
    expect(interactionSource).not.toContain("canvasRef.current?.setPointerCapture");
    expect(pointerSessionSource).toContain("bleedSurfaceRef.current?.setPointerCapture");
    expect(pagePointSource).toContain("* canvasWidthRef.current");
    expect(pagePointSource).toContain("* canvasHeightRef.current");
    expect(pagePointSource).not.toContain("bleedValues");

    expect(surfaceStyles).toContain("position: absolute;");
    expect(surfaceStyles).toContain(
      "inset: calc(var(--overlay-bleed-top, 0) * -1) calc(var(--overlay-bleed-x, 0) * -1) 0;",
    );
    expect(surfaceStyles).toContain("touch-action: none;");
    expect(surfaceStyles).toContain("user-select: none;");
    expect(canvasStyles).toContain("position: absolute;");
    expect(canvasStyles).toContain("left: var(--overlay-bleed-x, 0);");
    expect(canvasStyles).toContain("right: var(--overlay-bleed-x, 0);");
    expect(canvasStyles).toContain("top: var(--overlay-bleed-top, 0);");
    expect(canvasStyles).toContain("bottom: 0;");
    expect(whiteboardStyleStart).toBeGreaterThanOrEqual(0);
    expect(whiteboardStyles).toContain(".whiteboard-canvas > .overlay-canvas-bleed-surface > .overlay-canvas-editor");
    expect(whiteboardStyles).toContain("inset: 0;");
    expect(whiteboardStyles).toContain("width: 100%;");
    expect(whiteboardStyles).toContain("height: 100%;");
  });

  it("keeps whiteboard viewport chrome outside the zoomed world transform", () => {
    const styles = readFileSync(
      new URL("../../../app/globals.css", import.meta.url),
      "utf8",
    );
    const stackStyleStart = styles.indexOf(".page-stack.whiteboard-page-stack {");
    const stackStyles = styles.slice(stackStyleStart, styles.indexOf("}", stackStyleStart) + 1);
    const worldStyleStart = styles.indexOf(".whiteboard-canvas {");
    const worldStyles = styles.slice(worldStyleStart, styles.indexOf("}", worldStyleStart) + 1);

    expect(stackStyleStart).toBeGreaterThanOrEqual(0);
    expect(stackStyles).toContain("transform: none;");
    expect(stackStyles).not.toContain("--editor-zoom");
    expect(worldStyles).toContain("scale(var(--whiteboard-zoom, 1))");
  });
});
