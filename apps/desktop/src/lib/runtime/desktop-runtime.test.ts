import { afterEach, describe, expect, it, vi } from "vitest";

import { createBlankDocument } from "@/lib/blank-document";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { getDesktopRuntime } from "@/lib/runtime/desktop-runtime";

describe("desktop runtime surface", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes only the local repositories", () => {
    installDesktopBridge();

    const runtime = getDesktopRuntime();

    expect(runtime).not.toBeNull();
    expect(Object.keys(runtime as object).sort()).toEqual([
      "ai",
      "capabilities",
      "library",
      "materials",
      "target",
      "templates",
      "workspace",
    ]);
  });

  it("keeps the desktop target on file-backed storage, not the browser store", () => {
    installDesktopBridge();

    const runtime = getDesktopRuntime();

    expect(runtime?.target).toBe("desktop");
    expect(runtime?.capabilities).toMatchObject({ desktopStorage: true, browserStorage: false });
  });

  it("does not advertise a cloud workspace capability", () => {
    installDesktopBridge();

    const runtime = getDesktopRuntime();

    expect(Object.keys(runtime?.capabilities ?? {})).not.toContain("cloudWorkspace");
  });

  it("reports a save that main could not answer in the user's words", async () => {
    const failure = new Error("Error invoking remote method 'storage:save-document': Error: EACCES: permission denied, open '/data/x'");
    installDesktopBridge({ saveDocument: vi.fn().mockRejectedValue(failure) });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(getDesktopRuntime()!.library.saveDocument("file", createBlankDocument("教材"), { expectedRevision: 1 }))
      .resolves.toEqual({ ok: false, error: createCurrentLocaleTranslator("error")("electron.storage.saveFailed") });
    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
    log.mockRestore();
  });
});

function installDesktopBridge(storage: Record<string, unknown> = {}): void {
  vi.stubGlobal("window", {
    desktopAPI: {
      isDesktop: true,
      platform: "darwin",
      storage: { listFiles: vi.fn(), ...storage },
      aiEdit: { run: vi.fn() },
      cloudWorkspace: { getStatus: vi.fn() },
    },
  });
}
