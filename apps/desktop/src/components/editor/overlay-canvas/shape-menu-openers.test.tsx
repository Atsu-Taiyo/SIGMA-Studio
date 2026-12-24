// @vitest-environment happy-dom

import { act, type ComponentProps, type ContextType } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OverlayShape } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { createGraph2DSpecPreset } from "@/lib/graph2d";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { setAppLocale } from "@/lib/i18n/react";

import { DocumentWritableContext } from "../document-session-context";
import OverlayCanvasEditorClient from "../OverlayCanvasEditorClient";
import type { OverlayActionRequest } from "../page-overlay-types";
import { OverlayFormatControls } from "./menu-slots";
import { createTableShapeProps } from "./shapes/table";

/**
 * 図形のメニューは 2 つの入口から開く: 図形の右クリックと、選択カードの「…」 (`openShapeMenu` の要求)。
 * どちらも同じ項目・並び・区切り・ショートカット・灰色表示になることを、実際の編集面で開いて比べる。
 * 片方の入口だけに項目を足すと、ここで落ちる。
 */
const rect = (id: string, x: number, locked = false): OverlayShape => ({
  id, type: "geo", x, y: 100, anchor: { type: "page" }, ...(locked ? { locked: true } : {}),
  props: { w: 200, h: 100, geo: "rectangle", fill: "solid", color: "#1133cc", labelColor: "#111111", dash: "solid", size: "m" },
} as OverlayShape);
const picture = { id: "picture", type: "image", props: { w: 200, h: 100, name: "図", src: "data:image/png;base64,AAAA", isAnimated: false, mimeType: "image/png", fileSize: 3 } };
const image = (id: string, x: number): OverlayShape => ({
  id, type: "image", x, y: 100, anchor: { type: "page" }, opacity: 0.6, props: { w: 200, h: 100, assetId: "picture" },
} as OverlayShape);
const at = { y: 100, anchor: { type: "page" } } as const;
const graph = (id: string, x: number): OverlayShape => ({
  id, type: "graph2dShape", x, ...at, props: { w: 200, h: 100, spec: createGraph2DSpecPreset("sine") },
} as OverlayShape);
const figure3d = (id: string, x: number): OverlayShape => ({
  id, type: "graph3dShape", x, ...at,
  props: { w: 200, h: 100, spec: createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape"))) },
} as OverlayShape);
const table = (id: string, x: number): OverlayShape => ({ id, type: "tableShape", x, ...at, props: createTableShapeProps("plain", 200, 100) } as OverlayShape);
const group = (id: string, x: number): OverlayShape[] => [
  { id, type: "group", x, ...at, props: { w: 400, h: 100 } } as OverlayShape,
  { ...rect(`${id}-a`, x), parentId: id } as OverlayShape,
  { ...rect(`${id}-b`, x + 200), parentId: id } as OverlayShape,
];
let host: HTMLDivElement;
let root: Root;
/** The row of formats at the top of the menu, which the editor's shell draws. Without it the menu has none. */
let formats: ContextType<typeof OverlayFormatControls> = null;
beforeEach(() => {
  formats = null;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 1000));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  act(() => setAppLocale("ja"));
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const ignore = () => {};
function render(shapes: OverlayShape[], actionRequest: OverlayActionRequest | null, writable: boolean) {
  const props: ComponentProps<typeof OverlayCanvasEditorClient> = {
    externalRevision: 0,
    documentId: "doc",
    overlay: { overlaySnapshot: { version: 1, shapes, assets: { picture } } } as ComponentProps<typeof OverlayCanvasEditorClient>["overlay"],
    canvasWidth: 1200,
    canvasHeight: 1000,
    bleedValues: { x: 0, top: 0 },
    imageInsertAreaWidth: 600,
    imageInsertAreaHeight: 800,
    commandRequest: null,
    selectPointRequest: null,
    imageRequest: null,
    actionRequest,
    arrangeShortcutLabels: { front: "⇧⌘↑", forward: "⌘↑", backward: "⌘↓", back: "⇧⌘↓" },
    onCommandHandled: ignore,
    onSelectPointHandled: ignore,
    onImageHandled: ignore,
    onActionHandled: ignore,
    onRequestTextMode: ignore,
    onChange: ignore,
    onMaterialSaveRequest: ignore,
    onSelectionPdfExport: ignore,
  };
  act(() => root.render(
    <DocumentWritableContext.Provider value={writable}>
      <OverlayFormatControls.Provider value={formats}>
        <OverlayCanvasEditorClient {...props} />
      </OverlayFormatControls.Provider>
    </DocumentWritableContext.Provider>,
  ));
}

const settle = () => act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
const openMenu = () => document.querySelector<HTMLElement>('[role="menu"]');

/** メニューの中身。開くたびに変わる id と、焦点の当たり (どの項目が光っているか) だけを除く。 */
function menuMarkup(): string {
  const menu = openMenu();
  expect(menu).not.toBeNull();
  return menu!.innerHTML
    .replace(/ (id|aria-controls|aria-labelledby|tabindex)="[^"]*"/g, "")
    .replace(/ data-highlighted=""/g, "");
}

/** 読み上げで聞こえる項目の名前と、灰色かどうか。 */
function menuItems(): string[] {
  return Array.from(openMenu()!.querySelectorAll<HTMLElement>('[role^="menuitem"], [role="separator"], input[type="range"]')).map((item) => {
    if (item.getAttribute("role") === "separator") return "—";
    const name = item.getAttribute("aria-label") ?? item.querySelector("span:not([aria-hidden])")?.textContent ?? "";
    const disabled = item.hasAttribute("data-disabled") || (item as HTMLInputElement).disabled;
    return `${name}${disabled ? " (灰)" : ""}`;
  });
}

function closeMenu() {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(openMenu()).toBeNull();
}

async function openBothWays(shapes: OverlayShape[], options: { selectAll?: boolean; writable?: boolean } = {}) {
  const writable = options.writable ?? true;
  // 毎回新しい編集面で開く (同じ面に別の図形を渡しても、編集中の図形は差し替わらない)。
  act(() => root.unmount());
  root = createRoot(host);
  render(shapes, options.selectAll ? { id: 1, type: "selectShapesForBlocks", blockIds: [], allShapes: true } : null, writable);
  await settle();
  act(() => {
    host.querySelector(".overlay-canvas-bleed-surface")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: shapes[0].x + 100, clientY: 150 }),
    );
  });
  const byRightClick = { markup: menuMarkup(), items: menuItems() };
  closeMenu();

  render(shapes, { id: 2, type: "openShapeMenu", point: { x: 600, y: 40 } }, writable);
  await settle();
  const byButton = { markup: menuMarkup(), items: menuItems() };
  closeMenu();
  return { byRightClick, byButton };
}

describe("the shape menu opened by right click and by the card's 「…」", () => {
  it.each([
    ["a rectangle", [rect("a", 100)], {}],
    ["an image", [image("a", 100)], {}],
    ["a graph", [graph("a", 100)], {}],
    ["a 3D figure", [figure3d("a", 100)], {}],
    ["a table", [table("a", 100)], {}],
    ["a group", group("a", 100), {}],
    ["two shapes", [rect("a", 100), rect("b", 400)], { selectAll: true }],
    ["three shapes", [rect("a", 100), rect("b", 400), rect("c", 700)], { selectAll: true }],
    ["a locked rectangle", [rect("a", 100, true)], {}],
    ["a rectangle a viewer cannot edit", [rect("a", 100)], { writable: false }],
  ])("is the same menu for %s", async (_, shapes, options) => {
    const { byRightClick, byButton } = await openBothWays(shapes, options);
    expect(byButton.markup).toBe(byRightClick.markup);
    expect(byButton.items).toEqual(byRightClick.items);
  });

  it("offers a group the line and the fill of its members", async () => {
    formats = (entry) => <i data-formats={entry.controls.join(" ")} />;
    const offered = async (shapes: OverlayShape[]) => {
      const { byRightClick, byButton } = await openBothWays(shapes);
      expect(byButton.markup).toBe(byRightClick.markup);
      return /data-formats="([^"]*)"/.exec(byRightClick.markup)?.[1];
    };
    expect(await offered([rect("a", 100)])).toBe("stroke fill lineStyle");
    expect(await offered(group("a", 100))).toBe("stroke fill lineStyle");
  });

  it("stays open while something is chosen from a panel it has opened, and closes for a press elsewhere", async () => {
    // 色の一覧・書体・線の種類は、メニューの中ではなく body に描かれる。
    formats = () => createPortal(<div data-toolbar-popover=""><button type="button" id="swatch" /></div>, document.body);
    const shapes = [rect("a", 100)];
    render(shapes, { id: 1, type: "selectShapesForBlocks", blockIds: [], allShapes: true }, true);
    await settle();
    render(shapes, { id: 2, type: "openShapeMenu", point: { x: 600, y: 40 } }, true);
    await settle();
    const press = (target: Element) => act(() => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    });
    press(document.querySelector("#swatch")!);
    expect(openMenu()).not.toBeNull();
    press(host.querySelector(".overlay-canvas-bleed-surface")!);
    expect(openMenu()).toBeNull();
  });

  it("shows the items a user expects, in Japanese and English", async () => {
    const japanese = (await openBothWays([rect("a", 100), rect("b", 400)], { selectAll: true })).byButton.items;
    expect(japanese).toEqual([
      "グループ化", "—", "順序", "回転", "—",
      "左", "中央", "右", "上", "中央", "下", "—",
      "ロック", "素材に追加", "PDFを出力する", "PNGを出力する", "SVGを出力する", "画像としてコピー", "複製", "削除",
    ]);

    act(() => setAppLocale("en"));
    const { byRightClick, byButton } = await openBothWays([rect("a", 100), rect("b", 400)], { selectAll: true });
    expect(byButton.items).toEqual(byRightClick.items);
    expect(byButton.items).toEqual([
      "Group", "—", "Order", "Rotate", "—",
      "Left", "Center", "Right", "Top", "Middle", "Bottom", "—",
      "Lock", "Add to materials", "Export PDF", "Export PNG", "Export SVG", "Copy as image", "Duplicate", "Delete",
    ]);
  });

  it("closes the menu the 「…」 opened when pressed again, but leaves a right-click menu open", async () => {
    const shapes = [rect("a", 100)];
    render(shapes, null, true);
    await settle();
    act(() => {
      host.querySelector(".overlay-canvas-bleed-surface")!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 150 }),
      );
    });
    expect(openMenu()).not.toBeNull();
    render(shapes, { id: 1, type: "closeShapeMenu" }, true);
    await settle();
    expect(openMenu()).not.toBeNull();
    closeMenu();

    render(shapes, { id: 2, type: "openShapeMenu", point: { x: 600, y: 40 } }, true);
    await settle();
    expect(openMenu()).not.toBeNull();
    render(shapes, { id: 3, type: "closeShapeMenu" }, true);
    await settle();
    expect(openMenu()).toBeNull();
  });

  it("greys out what a locked shape or a viewer cannot do, the same both ways", async () => {
    expect((await openBothWays([rect("a", 100, true)])).byButton.items).toEqual([
      "図形の種類を変更 (灰)", "—", "順序", "回転", "—", "ロック解除", "素材に追加", "PDFを出力する", "PNGを出力する", "SVGを出力する", "画像としてコピー", "複製", "削除 (灰)",
    ]);
    expect((await openBothWays([image("a", 100)], { writable: false })).byButton.items).toEqual([
      "画像をトリミング (灰)", "画像を置き換え… (灰)", "トリミングをリセット (灰)", "元のサイズに戻す (灰)", "画像の透明度 (灰)", "—",
      "順序", "回転", "—", "ロック (灰)", "素材に追加", "PDFを出力する", "PNGを出力する", "SVGを出力する", "画像としてコピー", "複製 (灰)", "削除 (灰)",
    ]);
  });
});
