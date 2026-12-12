// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Vector2 } from "three";

import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { Graph3DPreview } from "./Graph3DPreview";

// There is no WebGL here. Only the sizes the pictures are taken at are of interest.
vi.mock("three", async (importOriginal) => {
  class SizeOnlyRenderer {
    domElement = document.createElement("canvas");
    outputColorSpace = "";
    private size = { width: 300, height: 150 };
    private ratio = 1;
    constructor() {
      Object.assign(this.domElement, { toBlob: undefined, toDataURL: () => "data:image/png;base64,AAAA" });
    }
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
afterEach(() => vi.restoreAllMocks());

it("stores the picture owed on unmount at the figure's size", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const sizes: Array<{ width: number; height: number }> = [];
  act(() => root.render(
    <Graph3DPreview spec={spec} onPreviewReady={(_, size) => { sizes.push(size); }} />,
  ));
  const whileMounted = sizes.length;
  // Mounting owes one more picture, so leaving at once takes it after the figure left the page.
  act(() => root.unmount());
  host.remove();

  expect(sizes.length).toBeGreaterThan(whileMounted);
  expect(new Set(sizes.map(({ width, height }) => `${width}x${height}`))).toEqual(new Set(["480x360"]));
});
