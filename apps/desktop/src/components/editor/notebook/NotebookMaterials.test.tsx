// @vitest-environment happy-dom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createTranslator } from "@/lib/i18n";
import { setAppLocale } from "@/lib/i18n/react";
import { createInkLine } from "@/lib/notebook-ink";
import { createMaterialRepository } from "@/lib/runtime/browser/material-repository";
import { createMemoryStoreBackend } from "@/lib/runtime/browser/memory-backend";
import type { MaterialRepository } from "@/lib/runtime/types";
import type { MaterialContent } from "@/types/material";
import { useMaterialLibraryController, type MaterialLibraryController } from "../editor-shell/use-material-library-controller";
import { figuresForMaterial, NotebookMaterials } from "./NotebookMaterials";

// Those which come with the app are looked at in `materials.test.ts`.
vi.mock("@/lib/official-templates", () => ({ listOfficialTemplateMaterials: () => [] }));
const surface = vi.hoisted(() => ({ change: undefined as undefined | ((content: MaterialContent) => void) }));
vi.mock("@/components/editor/materials/MaterialEditSurface", () => ({
  MaterialEditSurface: ({ onContentChange, metadataPanel }: { onContentChange(content: MaterialContent): void; metadataPanel: React.ReactNode }) => {
    useLayoutEffect(() => { surface.change = onContentChange; });
    return metadataPanel;
  },
}));

const box: OverlayShape = { id: "box", type: "geo", x: 0, y: 0, props: { geo: "rectangle", w: 40, h: 30, color: "#111111", labelColor: "#111111", fill: "none", dash: "solid", size: "m" } };
const drawn = (shapes: OverlayShape[] = [box]): MaterialContent => ({ blocks: [], overlaySnapshot: { version: 1, shapes, assets: {} } });
const written: MaterialContent = { ...drawn([]), blocks: [{ id: "p", type: "paragraph", children: [{ type: "text", text: "例題" }] }] };

let root: Root, shelf: MaterialRepository, library: MaterialLibraryController, board: boolean, keep: (() => void) | undefined;
const put = vi.fn(), putText = vi.fn(), saved = vi.fn();

function Note() {
  const it = useMaterialLibraryController(options);
  useLayoutEffect(() => { library = it; });
  return <NotebookMaterials library={it} board={board} keep={keep} put={put} putText={putText} saved={saved}/>;
}
const options: Parameters<typeof useMaterialLibraryController>[0] = {
  documentRef: { current: createBlankDocument() as SigmaDocument }, selectedIdRef: { current: null },
  overlaySelectionRef: { current: { selectedShapes: [], selectedAssets: {} } }, materialBlockSelectionRef: { current: null },
  commitDocumentChange: () => true, setSelectedId() {}, setSelectedInlineMath() {}, setStatusMessage() {},
  blockMutationPorts: { now: () => "2026-12-24T00:00:00Z", createId: prefix => `${prefix}-1` },
  tEditor: createTranslator("ja", "editor"), tWorkspace: createTranslator("ja", "workspace"),
  getRepository: () => shelf,
};

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(done => setTimeout(done, 0)); });
const button = (name: string) => Array.from(document.querySelectorAll<HTMLElement>("button, [role=menuitem]")).filter(b => (b.getAttribute("aria-label") ?? b.textContent) === name).at(-1);
async function press(name: string) { await act(async () => button(name)!.click()); await settle(); }
const title = () => Array.from(document.querySelectorAll("[role=dialog], [role=alertdialog]")).map(d => document.getElementById(d.getAttribute("aria-labelledby") ?? "")?.textContent);
const cards = () => Array.from(document.querySelectorAll(".material-library-item-title strong")).map(e => e.textContent);
const names = async () => (await shelf.listMaterials()).map(item => item.name);
async function open() {
  await act(async () => root.render(<Note/>));
  await settle();
  await act(async () => library.setMaterialLibraryOpen(true));
}
async function edit(name: string) { await press(`${name} の操作`); await press("編集"); }
async function type(label: string, text: string) {
  const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text); field.dispatchEvent(new Event("input", { bubbles: true })); });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  board = false;
  keep = undefined;
  shelf = createMaterialRepository(createMemoryStoreBackend());
  await shelf.createMaterial({ name: "装置", content: drawn() });
  await shelf.createMaterial({ name: "例題", content: written });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.clearAllMocks(); });

it("puts figures on the paper and a material with text into the body", async () => {
  await open();
  await press("装置 を挿入");
  expect(put).toHaveBeenCalledWith(expect.objectContaining({ kind: "overlayShapes", shapes: [expect.objectContaining({ id: "box" })] }));
  expect(putText).not.toHaveBeenCalled();
  expect(title()).toEqual([]);
  await act(async () => library.setMaterialLibraryOpen(true));
  await press("例題 を挿入");
  expect(putText).toHaveBeenCalledWith(expect.objectContaining({ blocks: written.blocks }));
  expect(put).toHaveBeenCalledOnce();
});

it("shows only figures on a board, which has no body", async () => {
  board = true;
  await open();
  expect(cards()).toEqual(["装置"]);
});

it("offers to keep what is chosen only while something is chosen, and says so when it is kept", async () => {
  await open();
  expect(button("選択範囲を素材として保存")).toBeUndefined();
  keep = () => library.openMaterialAddDialog(null, undefined, { selectedShapes: [box], selectedAssets: {} });
  await act(async () => root.render(<Note key="chosen"/>));
  await settle();
  await act(async () => library.setMaterialLibraryOpen(true));
  await press("選択範囲を素材として保存");
  expect(title()).toContain("素材に追加");
  // Every dialog of a note is left by its × only, and no field has the keyboard come up by itself.
  expect(button("キャンセル")).toBeUndefined();
  expect(document.activeElement?.tagName).not.toBe("INPUT");
  await type("素材名", "長方形");
  await press("素材に追加");
  expect(saved).toHaveBeenCalledOnce();
  expect(await names()).toContain("長方形");
});

it("keeps what was changed when the × is pressed", async () => {
  await open();
  await edit("装置");
  expect(title()).toContain("素材を編集");
  expect(button("保存")).toBeUndefined();
  await type("素材名", "ビーカー");
  await act(async () => surface.change!(drawn([{ ...box, x: 12 }])));
  await press("閉じる");
  expect(title()).not.toContain("素材を編集");
  const [kept] = (await shelf.listMaterials()).filter(item => item.name === "ビーカー");
  expect(kept.content.overlaySnapshot.shapes).toMatchObject([{ x: 12 }]);
  // Which of the two was made first depends on the clock, which counts in milliseconds.
  expect(cards().sort()).toEqual(["ビーカー", "例題"]);
});

it("keeps the name when the field was left empty, and writes nothing when nothing was changed", async () => {
  await open();
  const write = vi.spyOn(shelf, "updateMaterialMetadata");
  await edit("装置");
  await press("閉じる");
  expect(title()).not.toContain("素材を編集");
  expect(write).not.toHaveBeenCalled();
  await edit("装置");
  await type("素材名", "  ");
  await press("閉じる");
  expect(write).toHaveBeenCalledOnce();
  expect(await names()).toEqual(["装置", "例題"]);
});

it("says why a material could not be kept, and leaves it as it was at the next ×", async () => {
  await open();
  const write = vi.spyOn(shelf, "updateMaterialMetadata").mockRejectedValue(new Error("素材を保存できませんでした"));
  await edit("装置");
  await type("素材名", "ビーカー");
  await press("閉じる");
  expect(title()).toContain("素材を編集");
  expect(Array.from(document.querySelectorAll("[role=alert]")).map(e => e.textContent)).toContain("素材を保存できませんでした");
  await press("閉じる");
  expect(title()).not.toContain("素材を編集");
  expect(write).toHaveBeenCalledOnce();
  expect(await names()).toContain("装置");
});

it("asks before a material is deleted", async () => {
  await open();
  await press("装置 の操作");
  await press("削除");
  expect(title()).toContain("素材を削除");
  await press("キャンセル");
  expect(await names()).toContain("装置");
  await press("装置 の操作");
  await press("削除");
  await press("削除する");
  expect(await names()).toEqual(["例題"]);
  expect(cards()).toEqual(["例題"]);
});

it("takes writing along which hangs on a figure of the material, and lets go of what it hung on otherwise", () => {
  const at = [{ x: 4, y: 4 }, { x: 9, y: 9 }];
  const onBox = createInkLine(at, "pen", "#111111", 2, { type: "figure", shapeId: "box", rx: 0.1, ry: 0.1 });
  const onOther = createInkLine(at, "pen", "#111111", 2, { type: "figure", shapeId: "other", rx: 0.1, ry: 0.1 });
  const onText = createInkLine(at, "pen", "#111111", 2, { type: "text", blockId: "p", offset: 0, dx: 1, dy: 1 });
  const [figure, first, ...rest] = figuresForMaterial([box, onBox, onOther, onText]);
  expect(figure).toBe(box);
  expect(first).toHaveProperty("props.ink.pin", { type: "figure", shapeId: "box", rx: 0.1, ry: 0.1 });
  for (const line of rest) expect(line).not.toHaveProperty("props.ink.pin");
});
