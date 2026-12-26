// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { chemicalTemplates, searchChemicalTemplates } from "@/features/chemistry/catalog";
import { setAppLocale } from "@/lib/i18n/react";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { prepareOverlayShapesForPaste } from "../overlay-canvas/paste-shapes";
import ChemicalStructureDialog from "./ChemicalStructureDialog";
import { chemicalPayload } from "./insertion";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

it("selects a completed template", async () => {
  setAppLocale("ja");
  const onInsert = vi.fn();
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<ChemicalStructureDialog onInsert={onInsert} onClose={vi.fn()} />));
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
    expect(onInsert).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps an unfinished drawing through dismissal, coalesces typing and closes cleanly after undo", async () => {
  setAppLocale("ja");
  const root = createRoot(document.createElement("div"));
  const onClose = vi.fn(), onInsert = vi.fn();
  const press = (name: string) => act(async () => {
    const button = [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent) === name)!;
    button.click();
  });
  const escape = () => act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  try {
    await act(async () => root.render(<ChemicalStructureDialog onInsert={onInsert} onClose={onClose} />));
    await press("新しく描く");
    const field = document.querySelector<HTMLInputElement>("input")!;
    for (const label of ["N", "NH", "NH2"]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, label);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(document.querySelector(".chemical-structure-svg")?.textContent).toBe(label);
    }
    await escape();
    expect(onClose).not.toHaveBeenCalled();
    await press("編集を続ける");
    expect(field.value).toBe("NH2");
    await press("元に戻す");
    expect(document.querySelector(".chemical-structure-svg")?.textContent).toBe("C");
    await escape();
    expect(onClose).toHaveBeenCalledOnce();
    await press("やり直す");
    await act(async () => {
      document.querySelector('[role="presentation"]')!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await press("破棄して閉じる");
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onInsert).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});
