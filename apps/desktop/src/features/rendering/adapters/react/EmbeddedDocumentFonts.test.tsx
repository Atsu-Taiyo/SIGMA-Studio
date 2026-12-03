// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OverlaySnapshot } from "@/features/document";

import { EmbeddedDocumentFonts } from "./EmbeddedDocumentFonts";

/**
 * プラグインのフォントで作った教材は、MS 明朝などを content-addressed のフォント資源で参照する。
 * そのフォントが無い PC (そのプラグインを入れていない共同編集者など) で `@font-face` を出すと、
 * その face は読み込み失敗になり、PDF の書き出しが毎回「フォントの読み込みが終わらない」で止まった。
 */

const present = "a".repeat(64);
const missing = "b".repeat(64);
const snapshot: OverlaySnapshot = { version: 1, shapes: [], assets: {}, extensions: { "sigma.font-references": [
  { family: "MS Mincho-1b1b12af", resourceId: present },
  { family: "MS Gothic-1ca39577", resourceId: missing },
] } };

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const css = () => container.querySelector("style[data-sigma-embedded-fonts]")?.textContent ?? "";

it("drops reference faces whose font this PC does not have", async () => {
  const resolveFonts = vi.fn(async (ids: string[]) => ({
    resources: Object.fromEntries(ids.filter(id => id === present).map(id => [id, `sigma-app-font://${id}/`])),
  }));
  act(() => root.render(<EmbeddedDocumentFonts snapshot={snapshot} resolveFonts={resolveFonts} />));
  // Registered synchronously first, so a font that is present starts loading with the first layout.
  expect(css()).toContain(`sigma-app-font://${present}/`);
  await act(async () => {});
  expect(resolveFonts).toHaveBeenCalledWith([present, missing]);
  expect(css()).toContain(`font-family:"MS Mincho-1b1b12af";src:url("sigma-app-font://${present}/")`);
  expect(css()).not.toContain(missing);
  expect(css()).not.toContain("MS Gothic");
});

it("keeps every reference face when availability is unknown", async () => {
  act(() => root.render(<EmbeddedDocumentFonts snapshot={snapshot} resolveFonts={() => Promise.reject(new Error("offline"))} />));
  await act(async () => {});
  expect(css()).toContain(`sigma-app-font://${present}/`);
  expect(css()).toContain(`sigma-app-font://${missing}/`);
});

it("does not reuse an earlier document's availability", async () => {
  let release!: (value: { resources: Record<string, string> }) => void;
  const resolveFonts = vi.fn()
    .mockResolvedValueOnce({ resources: {} })
    .mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  act(() => root.render(<EmbeddedDocumentFonts snapshot={snapshot} resolveFonts={resolveFonts} />));
  await act(async () => {});
  expect(css()).toBe("");
  const next: OverlaySnapshot = { ...snapshot, extensions: { "sigma.font-references": [{ family: "MS Gothic-1ca39577", resourceId: missing }] } };
  act(() => root.render(<EmbeddedDocumentFonts snapshot={next} resolveFonts={resolveFonts} />));
  expect(css()).toContain(`sigma-app-font://${missing}/`);
  await act(async () => { release({ resources: { [missing]: `sigma-app-font://${missing}/` } }); });
  expect(css()).toContain(`sigma-app-font://${missing}/`);
});
