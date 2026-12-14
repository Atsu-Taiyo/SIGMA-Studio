// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { chemicalTemplates, searchChemicalTemplates } from "@/features/chemistry/catalog";
import { setAppLocale } from "@/lib/i18n/react";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { prepareOverlayShapesForPaste } from "../overlay-canvas/paste-shapes";
import ChemicalStructureDialog from "./ChemicalStructureDialog";
import { chemicalInsertionEnabled, chemicalPayload } from "./insertion";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.unstubAllEnvs());

it("keeps the entry closed by default and opens it only in the preview build", () => {
  vi.stubEnv("NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW", undefined);
  expect(chemicalInsertionEnabled()).toBe(false);
  vi.stubEnv("NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW", "1");
  expect(chemicalInsertionEnabled()).toBe(true);
});

it("isolates inserted diagrams from the template and from one another", () => {
  const { spec } = searchChemicalTemplates("フェノール")[0];
  const a = chemicalPayload(spec).shapes[0];
  const b = chemicalPayload(spec).shapes[0];
  expect(a.id).not.toBe(b.id);
  expect(a.props).toEqual({ w: spec.width, h: spec.height, spec });
  if (a.type !== "chemicalStructureShape" || b.type !== a.type) throw new Error("Expected diagrams");
  expect(a.props.spec).not.toBe(spec);
  expect(a.props.spec.nodes).not.toBe(b.props.spec.nodes);
  const inserted = prepareOverlayShapesForPaste({
    payload: chemicalPayload(spec), canvasWidth: 794, canvasHeight: 1123, centerAt: { x: 340, y: 440 },
  });
  const doc = createBlankDocument();
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes: inserted.shapes, assets: inserted.assets } };
  const saved = parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
  expect(saved.pageLayout!.overlay!.overlaySnapshot!.shapes).toMatchObject([{
    id: inserted.selectedIds[0], type: "chemicalStructureShape", x: 340 - spec.width / 2, y: 440 - spec.height / 2,
    props: { spec },
  }]);
});

it("selects a completed template and refuses insertion if the document becomes shared", async () => {
  setAppLocale("ja");
  const onInsert = vi.fn();
  const root = createRoot(document.createElement("div"));
  const render = (shared: boolean) => act(async () => {
    root.render(<ChemicalStructureDialog shared={shared} onInsert={onInsert} onClose={vi.fn()} />);
  });
  try {
    await render(false);
    expect(document.querySelectorAll("[data-chemical-templates] button")).toHaveLength(chemicalTemplates.length);
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const type = (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type("C2H6O");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onInsert).not.toHaveBeenCalled();
    await type("フェノール");
    expect(document.querySelectorAll("[data-chemical-templates] button")).toHaveLength(1);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    });
    expect(onInsert).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="フェノール"]')!.click());
    expect(onInsert).toHaveBeenCalledWith(searchChemicalTemplates("phenol")[0].spec);
    await render(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("共有サーバー");
    expect(document.querySelector("[data-chemical-templates]")).toBeNull();
    expect(onInsert).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});
