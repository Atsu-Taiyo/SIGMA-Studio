// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from "vitest";

import { leaveImportNotes, takeImportNotes, type ImportNotes } from "./import-notes";

const notes: ImportNotes = { recoveryIssues: [], importIssues: [{ code: "font-substitution", detail: "Example Mincho" }] };

beforeEach(() => window.sessionStorage.clear());

it("hands over what an import found once, and only to the material it belongs to", () => {
  leaveImportNotes("made", notes);
  expect(takeImportNotes("another")).toBeNull();
  expect(takeImportNotes("made")).toEqual(notes);
  expect(takeImportNotes("made")).toBeNull();
});

it("leaves nothing when there is nothing to tell, and never stops an import where nothing can be kept", () => {
  leaveImportNotes("made", { recoveryIssues: [] });
  expect(window.sessionStorage.length).toBe(0);
  const full = vi.spyOn(window.sessionStorage, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  expect(() => leaveImportNotes("made", notes)).not.toThrow();
  full.mockRestore();
  window.sessionStorage.setItem("sigma-studio:import-notes", "{");
  expect(takeImportNotes("made")).toBeNull();
});
