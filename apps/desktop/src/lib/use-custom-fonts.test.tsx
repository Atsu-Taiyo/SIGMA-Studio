// @vitest-environment happy-dom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExtensionMenuGroup } from "./extension-contracts";
import type { LocalFontBridge, LocalFontCatalog } from "./local-font-contracts";
import { useCustomFonts } from "./use-custom-fonts";

let root: Root;
let container: HTMLDivElement;
let latest: ReturnType<typeof useCustomFonts>;

const custom = { id: "font_1", displayName: "My Font", fileName: "f.ttf", cssFamily: '"Sigma Custom Font font_1"', importedAt: "2026-10-01T00:00:00.000Z", url: "file:///f.ttf" };
const face = { family: "Example", fullName: "Example Regular", postscriptName: "Example-Regular", style: "Regular" };

function Probe() {
  const result = useCustomFonts();
  useLayoutEffect(() => { latest = result; });
  return null;
}

function install(catalog: LocalFontCatalog | Error) {
  const list = vi.fn(async () => { if (catalog instanceof Error) throw catalog; return catalog; });
  (window as Window & { sigmaLocalFonts?: LocalFontBridge }).sigmaLocalFonts = { list };
  return list;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.getElementById("sigma-custom-font-faces")?.remove();
  delete (window as Window & { sigmaLocalFonts?: unknown }).sigmaLocalFonts;
  delete (window as Window & { sigmaExtensions?: unknown }).sigmaExtensions;
  vi.restoreAllMocks();
});

describe("useCustomFonts with the local font bridge", () => {
  it("passes the PC's faces and the added fonts through", async () => {
    install({ ok: true, systemFonts: [face], fonts: [custom] });
    await act(async () => root.render(<Probe />));
    expect(latest.systemFonts).toEqual([face]);
    expect(latest.customFonts).toEqual([custom]);
  });

  it("keeps the PC's fonts unknown (null) when the host could not read them, and still loads the added fonts", async () => {
    install({ ok: true, systemFonts: null, fonts: [custom] });
    await act(async () => root.render(<Probe />));
    expect(latest.systemFonts).toBeNull();
    expect(latest.customFonts).toEqual([custom]);
  });

  it("refreshes on window focus", async () => {
    const list = install({ ok: true, systemFonts: [face], fonts: [] });
    await act(async () => root.render(<Probe />));
    list.mockResolvedValueOnce({ ok: true, systemFonts: [face, { ...face, family: "Installed Later" }], fonts: [] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(latest.systemFonts?.map((item) => item.family)).toEqual(["Example", "Installed Later"]);
  });

  it("keeps what it had when the host fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const list = install({ ok: true, systemFonts: [face], fonts: [custom] });
    await act(async () => root.render(<Probe />));
    list.mockRejectedValueOnce(new Error("down"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(latest.systemFonts).toEqual([face]);
    expect(latest.customFonts).toEqual([custom]);
  });
});

it("reloads added fonts as soon as an extension changes", async () => {
  const callbacks = new Set<(groups: ExtensionMenuGroup[]) => void>();
  Object.defineProperty(window, "sigmaExtensions", { configurable: true, value: {
    onMenuChange: (callback: (groups: ExtensionMenuGroup[]) => void) => { callbacks.add(callback); return () => { callbacks.delete(callback); }; },
  } });
  const list = install({ ok: true, systemFonts: null, fonts: [] });
  await act(async () => root.render(<Probe />));
  list.mockResolvedValueOnce({ ok: true, systemFonts: null, fonts: [{ ...custom, id: "plugin-sha", displayName: "拡張機能のフォント" }] });
  await act(async () => { callbacks.forEach(callback => callback([])); });
  expect(latest.customFonts[0]).toMatchObject({ id: "plugin-sha", displayName: "拡張機能のフォント" });
});

it("does not replace an extension refresh with an older pending font list", async () => {
  let finishOld!: (value: LocalFontCatalog) => void;
  const list = vi.fn()
    .mockImplementationOnce(() => new Promise<LocalFontCatalog>(resolve => { finishOld = resolve; }))
    .mockResolvedValue({ ok: true, systemFonts: [face], fonts: [custom] });
  (window as Window & { sigmaLocalFonts?: LocalFontBridge }).sigmaLocalFonts = { list };
  await act(async () => root.render(<Probe />));
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(latest.customFonts).toEqual([custom]);
  await act(async () => finishOld({ ok: true, systemFonts: null, fonts: [] }));
  expect(latest.customFonts).toEqual([custom]);
  expect(latest.systemFonts).toEqual([face]);
});

describe("the window's added-font faces", () => {
  const faces = () => document.getElementById("sigma-custom-font-faces");
  /** Replacing a style element's text re-creates its faces, which then load again: count the replacements. */
  function watchRewrites() {
    let rewrites = 0;
    const observer = new MutationObserver(records => { rewrites += records.length; });
    observer.observe(faces()!, { childList: true, characterData: true, subtree: true });
    return () => { observer.disconnect(); return rewrites; };
  }

  it("leaves the faces alone when the focus comes back to an unchanged list", async () => {
    const list = install({ ok: true, systemFonts: [face], fonts: [custom] });
    await act(async () => root.render(<Probe />));
    expect(faces()?.textContent).toContain('font-family:"Sigma Custom Font font_1"');
    const stop = watchRewrites();
    // The same fonts, read again: the host returns a new array each time.
    list.mockResolvedValueOnce({ ok: true, systemFonts: [face], fonts: [{ ...custom }] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(list).toHaveBeenCalledTimes(2);
    expect(stop()).toBe(0);
  });

  it("does not clear the faces while a second caller has yet to read the list", async () => {
    install({ ok: true, systemFonts: [face], fonts: [custom] });
    await act(async () => root.render(<Probe />));
    const stop = watchRewrites();
    const secondContainer = document.createElement("div");
    const second = createRoot(secondContainer);
    // As the PDF preview does when it opens beside the editor.
    await act(async () => second.render(<Probe />));
    expect(stop()).toBe(0);
    expect(faces()?.textContent).toContain('font-family:"Sigma Custom Font font_1"');
    await act(async () => second.unmount());
  });

  it("rebuilds the faces when a font is added or removed", async () => {
    const list = install({ ok: true, systemFonts: [face], fonts: [custom] });
    await act(async () => root.render(<Probe />));
    list.mockResolvedValueOnce({ ok: true, systemFonts: [face], fonts: [custom, { ...custom, id: "font_2", cssFamily: '"Sigma Custom Font font_2"', url: "file:///g.otf" }] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(faces()?.textContent).toContain('font-family:"Sigma Custom Font font_2";src:url("file:///g.otf") format("opentype")');
    list.mockResolvedValueOnce({ ok: true, systemFonts: [face], fonts: [] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(faces()?.textContent).toBe("");
  });
});
