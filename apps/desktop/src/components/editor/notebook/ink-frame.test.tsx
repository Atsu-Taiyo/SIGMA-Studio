// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { PageOverlay } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, withInkShapes } from "@/lib/notebook-ink";
import { openInkOverlay } from "../overlay-canvas/ink-overlay";
import { useInkLayout } from "./use-ink-layout";

it("draws at the pin before paint and stays there while the next stroke is laid out", () => {
  const canvas = { current: document.createElement("div") };
  canvas.current.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
  const pen = (x: number) => createInkLine([{ x, y: 10 }], "pen", "#111111", 2,
    { type: "sheet", sectionId: "s", leaf: 0, dx: x, dy: 40 });
  const doc = withInkShapes({ ...createBlankDocument(), content: [{ type: "pageSection", id: "s" }] }, [pen(1)]);
  const first = openInkOverlay(doc.pageLayout!.overlay!, doc.ink);
  const node = document.createElement("div"), root = createRoot(node);
  let frame: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => { frame = run; return 1; });
  function View({ overlay }: { overlay: PageOverlay }) {
    const view = useInkLayout(canvas, overlay, doc, 0, 1);
    return <span>{view.overlaySnapshot!.shapes[0].y}</span>;
  }
  try {
    flushSync(() => root.render(<View overlay={first} />));
    frame!(0);
    expect.soft(node.textContent).toBe("40");
    const overlay = { ...first, overlaySnapshot: { ...first.overlaySnapshot!, shapes: [...first.overlaySnapshot!.shapes, pen(2)] } };
    flushSync(() => root.render(<View overlay={overlay} />));
    expect(node.textContent).toBe("40");
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});
