// @vitest-environment happy-dom

import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Graph3DSpec, OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import type { Graph3DPreview } from "@/features/rendering/adapters/react";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { denseGraph3DSpec } from "../../../../tests/electron/pdf-dense-graph3d.fixture";
import { focusUnderlyingEditorAtPoint } from "../page-canvas/caret-focus";
import { OwnSurfacesContext } from "../editor-input-context";
import { LEAVE_OVERLAY_EVENT } from "../page-overlay-types";
import type { Graph3DPictureRequests } from "./graph3d-picture";
import { Graph3DPictureFinisher } from "./graph3d-picture-finisher";

type PreviewProps = ComponentProps<typeof Graph3DPreview>;
type Snapshots = ComponentProps<typeof Graph3DPictureFinisher>["snapshots"];
/** The figure being drawn out of sight. There is no WebGL here: a test says when its picture is taken. */
const drawn = vi.hoisted((): { current: unknown } => ({ current: null }));

vi.mock("@/features/rendering/adapters/react", async () => {
  const { useEffect } = await import("react");
  return {
    Graph3DPreview: (props: PreviewProps) => {
      useEffect(() => {
        drawn.current = props;
        // As the real one does on unmount with a picture still due.
        return () => { drawn.current = null; if (props.isPictureWanted?.()) take(props); };
      });
      return null;
    },
  };
});

const drawing = () => drawn.current as PreviewProps | null;
/** Until the text has its focus, when the next figure is drawn. */
const passFocus = () => act(() => { vi.advanceTimersToNextFrame(); vi.advanceTimersToNextFrame(); });
function take({ spec, onPreviewReady }: PreviewProps, { complete = true, animated = false, width = 474 } = {}) {
  onPreviewReady!(DRAWN, { width, height: 354 }, getGraph3DPreviewSourceHash(spec), { complete, animated });
}

const STORED = "data:image/png;base64,QUFB";
const DRAWN = "data:image/png;base64,QkJC";
const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
const other: Graph3DSpec = { ...spec, view: { ...spec.view, showGrid: !spec.view.showGrid } };
const figure = (current: Graph3DSpec = spec, id = "figure", previewSourceHash = "older"): OverlayGraph3DShape => ({
  id, type: "graph3dShape", x: 0, y: 0, props: { w: 160, h: 120, spec: current, previewAssetId: "picture", previewSourceHash },
});
const picture = {
  id: "picture", type: "image", props: { w: 480, h: 360, name: "図", src: STORED, isAnimated: false, mimeType: "image/png", fileSize: 3 },
} as OverlayAsset;
const layer = (...shapes: OverlayGraph3DShape[]) => ({ version: 1 as const, shapes, assets: { picture } });

let unmountAll: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  for (const unmount of unmountAll) unmount();
  unmountAll = [];
  vi.useRealTimers();
});

function mount(shapes: OverlayGraph3DShape[], takesEdits = true) {
  const requests: Graph3DPictureRequests = new Map(shapes.map((shape) => [shape.id, shape]));
  const onStore = vi.fn<(figure: OverlayGraph3DShape, picture: OverlayAsset | null) => boolean>(() => takesEdits);
  const ownSurfaces = new EventTarget();
  const root = createRoot(document.createElement("div"));
  const show = (...snapshots: Snapshots) => act(() => root.render(
    <OwnSurfacesContext.Provider value={ownSurfaces}>
      <Graph3DPictureFinisher requests={requests} snapshots={snapshots} onStore={onStore} />
    </OwnSurfacesContext.Provider>,
  ));
  const render = (...snapshots: Snapshots) => { show(...snapshots); passFocus(); };
  const leave = () => act(() => { ownSurfaces.dispatchEvent(new Event(LEAVE_OVERLAY_EVENT)); });
  unmountAll.push(() => act(() => root.unmount()));
  return { requests, onStore, show, render, leave };
}

describe("Graph3DPictureFinisher", () => {
  it("draws nothing until the text that was clicked has its focus", () => {
    const { show } = mount([figure()]);
    const text = document.body.appendChild(document.createElement("textarea"));
    const elementFromPoint = vi.spyOn(document, "elementFromPoint").mockReturnValue(text);
    // The text becomes a hit target only after the overlay has stepped aside.
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [],
    });
    const drawnAtFocus = vi.fn<(drawing: PreviewProps | null) => void>();
    text.addEventListener("focus", () => drawnAtFocus(drawing()));
    try {
      focusUnderlyingEditorAtPoint({ x: 0, y: 0 });
      show(layer(figure()));
      act(() => { vi.advanceTimersToNextFrame(); });
      expect([document.activeElement === text, drawing()]).toEqual([false, null]);
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(document.activeElement).toBe(text);
      expect(drawnAtFocus.mock.calls).toEqual([[null]]);
      expect(drawing()!.spec).toBe(spec);
    } finally {
      Reflect.deleteProperty(document, "elementsFromPoint");
      elementFromPoint.mockRestore();
      text.remove();
    }
  });

  it("draws what the canvas left out of sight, one figure at a time, and stores its picture", () => {
    const [first, second] = [figure(), figure(other, "second")];
    const { requests, onStore, render } = mount([first, second]);
    // While the canvas is open it takes the pictures itself.
    render(undefined);
    expect(drawing()).toBeNull();

    render(undefined, layer(second), layer(first));
    expect(document.querySelectorAll(".overlay-graph3d-unseen")).toHaveLength(1);
    expect(drawing()!.spec).toBe(spec);
    act(() => take(drawing()!));
    expect(onStore.mock.calls).toEqual([[first, expect.objectContaining({ id: expect.not.stringMatching(/^picture$/), props: expect.objectContaining({ src: DRAWN }) })]]);

    passFocus();
    expect(drawing()!.spec).toBe(other);
    act(() => take(drawing()!));
    expect(onStore).toHaveBeenCalledTimes(2);
    expect(requests.size).toBe(0);
    expect(document.querySelector(".overlay-graph3d-unseen")).toBeNull();
  });

  it("throws the picture away when the figure is changed again or undone meanwhile, and draws what is there then", () => {
    const { requests, onStore, render } = mount([figure()]);
    render(layer(figure()));
    const late = drawing()!;
    render(layer(figure(other)));
    expect(drawing()).toBeNull();
    act(() => take(late));
    expect(onStore).not.toHaveBeenCalled();

    // A redo.
    render(layer(figure()));
    act(() => take(drawing()!));
    expect(onStore).toHaveBeenCalledTimes(1);
    expect(requests.size).toBe(0);
  });

  it("keeps the earlier picture when the figure lacks a part, and waits for one of its box", () => {
    const { requests, onStore, render } = mount([figure()]);
    render(layer(figure()));
    act(() => take(drawing()!, { width: 300 }));
    expect(requests.size).toBe(1);
    act(() => take(drawing()!, { complete: false }));
    expect([requests.size, onStore.mock.calls.length]).toEqual([0, 0]);
    expect(drawing()).toBeNull();
  });

  it("takes the outdated picture off a figure that gives none in time, if it can be drawn", () => {
    const broken = { ...spec, objects: [{ ...denseGraph3DSpec().objects[0]!, inequalities: ["x^2+"] }] } as Graph3DSpec;
    const [drawable, undrawable] = [figure(), figure(broken, "broken")];
    const { requests, onStore, render } = mount([drawable, undrawable]);
    render(layer(drawable, undrawable));
    act(() => { vi.advanceTimersByTime(14_000); });
    expect(onStore).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(onStore.mock.calls).toEqual([[drawable, null]]);
    passFocus();
    expect(drawing()!.spec).toBe(broken);
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(onStore).toHaveBeenCalledTimes(1);
    expect(requests.size).toBe(0);
  });

  it("does not wait when the document is being left, but goes on if it was not after all", () => {
    const dense = figure(denseGraph3DSpec(60), "dense");
    const { onStore, render, leave } = mount([figure(), dense]);
    render(layer(figure(), dense));
    leave();
    // The other one is too dense for anyone to draw.
    expect(onStore.mock.calls).toEqual([[figure(), null]]);
    act(() => take(drawing()!));
    expect(onStore).toHaveBeenCalledTimes(2);
  });

  it("goes on waiting when it is the document beside it that is being left", () => {
    const [stays, left] = [mount([figure()]), mount([figure()])];
    stays.render(layer(figure()));
    left.render(layer(figure()));
    left.leave();
    expect(left.onStore.mock.calls).toEqual([[figure(), null]]);
    expect(stays.onStore).not.toHaveBeenCalled();
    expect(stays.requests.size).toBe(1);
  });

  it("leaves the request for later when the document takes no edits", () => {
    const { requests, render } = mount([figure()], false);
    render(layer(figure()));
    act(() => take(drawing()!));
    expect(requests.size).toBe(1);
  });
});
