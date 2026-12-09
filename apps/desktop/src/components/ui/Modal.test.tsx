// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLocale } from "@/lib/i18n/react";

import { ModalBody, ModalFrame, ModalHeader } from "./Modal";

let root: Root;

beforeAll(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  setAppLocale("ja");
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

async function nextFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  });
}

function pressEscape() {
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

describe("ModalFrame", () => {
  it("marks the fullscreen size on the backdrop and the surface", async () => {
    await act(async () => {
      root.render(
        <ModalFrame open onDismiss={() => {}} size="fullscreen" ariaLabel="PDFプレビュー" surfaceClassName="preview-drawer">
          <button type="button">閉じる</button>
        </ModalFrame>,
      );
    });
    const surface = document.body.querySelector<HTMLElement>('[role="dialog"]')!;

    expect(surface.dataset.size).toBe("fullscreen");
    expect(surface.parentElement?.dataset.size).toBe("fullscreen");
    expect(surface.parentElement?.hasAttribute("data-modal-backdrop")).toBe(true);
    expect(surface.classList.contains("preview-drawer")).toBe(true);
    expect(surface.getAttribute("aria-label")).toBe("PDFプレビュー");
  });

  it("describes the surface with the given element and keeps the header title as its name", async () => {
    await act(async () => {
      root.render(
        <ModalFrame open onDismiss={() => {}} size="sm" ariaDescribedBy="close-save-description">
          <ModalHeader title="保存できませんでした" onClose={() => {}} hideCloseButton />
          <ModalBody><p id="close-save-description">説明</p></ModalBody>
        </ModalFrame>,
      );
    });
    const surface = document.body.querySelector<HTMLElement>('[role="dialog"]')!;

    expect(surface.getAttribute("aria-describedby")).toBe("close-save-description");
    expect(document.getElementById(surface.getAttribute("aria-labelledby")!)?.textContent).toBe("保存できませんでした");
    expect(surface.querySelector("button")).toBeNull();
  });

  it("puts a dialog opened from a fullscreen surface on top and leaves Escape to it", async () => {
    const closePreview = vi.fn();
    const closeChild = vi.fn();
    const render = (childOpen: boolean) => root.render(
      <ModalFrame open onDismiss={closePreview} size="fullscreen" closeOnEscape={false} ariaLabel="PDFプレビュー">
        <button type="button" data-modal-initial-focus>プレビューを閉じる</button>
        <ModalFrame open={childOpen} onDismiss={closeChild} size="sm" ariaLabel="保存しました">
          <button type="button">閉じる</button>
        </ModalFrame>
      </ModalFrame>,
    );
    await act(async () => render(false));
    await nextFrame();
    const previewClose = document.body.querySelector<HTMLButtonElement>("button")!;
    expect(document.activeElement).toBe(previewClose);

    pressEscape();
    expect(closePreview).not.toHaveBeenCalled();

    await act(async () => render(true));
    await nextFrame();
    const [preview, child] = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'));
    const [previewBackdrop, childBackdrop] = [preview.parentElement!, child.parentElement!];
    expect(child.getAttribute("aria-modal")).toBe("true");
    expect(preview.getAttribute("aria-modal")).toBe("false");
    expect(previewBackdrop.compareDocumentPosition(childBackdrop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(previewBackdrop.hasAttribute("inert")).toBe(true);
    expect(child.contains(document.activeElement)).toBe(true);

    pressEscape();
    expect(closeChild).toHaveBeenCalledTimes(1);
    expect(closePreview).not.toHaveBeenCalled();

    await act(async () => render(false));
    expect(previewBackdrop.hasAttribute("inert")).toBe(false);
    expect(preview.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(previewClose);
  });
});
