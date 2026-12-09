// @vitest-environment happy-dom

import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ModalFrame } from "./Modal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function modal(name: string, layer: "base" | "nested") {
  const dismiss = vi.fn();
  return {
    dismiss,
    frame: (
      <ModalFrame key={name} open ariaLabel={name} layer={layer} onDismiss={dismiss}>
        <button type="button" data-modal-initial-focus>{name}の最初の操作</button>
        <button type="button">{name}の次の操作</button>
      </ModalFrame>
    ),
  };
}

function renderDialogs(modals: ReturnType<typeof modal>[]) {
  root.render(<>
    <button type="button">別の操作</button>
    <button type="button" id="modal-trigger">ダイアログを開く</button>
    {modals.map(({ frame }) => frame)}
  </>);
}

function render(...modals: ReturnType<typeof modal>[]) {
  act(() => renderDialogs(modals));
  act(() => vi.advanceTimersToNextFrame());
}

function dialog(name: string) {
  return document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${name}"]`)!;
}

function modalState(element: HTMLElement) {
  return {
    ariaModal: element.getAttribute("aria-modal"),
    inert: element.parentElement!.hasAttribute("inert"),
  };
}

function pressEscape() {
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true, cancelable: true,
    }));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  // happy-dom has no layout, so give the focus helpers a visible client rect.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  render();
  container.querySelector<HTMLButtonElement>("#modal-trigger")!.focus();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("ModalFrame layer precedence", () => {
  it("keeps a nested dialog active when a base notification opens later", () => {
    const confirmation = modal("確認", "nested");
    const notification = modal("完了通知", "base");
    const trigger = document.activeElement;
    render(confirmation);
    const confirmationDialog = dialog("確認");
    const confirmationAction = confirmationDialog.querySelectorAll("button")[1];
    confirmationAction.focus();

    render(confirmation, notification);
    const notificationDialog = dialog("完了通知");
    expect(Array.from(document.querySelectorAll("[data-modal-backdrop]"), (backdrop) => backdrop.getAttribute("data-layer")))
      .toEqual(["nested", "base"]);
    expect.soft({
      confirmation: modalState(confirmationDialog),
      notification: modalState(notificationDialog),
      focused: document.activeElement?.textContent,
    }).toEqual({
      confirmation: { ariaModal: "true", inert: false },
      notification: { ariaModal: "false", inert: true },
      focused: confirmationAction.textContent,
    });

    // Electron can commit the dismissal before the next document listener runs.
    confirmation.dismiss.mockImplementationOnce(() => flushSync(() => renderDialogs([notification])));
    pressEscape();
    expect({
      confirmationDismissals: confirmation.dismiss.mock.calls.length,
      notificationDismissals: notification.dismiss.mock.calls.length,
    }).toEqual({
      confirmationDismissals: 1,
      notificationDismissals: 0,
    });

    expect(confirmationDialog.isConnected).toBe(false);
    expect(modalState(notificationDialog)).toEqual({ ariaModal: "true", inert: false });
    expect(document.activeElement).toBe(notificationDialog.querySelector("button"));
    pressEscape();
    expect(notification.dismiss).toHaveBeenCalledTimes(1);

    render();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container.hasAttribute("aria-hidden")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it.each([
    ["base", "base"],
    ["nested", "nested"],
    ["base", "nested"],
  ] as const)("activates the later %s → %s dialog and returns focus when it closes", (firstLayer, secondLayer) => {
    const first = modal("最初", firstLayer);
    const second = modal("後から", secondLayer);
    render(first);
    const firstDialog = dialog("最初");
    const firstAction = firstDialog.querySelectorAll("button")[1];
    firstAction.focus();

    render(first, second);
    const secondDialog = dialog("後から");
    expect(modalState(firstDialog)).toEqual({ ariaModal: "false", inert: true });
    expect(modalState(secondDialog)).toEqual({ ariaModal: "true", inert: false });
    expect(document.activeElement).toBe(secondDialog.querySelector("button"));

    pressEscape();
    expect(second.dismiss).toHaveBeenCalledTimes(1);
    expect(first.dismiss).not.toHaveBeenCalled();
    render(first);
    expect(modalState(firstDialog)).toEqual({ ariaModal: "true", inert: false });
    expect(document.activeElement).toBe(firstAction);
  });
});
