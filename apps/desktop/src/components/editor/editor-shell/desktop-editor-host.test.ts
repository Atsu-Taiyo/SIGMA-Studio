// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { DEFAULT_EDITOR_HOST } from "./editor-host-defaults";
import { DESKTOP_EDITOR_HOST } from "./desktop-editor-host";

it("enables chemistry insertion in the desktop host only", () => {
  expect(DESKTOP_EDITOR_HOST.chemicalInsertionEnabled).toBe(true);
  expect(DEFAULT_EDITOR_HOST.chemicalInsertionEnabled).toBeFalsy();
});
