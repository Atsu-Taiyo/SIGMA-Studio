// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Vector2 } from "three";

import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { Graph3DPreview } from "./Graph3DPreview";

const context = vi.hoisted(() => ({ lost: false }));

// There is no WebGL here: what is drawn is not of interest, only which pictures are taken and reported.
vi.mock("three", async (importOriginal) => {
  class SizeOnlyRenderer {
    domElement = document.createElement("canvas");
    outputColorSpace = "";
    private size = { width: 300, height: 150 };
    private ratio = 1;
    constructor() {
      Object.assign(this.domElement, { toBlob: undefined, toDataURL: () => "data:image/png;base64,AAAA" });
    }
    getContext() { return { isContextLost: () => context.lost }; }
    getPixelRatio() { return this.ratio; }
    setPixelRatio(ratio: number) { this.ratio = ratio; }
    getSize(target: Vector2) { return target.set(this.size.width, this.size.height); }
    setSize(width: number, height: number) {
      this.size = { width, height };
      this.domElement.width = Math.floor(width * this.ratio);
      this.domElement.height = Math.floor(height * this.ratio);
    }
    render() {}
    dispose() {}
    forceContextLoss() {}
  }
  return { ...await importOriginal<typeof import("three")>(), WebGLRenderer: SizeOnlyRenderer };
});

const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // As in a browser: an element measures 0 once it is out of the page.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.isConnected ? 160 : 0; });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.isConnected ? 120 : 0; });
});
afterEach(() => {
  context.lost = false;
  vi.restoreAllMocks();
});

type Props = Parameters<typeof Graph3DPreview>[0];

function mount(props: Props) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(<Graph3DPreview {...props} />));
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

it("stores the picture owed on unmount at the figure's size", () => {
  const sizes: Array<{ width: number; height: number }> = [];
  const { unmount } = mount({ spec, onPreviewReady: (_, size) => { sizes.push(size); } });
  const whileMounted = sizes.length;
  // Mounting owes one more picture, so leaving at once takes it after the figure left the page.
  unmount();

  expect(sizes.length).toBeGreaterThan(whileMounted);
  expect(new Set(sizes.map(({ width, height }) => `${width}x${height}`))).toEqual(new Set(["480x360"]));
});

it.each([
  ["nothing is missing", withPart({ inequalities: ["x^2+y^2+z^2 <= 1"] }), true],
  ["a part cannot be computed", withPart({ inequalities: ["x^2+"] }), false],
  ["nothing of a part is in it", withPart({ inequalities: ["x^2+y^2+z^2 <= -1"] }), false],
])("says whether the picture has the whole figure when %s", (_, figure, complete) => {
  const reported: boolean[] = [];
  mount({ spec: figure, onPreviewReady: (_src, _size, _hash, options) => { reported.push(options.complete); } }).unmount();
  expect(reported.length).toBeGreaterThan(0);
  expect(new Set(reported)).toEqual(new Set([complete]));
});

it("takes no picture once the browser has taken the WebGL context away", () => {
  context.lost = true;
  const onPreviewReady = vi.fn();
  mount({ spec, onPreviewReady }).unmount();
  expect(onPreviewReady).not.toHaveBeenCalled();
});

it("reports the camera only when a drag moved it, not for a click on the figure", () => {
  const onCameraChange = vi.fn();
  // Left out, as an author's figure may: the live camera always has them.
  const figure = { ...spec, camera: { ...spec.camera, fov: undefined, zoom: undefined } };
  const { host, unmount } = mount({ spec: figure, interactive: true, onCameraChange });
  const canvas = host.querySelector("canvas")!;
  Object.assign(canvas, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });
  const gesture = (dx: number) => {
    const at = (type: string, clientX: number) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, clientX, clientY: 10,
    }));
    act(() => { at("pointerdown", 10); if (dx) at("pointermove", 10 + dx); at("pointerup", 10 + dx); });
  };

  gesture(0);
  expect(onCameraChange).not.toHaveBeenCalled();
  gesture(40);
  expect(onCameraChange).toHaveBeenCalledTimes(1);
  unmount();
});

function withPart(part: object): typeof spec {
  return {
    ...spec,
    objects: [...spec.objects, {
      id: "part", kind: "boundedSolid", name: "立体", resolution: 16,
      bounds: { x: { min: "-1", max: "1" }, y: { min: "-1", max: "1" }, z: { min: "-1", max: "1" } }, ...part,
    }],
  } as typeof spec;
}
