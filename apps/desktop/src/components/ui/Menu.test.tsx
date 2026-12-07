// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NON_MODAL_KEYBOARD_SURFACE_SELECTOR } from "@/components/editor/overlay-canvas/selection-command-model";

import { Menu, MenuContent, MenuItem, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "./Menu";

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
