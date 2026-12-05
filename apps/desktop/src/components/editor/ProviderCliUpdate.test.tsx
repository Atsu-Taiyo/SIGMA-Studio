// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@/lib/i18n";
import { setAppLocale } from "@/lib/i18n/react";
import type { DesktopAPI, DesktopCliUpdateResult } from "@/types/desktop";

import { describeCliUpdateResult, ProviderCliUpdate } from "./ProviderCliUpdate";

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  setAppLocale("ja");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete window.desktopAPI;
});

function installClaude(result: DesktopCliUpdateResult) {
  const claude = {
    getVersion: vi.fn().mockResolvedValue("2.1.336"),
    updateCli: vi.fn().mockResolvedValue(result),
  };
  window.desktopAPI = { claude } as unknown as DesktopAPI;
  return claude;
}

async function render(available = true) {
  await act(async () => {
    root.render(
      <ProviderCliUpdate id="claude-version" name="Claude Code" provider="claude" available={available} binPath="/Users/me/.local/bin/claude" />,
    );
  });
}

function updateButton(): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes("最新にする"));
  if (!button) throw new Error("update button not found");
  return button;
}

describe("ProviderCliUpdate", () => {
  it("shows the installed version and the new one after updating", async () => {
    const claude = installClaude({ ok: true, previousVersion: "2.1.336", currentVersion: "2.1.337", updated: true, output: "", error: null });
    await render();

    const row = document.getElementById("claude-version");
    expect(row?.textContent).toContain("Claude Codeのバージョン");
    expect(row?.textContent).toContain("2.1.336");

    await act(async () => updateButton().click());

    expect(claude.updateCli).toHaveBeenCalledOnce();
    expect(row?.textContent).toContain("2.1.337");
    expect(container.textContent).toContain("Claude Codeを 2.1.336 から 2.1.337 に更新しました。");
  });

  it("shows the reason and the CLI output when the update fails", async () => {
    installClaude({ ok: false, previousVersion: "2.1.336", currentVersion: "2.1.336", updated: false, output: "npm ERR! EACCES", error: "CLIの更新に失敗しました（終了コード 1）。" });
    await render();

    await act(async () => updateButton().click());

    expect(container.querySelector('[role="alert"]')?.textContent).toBe("CLIの更新に失敗しました（終了コード 1）。");
    const outputToggle = container.querySelector<HTMLButtonElement>('button[aria-label="CLIの出力"]');
    expect(outputToggle?.textContent).toContain("CLIの出力");
    await act(async () => outputToggle?.click());
    expect(container.querySelector("pre")?.textContent).toBe("npm ERR! EACCES");
  });

  it("stays hidden until the CLI is found", async () => {
    const claude = installClaude({ ok: true, previousVersion: null, currentVersion: null, updated: false, output: "", error: null });
    await render(false);

    expect(container.textContent).toBe("");
    expect(claude.getVersion).not.toHaveBeenCalled();
  });
});

describe("describeCliUpdateResult", () => {
  const t = createTranslator("en", "settings");

  it("says which versions it moved between", () => {
    expect(describeCliUpdateResult(
      { ok: true, previousVersion: "0.174.0", currentVersion: "0.175.0", updated: true, output: "", error: null },
      "Codex CLI",
      t,
    )).toEqual({ kind: "success", text: "Updated Codex CLI from 0.174.0 to 0.175.0." });
  });

  it("calls an unchanged version up to date", () => {
    expect(describeCliUpdateResult(
      { ok: true, previousVersion: "1.5.25", currentVersion: "1.5.25", updated: false, output: "", error: null },
      "Antigravity CLI",
      t,
    )).toEqual({ kind: "success", text: "Antigravity CLI is up to date (1.5.25)." });
  });

  it("falls back to a plain notice when no version could be read", () => {
    expect(describeCliUpdateResult(
      { ok: true, previousVersion: null, currentVersion: null, updated: false, output: "", error: null },
      "Claude Code",
      t,
    ).text).toBe("Ran the Claude Code update.");
  });
});
