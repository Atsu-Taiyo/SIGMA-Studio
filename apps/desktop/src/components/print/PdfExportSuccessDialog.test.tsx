// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLocale } from "@/lib/i18n/react";

import { PdfExportSuccessDialog } from "./PdfExportSuccessDialog";

let shell: HTMLDivElement;
let trigger: HTMLButtonElement;
let root: Root;

beforeAll(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  setAppLocale("ja");
  shell = document.createElement("div");
  trigger = document.createElement("button");
  trigger.textContent = "保存";
  shell.append(trigger);
  document.body.append(shell);
  trigger.focus();
  const container = document.createElement("div");
  shell.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

async function renderDialog(format?: "pdf" | "tex", problems: string[] = []) {
  const onClose = vi.fn();
  await act(async () => {
    root.render(<PdfExportSuccessDialog format={format} file={{ filePath: "/Users/test/Downloads/教材.pdf", problems }} onClose={onClose} />);
  });
  await act(async () => {
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  });
  return onClose;
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');

function press(key: string, shiftKey = false) {
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
}

describe("PdfExportSuccessDialog", () => {
  it("shows that the PDF was saved and where it was written", async () => {
    await renderDialog();
    const surface = dialog()!;

    expect(surface.getAttribute("aria-modal")).toBe("true");
    expect(surface.querySelector("h2")?.textContent).toBe("PDFを保存しました");
    expect(document.getElementById(surface.getAttribute("aria-labelledby")!)?.textContent).toBe("PDFを保存しました");
    expect(surface.textContent).toContain("PDFをこのPCに保存しました。");
    expect(surface.querySelector("code")?.getAttribute("title")).toBe("/Users/test/Downloads/教材.pdf");
    expect(surface.querySelectorAll('[aria-label="閉じる"]')).toHaveLength(1);
    expect(surface.querySelector("footer")).toBeNull();
  });

  it("says which figures are not in the file as authored, and nothing when all are", async () => {
    await renderDialog();
    expect(dialog()?.querySelector('[data-testid="saved-figure-problems"]')).toBeNull();

    await renderDialog("pdf", ["1ページ: あ", "2ページ: い", "3ページ: う", "4ページ: え", "5ページ: お"]);
    const items = Array.from(dialog()!.querySelectorAll('[data-testid="saved-figure-problems"] li'), (item) => item.textContent);
    expect(items).toEqual(["1ページ: あ", "2ページ: い", "3ページ: う", "ほか2件"]);
  });

  it("names the TeX export when the TeX file was written", async () => {
    await renderDialog("tex");
    expect(dialog()?.querySelector("h2")?.textContent).toBe("TeXを保存しました");
  });

  it("moves focus to the close button, keeps Tab inside, and isolates the page", async () => {
    await renderDialog();
    const close = dialog()!.querySelector<HTMLButtonElement>('[aria-label="閉じる"]')!;

    expect(document.activeElement).toBe(close);
    expect(shell.hasAttribute("inert")).toBe(true);
    press("Tab");
    expect(document.activeElement).toBe(close);
    press("Tab", true);
    expect(document.activeElement).toBe(close);
  });

  it("closes on Escape and on a backdrop press but not on a press inside, and returns focus", async () => {
    const onClose = await renderDialog();
    const surface = dialog()!;
    const backdrop = surface.parentElement!;

    surface.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
    backdrop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(2);

    await act(async () => root.render(null));
    expect(shell.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });
});
