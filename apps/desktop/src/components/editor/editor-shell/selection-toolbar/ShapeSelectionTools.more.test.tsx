// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OverlayActionRequestInput, OverlaySelectionSummary } from "@/components/editor/page-overlay-types";
import type { OverlayShape } from "@/components/editor/overlay-canvas/types";

import type { SelectionToolbarShapeBinding, SelectionToolbarTextBinding } from "./binding";
import { SelectionToolbarProvider } from "./binding";
import { OverlayShapeContextMenu } from "../../overlay-canvas/context-menu";
import { buildShapeActionMenu } from "../../overlay-canvas/shape-action-menu";
import { ShapeSelectionTools } from "./ShapeSelectionTools";

/**
 * 選択カードの「…」は、右クリックと同じ図形のメニューを開く要求を送るだけで、自分のメニューを持たない。
 * カードに項目を足すと、右クリックのメニューとずれる。ずれたら落ちるよう、どの選択でも項目が無いことを確かめる。
 */
const rect = {
  id: "rect", type: "geo", x: 0, y: 0,
  props: { geo: "rectangle", w: 10, h: 10, color: "#111111", fill: "none", dash: "solid", size: "m" },
} as unknown as OverlayShape;
const shapes: Record<string, OverlayShape> = {
  rect,
  text: { id: "text", type: "text", x: 0, y: 0, props: { w: 10, h: 10, color: "#111111", size: "m", blocks: [] } } as unknown as OverlayShape,
  image: { id: "img", type: "image", x: 0, y: 0, props: { assetId: "a", w: 10, h: 10 } } as OverlayShape,
  graph: { id: "graph", type: "graph2dShape", x: 0, y: 0, props: { w: 10, h: 10, spec: { kind: "cartesian" } } } as unknown as OverlayShape,
  graph3d: { id: "g3", type: "graph3dShape", x: 0, y: 0, props: { w: 10, h: 10 } } as unknown as OverlayShape,
  table: { id: "table", type: "tableShape", x: 0, y: 0, props: { w: 10, h: 10 } } as unknown as OverlayShape,
  chart: { id: "chart", type: "chartShape", x: 0, y: 0, props: { w: 10, h: 10 } } as unknown as OverlayShape,
};

const text: SelectionToolbarTextBinding = {
  enabled: true,
  canBlockStyle: true,
  canBlockStructure: true,
  canAlign: true,
  fontSize: 12,
  fontSizeMixed: false,
  fontFamily: {
    value: "Hiragino Sans",
    label: "ヒラギノ角ゴ",
    mixed: false,
    isKnownOption: true,
    query: "",
    setQuery: vi.fn(),
    recentOptions: [],
    customOptions: [],
    groups: [],
    browserFontAccess: null,
    requestSystemFonts: vi.fn(),
    shortcut: () => undefined,
    select: vi.fn(),
  },
  blockStyle: "h2",
  blockStructure: { listType: null, orderedMarkerStyle: null, inQuoteBlock: false, inCodeBlock: false, onDivider: false, codeLanguage: null },
  bold: true,
  italic: false,
  underline: false,
  boxed: false,
  boxedVariant: "frame",
  boxedPaddingY: 0,
  boxedRoundness: 100,
  textColor: "#111111",
  textBackgroundColor: null,
  textAlign: "left",
  toggleInline: vi.fn(),
  applyBlockStyle: vi.fn(),
  applyBlockStructure: vi.fn(),
  setFontSize: vi.fn(),
  stepFontSize: vi.fn(),
  toggleBoxed: vi.fn(),
  selectBoxedVariant: vi.fn(),
  setBoxedPaddingY: vi.fn(),
  setBoxedRoundness: vi.fn(),
  setTextColor: vi.fn(),
  setTextBackgroundColor: vi.fn(),
  applyTextAlign: vi.fn(),
  insertBoxBlock: vi.fn(),
};

function binding(selected: OverlayShape[], patch: Partial<OverlaySelectionSummary> = {}, enabled = true) {
  const request = vi.fn<(request: OverlayActionRequestInput) => void>();
  const shape: SelectionToolbarShapeBinding = {
    enabled,
    selection: {
      selectedCount: selected.length,
      selectedShapeIds: selected.map((item) => item.id),
      selectedShapes: selected,
      selectedAssets: {},
      locked: false,
      hidden: false,
      grouped: false,
      canAlign: selected.length >= 2,
      canDistribute: selected.length >= 3,
      canStyleStroke: false,
      canStyleFill: false,
      canStyleLine: false,
      canStyleLineEndpoints: false,
      arrowheadStart: null,
      arrowheadEnd: null,
      fill: { kind: "unavailable" },
      ...patch,
    },
    strokeColor: null,
    fillColor: null,
    fillOpacity: 1,
    applyStyle: vi.fn(),
    fillColorPatch: () => ({}),
    request,
    saveAsMaterial: vi.fn(),
    exportPdf: vi.fn(),
  };
  return { shape, request };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

const more = () => host.querySelector<HTMLButtonElement>('button[aria-label="その他"]')!;

describe("the selection card's 「…」 button", () => {
  it.each([
    ...Object.entries(shapes).map(([kind, shape]) => [kind, [shape], {}] as const),
    ["two shapes", [rect, { ...rect, id: "rect2" } as OverlayShape], {}] as const,
    ["three shapes", [rect, { ...rect, id: "rect2" } as OverlayShape, { ...rect, id: "rect3" } as OverlayShape], {}] as const,
    ["a locked shape", [rect], { locked: true }] as const,
  ])("opens the shape menu for %s instead of a menu of its own", (_, selected, patch) => {
    const { shape, request } = binding([...selected], patch);
    act(() => root.render(<ShapeSelectionTools shape={shape} text={text} />));
    expect(more()).not.toBeNull();
    act(() => more().click());
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toMatchObject({ type: "openShapeMenu", point: { x: expect.any(Number), y: expect.any(Number) } });
    expect(document.querySelector('[role="menu"], [role="menuitem"]')).toBeNull();
  });

  it("stays usable for a viewer who cannot edit, so the menu can show what is greyed out", () => {
    const { shape, request } = binding([rect], {}, false);
    act(() => root.render(<ShapeSelectionTools shape={shape} text={text} />));
    expect(more().disabled).toBe(false);
    act(() => more().click());
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ type: "openShapeMenu" }));
  });

  it("shows the open menu as pressed, and a second press only closes it", () => {
    const { shape, request } = binding([rect], { shapeMenuOpen: true });
    act(() => root.render(<ShapeSelectionTools shape={shape} text={text} />));
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(more().getAttribute("aria-haspopup")).toBe("menu");
    act(() => {
      more().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      more().click();
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toMatchObject({ type: "closeShapeMenu" });

    // キーボード (Enter・Space) は押し下げを伴わない。閉じているメニューは開く。
    const closed = binding([rect]);
    act(() => root.render(<ShapeSelectionTools shape={closed.shape} text={text} />));
    expect(more().getAttribute("aria-expanded")).toBe("false");
    act(() => more().click());
    expect(closed.request).toHaveBeenCalledWith(expect.objectContaining({ type: "openShapeMenu" }));
  });
});

it.each(["pointer", "button"])("renders the shared format controls and full commands via %s", async targetKey => {
  const { shape } = binding([rect], {});
  const entries = buildShapeActionMenu({
    shapes: [rect], locked: false, writable: true, policyLocked: false,
    canSaveAsMaterial: true, canExportPdf: true, svgConvertible: false,
  });
  await act(async () => root.render(
    <SelectionToolbarProvider value={{ shape, text }}>
      <OverlayShapeContextMenu x={20} y={30} targetKey={targetKey} entries={entries}
        onClose={vi.fn()} onSelect={vi.fn()} onChangeShapeType={vi.fn()} onImageOpacityChange={vi.fn()} />
    </SelectionToolbarProvider>,
  ));
  const menu = document.querySelector(".overlay-shape-context-menu")!;
  expect(menu.querySelector('[aria-label="枠線"]')).not.toBeNull();
  expect(menu.querySelector('[aria-label="内部塗りつぶし"]')).not.toBeNull();
  const options = (name: string) => [...menu.querySelectorAll(`[role="group"][aria-label="${name}"] button`)].map(button => button.textContent);
  expect(options("手描き風")).toEqual(["なし", "少し"]);
  expect(options("角")).toEqual(["角ばる", "丸い"]);
  expect(menu.textContent).toContain("図形の種類を変更");
  expect(menu.textContent).toContain("PDFを出力する");
  expect(menu.querySelector('[aria-label="その他"]')).toBeNull();
});
