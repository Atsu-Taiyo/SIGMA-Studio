// @vitest-environment happy-dom
import type { DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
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
        getShownDocumentGeneration: () => 0,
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

  type Loaded = { document: typeof sampleDocument; observedRevision: number } | null;
  function startup(load: Promise<Loaded>, failure: DocumentOpenFailure | null = null) {
    const shown = { generation: 0 };
    const records: string[] = [];
    const ports = {
      activateDocument: vi.fn(),
      enterDocumentOpenFailureState: vi.fn(async () => {}),
      loadWorkspaceDocument: vi.fn(() => load),
      refreshDocumentMetadatas: vi.fn(async () => {}),
      saveWorkspaceState: vi.fn(async (state: { openFileIds: string[]; activeFileId: string }) => {
        records.push(state.activeFileId);
        return { ok: true as const };
      }),
      setWorkspaceReady: vi.fn(),
    };
    function Probe() {
      useWorkspaceInitialization({
        ...ports,
        isEmbedded: false,
        workspaceReloadNonce: 0,
        showRecordedDocumentOpenFailure: () => failure,
        installLayout: vi.fn(),
        getShownDocumentGeneration: () => shown.generation,
        setLedgerFailure: vi.fn(),
        setSaveState: vi.fn(),
        setStatusMessage: vi.fn(),
      });
      return null;
    }
    act(() => root.render(<Probe />));
    // What tab navigation does when the user opens another material: it replaces the shown material and records it.
    const userOpens = async (fileId: string) => {
      shown.generation += 1;
      await ports.saveWorkspaceState({ openFileIds: ["file_a", "file_b"], activeFileId: fileId });
    };
    return { ports, records, userOpens };
  }

  it("keeps the material the user opened while startup was still loading its own", async () => {
    // The tabs are shown before startup has read its material, and the splash leaves after at most 3.5 s.
    let finishLoad!: (loaded: Loaded) => void;
    const { ports, records, userOpens } = startup(new Promise((resolve) => { finishLoad = resolve; }));
    await vi.waitFor(() => expect(ports.loadWorkspaceDocument).toHaveBeenCalledWith("file_a"));

    await act(async () => { await userOpens("file_b"); });
    await act(async () => finishLoad({ document: structuredClone(sampleDocument), observedRevision: 1 }));
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    expect(ports.activateDocument).not.toHaveBeenCalled();
    expect(records).toEqual(["file_b"]);
  });

  it("does not bring the open-failure screen back over the material the user opened", async () => {
    let finishLoad!: (loaded: Loaded) => void;
    const failure = { fileId: "file_a", title: "壊れた教材" } as DocumentOpenFailure;
    const { ports, userOpens } = startup(new Promise((resolve) => { finishLoad = resolve; }), failure);
    await vi.waitFor(() => expect(ports.loadWorkspaceDocument).toHaveBeenCalledWith("file_a"));

    await act(async () => { await userOpens("file_b"); });
    await act(async () => finishLoad(null));
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    expect(ports.enterDocumentOpenFailureState).not.toHaveBeenCalled();
  });

  it("shows and records the open-failure screen before the file list is read again", async () => {
    // Like a material that opens, the failure screen is recorded the moment it is shown, so a tab switch
    // made while the file list is still loading comes after it.
    const failure = { fileId: "file_a", title: "壊れた教材" } as DocumentOpenFailure;
    const { ports } = startup(Promise.resolve(null), failure);
    ports.refreshDocumentMetadatas.mockImplementation(() => new Promise<void>(() => {}));
    await vi.waitFor(() => expect(ports.enterDocumentOpenFailureState).toHaveBeenCalledWith(failure, ["file_a", "file_b"]));
  });
});
