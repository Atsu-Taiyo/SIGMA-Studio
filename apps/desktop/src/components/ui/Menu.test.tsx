// @vitest-environment happy-dom

import { act, createRef, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NON_MODAL_KEYBOARD_SURFACE_SELECTOR } from "@/components/editor/overlay-canvas/selection-command-model";

import { Menu, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, restoreFocusAfterMenu } from "./Menu";

let container: HTMLDivElement;
let root: Root;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function press(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function trigger(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>("button")!;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <Menu>
        <MenuTrigger>操作</MenuTrigger>
        <MenuContent aria-label="操作">
          <MenuItem>複製</MenuItem>
          <MenuSub>
            <MenuSubTrigger>移動</MenuSubTrigger>
            <MenuSubContent aria-label="移動先">
              <MenuItem>上へ</MenuItem>
            </MenuSubContent>
          </MenuSub>
        </MenuContent>
      </Menu>,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Menu", () => {
  it("marks its surfaces as floating editor UI, so canvas shortcuts ignore keys pressed inside", () => {
    // The surfaces are portalled to body. Without the shared marker the canvas would read an arrow
    // key or Delete pressed in the menu as "move / delete the selected shape".
    press(trigger(), "Enter");
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="操作"]')!;
    expect(menu).not.toBeNull();
    expect(menu.matches(NON_MODAL_KEYBOARD_SURFACE_SELECTOR)).toBe(true);

    const subTrigger = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) => item.textContent?.includes("移動"))!;
    press(subTrigger, "ArrowRight");
    const submenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="移動先"]');
    expect(submenu).not.toBeNull();
    expect(submenu!.matches(NON_MODAL_KEYBOARD_SURFACE_SELECTOR)).toBe(true);
  });

  it("keeps an open submenu when the app moves the focus by itself, and closes it when the pointer moves to another item", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    press(trigger(), "Enter");
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="操作"]')!;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const subTrigger = items.find((item) => item.textContent?.includes("移動"))!;
    press(subTrigger, "ArrowRight");
    const submenu = () => document.querySelector('[role="menu"][aria-label="移動先"]');
    expect(submenu()).not.toBeNull();

    // Opening a material focuses the page a moment later; the item the user is about to click must stay.
    act(() => { window.dispatchEvent(new PointerEvent("pointermove")); outside.focus(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(submenu()).not.toBeNull();

    // Moving the pointer onto another item of the parent focuses it, and the submenu goes away as before.
    act(() => { window.dispatchEvent(new PointerEvent("pointermove")); items.find((item) => item.textContent === "複製")!.focus(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(submenu()).toBeNull();
    outside.remove();
  });

  it("closes on Escape without letting window listeners close what lies underneath", () => {
    const windowKeys: string[] = [];
    const listen = (event: KeyboardEvent) => windowKeys.push(event.key);
    window.addEventListener("keydown", listen);
    try {
      press(trigger(), "Enter");
      const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
      press(item, "Escape");
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(windowKeys).not.toContain("Escape");
    } finally {
      window.removeEventListener("keydown", listen);
    }
  });
});

describe("Menu opened from a button the caller owns (anchorRef)", () => {
  let content: ComponentPropsWithoutRef<typeof MenuContent> = {};

  function Harness() {
    const buttonRef = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    return (
      <>
        <input aria-label="本文" />
        <button ref={buttonRef} type="button" aria-expanded={open} onMouseEnter={() => setOpen(true)} onClick={() => setOpen(!open)}>書式</button>
        <Menu open={open} anchorRef={buttonRef} onOpenChange={setOpen}>
          <MenuContent aria-label="書式" {...content}>
            <MenuItem onSelect={() => undefined}>太字</MenuItem>
          </MenuContent>
        </Menu>
      </>
    );
  }

  const field = () => container.querySelector("input")!;
  const button = () => container.querySelector("button")!;
  const menu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="書式"]');
  const item = () => menu()!.querySelector<HTMLElement>('[role="menuitem"]')!;
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  beforeEach(() => {
    content = {};
    act(() => root.render(<Harness />));
  });

  it("takes the caller's name, moves focus in, and gives it back to where it was", async () => {
    field().focus();
    act(() => button().click());
    expect(menu()!.hasAttribute("aria-labelledby")).toBe(false);
    expect(menu()!.matches(NON_MODAL_KEYBOARD_SURFACE_SELECTOR)).toBe(true);
    expect(menu()!.contains(document.activeElement)).toBe(true);
    expect(button().hasAttribute("data-toolbar-popover-anchor-open")).toBe(true);

    act(() => item().click());
    await settle();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(button().hasAttribute("data-toolbar-popover-anchor-open")).toBe(false);
  });

  it("returns focus to the button when it was opened from the button", async () => {
    button().focus();
    act(() => button().click());
    press(item(), "Escape");
    await settle();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it("closes instead of reopening when the button is pressed again", async () => {
    act(() => button().click());
    await settle();
    act(() => {
      button().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      button().click();
    });
    await settle();
    expect(menu()).toBeNull();
  });

  it("stays open when the app moves the focus by itself, and closes when a key moved it", async () => {
    // Opening a material focuses the page a moment later. Closing then would swallow the click already on its way to an item.
    act(() => { window.dispatchEvent(new PointerEvent("pointerdown")); button().click(); });
    await settle();
    act(() => field().focus());
    await settle();
    expect(menu()).not.toBeNull();
    act(() => item().focus());
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" })); field().focus(); });
    await settle();
    expect(menu()).toBeNull();
  });

  it("follows the button which is drawn anew as another element, and stays where it is when there is none any more", () => {
    const places = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.isConnected ? new DOMRect(Number(this.dataset.left ?? 0), 10, 44, 44) : new DOMRect();
    });
    const anchorRef = createRef<HTMLButtonElement>();
    const draw = (left?: number) => {
      act(() => root.render(
        <>
          {left !== undefined && <button key={left} ref={anchorRef} type="button" data-left={left}>図形</button>}
          <Menu key="menu" open anchorRef={anchorRef}>
            <MenuContent aria-label="図形"><MenuItem>円</MenuItem></MenuContent>
          </Menu>
        </>,
      ));
      act(() => { window.dispatchEvent(new Event("resize")); });
      return document.querySelector<HTMLElement>("[data-menu-anchor]")!.style.left;
    };
    expect([draw(100), draw(300)]).toEqual(["100px", "300px"]);
    expect(anchorRef.current!.hasAttribute("data-toolbar-popover-anchor-open")).toBe(true);
    expect(draw()).toBe("300px");
    places.mockRestore();
  });

  it("does not take focus from the text being written when it opens on hover", async () => {
    content = { keepFocusOutsideAnchor: true } as typeof content;
    act(() => root.render(<Harness />));
    field().focus();
    act(() => button().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(menu()).not.toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("goes to the first item when the arrow key is pressed on the button of a menu that hover already opened", () => {
    content = { keepFocusOutsideAnchor: true } as typeof content;
    act(() => root.render(<Harness />));
    act(() => button().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    button().focus();
    press(button(), "ArrowDown");
    expect(document.activeElement).toBe(item());
  });

  it("moves focus into a hover menu when it is opened from the keyboard on the button", async () => {
    content = { keepFocusOutsideAnchor: true } as typeof content;
    act(() => root.render(<Harness />));
    button().focus();
    act(() => button().click());
    expect(menu()!.contains(document.activeElement)).toBe(true);
  });

  it("starts on the first item when a key on the button opened it, and on the surface after a pointer", async () => {
    button().focus();
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); button().click(); });
    expect(document.activeElement).toBe(item());
    press(item(), "Escape");
    await settle();
    act(() => { window.dispatchEvent(new PointerEvent("pointerdown")); button().click(); });
    expect(document.activeElement).toBe(menu());
  });
});

describe("restoreFocusAfterMenu", () => {
  it("lets a rich text editor write its own selection back instead of keeping the caret the browser guessed", () => {
    // A command that rebuilds the paragraph while the menu holds the focus leaves the DOM caret in the next one.
    const surface = document.createElement("div");
    surface.tabIndex = 0;
    let editorFocused = 0;
    Object.assign(surface, { editor: { isDestroyed: false, view: { focus: () => { editorFocused += 1; } } } });
    document.body.append(surface);
    restoreFocusAfterMenu(null, surface);
    expect(document.activeElement).toBe(surface);
    expect(editorFocused).toBe(1);
    surface.remove();
  });

  it("hands the focus back to the text being edited before running the command", () => {
    const seen: string[] = [];
    function Alignment() {
      const buttonRef = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      return (
        <>
          <div id="text" contentEditable tabIndex={0} suppressContentEditableWarning>本文</div>
          <button ref={buttonRef} type="button" id="align" onClick={() => setOpen((current) => !current)}>揃え</button>
          <Menu open={open} anchorRef={buttonRef} onOpenChange={(next) => { seen.push(`open:${next}`); setOpen(next); }}>
            <MenuContent aria-label="揃え">
              <MenuRadioGroup value="left">
                <MenuRadioItem value="center" onSelect={() => seen.push(document.activeElement?.id ?? "")}>中央</MenuRadioItem>
                <MenuRadioItem value="keep" onSelect={(event) => { event.preventDefault(); seen.push("keep"); }}>閉じない</MenuRadioItem>
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
        </>
      );
    }
    act(() => root.render(<Alignment />));
    const text = container.querySelector<HTMLElement>("#text")!;
    text.focus();
    act(() => container.querySelector<HTMLButtonElement>("#align")!.click());
    const items = document.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    act(() => { items[1].focus(); items[1].click(); });
    // 閉じない項目のときは面を閉じない。
    expect(seen).toEqual(["keep"]);
    act(() => { items[0].focus(); items[0].click(); });
    expect(seen).toEqual(["keep", "text", "open:false"]);
    expect(document.activeElement).toBe(text);
  });
});
