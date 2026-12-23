// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayChemicalStructureShape, OverlayShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { setAppLocale } from "@/lib/i18n/react";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { addShapes } from "@/lib/notebook-pages";
import { methanol } from "../../../../tests/helpers/chemistry";
import { prepareOverlayShapesForPaste } from "../overlay-canvas/paste-shapes";
import NotebookChemistry from "./NotebookChemistry";

const box = { id: "box", type: "geo", x: 10, y: 10, props: { geo: "rectangle", w: 40, h: 30 } } as unknown as OverlayShape;
/** Smaller than its structure, as after it was made smaller on the paper. */
const small: OverlayChemicalStructureShape = { ...methanol, props: { ...methanol.props, w: 60, h: 30 } };
let doc: SigmaDocument, root: Root, groups: (string | undefined)[], more: Partial<Parameters<typeof NotebookChemistry>[0]>;
const close = vi.fn(), put = vi.fn();

const show = () => act(async () => root.render(<NotebookChemistry doc={doc} put={put} close={close}
  lay={payload => prepareOverlayShapesForPaste({ payload, canvasWidth: 794, canvasHeight: 1123, centerAt: { x: 300, y: 400 } })}
  commit={(change, options) => {
    const next = change(doc);
    if (next === doc) return false;
    groups.push(options?.historyGroup);
    doc = next;
    return true;
  }} {...more}/>));
const structures = () => inkShapes(doc).filter((s): s is OverlayChemicalStructureShape => s.type === "chemicalStructureShape");
const labels = () => structures().map(s => s.props.spec.nodes.map(n => n.label).join(" "));
const button = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(b => (b.getAttribute("aria-label") ?? b.textContent) === name);
async function press(name: string) {
  await act(async () => button(name)!.click());
  await show();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  doc = addShapes(createBlankDocument(), [box], {});
  groups = [];
  more = {};
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); vi.clearAllMocks(); });

it("puts a template on the paper", async () => {
  await show();
  await press("メタン");
  expect(put).toHaveBeenCalledOnce();
  expect(put.mock.calls[0][0].shapes).toMatchObject([{ type: "chemicalStructureShape" }]);
  expect(close).toHaveBeenCalledOnce();
  expect(groups).toEqual([]);
});

it("keeps each step of a new drawing, as large as it is then, around the same middle", async () => {
  await show();
  await press("新しく描く");
  expect(button("適用")).toBeUndefined();
  expect(button("キャンセル")).toBeUndefined();
  expect(structures()).toEqual([]);
  await press("OH");
  expect(labels()).toEqual(["C OH"]);
  await press("ベンゼン環");
  const [drawn] = structures(), { w, h, spec } = drawn.props;
  expect([w, h]).toEqual([spec.width, spec.height]);
  expect([drawn.x + w / 2, drawn.y + h / 2]).toEqual([300, 400]);
  expect(inkShapes(doc)).toHaveLength(2);
  expect(new Set(groups).size).toBe(1);
  expect(groups[0]).toBeTruthy();
  await press("閉じる");
  expect(close).toHaveBeenCalledWith(drawn.id);
});

it("leaves nothing of a new drawing which was undone to its beginning", async () => {
  await show();
  await press("新しく描く");
  await press("OH");
  await press("元に戻す");
  expect(inkShapes(doc).map(s => s.id)).toEqual(["box"]);
  await press("やり直す");
  expect(labels()).toEqual(["C OH"]);
  await press("元に戻す");
  await press("閉じる");
  expect(close).toHaveBeenCalledWith(undefined);
});

it("changes a structure of the paper inside its box, as the editor of the material does", async () => {
  doc = addShapes(createBlankDocument(), [small, box], {});
  more = { shapeId: small.id };
  await show();
  await press("ベンゼン環");
  const [changed] = structures();
  expect(changed).toMatchObject({ id: small.id, x: small.x, y: small.y, props: { w: 60, h: 30 } });
  expect(changed.props.spec.nodes.length).toBeGreaterThan(2);
  expect(inkShapes(doc).map(s => s.id)).toEqual([small.id, "box"]);
  await press("元に戻す");
  expect(structures()[0].props.spec).toEqual(small.props.spec);
});

it.each(["structure", "lock", "delete"])("writes nothing over a change of its %s from elsewhere, and says so", async change => {
  doc = addShapes(createBlankDocument(), [small, box], {});
  more = { shapeId: small.id };
  await show();
  await press("ベンゼン環");
  expect(document.querySelector("[role=alert]")).toBeNull();
  doc = withInkShapes(doc, inkShapes(doc).flatMap(s => s.id !== small.id ? s : change === "delete" ? [] : change === "lock" ? { ...s, locked: true } : small));
  const theirs = doc;
  await show();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("編集中に図が変更された");
  await press("ベンゼン環");
  expect(doc).toBe(theirs);
});
