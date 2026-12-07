// @vitest-environment happy-dom
import { sampleDocument } from "@/lib/sample-document";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceInitialization } from "./use-workspace-initialization";

vi.mock("@/lib/storage", () => ({
  initializeDocumentWorkspace: vi.fn(async () => ({ ok: true, state: { openFileIds: ["file_a", "file_b"], activeFileId: "file_a" } })),
  listSavedDocuments: vi.fn(async () => [{ fileId: "file_a" }, { fileId: "file_b" }]),
  createNewDocument: vi.fn(),
}));

let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

describe("workspace startup record", () => {
  it("records the material it shows before a tab switch made while the file list is still loading", async () => {
    // The startup splash leaves after at most 3.5 s, so a slow file-list refresh leaves the tabs clickable.
    const records: string[] = [];
    let finishRefresh!: () => void;
    const refreshDocumentMetadatas = vi.fn(() => new Promise<void>((resolve) => { finishRefresh = resolve; }));
    const saveWorkspaceState = vi.fn(async (state: { openFileIds: string[]; activeFileId: string }) => {
      records.push(state.activeFileId);
      return { ok: true as const };
    });
    const setWorkspaceReady = vi.fn();
    function Probe() {
      useWorkspaceInitialization({
        isEmbedded: false,
        workspaceReloadNonce: 0,
        loadWorkspaceDocument: async () => ({ document: structuredClone(sampleDocument), observedRevision: 1 }),
        showRecordedDocumentOpenFailure: () => null,
        enterDocumentOpenFailureState: async () => {},
        activateDocument: vi.fn(),
        installLayout: vi.fn(),
        refreshDocumentMetadatas,
        saveWorkspaceState,
        setLedgerFailure: vi.fn(),
        setWorkspaceReady,
        setSaveState: vi.fn(),
        setStatusMessage: vi.fn(),
      });
      return null;
    }
    act(() => root.render(<Probe />));
    await vi.waitFor(() => expect(refreshDocumentMetadatas).toHaveBeenCalled());

    // The user switches to the other tab; tab navigation records its own state.
    await act(async () => { await saveWorkspaceState({ openFileIds: ["file_a", "file_b"], activeFileId: "file_b" }); });
    await act(async () => finishRefresh());
    await vi.waitFor(() => expect(setWorkspaceReady).toHaveBeenCalledWith(true));

    // The last record is the user's choice, not the material startup decided on before it.
    expect(records).toEqual(["file_a", "file_b"]);
  });
});
