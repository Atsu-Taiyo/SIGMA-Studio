// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { MaterialLinkFailureDialog } from "./MaterialLinkFailureDialog";
import type { MaterialLinkFailureNotice } from "./editor-shell/use-document-file-commands";

async function renderDialog(failure: MaterialLinkFailureNotice | null, onClose = vi.fn()) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MaterialLinkFailureDialog failure={failure} onClose={onClose} />));
  return { dispose: () => { act(() => root.unmount()); container.remove(); }, onClose };
}

describe("MaterialLinkFailureDialog", () => {
  it("says why the link could not be opened, where it came from, and that downloading still works", async () => {
    const { dispose, onClose } = await renderDialog({ reason: "origin", host: "example.com" });
    try {
      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain("教材を開けませんでした");
      expect(dialog?.textContent).toContain("この配り元の教材は、リンクからは開けません。");
      expect(document.querySelector("[data-material-link-source]")?.textContent).toBe("example.com");
      expect(dialog?.textContent).toContain("サイトから教材ファイル（.sigma）をダウンロードし、ファイルを開いて使うこともできます。");
      act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it("omits the source when the link named none, and renders nothing without a failure", async () => {
    const unnamed = await renderDialog({ reason: "invalid", host: "" });
    try {
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("リンクの形が正しくありません。");
      expect(document.querySelector("[data-material-link-source]")).toBeNull();
    } finally {
      unnamed.dispose();
    }
    const empty = await renderDialog(null);
    try {
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      empty.dispose();
    }
  });
});
