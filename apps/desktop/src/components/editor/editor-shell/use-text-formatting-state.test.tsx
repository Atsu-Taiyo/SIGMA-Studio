// @vitest-environment happy-dom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY } from "@/features/document";
import { saveDefaultFontFamily } from "@/lib/default-font-preference";
import { TEXT_FORMAT_STATE_EVENT } from "./constants";
import { useTextFormattingState } from "./use-text-formatting-state";

let root: Root;
let state: ReturnType<typeof useTextFormattingState>;
const getBridge = vi.fn();
vi.mock("@/lib/desktop-bridge", () => ({ getDesktopBridge: () => getBridge() }));
function Harness() { const next = useTextFormattingState(); useLayoutEffect(() => { state = next; }); return null; }
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.clear();
  root = createRoot(document.createElement("div"));
});
afterEach(() => { act(() => root.unmount()); vi.clearAllMocks(); });

describe("preferred font state", () => {
  it("loads the last choice separately from the font reported by the current selection", async () => {
    const saveEditorPreferences = vi.fn().mockResolvedValue({ ok: true });
    getBridge.mockReturnValue({ app: { getEditorPreferences: async () => ({ fontFamily: DEFAULT_SERIF_BODY_FONT_FAMILY, defaultFontFamily: "last-chosen" }), saveEditorPreferences } });
    await act(async () => root.render(<Harness />));
    expect(state.preferredFontFamily).toBe(DEFAULT_SERIF_BODY_FONT_FAMILY);
    act(() => window.dispatchEvent(new CustomEvent(TEXT_FORMAT_STATE_EVENT, { detail: { fontFamily: "monospace" } })));
    expect(state.fontFamily).toBe("monospace");
    expect(state.preferredFontFamily).toBe(DEFAULT_SERIF_BODY_FONT_FAMILY);
    await act(async () => state.saveEditorFontFamilyPreference(""));
    expect(state.preferredFontFamily).toBe(DEFAULT_BODY_FONT_FAMILY);
    expect(saveEditorPreferences).toHaveBeenCalledWith({ fontFamily: DEFAULT_BODY_FONT_FAMILY });
  });

  it("does not overwrite a new choice with a slow settings response", async () => {
    let resolve!: (preferences: { fontFamily: string }) => void;
    getBridge.mockReturnValue({ app: { getEditorPreferences: () => new Promise((done) => { resolve = done; }), saveEditorPreferences: vi.fn().mockResolvedValue({ ok: true }) } });
    act(() => root.render(<Harness />));
    act(() => state.saveEditorFontFamilyPreference("monospace"));
    await act(async () => resolve({ fontFamily: DEFAULT_SERIF_BODY_FONT_FAMILY }));
    expect(state.preferredFontFamily).toBe("monospace");
  });

  it("starts from the default font, keeps a toolbar choice until another document, and falls back to the last choice without one", async () => {
    const saveEditorPreferences = vi.fn().mockResolvedValue({ ok: true });
    getBridge.mockReturnValue({ app: {
      getEditorPreferences: async () => ({ fontFamily: "Menlo", defaultFontFamily: DEFAULT_SERIF_BODY_FONT_FAMILY }),
      saveEditorPreferences,
    } });
    await act(async () => root.render(<Harness />));
    expect(state.defaultFontFamily).toBe(DEFAULT_SERIF_BODY_FONT_FAMILY);
    expect(state.preferredFontFamily).toBe(DEFAULT_SERIF_BODY_FONT_FAMILY);
    act(() => state.saveEditorFontFamilyPreference("Osaka"));
    expect(state.preferredFontFamily).toBe("Osaka");
    act(() => state.startDocumentFont("Menlo"));
    expect(state.preferredFontFamily).toBe("Menlo");
    act(() => state.startDocumentFont(null));
    expect(state.preferredFontFamily).toBe(DEFAULT_SERIF_BODY_FONT_FAMILY);
    await act(() => saveDefaultFontFamily(null));
    expect(saveEditorPreferences).toHaveBeenLastCalledWith({ defaultFontFamily: "last-chosen" });
    expect(state.defaultFontFamily).toBeNull();
    expect(state.preferredFontFamily).toBe("Osaka");
    act(() => state.startDocumentFont(null));
    expect(state.preferredFontFamily).toBe("Osaka");
  });

  it("restores the latest Web toolbar choice when the last-used mode is reloaded", async () => {
    getBridge.mockReturnValue(null);
    await act(async () => root.render(<Harness />));
    await act(() => saveDefaultFontFamily(null));
    act(() => state.saveEditorFontFamilyPreference(DEFAULT_SERIF_BODY_FONT_FAMILY));
    act(() => state.saveEditorFontFamilyPreference("monospace"));

    act(() => root.unmount());
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Harness />));

    expect(state.defaultFontFamily).toBeNull();
    expect(state.recentFontFamilies.slice(0, 2)).toEqual(["monospace", DEFAULT_SERIF_BODY_FONT_FAMILY]);
    expect(state.preferredFontFamily).toBe("monospace");
  });

  it("starts new documents in the TeX font while the setting is untouched", async () => {
    getBridge.mockReturnValue({ app: { getEditorPreferences: async () => ({ fontFamily: "Menlo", defaultFontFamily: null }) } });
    await act(async () => root.render(<Harness />));
    expect(state.preferredFontFamily).toBe(TEX_BODY_FONT_FAMILY);
    act(() => state.startDocumentFont(DEFAULT_BODY_FONT_FAMILY));
    expect(state.preferredFontFamily).toBe(DEFAULT_BODY_FONT_FAMILY);
  });

  it("shows the font new text starts with until a text position reports one", async () => {
    getBridge.mockReturnValue({ app: {
      getEditorPreferences: async () => ({ fontFamily: "Menlo", defaultFontFamily: null }),
      saveEditorPreferences: vi.fn().mockResolvedValue({ ok: true }),
    } });
    const report = (detail: object) => act(() => { window.dispatchEvent(new CustomEvent(TEXT_FORMAT_STATE_EVENT, { detail })); });
    await act(async () => root.render(<Harness />));
    // A new material: nothing has reported a font yet, and typing starts in TeX.
    expect(state.fontFamily).toBe(TEX_BODY_FONT_FAMILY);
    act(() => state.startDocumentFont(null));
    expect(state.fontFamily).toBe(TEX_BODY_FONT_FAMILY);
    await act(() => saveDefaultFontFamily(DEFAULT_SERIF_BODY_FONT_FAMILY));
    expect(state.fontFamily).toBe(DEFAULT_SERIF_BODY_FONT_FAMILY);
    // Once a position reports, the toolbar shows that position's font, also after the caret leaves.
    report({ enabled: true, fontFamily: DEFAULT_BODY_FONT_FAMILY });
    expect(state.fontFamily).toBe(DEFAULT_BODY_FONT_FAMILY);
    report({ enabled: false });
    await act(() => saveDefaultFontFamily(TEX_BODY_FONT_FAMILY));
    expect(state.fontFamily).toBe(DEFAULT_BODY_FONT_FAMILY);
    // Another material starts over from the font its text continues in.
    act(() => state.startDocumentFont(DEFAULT_SERIF_BODY_FONT_FAMILY));
    expect(state.fontFamily).toBe(DEFAULT_SERIF_BODY_FONT_FAMILY);
    act(() => state.startDocumentFont(null));
    expect(state.fontFamily).toBe(TEX_BODY_FONT_FAMILY);
  });
});

it("retains sizes for partial reports, but clears unavailable or disabled targets and document resets", () => {
  getBridge.mockReturnValue(null);
  act(() => root.render(<Harness />));
  const report = (detail: object) => act(() => { window.dispatchEvent(new CustomEvent(TEXT_FORMAT_STATE_EVENT, { detail })); });
  report({ fontSize: 9, enabled: true, fontSizeMixed: true });
  report({ bold: true });
  expect(state.textFontSize).toBe(9);
  expect(state.textFontSizeMixed).toBe(true);
  report({ fontSize: null, enabled: true });
  expect(state.textFontSize).toBeNull();
  report({ fontSize: 12 });
  report({ enabled: false });
  expect(state.textFontSize).toBeNull();
  report({ fontSize: 9 });
  act(() => state.setTextFontSize(null));
  expect(state.textFontSize).toBeNull();
});
