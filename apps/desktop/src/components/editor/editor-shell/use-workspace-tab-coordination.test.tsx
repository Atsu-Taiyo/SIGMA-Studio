// @vitest-environment happy-dom
import { aiWorkspaceTab, createSingleGroupWorkspaceLayout, reconcileWorkspaceLayoutDocuments } from "@/lib/workspace-tab-groups";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentTabOpenOptions } from "./document-tab-commands";
import { openStartupScreen, type StartupScreenPorts } from "./startup-screen";
import { useWorkspaceTabCoordination } from "./use-workspace-tab-coordination";

vi.mock("@/lib/storage", () => ({ saveWorkspaceState: vi.fn(async () => ({ ok: true })) }));
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

describe("workspace layout owner", () => {
  it("retains a split during immediate document-open reconciliation before React renders", async () => {
    let owner!: ReturnType<typeof useWorkspaceTabCoordination>;
    const open = vi.fn(async (fileId: string, options?: DocumentTabOpenOptions) => {
      options?.onOpened?.();
      // The document navigation owner persists immediately after onOpened; this
      // must read the tab owner's current layout, rather than a render mirror.
      owner.setWorkspaceLayout(reconcileWorkspaceLayoutDocuments(owner.getWorkspaceLayout(), options?.nextOpenFileIds ?? [], fileId));
    });
    function Probe() {
      owner = useWorkspaceTabCoordination({ initialDocumentId: "one", getActiveFileId: () => "one", setOpenFileIds: vi.fn(), openDocumentInWorkspace: open, closeDocumentTab: vi.fn(async () => {}), rememberPaneHandoff: vi.fn(), noteLayoutChange: vi.fn() });
      return null;
    }
    act(() => root.render(<Probe />));
    act(() => owner.setWorkspaceLayout(createSingleGroupWorkspaceLayout(["one", "two"], "one")));
    await act(async () => owner.splitWorkspaceGroupTab("document:two", "group-1", "right"));
    expect(open).toHaveBeenCalledOnce();
    expect(owner.getWorkspaceLayout().groups).toHaveLength(2);
    expect(owner.workspaceLayout.groups).toHaveLength(2);
    expect(owner.workspaceLayout.lastDocumentFileId).toBe("two");
  });
  it("keeps the original pane layout when the save boundary refuses opening", async () => {
    let owner!: ReturnType<typeof useWorkspaceTabCoordination>;
    function Probe() {
      owner = useWorkspaceTabCoordination({ initialDocumentId: "one", getActiveFileId: () => "one", setOpenFileIds: vi.fn(), openDocumentInWorkspace: vi.fn(async () => {}), closeDocumentTab: vi.fn(async () => {}), rememberPaneHandoff: vi.fn(), noteLayoutChange: vi.fn() });
      return null;
    }
    act(() => root.render(<Probe />));
    act(() => owner.setWorkspaceLayout(createSingleGroupWorkspaceLayout(["one", "two"], "one")));
    await act(async () => owner.splitWorkspaceGroupTab("document:two", "group-1", "right"));
    expect(owner.getWorkspaceLayout().groups).toHaveLength(1);
    expect(owner.getWorkspaceLayout().lastDocumentFileId).toBe("one");
  });
  it("hands even the last material tab to the closing code, which decides what happens to it", () => {
    let owner!: ReturnType<typeof useWorkspaceTabCoordination>;
    const close = vi.fn(async () => {});
    function Probe() {
      owner = useWorkspaceTabCoordination({ initialDocumentId: "one", getActiveFileId: () => "one", setOpenFileIds: vi.fn(), openDocumentInWorkspace: vi.fn(async () => {}), closeDocumentTab: close, rememberPaneHandoff: vi.fn(), noteLayoutChange: vi.fn() });
      return null;
    }
    act(() => root.render(<Probe />));
    const [last] = owner.getWorkspaceLayout().groups[0].tabs;
    act(() => owner.closeWorkspaceGroupTab("group-1", last));
    expect(close).toHaveBeenCalledExactlyOnceWith("one");
    act(() => owner.closeWorkspaceGroupTab("group-1", { ...last, id: "document:gone", kind: "document", fileId: "gone" }));
    expect(close).toHaveBeenCalledOnce();
  });
  it("counts every tab change, selecting an AI tab included, so startup does not take it back", async () => {
    // Choosing an AI tab while startup was loading used to be undone: only replacing the shown material counted.
    let changes = 0;
    let owner!: ReturnType<typeof useWorkspaceTabCoordination>;
    const open = vi.fn(async () => {});
    function Probe() {
      owner = useWorkspaceTabCoordination({ initialDocumentId: "one", getActiveFileId: () => "one", setOpenFileIds: vi.fn(), openDocumentInWorkspace: open, closeDocumentTab: vi.fn(async () => {}), rememberPaneHandoff: vi.fn(), noteLayoutChange: () => { changes += 1; } });
      return null;
    }
    act(() => root.render(<Probe />));
    const ai = aiWorkspaceTab("room", "one");
    const base = createSingleGroupWorkspaceLayout(["one", "two"], "one");
    act(() => owner.setWorkspaceLayout({ ...base, groups: [{ ...base.groups[0], tabs: [...base.groups[0].tabs, ai] }] }));
    const screen: StartupScreenPorts = {
      activateDocument: vi.fn(), installLayout: vi.fn(), enterDocumentOpenFailureState: vi.fn(async () => {}),
      saveWorkspaceState: vi.fn(async () => ({ ok: true as const })), setSaveState: vi.fn(), setStatusMessage: vi.fn(),
    };
    const steps: [string, () => void][] = [
      ["select the AI tab", () => owner.activateWorkspaceGroupTab("group-1", ai)],
      ["move the AI tab", () => owner.moveWorkspaceGroupTab(ai.id, "group-1", 0)],
      ["close the AI tab", () => owner.closeWorkspaceGroupTab("group-1", ai)],
    ];
    for (const [name, step] of steps) {
      const gate = openStartupScreen(screen, () => changes);
      await act(async () => step());
      expect(gate.userChangedScreen(), name).toBe(true);
      await expect(gate.present((ui) => ui.activateDocument({} as never, "one", ["one"], 1)), name).resolves.toBe(false);
    }
    expect(open).not.toHaveBeenCalled();
    expect(screen.activateDocument).not.toHaveBeenCalled();
  });
});
