// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLocale } from "@/lib/i18n";
import type { WorkspaceOverview } from "@/lib/runtime";
import type { DocumentMetadata } from "@/lib/storage";
import { listWorkspaceOverview } from "@/lib/workspace-repository";
import { FilesPanel } from "./FilesPanel";

const files = Array.from({ length: 235 }, (_, i) => ({
  fileId: "file-" + i, folderId: null, title: "教材" + i,
}));
const overview = {
  activeWorkspaceId: "w1",
  workspaces: [{ id: "w1", name: "教材" }],
  folders: [],
  files,
};

vi.mock("@/lib/workspace-repository", () => ({
  listWorkspaceOverview: vi.fn(async () => ({ state: "ready", overview })),
}));
vi.mock("@/lib/runtime", () => ({
  getAppRuntime: () => ({ library: { onChange: () => () => {} } }),
}));

let root: Root;
let container: HTMLDivElement;
const onOpenFile = vi.fn();
const rows = () => [...container.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')];
const more = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("さらに表示"));

function pressDown() {
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  onOpenFile.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <FilesPanel documents={[]} activeFileId="file-234" openFileIds={["file-234"]} onOpenFile={onOpenFile} onOpenWorkspaces={vi.fn()} />,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("FilesPanel long lists", () => {
  it("mounts only the first batch and extends it without duplicates or losing keyboard focus", () => {
    expect(rows()).toHaveLength(100);
    expect(more()?.textContent).toContain("135");
    act(() => rows()[98].focus());
    pressDown();
    expect(document.activeElement).toBe(rows()[99]);
    pressDown();
    expect(document.activeElement).toBe(rows()[100]);
    expect(rows()).toHaveLength(200);
    expect(more()?.textContent).toContain("35");

    const button = more()!;
    act(() => {
      button.focus();
      button.click();
    });
    expect(document.activeElement).toBe(rows()[200]);
    expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual(files.map(({ title }) => "「" + title + "」を開く"));
    expect(more()).toBeUndefined();
    expect(rows()[234].getAttribute("aria-current")).toBe("true");
  });

  it("keeps focus when a renamed row moves across the first batch boundary", async () => {
    const button = rows()[99];
    act(() => button.focus());
    expect(rows()).toHaveLength(200);
    // 教材99 → 教材100a moves after 教材100, from the 100th to the 101st position.
    const renamed = { fileId: "file-99", title: "教材100a", workspaceId: "w1" } as DocumentMetadata;
    await act(async () => {
      root.render(
        <FilesPanel documents={[renamed]} activeFileId="file-234" openFileIds={["file-234"]} onOpenFile={onOpenFile} onOpenWorkspaces={vi.fn()} />,
      );
    });
    expect(rows()[100].getAttribute("aria-label")).toBe("「教材100a」を開く");
    expect(document.activeElement).toBe(rows()[100]);
  });

  it.each([3, 98])("retains a keyboard position if row %i is renamed beyond the loaded prefix", async (index) => {
    act(() => rows()[index].focus());
    const renamed = { fileId: "file-" + index, title: "教材9999", workspaceId: "w1" } as DocumentMetadata;
    await act(async () => {
      root.render(
        <FilesPanel documents={[renamed]} activeFileId="file-234" openFileIds={["file-234"]} onOpenFile={onOpenFile} onOpenWorkspaces={vi.fn()} />,
      );
    });
    expect(rows()).toHaveLength(100);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("「教材" + (index + 1) + "」を開く");
    pressDown();
    expect(document.activeElement).toBe(rows()[index + 1]);
  });

  it("does not redirect focus from the toolbar when a previously focused row is moved", async () => {
    const toolbar = container.querySelector<HTMLButtonElement>('[aria-label="教材を検索"]')!;
    act(() => rows()[3].focus());
    act(() => toolbar.focus());
    const renamed = { fileId: "file-3", title: "教材9999", workspaceId: "w1" } as DocumentMetadata;
    await act(async () => {
      root.render(
        <FilesPanel documents={[renamed]} activeFileId="file-234" openFileIds={["file-234"]} onOpenFile={onOpenFile} onOpenWorkspaces={vi.fn()} />,
      );
    });
    expect(document.activeElement).toBe(toolbar);
  });

  it("announces position within the folder, not within the flattened prefix", async () => {
    vi.mocked(listWorkspaceOverview).mockResolvedValueOnce({
      state: "ready",
      overview: {
        ...overview,
        folders: [{ id: "chapter", name: "章", parentFolderId: null }],
        files: files.map((file, index) => ({ ...file, folderId: index === 0 ? null : "chapter" })),
      } as unknown as WorkspaceOverview,
    });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="一覧を更新"]')!.click());
    const [folder, first, second] = rows();
    expect(folder.getAttribute("aria-level")).toBe("1");
    expect(folder.getAttribute("aria-setsize")).toBe("2");
    expect(first.getAttribute("aria-level")).toBe("2");
    expect(first.getAttribute("aria-posinset")).toBe("1");
    expect(second.getAttribute("aria-posinset")).toBe("2");
    expect(second.getAttribute("aria-setsize")).toBe("234");
    act(() => folder.click());
    expect(rows()).toHaveLength(2);
    expect(rows()[1].getAttribute("aria-posinset")).toBe("2");
    act(() => folder.click());
    expect(rows()).toHaveLength(100);
  });

  it("searches past unopened batches, then resets the limit when clearing a broad search", () => {
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="教材を検索"]')!.click());
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    const type = (query: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    type("教材234");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute("aria-current")).toBe("true");
    act(() => rows()[0].click());
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("file-234");
    type("教材");
    expect(rows()).toHaveLength(100);
    act(() => more()!.click());
    expect(rows()).toHaveLength(200);
    type("");
    expect(rows()).toHaveLength(100);
  });
});
