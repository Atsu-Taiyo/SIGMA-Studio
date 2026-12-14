// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_EDITOR_HOST } from "./editor-host-defaults";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([undefined, "1"])("only the desktop preview enables chemistry insertion (preview=%s)", async preview => {
  vi.stubEnv("NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW", preview);
  const { DESKTOP_EDITOR_HOST } = await import("./desktop-editor-host");
  expect(DESKTOP_EDITOR_HOST.chemicalInsertionEnabled).toBe(preview === "1");
  expect(DEFAULT_EDITOR_HOST.chemicalInsertionEnabled).toBeFalsy();
});
