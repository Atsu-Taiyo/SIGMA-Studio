// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n, setAppLocale } from "@/lib/i18n";
import type { WorkspaceOverview } from "@/lib/runtime";
import type { DocumentMetadata } from "@/lib/storage";
import { listWorkspaceOverview } from "@/lib/workspace-repository";
import { FilesPanel, type FilesPanelProps } from "./FilesPanel";

const overview: WorkspaceOverview = {
  activeWorkspaceId: "w1",
  workspaces: [{ id: "w1", name: "マイ教材", createdAt: "", updatedAt: "" }],
  folders: [],
  files: [
    { fileId: "f1", folderId: null, title: "二次関数" },
    { fileId: "f2", folderId: null, title: "三角比" },
  ],
} as unknown as WorkspaceOverview;

vi.mock("@/lib/workspace-repository", () => ({
  listWorkspaceOverview: vi.fn(async () => ({ state: "ready", overview })),
}));
let onLibraryChange: ((event: { type: string }) => void) | undefined;
vi.mock("@/lib/runtime", () => ({
  getAppRuntime: () => ({
    library: {
      onChange: (listener: typeof onLibraryChange) => {
        onLibraryChange = listener;
        return () => { onLibraryChange = undefined; };
      },
    },
  }),
}));

let root: Root;
let container: HTMLDivElement;

const documents = [
  { fileId: "f1", title: "二次関数", workspaceId: "w1" },
  { fileId: "f2", title: "三角比", workspaceId: "w1" },
] as unknown as DocumentMetadata[];

async function render(overrides: Partial<FilesPanelProps> = {}) {
  await act(async () => {
    root.render(
      <FilesPanel documents={documents} activeFileId="f1" openFileIds={["f1"]} onOpenFile={vi.fn()} onOpenWorkspaces={vi.fn()} {...overrides} />,
    );
  });
}

const searchbox = () => container.querySelector<HTMLInputElement>('input[type="search"]');
const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-label="教材を検索"]');
const closeButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="検索を閉じる"]');
const rows = () => [...container.querySelectorAll('[role="treeitem"]')].map((row) => row.getAttribute("aria-label"));

function type(input: HTMLInputElement, value: string) {
  act(() => {
    // React は value のネイティブ setter を経由した input イベントだけを onChange として扱う。
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function press(target: HTMLElement, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("FilesPanel search", () => {
  it("shows only a magnifier icon until it is pressed", async () => {
    await render();
    expect(searchbox()).toBeNull();
    expect(toggle()).not.toBeNull();
    expect(toggle()!.textContent).toBe("");
  });

  it("expands into a focused field and filters the list", async () => {
    await render();
    act(() => toggle()!.click());
    expect(searchbox()).not.toBeNull();
    expect(document.activeElement).toBe(searchbox());
    expect(closeButton()).not.toBeNull();

    type(searchbox()!, "三角");
    expect(rows()).toEqual(["「三角比」を開く"]);
  });

  it("clears the text on the first Escape, then folds back to the icon and returns focus to it", async () => {
    await render();
    act(() => toggle()!.click());
    type(searchbox()!, "三角");

    press(searchbox()!, "Escape");
    expect(searchbox()!.value).toBe("");
    expect(rows()).toHaveLength(2);

    press(searchbox()!, "Escape");
    expect(searchbox()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("stays open while a query is filtering, and folds back when it loses focus empty", async () => {
    await render();
    act(() => toggle()!.click());
    type(searchbox()!, "三角");
    act(() => searchbox()!.blur());
    expect(searchbox()).not.toBeNull();
    expect(rows()).toHaveLength(1);

    type(searchbox()!, "");
    act(() => searchbox()!.focus());
    act(() => searchbox()!.blur());
    expect(searchbox()).toBeNull();
  });

  it("clears the query and folds back from the close button", async () => {
    await render();
    act(() => toggle()!.click());
    type(searchbox()!, "三角");
    act(() => closeButton()!.click());
    expect(searchbox()).toBeNull();
    expect(rows()).toHaveLength(2);

    act(() => toggle()!.click());
    expect(searchbox()!.value).toBe("");
  });
});

describe("FilesPanel while editing", () => {
  it("skips file rows on parent and revision-only updates but uses the current click handlers", async () => {
    const translate = vi.spyOn(i18n, "t");
    const labels = () => translate.mock.calls.filter(([key]) => key === "rightDock.files.open").length;
    const onOpenFile = vi.fn();
    const onOpenWorkspaces = vi.fn();
    await render();
    expect(labels()).toBe(2);
    translate.mockClear();

    // EditorShell projects a new open tab array and click handler on every render.
    await render();
    const saved = [{ ...documents[0], revision: 2, updatedAt: "later" }, documents[1]];
    await render({ documents: saved, onOpenFile, onOpenWorkspaces });
    expect(labels()).toBe(0);
    act(() => {
      container.querySelector<HTMLButtonElement>('[aria-label="「三角比」を開く"]')!.click();
      container.querySelector<HTMLButtonElement>('[aria-label="ワークスペースを開く"]')!.click();
    });
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("f2");
    expect(onOpenWorkspaces).toHaveBeenCalledOnce();
  });

  it("updates titles, tabs, selection, workspace and language when their values change", async () => {
    await render();
    const renamed = [{ ...documents[0], title: "改題" }, documents[1]];
    await render({ documents: renamed });
    expect(rows()).toContain("「改題」を開く");
    await render({ documents: renamed, openFileIds: ["f1", "f2"] });
    expect(container.querySelector('[aria-label="「三角比」を開く"]')!.textContent).toContain("開いています");
    await render({ documents: renamed, openFileIds: ["f1", "f2"], activeFileId: "f2" });
    expect(container.querySelector('[aria-current="true"]')?.getAttribute("aria-label")).toBe("「三角比」を開く");

    await render({ documents: [renamed[0], { ...renamed[1], workspaceId: "w2" }], activeFileId: "f2", openFileIds: ["f1", "f2"] });
    expect(listWorkspaceOverview).toHaveBeenLastCalledWith("w2");
    act(() => setAppLocale("en"));
    expect(rows()).toContain("Open “三角比”");
  });

  it("still refreshes on an external workspace notification with unchanged editor props", async () => {
    await render();
    await render();
    vi.useFakeTimers();
    vi.mocked(listWorkspaceOverview).mockResolvedValueOnce({
      state: "ready",
      overview: { ...overview, files: [overview.files[1]] },
    });
    await act(async () => {
      onLibraryChange?.({ type: "workspace" });
      await vi.advanceTimersByTimeAsync(401);
    });
    expect(rows()).toEqual(["「三角比」を開く"]);
  });
});
