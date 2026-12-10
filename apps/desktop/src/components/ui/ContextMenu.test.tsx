// @vitest-environment happy-dom

import { act, useState, type MouseEvent, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NON_MODAL_KEYBOARD_SURFACE_SELECTOR } from "@/components/editor/overlay-canvas/selection-command-model";

import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "./ContextMenu";
import { ModalFrame } from "./Modal";

let container: HTMLDivElement;
let root: Root;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * キーを押し、Radix が後の拍で動かす焦点まで待つ。矢印での移動は次の拍、閉じたあとの戻しは
 * 面を外した後の拍 (FocusScope の unmount の setTimeout) で起きる。
 */
async function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    for (let tick = 0; tick < 2; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * 閉じたあとの焦点の戻しを待つ。開き直した面や、項目ではない入力欄から閉じたときは、戻し (FocusScope の
 * unmount の setTimeout) が `press` の2拍より遅れる。
 */
async function settleFocusReturn() {
  await act(async () => {
    for (let tick = 0; tick < 3; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function menu(name = "本文操作"): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[role="menu"][aria-label="${name}"]`);
}

function item(name: string): HTMLElement {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).find((element) => element.textContent?.startsWith(name));
  if (!found) throw new Error(`menu item not found: ${name}`);
  return found;
}

function focusedText(): string {
  return (document.activeElement?.textContent ?? "").trim();
}

/** 呼び出し側と同じ形: 開いている間だけメニューを描き、閉じたら state を消す。 */
function Harness({ children, onClose, point = { x: 40, y: 60 } }: { children: ReactNode; onClose?: () => void; point?: { x: number; y: number } }) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <textarea aria-label="本文" />
      <input aria-label="名前" />
      {open && (
        <ContextMenu
          aria-label="本文操作"
          point={point}
          onClose={() => {
            setOpen(false);
            onClose?.();
          }}
        >
          {children}
        </ContextMenu>
      )}
    </div>
  );
}

function render(node: ReactNode) {
  act(() => root.render(node));
}

const onSelect = vi.fn();

function standardItems() {
  return (
    <>
      <ContextMenuItem icon={<svg data-icon="" />} shortcut="⌘D" onSelect={() => onSelect("copy")}>複製</ContextMenuItem>
      <ContextMenuItem disabled onSelect={() => onSelect("disabled")}>貼り付け</ContextMenuItem>
      <ContextMenuSub>
        <ContextMenuSubTrigger>段組を変更</ContextMenuSubTrigger>
        <ContextMenuSubContent aria-label="段組">
          <ContextMenuRadioGroup value="2" onValueChange={(value) => onSelect(`columns:${value}`)}>
            <ContextMenuRadioItem value="2">2段組</ContextMenuRadioItem>
            <ContextMenuRadioItem value="3">3段組</ContextMenuRadioItem>
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSeparator />
      <ContextMenuItem danger onSelect={() => onSelect("delete")}>削除</ContextMenuItem>
    </>
  );
}

beforeEach(() => {
  onSelect.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ContextMenu", () => {
  it("opens as a named menu that takes focus, names items by their words only, and marks itself as floating UI", async () => {
    render(<Harness>{standardItems()}</Harness>);
    const surface = menu();
    expect(surface).not.toBeNull();
    // 見えない基準点を名前にしない (Radix の既定の aria-labelledby を外す)。
    expect(surface!.hasAttribute("aria-labelledby")).toBe(false);
    expect(surface!.contains(document.activeElement)).toBe(true);
    expect(surface!.matches(NON_MODAL_KEYBOARD_SURFACE_SELECTOR)).toBe(true);

    // アイコンとショートカットは読ませない。title やツールチップも足さない。
    const copy = item("複製");
    expect(copy.querySelector("[data-icon]")!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(copy.querySelector("kbd")!.getAttribute("aria-hidden")).toBe("true");
    expect(copy.hasAttribute("title")).toBe(false);
    expect(item("貼り付け").getAttribute("aria-disabled")).toBe("true");
    expect(surface!.querySelector('[role="separator"]')).not.toBeNull();
  });

  it("moves with the arrow keys, skipping disabled items, and jumps by typed characters", async () => {
    render(<Harness>{standardItems()}</Harness>);
    await press(menu()!, "ArrowDown");
    expect(focusedText()).toBe("複製⌘D");
    await press(document.activeElement!, "ArrowDown");
    // 無効の「貼り付け」は飛ばす。
    expect(focusedText()).toBe("段組を変更");
    await press(document.activeElement!, "ArrowDown");
    expect(focusedText()).toBe("削除");
    await press(document.activeElement!, "ArrowUp");
    expect(focusedText()).toBe("段組を変更");

    await press(document.activeElement!, "削");
    expect(focusedText()).toBe("削除");
  });

  it("opens a submenu with ArrowRight, chooses inside it, and returns with ArrowLeft", async () => {
    render(<Harness>{standardItems()}</Harness>);
    await press(menu()!, "ArrowDown");
    await press(document.activeElement!, "ArrowDown");
    expect(focusedText()).toBe("段組を変更");

    await press(document.activeElement!, "ArrowRight");
    const submenu = menu("段組");
    expect(submenu).not.toBeNull();
    expect(submenu!.contains(document.activeElement)).toBe(true);
    expect(item("2段組").getAttribute("aria-checked")).toBe("true");

    await press(document.activeElement!, "ArrowLeft");
    expect(menu("段組")).toBeNull();
    expect(focusedText()).toBe("段組を変更");

    await press(document.activeElement!, "ArrowRight");
    await press(document.activeElement!, "ArrowDown");
    await press(document.activeElement!, "Enter");
    expect(onSelect).toHaveBeenCalledWith("columns:3");
  });

  it("closes on Escape, gives focus back to where it was, and keeps Escape from window listeners", async () => {
    const onClose = vi.fn();
    const windowKeys: string[] = [];
    const listen = (event: KeyboardEvent) => windowKeys.push(event.key);
    window.addEventListener("keydown", listen);
    try {
      render(<div />);
      const body = document.createElement("textarea");
      container.append(body);
      body.focus();
      render(<Harness onClose={onClose}>{standardItems()}</Harness>);
      expect(menu()!.contains(document.activeElement)).toBe(true);

      await press(document.activeElement!, "Escape");
      expect(menu()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(body);
      expect(windowKeys).not.toContain("Escape");
    } finally {
      window.removeEventListener("keydown", listen);
    }
  });

  it("stays open and focused when it reopens at another point, and still gives focus back on Escape", async () => {
    const onClose = vi.fn();
    render(<div />);
    const body = document.createElement("textarea");
    container.append(body);
    body.focus();
    render(<Harness onClose={onClose}>{standardItems()}</Harness>);
    expect(menu()!.contains(document.activeElement)).toBe(true);

    // 開いたまま別の所を右クリックした: 呼び出し側は state の座標だけを変える。
    await act(async () => {
      root.render(<Harness onClose={onClose} point={{ x: 200, y: 120 }}>{standardItems()}</Harness>);
      for (let tick = 0; tick < 2; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    expect(menu()!.contains(document.activeElement)).toBe(true);
    const anchor = document.querySelector<HTMLElement>("[data-context-menu-anchor]")!;
    expect([anchor.style.left, anchor.style.top]).toEqual(["200px", "120px"]);

    await press(document.activeElement!, "Escape");
    await settleFocusReturn();
    expect(menu()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(body);
  });

  it("gives focus back to the other target it reopened for, when opening there moved focus to it", async () => {
    // 素材の一覧の「…」と同じ形: 開いたまま別の行の「…」を押すと、閉じる (焦点が外へ出た) と開き直すが
    // 1回の描画にまとまり、同じメニューが別の座標で描き直される。
    function RowsHarness() {
      const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);
      return (
        <div>
          <button type="button" id="row-a" onClick={() => setMenuPoint({ x: 40, y: 60 })}>A の操作</button>
          <button type="button" id="row-b" onClick={() => setMenuPoint({ x: 40, y: 160 })}>B の操作</button>
          {menuPoint && (
            <ContextMenu aria-label="本文操作" point={menuPoint} onClose={() => setMenuPoint(null)}>
              {standardItems()}
            </ContextMenu>
          )}
        </div>
      );
    }
    render(<RowsHarness />);
    const rowA = document.querySelector<HTMLButtonElement>("#row-a")!;
    const rowB = document.querySelector<HTMLButtonElement>("#row-b")!;
    rowA.focus();
    act(() => rowA.click());
    expect(menu()!.contains(document.activeElement)).toBe(true);

    await act(async () => {
      rowB.focus();
      rowB.click();
      for (let tick = 0; tick < 2; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    expect(document.querySelector<HTMLElement>("[data-context-menu-anchor]")!.style.top).toBe("160px");

    await press(document.activeElement!, "Escape");
    await settleFocusReturn();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(rowB);
  });

  it("reopens for another target at the same point, keeps focus in the new menu, and gives focus back to the button that opened it", async () => {
    // 窓の下端の素材の「…」と同じ形: 別の行の「…」が、同じ座標にメニューを開く。開いたボタンを渡す。
    function SamePointHarness() {
      const [menuFor, setMenuFor] = useState<{ id: string; opener: HTMLElement } | null>(null);
      const open = (event: MouseEvent<HTMLButtonElement>, id: string) => {
        const opener = event.currentTarget;
        setMenuFor({ id, opener });
      };
      return (
        <div>
          <button type="button" id="row-a" onClick={(event) => open(event, "a")}>A の操作</button>
          <button type="button" id="row-b" onClick={(event) => open(event, "b")}>B の操作</button>
          {menuFor && (
            <ContextMenu aria-label="本文操作" point={{ x: 40, y: 160 }} targetKey={menuFor.id} returnFocusTo={menuFor.opener} onClose={() => setMenuFor(null)}>
              <ContextMenuItem onSelect={() => onSelect(menuFor.id)}>{`${menuFor.id} を複製`}</ContextMenuItem>
            </ContextMenu>
          )}
        </div>
      );
    }
    render(<SamePointHarness />);
    const rowA = document.querySelector<HTMLButtonElement>("#row-a")!;
    const rowB = document.querySelector<HTMLButtonElement>("#row-b")!;
    rowA.focus();
    act(() => rowA.click());
    const firstMenu = menu()!;
    expect(firstMenu.contains(document.activeElement)).toBe(true);

    // B を押す。click() は焦点を動かさないので、戻り先は焦点ではなく渡したボタンで決まる。
    act(() => rowB.click());
    await settleFocusReturn();
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    expect(menu()).not.toBe(firstMenu);
    expect(document.querySelector<HTMLElement>("[data-context-menu-anchor]")!.style.top).toBe("160px");
    expect(item("b を複製")).toBeTruthy();
    // 消えた古いメニューの後始末は、焦点を A へ戻さない。
    expect(menu()!.contains(document.activeElement)).toBe(true);

    await press(document.activeElement!, "Escape");
    await settleFocusReturn();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(rowB);
  });

  it("does not run an item on the release of the press that opened the menu, but runs it on a click inside", async () => {
    render(<Harness>{standardItems()}</Harness>);
    const pointer = (type: string, target: Element) => act(() => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 2, pointerId: 1 }));
    });

    // 右ボタンを押してメニューを開き、そのまま項目の上で離した: 押し下げはメニューができる前 (外) で起きている。
    pointer("pointerup", item("複製"));
    expect(onSelect).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();

    // メニューの外を押して離しても同じ。
    pointer("pointerdown", document.body);
    pointer("pointerup", item("削除"));
    expect(onSelect).not.toHaveBeenCalled();

    // メニューの中で押し始めたクリックは実行する。
    pointer("pointerdown", item("複製"));
    pointer("pointerup", item("複製"));
    act(() => item("複製").click());
    expect(onSelect).toHaveBeenCalledWith("copy");
    expect(menu()).toBeNull();
  });

  it("does not run an item when a right press or a Control+click inside the open menu is released over another item", async () => {
    render(<Harness>{standardItems()}</Harness>);
    const pointer = (type: string, target: Element, init: PointerEventInit) => act(() => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", ...init }));
    });

    // 開いているメニューの「複製」の上で右ボタンを押し直し、「削除」の上で離す。
    pointer("pointerdown", item("複製"), { button: 2, buttons: 2 });
    pointer("pointerup", item("削除"), { button: 2, buttons: 0 });
    expect(onSelect).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();

    // macOS の Control+クリックは左ボタン (button 0) で押し、離す前に contextmenu が届く。これも右クリックと同じ。
    pointer("pointerdown", item("複製"), { button: 0, buttons: 1, ctrlKey: true });
    act(() => {
      item("複製").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
    });
    pointer("pointerup", item("削除"), { button: 0, buttons: 0, ctrlKey: true });
    expect(onSelect).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it.each(["mouse", "touch", "pen"])("runs the item where a primary %s press that started inside the menu is released", async (pointerType) => {
    render(<Harness>{standardItems()}</Harness>);
    // 左ボタン・指・ペン先で「複製」を押し、押したまま「削除」へ動かして離すと、離した「削除」を実行する (Radix の動き)。
    act(() => {
      item("複製").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 1, pointerType, button: 0, buttons: 1 }));
    });
    act(() => {
      item("削除").dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 1, pointerType, button: 0, buttons: 0 }));
    });
    expect(onSelect).toHaveBeenCalledWith("delete");
    expect(menu()).toBeNull();
  });

  it("enters a control that is not an item with Tab, leaves it back to the item, and closes from it on Escape", async () => {
    render(<div />);
    const body = document.createElement("textarea");
    container.append(body);
    body.focus();
    render(
      <Harness>
        <ContextMenuItem onSelect={() => onSelect("copy")}>複製</ContextMenuItem>
        <label>
          不透明度
          <input type="range" aria-label="不透明度" min="0" max="1" step="0.01" defaultValue="1" />
        </label>
        <ContextMenuItem onSelect={() => onSelect("delete")}>削除</ContextMenuItem>
      </Harness>,
    );
    const slider = document.querySelector<HTMLInputElement>('input[aria-label="不透明度"]')!;

    await press(menu()!, "ArrowDown");
    expect(focusedText()).toBe("複製");
    await press(document.activeElement!, "Tab");
    expect(document.activeElement).toBe(slider);
    // 入力欄から Tab で出ると、入る前の項目へ戻る (メニューの外へは出ない)。
    await press(slider, "Tab");
    expect(focusedText()).toBe("複製");
    await press(document.activeElement!, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(slider);
    expect(onSelect).not.toHaveBeenCalled();

    await press(slider, "Escape");
    await settleFocusReturn();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(body);
  });

  it("runs the item on Enter and does not pull focus back when the item moved it", async () => {
    render(
      <Harness>
        <ContextMenuItem onSelect={() => (document.querySelector<HTMLInputElement>('input[aria-label="名前"]')!).focus()}>名前を変更</ContextMenuItem>
      </Harness>,
    );
    await press(menu()!, "ArrowDown");
    await press(document.activeElement!, "Enter");
    expect(menu()).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("名前");
  });

  it("keeps pointer, mouse, key and right-click events inside the menu from reaching the canvas", async () => {
    const canvasEvents: string[] = [];
    const record = (name: string) => () => canvasEvents.push(name);
    render(
      <div
        onPointerDown={record("pointerdown")}
        onPointerMove={record("pointermove")}
        onPointerUp={record("pointerup")}
        onMouseDown={record("mousedown")}
        onMouseUp={record("mouseup")}
        onClick={record("click")}
        onDoubleClick={record("dblclick")}
        onKeyDown={record("keydown")}
        onContextMenu={record("contextmenu")}
      >
        <Harness>{standardItems()}</Harness>
      </div>,
    );
    // 面の中の項目と、Radix が面を入れる位置合わせ用の包み (面の角丸の外で離したボタンが当たる) の両方。
    const wrapper = menu()!.parentElement!;
    expect(wrapper.hasAttribute("data-radix-popper-content-wrapper")).toBe(true);
    for (const target of [item("複製"), wrapper]) {
      act(() => {
        for (const type of ["pointerdown", "pointermove", "pointerup"]) target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true }));
        for (const type of ["mousedown", "mouseup", "dblclick", "contextmenu"]) target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      });
    }
    const target = item("複製");
    await press(target, "ArrowDown");
    expect(canvasEvents).toEqual([]);
  });

  it("gives focus back to where the menu opened from after a dialog that an item opened closes", async () => {
    // happy-dom has no layout, so give the dialog's focus helpers a visible client rect.
    const rects = vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    // 本文の右クリックメニュー →「素材に追加」でダイアログ (素材の追加) を開く、と同じ形。
    function DialogHarness() {
      const [menuOpen, setMenuOpen] = useState(false);
      const [dialogOpen, setDialogOpen] = useState(false);
      return (
        <div>
          <textarea aria-label="本文" />
          <button type="button" id="open-menu" onClick={() => setMenuOpen(true)}>メニューを開く</button>
          {menuOpen && (
            <ContextMenu aria-label="本文操作" point={{ x: 40, y: 60 }} onClose={() => setMenuOpen(false)}>
              <ContextMenuItem onSelect={() => setDialogOpen(true)}>素材に追加</ContextMenuItem>
            </ContextMenu>
          )}
          <ModalFrame open={dialogOpen} ariaLabel="素材の追加" onDismiss={() => setDialogOpen(false)}>
            <input aria-label="素材の名前" data-modal-initial-focus />
          </ModalFrame>
        </div>
      );
    }
    const nextFrame = () => act(async () => { await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())); });
    try {
      render(<DialogHarness />);
      const editor = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="本文"]')!;
      editor.focus();
      // click() は焦点を動かさない。本文に焦点があるまま開く (右クリックと同じ)。
      act(() => document.querySelector<HTMLButtonElement>("#open-menu")!.click());
      await press(menu()!, "ArrowDown");
      await press(document.activeElement!, "Enter");
      await settleFocusReturn();
      await nextFrame();
      expect(menu()).toBeNull();
      // 焦点はダイアログに置いたまま、メニューの戻し先 (本文) へは動かさない。
      expect(document.activeElement?.getAttribute("aria-label")).toBe("素材の名前");

      await press(document.activeElement!, "Escape");
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(editor);
    } finally {
      rects.mockRestore();
    }
  });

  it("opens inside the dialog it was opened from, so the dialog keeps focus within itself", async () => {
    const backdrop = document.createElement("div");
    backdrop.setAttribute("data-modal-backdrop", "");
    const field = document.createElement("textarea");
    backdrop.append(field);
    document.body.append(backdrop);
    const elementFromPoint = vi.spyOn(document, "elementFromPoint").mockReturnValue(field);
    try {
      render(<Harness>{standardItems()}</Harness>);
      expect(backdrop.contains(menu())).toBe(true);
      await press(menu()!, "ArrowDown");
      await press(document.activeElement!, "ArrowDown");
      await press(document.activeElement!, "ArrowRight");
      expect(backdrop.contains(menu("段組"))).toBe(true);
    } finally {
      elementFromPoint.mockRestore();
      act(() => root.render(<div />));
      backdrop.remove();
    }
  });
});
