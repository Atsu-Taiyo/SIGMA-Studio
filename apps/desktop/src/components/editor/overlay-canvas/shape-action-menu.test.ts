import { describe, expect, it } from "vitest";

import {
  buildShapeActionMenu,
  listShapeMenuItems,
  quickShapeActions,
  shapeMenuItemAction,
  type ShapeMenuEntry,
  type ShapeMenuInput,
  type ShapeMenuItemId,
} from "./shape-action-menu";
import { methanol } from "../../../../tests/helpers/chemistry";
import type { OverlayShape } from "./types";

const rect = {
  id: "rect", type: "geo", x: 0, y: 0,
  props: { geo: "rectangle", w: 10, h: 10, color: "#111111", fill: "none", dash: "solid", size: "m" },
} as unknown as OverlayShape;
const rect2 = { ...rect, id: "rect2" } as OverlayShape;
const rect3 = { ...rect, id: "rect3" } as OverlayShape;
const text = { id: "text", type: "text", x: 0, y: 0, props: { w: 10, h: 10, color: "#111111", size: "m", blocks: [] } } as unknown as OverlayShape;
const image = { id: "img", type: "image", x: 0, y: 0, opacity: 0.4, props: { assetId: "a", w: 10, h: 10 } } as OverlayShape;
const croppedImage = {
  ...image, id: "img2",
  props: { assetId: "a", w: 10, h: 10, crop: { topLeft: { x: 0, y: 0 }, bottomRight: { x: 0.5, y: 0.5 } } },
} as OverlayShape;
const graph = (kind: string) => ({ id: `graph-${kind}`, type: "graph2dShape", x: 0, y: 0, props: { w: 10, h: 10, spec: { kind } } }) as unknown as OverlayShape;
const graph3d = { id: "g3", type: "graph3dShape", x: 0, y: 0, props: { w: 10, h: 10 } } as unknown as OverlayShape;
const table = { id: "table", type: "tableShape", x: 0, y: 0, props: { w: 10, h: 10 } } as unknown as OverlayShape;
const chart = { id: "chart", type: "chartShape", x: 0, y: 0, props: { w: 10, h: 10 } } as unknown as OverlayShape;
const group = { id: "group", type: "group", x: 0, y: 0, props: {} } as unknown as OverlayShape;

const base: Omit<ShapeMenuInput, "shapes"> = {
  locked: false,
  policyLocked: false,
  writable: true,
  svgConvertible: false,
  canSaveAsMaterial: true,
  canExportPdf: true,
};

/** メニューを 1 行ずつの文字にする。下位メニュー・整列の並びは中身ごと、灰色は末尾に (灰)。 */
function outline(entries: readonly ShapeMenuEntry[]): string[] {
  const name = (entry: { id: string; disabled: boolean }) => `${entry.id}${entry.disabled ? " (灰)" : ""}`;
  return entries.map((entry) => {
    switch (entry.kind) {
      case "format": return entry.controls.join(",");
      case "separator": return "—";
      case "item": return name(entry);
      case "submenu": return `${entry.id} ▸ [${entry.items.map(name).join(", ")}]`;
      case "grid": return `${entry.id} {${entry.items.map(name).join(", ")}}`;
      case "opacity": return `opacity ${entry.value}${entry.disabled ? " (灰)" : ""}`;
    }
  });
}

const COMMON_TAIL = [
  "order ▸ [arrange.front, arrange.forward, arrange.backward, arrange.back]",
  "rotate ▸ [transform.rotateClockwise, transform.rotateCounterclockwise, transform.horizontal, transform.vertical]",
  "—",
  "lock", "saveAsMaterial", "exportPdf", "exportPng", "exportSvg", "copyImage", "duplicate", "delete",
];

describe("buildShapeActionMenu: what each kind of selection offers", () => {
  it.each<[string, OverlayShape[], Partial<ShapeMenuInput>, string[]]>([
    ["a rectangle", [rect], {}, ["changeShapeType", "—", ...COMMON_TAIL]],
    ["a text shape (formulas included)", [text], {}, COMMON_TAIL],
    ["a PNG image", [image], {}, [
      "imageCrop", "imageReplace", "imageResetCrop (灰)", "imageNaturalSize", "opacity 0.4", "—", ...COMMON_TAIL,
    ]],
    ["a cropped SVG image", [croppedImage], { svgConvertible: true }, [
      "svgConvert", "imageCrop", "imageReplace", "imageResetCrop", "imageNaturalSize", "opacity 0.4", "—", ...COMMON_TAIL,
    ]],
    ["a cartesian graph", [graph("cartesian")], {}, [
      "graphSettings", "graphCrop", "graphOriginPick", "graphFillPick", "—", ...COMMON_TAIL,
    ]],
    ["a polar graph (no closed regions to fill)", [graph("polar")], {}, [
      "graphSettings", "graphCrop", "graphOriginPick", "graphFillPick (灰)", "—", ...COMMON_TAIL,
    ]],
    ["a 3D figure", [graph3d], {}, ["graph3dSettings", "—", ...COMMON_TAIL]],
    ["a chemical structure", [methanol], {}, ["editChemistry", "—", ...COMMON_TAIL]],
    ["a table", [table], {}, ["chartFromTable", "—", ...COMMON_TAIL]],
    ["a chart made from a table", [chart], {}, ["chartSettings", "—", ...COMMON_TAIL]],
    ["a group", [group], {}, ["ungroup", "—", ...COMMON_TAIL]],
    ["two shapes", [rect, rect2], {}, [
      "group", "—", ...COMMON_TAIL.slice(0, 2), "—",
      "align {align.left, align.center, align.right, align.top, align.middle, align.bottom}", "—", ...COMMON_TAIL.slice(3),
    ]],
    ["three shapes", [rect, rect2, rect3], {}, [
      "group", "—", ...COMMON_TAIL.slice(0, 2), "—",
      "align {align.left, align.center, align.right, align.top, align.middle, align.bottom}", "—",
      "distribute.horizontal", "distribute.vertical", "—", ...COMMON_TAIL.slice(3),
    ]],
    ["a shape in a header or footer (no material or PDF there)", [rect], { canSaveAsMaterial: false, canExportPdf: false }, [
      "changeShapeType", "—", ...COMMON_TAIL.slice(0, 4), "exportPng", "exportSvg", "copyImage", "duplicate", "delete",
    ]],
  ])("%s", (_, shapes, patch, expected) => {
    const entries = buildShapeActionMenu({ ...base, ...patch, shapes });
    const controls = shapes.length === 1 && shapes[0].type === "image" ? []
      : shapes[0].type === "text" ? ["text,stroke,fill,lineStyle", "—"]
      : shapes[0].type === "geo" ? ["stroke,fill,lineStyle", "—"] : ["opacity", "—"];
    expect(outline(entries)).toEqual([...controls, ...expected]);
    const full = new Set<string>(listShapeMenuItems(entries).map(item => item.id));
    for (const entry of entries) {
      if (entry.kind === "format") entry.controls.forEach(id => full.add(id));
      if (entry.kind === "opacity") full.add("opacity");
    }
    for (const id of quickShapeActions(entries)) expect(full.has(id)).toBe(true);
  });

  it("counts a group as one figure when its members are listed with it, as the selection card does", () => {
    const members = ["a", "b", "c"].map((id) => ({ ...rect, id, parentId: "group" }) as OverlayShape);
    // The format of the members is offered as well; what depends on the number of figures is that of the group alone.
    expect(outline(buildShapeActionMenu({ ...base, shapes: [group, ...members] })))
      .toEqual(["stroke,fill,lineStyle", "—", "ungroup", "—", ...COMMON_TAIL]);
    const withAnother = outline(buildShapeActionMenu({ ...base, shapes: [group, ...members, rect] }));
    expect(withAnother).toEqual(expect.arrayContaining(["group", "ungroup", expect.stringContaining("align {")]));
    expect(withAnother).not.toContain("distribute.horizontal");
  });

  it("offers nothing without a selection", () => {
    expect(buildShapeActionMenu({ ...base, shapes: [] })).toEqual([]);
  });
});

describe("buildShapeActionMenu: what is greyed out", () => {
  const enabled = (input: ShapeMenuInput) => listShapeMenuItems(buildShapeActionMenu(input))
    .filter((item) => !item.disabled)
    .map((item) => item.id);

  it("keeps a locked shape to unlocking, duplicating, saving as material and PDF", () => {
    const entries = buildShapeActionMenu({ ...base, shapes: [image], locked: true });
    expect(enabled({ ...base, shapes: [image], locked: true })).toEqual(["unlock", "saveAsMaterial", "exportPdf", "exportPng", "exportSvg", "copyImage", "duplicate"]);
    expect(entries).toContainEqual({ kind: "opacity", value: 0.4, disabled: true });
  });

  it("lets a read-only viewer save material and export PDF or images", () => {
    for (const shapes of [[rect], [image], [methanol], [graph("cartesian")], [rect, rect2, rect3]]) {
      expect(enabled({ ...base, shapes, writable: false })).toEqual(["saveAsMaterial", "exportPdf", "exportPng", "exportSvg", "copyImage"]);
    }
    expect(enabled({ ...base, shapes: [rect], writable: false, locked: true })).toEqual(["saveAsMaterial", "exportPdf", "exportPng", "exportSvg", "copyImage"]);
  });

  it("greys out every change while another feature (an AI edit) holds the shape", () => {
    expect(enabled({ ...base, shapes: [table], policyLocked: true })).toEqual(["saveAsMaterial", "exportPdf", "exportPng", "exportSvg", "copyImage"]);
  });
});

describe("placement item", () => {
  it("offers the numeric placement dialog next to grouping only when the selection can be placed", () => {
    const ids = (input: Parameters<typeof buildShapeActionMenu>[0]) => listShapeMenuItems(buildShapeActionMenu(input)).map((item) => item.id);
    expect(ids({ ...base, shapes: [rect] })).not.toContain("placement");
    expect(ids({ ...base, shapes: [rect], canPlace: true })).toContain("placement");
  });
});

describe("shapeMenuItemAction", () => {
  it("runs each item through the same request the selection card and shortcuts use", () => {
    const actions: Array<[Exclude<ShapeMenuItemId, "changeShapeType">, unknown]> = [
      ["imageCrop", { type: "shapeCommand", command: "imageCrop" }],
      ["graph3dSettings", { type: "shapeCommand", command: "graph3dSettings" }],
      ["chartFromTable", { type: "shapeCommand", command: "chartFromTable" }],
      ["arrange.backward", { type: "arrange", action: "backward" }],
      ["transform.horizontal", { type: "transform", action: "horizontal" }],
      ["align.middle", { type: "align", action: "middle" }],
      ["distribute.vertical", { type: "distribute", axis: "vertical" }],
      ["lock", { type: "toggleLock" }],
      ["unlock", { type: "toggleLock" }],
      ["duplicate", { type: "duplicate" }],
      ["svgConvert", { type: "svgConvert" }],
      ["exportPdf", { type: "exportPdf" }],
      ["exportPng", { type: "exportPng" }],
      ["exportSvg", { type: "exportSvg" }],
      ["copyImage", { type: "copyImage" }],
      ["placement", { type: "placement" }],
      ["editChemistry", { type: "editChemistry" }],
    ];
    for (const [id, action] of actions) {
      expect(shapeMenuItemAction(id)).toEqual(action);
    }
  });
});
