// @vitest-environment happy-dom
import type { DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import { createNewDocument } from "@/lib/storage";
import { sampleDocument } from "@/lib/sample-document";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { openStartupScreen, type StartupScreenPorts } from "./startup-screen";
import { useWorkspaceInitialization } from "./use-workspace-initialization";

// A split pane starts from its own material instead of the workspace record.
const pane = vi.hoisted(() => ({ current: null as null | { pane: { id: string; initialFileId: string }; workspace: { layout?: undefined } } }));
vi.mock("./persistent-workspace", () => ({ usePersistentWorkspacePane: () => pane.current }));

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
afterEach(() => { act(() => root.unmount()); pane.current = null; });

type Loaded = { document: typeof sampleDocument; observedRevision: number } | null;

/**
 * Runs startup the way EditorShell wires it. Showing a material (or the open-failure screen) changes the
 * screen, as `resetEditorDocument` does, and every record lands in `records`. `shown.changes` is the count of
 * screen changes EditorShell keeps (material replaced, tabs rewritten).
 */
function startup(load: (fileId: string) => Promise<Loaded>, failure: DocumentOpenFailure | null = null) {
  const shown = { changes: 0, fileId: "" };
  const records: string[] = [];
  const show = (fileId: string) => { shown.changes += 1; shown.fileId = fileId; };
  const screen: StartupScreenPorts = {
    activateDocument: vi.fn((_document, fileId: string) => show(fileId)),
    installLayout: vi.fn(() => { shown.changes += 1; }),
    enterDocumentOpenFailureState: vi.fn(async (entered: DocumentOpenFailure, openFileIds: string[]) => {
      show(entered.fileId);
      await screen.saveWorkspaceState({ openFileIds, activeFileId: entered.fileId });
    }),
    saveWorkspaceState: vi.fn(async (state: { openFileIds: string[]; activeFileId: string }) => {
      records.push(state.activeFileId);
      return { ok: true as const };
    }),
    setSaveState: vi.fn(),
    setStatusMessage: vi.fn(),
  };
  const ports = {
    loadWorkspaceDocument: vi.fn(load),
    refreshDocumentMetadatas: vi.fn(async () => {}),
    recordShownWorkspace: vi.fn(() => screen.saveWorkspaceState({ openFileIds: ["file_a", "file_b"], activeFileId: shown.fileId })),
    setWorkspaceReady: vi.fn(),
  };
  function Probe() {
    useWorkspaceInitialization({
      ...ports,
      isEmbedded: false,
      workspaceReloadNonce: 0,
      takeRecordedDocumentOpenFailure: () => failure,
      openStartupScreen: () => openStartupScreen(screen, () => shown.changes),
      setLedgerFailure: vi.fn(),
    });
    return null;
  }
  act(() => root.render(<Probe />));
  // What tab navigation does when the user opens another material: it replaces the shown material and records it.
  const userOpens = async (fileId: string) => {
    show(fileId);
    await screen.saveWorkspaceState({ openFileIds: ["file_a", "file_b"], activeFileId: fileId });
  };
  // What tab coordination does when the user selects an AI tab: the tabs change, the shown material does not.
  const userSelectsAiTab = async () => {
    shown.changes += 1;
    await screen.saveWorkspaceState({ openFileIds: ["file_a", "file_b"], activeFileId: shown.fileId });
  };
  return { screen, ports, records, shown, userOpens, userSelectsAiTab };
}

function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("workspace startup record", () => {
  it("records the material it shows before a tab switch made while the file list is still loading", async () => {
    // The startup splash leaves after at most 3.5 s, so a slow file-list refresh leaves the tabs clickable.
    const refresh = held<void>();
    const { screen, ports, records, userOpens } = startup(async () => ({ document: structuredClone(sampleDocument), observedRevision: 1 }));
    ports.refreshDocumentMetadatas.mockImplementation(() => refresh.promise);
    await vi.waitFor(() => expect(ports.refreshDocumentMetadatas).toHaveBeenCalled());

    await act(async () => { await userOpens("file_b"); });
    await act(async () => refresh.release());
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    // The last record is the user's choice, not the material startup decided on before it.
    expect(records.slice(0, 2)).toEqual(["file_a", "file_b"]);
    expect(records.at(-1)).toBe("file_b");
    expect(screen.activateDocument).toHaveBeenCalledTimes(1);
  });

  it("keeps the material the user opened while startup was still loading its own", async () => {
    // The tabs are shown before startup has read its material, and the splash leaves after at most 3.5 s.
    const load = held<Loaded>();
    const { screen, ports, records, userOpens } = startup(() => load.promise);
    await vi.waitFor(() => expect(ports.loadWorkspaceDocument).toHaveBeenCalledWith("file_a"));

    await act(async () => { await userOpens("file_b"); });
    await act(async () => load.release({ document: structuredClone(sampleDocument), observedRevision: 1 }));
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    expect(screen.activateDocument).not.toHaveBeenCalled();
    expect(screen.setStatusMessage).not.toHaveBeenCalled();
    expect(records.every((fileId) => fileId === "file_b")).toBe(true);
  });

  it("does not bring the open-failure screen back over the material the user opened", async () => {
    const load = held<Loaded>();
    const failure = { fileId: "file_a", title: "壊れた教材" } as DocumentOpenFailure;
    const { screen, ports, userOpens } = startup(() => load.promise, failure);
    await vi.waitFor(() => expect(ports.loadWorkspaceDocument).toHaveBeenCalledWith("file_a"));

    await act(async () => { await userOpens("file_b"); });
    await act(async () => load.release(null));
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    expect(screen.enterDocumentOpenFailureState).not.toHaveBeenCalled();
  });

  it("shows and records the open-failure screen before the file list is read again", async () => {
    // Like a material that opens, the failure screen is recorded the moment it is shown, so a tab switch
    // made while the file list is still loading comes after it.
    const failure = { fileId: "file_a", title: "壊れた教材" } as DocumentOpenFailure;
    const { screen, ports } = startup(async () => null, failure);
    ports.refreshDocumentMetadatas.mockImplementation(() => new Promise<void>(() => {}));
    await vi.waitFor(() => expect(screen.enterDocumentOpenFailureState).toHaveBeenCalledWith(failure, ["file_a", "file_b"]));
  });

  it("keeps the AI tab the user selected while startup was still loading its material", async () => {
    // Selecting an AI tab leaves the shown material as it is; startup used to show its material over it.
    const load = held<Loaded>();
    const { screen, ports, userSelectsAiTab } = startup(() => load.promise);
    await vi.waitFor(() => expect(ports.loadWorkspaceDocument).toHaveBeenCalledWith("file_a"));

    await act(async () => { await userSelectsAiTab(); });
    await act(async () => load.release({ document: structuredClone(sampleDocument), observedRevision: 1 }));
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    expect(screen.installLayout).toHaveBeenCalledOnce();
    expect(screen.activateDocument).not.toHaveBeenCalled();
    expect(ports.recordShownWorkspace).toHaveBeenCalled();
  });

  it("puts a split pane's open-failure screen up only through the gate", async () => {
    // A split pane starts from its own material. Its open failure used to be put on screen before the gate,
    // over the material the user had opened there meanwhile.
    pane.current = { pane: { id: "pane-1", initialFileId: "file_a" }, workspace: {} };
    const load = held<Loaded>();
    const failure = { fileId: "file_a", title: "壊れた教材" } as DocumentOpenFailure;
    const { screen, ports, userOpens } = startup(() => load.promise, failure);
    await vi.waitFor(() => expect(ports.loadWorkspaceDocument).toHaveBeenCalledWith("file_a"));

    await act(async () => { await userOpens("file_b"); });
    await act(async () => load.release(null));
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    expect(screen.enterDocumentOpenFailureState).not.toHaveBeenCalled();
    expect(screen.setStatusMessage).not.toHaveBeenCalled();
  });

  it("does not show the new material it made when the user opened another while it was being made", async () => {
    // No candidate opens, so startup makes a new material. Making one also records it as the only open
    // material, so startup records what is on screen again after it.
    const made = held<Awaited<ReturnType<typeof createNewDocument>>>();
    vi.mocked(createNewDocument).mockImplementationOnce(async () => {
      const result = await made.promise;
      await screen.saveWorkspaceState({ openFileIds: [result.fileId], activeFileId: result.fileId });
      return result;
    });
    const { screen, ports, records, shown, userOpens } = startup(async () => null);
    await vi.waitFor(() => expect(createNewDocument).toHaveBeenCalled());

    await act(async () => { await userOpens("file_b"); });
    await act(async () => made.release({ fileId: "file_new", document: structuredClone(sampleDocument), metadata: { revision: 1 } } as Awaited<ReturnType<typeof createNewDocument>>));
    await vi.waitFor(() => expect(ports.setWorkspaceReady).toHaveBeenCalledWith(true));

    expect(screen.activateDocument).not.toHaveBeenCalled();
    expect(shown.fileId).toBe("file_b");
    expect(records).toEqual(["file_b", "file_new", "file_b"]);
    expect(screen.setStatusMessage).not.toHaveBeenCalled();
  });
});

describe("startup screen gate", () => {
  it("is the only way startup reaches the screen", () => {
    // Startup is handed the gate, not the parts that show things, so a new path cannot skip the gate.
    type Ports = Parameters<typeof useWorkspaceInitialization>[0];
    expectTypeOf<Ports>().not.toHaveProperty("activateDocument");
    expectTypeOf<Ports>().not.toHaveProperty("installLayout");
    expectTypeOf<Ports>().not.toHaveProperty("enterDocumentOpenFailureState");
    expectTypeOf<Ports>().not.toHaveProperty("saveWorkspaceState");
    expectTypeOf<Ports>().not.toHaveProperty("setSaveState");
    expectTypeOf<Ports>().not.toHaveProperty("setStatusMessage");
    const screen: StartupScreenPorts = {
      activateDocument: vi.fn(), installLayout: vi.fn(), enterDocumentOpenFailureState: vi.fn(async () => {}),
      saveWorkspaceState: vi.fn(async () => ({ ok: true })), setSaveState: vi.fn(), setStatusMessage: vi.fn(),
    };
    expect(Object.keys(openStartupScreen(screen, () => 0)).sort()).toEqual(["present", "userChangedScreen"]);
    // Taking a recorded open failure does not put it on screen; that happens in the gate.
    expectTypeOf<Ports>().not.toHaveProperty("showRecordedDocumentOpenFailure");
    expectTypeOf<Ports>().toHaveProperty("takeRecordedDocumentOpenFailure");
  });

  it("shows nothing once the user changed the screen, but does not count its own changes", async () => {
    const shown = { changes: 0 };
    const screen: StartupScreenPorts = {
      activateDocument: vi.fn(() => { shown.changes += 1; }), installLayout: vi.fn(() => { shown.changes += 1; }),
      enterDocumentOpenFailureState: vi.fn(async () => { shown.changes += 1; }),
      // Recording rewrites the tabs too.
      saveWorkspaceState: vi.fn(async () => { shown.changes += 1; return { ok: true as const }; }), setSaveState: vi.fn(), setStatusMessage: vi.fn(),
    };
    const gate = openStartupScreen(screen, () => shown.changes);

    await expect(gate.present((ui) => ui.installLayout({} as never))).resolves.toBe(true);
    await expect(gate.present(async (ui) => {
      ui.activateDocument(sampleDocument, "file_a", ["file_a"], 1);
      await ui.saveWorkspaceState({ openFileIds: ["file_a"], activeFileId: "file_a" });
    })).resolves.toBe(true);
    await expect(gate.present((ui) => ui.setStatusMessage("準備完了"))).resolves.toBe(true);
    expect(gate.userChangedScreen()).toBe(false);

    shown.changes += 1;
    expect(gate.userChangedScreen()).toBe(true);
    await expect(gate.present((ui) => ui.setStatusMessage("遅れた結果"))).resolves.toBe(false);
    expect(screen.setStatusMessage).toHaveBeenCalledExactlyOnceWith("準備完了");
  });
});
