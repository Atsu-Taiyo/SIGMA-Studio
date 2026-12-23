// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentTextImportDialog } from "./DocumentTextTransferDialog";

const MATERIAL = JSON.stringify({
  version: "2.0", docId: "doc_1", metadata: { title: "二次関数" }, updatedAt: "2026-12-01T00:00:00.000Z",
  content: [{ type: "paragraph", id: "p_1", children: [] }],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
});

describe("DocumentTextImportDialog", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const field = () => document.querySelector("textarea")!;
  const button = (name: string) => [...document.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === name);
  const paste = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = () => act(async () => button("取り込む")!.click());

  it("hands the pasted material on under its own name, and closes", async () => {
    const onImport = vi.fn<(file: File) => Promise<void>>(async () => {}), onClose = vi.fn();
    await act(async () => root.render(<DocumentTextImportDialog onImport={onImport} onClose={onClose} />));
    await paste(MATERIAL);
    await submit();
    expect(onImport.mock.calls[0]![0].name).toBe("二次関数.sigmadoc.json");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("stays open and says why the text could not be taken in", async () => {
    const onImport = vi.fn(async () => { throw new Error("取り込める本文が見つかりませんでした。"); }), onClose = vi.fn();
    await act(async () => root.render(<DocumentTextImportDialog onImport={onImport} onClose={onClose} />));
    await paste("% 本文のない TeX");
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("取り込める本文が見つかりませんでした。");
    expect(onClose).not.toHaveBeenCalled();
    expect(field().value).toBe("% 本文のない TeX");
    // Another text can be tried at once.
    await paste(MATERIAL);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(button("取り込む")!.hasAttribute("disabled")).toBe(false);
  });

  it("leaves the keyboard and the second way out away on a touch screen", async () => {
    const show = (touch: boolean) => act(async () => root.render(<DocumentTextImportDialog touch={touch} onImport={async () => {}} onClose={() => {}} />));
    await show(false);
    expect(field().hasAttribute("data-modal-initial-focus")).toBe(true);
    expect(button("キャンセル")).toBeDefined();
    await show(true);
    expect(field().hasAttribute("data-modal-initial-focus")).toBe(false);
    expect(button("キャンセル")).toBeUndefined();
    expect(button("閉じる")).toBeDefined();
  });
});
