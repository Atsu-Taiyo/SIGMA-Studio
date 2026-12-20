// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { DocumentVersion, DocumentVersionMetadata } from "@/lib/document-version-history";

const mocks = vi.hoisted(() => ({
  getDocumentVersion: vi.fn(),
  listDocumentVersions: vi.fn(),
  onChange: vi.fn(() => () => undefined),
}));
vi.mock("@/lib/storage", () => ({
  getDocumentVersion: mocks.getDocumentVersion,
  listDocumentVersions: mocks.listDocumentVersions,
}));
vi.mock("@/lib/runtime", () => ({ getAppRuntime: () => ({ library: { onChange: mocks.onChange } }) }));

let VersionHistoryPanel: typeof import("./VersionHistoryPanel").VersionHistoryPanel;
const LOCAL = { kind: "local", fileId: "file_1" } as const;
let container: HTMLDivElement;
let root: Root;

function metadata(versionId: string, capturedAt: string): DocumentVersionMetadata {
  return { versionId, revision: 1, capturedAt, origin: "user" };
}
function version(value: DocumentVersionMetadata, title: string): DocumentVersion {
  return { ...value, document: { ...createBlankDocument(title), metadata: { title } } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => { resolve = nextResolve; });
  return { promise, resolve };
}
async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 0)); });
}

beforeAll(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  VersionHistoryPanel = (await import("./VersionHistoryPanel")).VersionHistoryPanel;
});
beforeEach(() => {
  mocks.getDocumentVersion.mockReset();
  mocks.listDocumentVersions.mockReset();
  mocks.onChange.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("VersionHistoryPanel", () => {
  it("starts on the synthetic current version and previews a loaded snapshot", async () => {
    const saved = metadata("version_saved", "2026-09-01T02:00:00.000Z");
    const onPreviewChange = vi.fn();
    mocks.listDocumentVersions.mockResolvedValue([saved]);
    mocks.getDocumentVersion.mockResolvedValue(version(saved, "saved"));
    await act(async () => root.render(<VersionHistoryPanel busy={false} source={LOCAL} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId={null} />));
    await flush();
    const rows = [...container.querySelectorAll<HTMLButtonElement>(".version-history-row")];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("現在の版");
    expect(rows[0]!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => rows[1]!.click());
    await flush();
    expect(onPreviewChange).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: "version_saved" }));
    await act(async () => root.render(<VersionHistoryPanel busy={false} source={LOCAL} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId="version_saved" />));
    expect(rows[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(rows[0]!.getAttribute("aria-pressed")).toBe("false");
    await act(async () => root.render(<VersionHistoryPanel busy={false} source={LOCAL} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId={null} />));
    expect(rows[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(rows[1]!.getAttribute("aria-pressed")).toBe("false");
    await act(async () => rows[0]!.click());
    expect(onPreviewChange).toHaveBeenLastCalledWith(null);
  });

  it("renders the empty state below the synthetic current version", async () => {
    mocks.listDocumentVersions.mockResolvedValue([]);
    await act(async () => root.render(
      <VersionHistoryPanel busy={false} source={LOCAL} onClose={vi.fn()} onPreviewChange={vi.fn()} selectedVersionId={null} />,
    ));
    await flush();

    const list = container.querySelector<HTMLElement>(".version-history-list");
    expect(list?.children[0]?.classList.contains("version-history-current-row")).toBe(true);
    expect(list?.children[1]?.classList.contains("version-history-empty")).toBe(true);
  });

  it("discards an older load result after another version is selected", async () => {
    const newest = metadata("version_newest", "2026-09-01T02:00:00.000Z");
    const older = metadata("version_older", "2026-09-01T01:00:00.000Z");
    const newestLoad = deferred<DocumentVersion | null>();
    const olderLoad = deferred<DocumentVersion | null>();
    const onPreviewChange = vi.fn();
    mocks.listDocumentVersions.mockResolvedValue([newest, older]);
    mocks.getDocumentVersion.mockImplementation((_fileId: string, versionId: string) => (
      versionId === newest.versionId ? newestLoad.promise : olderLoad.promise
    ));
    await act(async () => root.render(<VersionHistoryPanel busy={false} source={LOCAL} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId={null} />));
    await flush();
    const rows = [...container.querySelectorAll<HTMLButtonElement>(".version-history-row")];
    await act(async () => { rows[1]!.click(); rows[2]!.click(); });
    await act(async () => olderLoad.resolve(version(older, "older")));
    await act(async () => newestLoad.resolve(version(newest, "newest")));
    expect(onPreviewChange).toHaveBeenCalledTimes(1);
    expect(onPreviewChange).toHaveBeenCalledWith(expect.objectContaining({ versionId: older.versionId }));
  });

  // Item 435: "現在の版に戻る" on the banner while another version is read. The read came later and showed the version.
  it("drops a version still being read when the current version is shown from elsewhere", async () => {
    const shown = metadata("version_shown", "2026-09-01T02:00:00.000Z");
    const asked = metadata("version_asked", "2026-09-01T01:00:00.000Z");
    const askedLoad = deferred<DocumentVersion | null>();
    const onPreviewChange = vi.fn();
    mocks.listDocumentVersions.mockResolvedValue([shown, asked]);
    mocks.getDocumentVersion.mockImplementation(() => askedLoad.promise);
    const panel = (selectedVersionId: string | null) => (
      <VersionHistoryPanel busy={false} source={LOCAL} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId={selectedVersionId} />
    );
    await act(async () => root.render(panel(shown.versionId)));
    await flush();
    await act(async () => container.querySelectorAll<HTMLButtonElement>(".version-history-row")[2]!.click());
    expect(container.querySelector('.version-history-row[aria-busy="true"]')).not.toBeNull();
    // The banner's button sets the preview to none in the editor, not through the panel.
    await act(async () => root.render(panel(null)));
    expect(container.querySelector('.version-history-row[aria-busy="true"]')).toBeNull();
    await act(async () => askedLoad.resolve(version(asked, "asked")));
    await flush();
    expect(onPreviewChange).not.toHaveBeenCalled();
    expect(container.querySelector(".version-history-current-row")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the current preview on a failed load and retries the same row", async () => {
    const saved = metadata("version_saved", "2026-09-01T02:00:00.000Z");
    const onPreviewChange = vi.fn();
    mocks.listDocumentVersions.mockResolvedValue([saved]);
    mocks.getDocumentVersion.mockRejectedValueOnce(new Error("unavailable"));
    await act(async () => root.render(<VersionHistoryPanel busy={false} source={LOCAL} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId={null} />));
    await flush();
    await act(async () => container.querySelectorAll<HTMLButtonElement>(".version-history-row")[1]!.click());
    await flush();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(onPreviewChange).not.toHaveBeenCalled();
    mocks.getDocumentVersion.mockResolvedValueOnce(version(saved, "saved"));
    await act(async () => container.querySelector<HTMLButtonElement>('[role="alert"] .button')!.click());
    await flush();
    expect(onPreviewChange).toHaveBeenCalledWith(expect.objectContaining({ versionId: saved.versionId }));
  });

  it("disables navigation and closing while a restore is busy", async () => {
    const saved = metadata("version_saved", "2026-09-01T02:00:00.000Z");
    const onClose = vi.fn();
    const onPreviewChange = vi.fn();
    mocks.listDocumentVersions.mockResolvedValue([saved]);
    await act(async () => root.render(
      <VersionHistoryPanel busy source={LOCAL} onClose={onClose} onPreviewChange={onPreviewChange} selectedVersionId={null} />,
    ));
    await flush();

    const list = container.querySelector<HTMLElement>(".version-history-list");
    const rows = [...container.querySelectorAll<HTMLButtonElement>(".version-history-row")];
    const close = container.querySelector<HTMLButtonElement>(".sidebar-close-button");
    expect(list?.getAttribute("aria-busy")).toBe("true");
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.disabled)).toBe(true);
    expect(close?.disabled).toBe(true);

    rows[0]!.click();
    rows[1]!.click();
    close!.click();
    expect(onPreviewChange).not.toHaveBeenCalled();
    expect(mocks.getDocumentVersion).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("lists a shared document's server versions by kind, reads one, and never touches the device history", async () => {
    const history = {
      list: vi.fn().mockResolvedValue([
        { versionId: "v_restore", capturedAt: "2026-09-01T03:00:00.000Z", kind: "restore" },
        { versionId: "v_auto", capturedAt: "2026-09-01T02:00:00.000Z", kind: "auto" },
        { versionId: "v_manual", capturedAt: "2026-09-01T01:00:00.000Z", kind: "manual" },
        { versionId: "v_protected", capturedAt: "2026-09-01T00:00:00.000Z", kind: "manual", protectedFromAgent: true },
      ]),
      get: vi.fn().mockResolvedValue({ ...createBlankDocument("共有の版"), metadata: { title: "共有の版" } }),
      canRestore: vi.fn().mockReturnValue(false),
      restore: vi.fn(),
    };
    const onPreviewChange = vi.fn();
    await act(async () => root.render(
      <VersionHistoryPanel busy={false} source={{ kind: "shared", fileId: "file_1", history }} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId={null} />,
    ));
    await flush();
    const rows = [...container.querySelectorAll<HTMLButtonElement>(".version-history-row")].slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("復元する前"),
      expect.stringContaining("自動で保存"),
      expect.stringContaining("手動で保存"),
      expect.stringContaining("ボット編集前（保護版）"),
    ]);
    expect(container.querySelector(".version-history-note")?.textContent).toContain("編集者以上");
    await act(async () => rows[1]!.click());
    await flush();
    expect(history.get).toHaveBeenCalledWith("v_auto");
    expect(onPreviewChange).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: "v_auto", shared: true }));
    expect(mocks.listDocumentVersions).not.toHaveBeenCalled();
    expect(mocks.getDocumentVersion).not.toHaveBeenCalled();
    expect(mocks.onChange).not.toHaveBeenCalled();
  });
  it("shows cached rows before a pending refresh, previews offline and refreshes on reconnect", async () => {
    const entries = [{ versionId: "cached", capturedAt: "2026-11-13T00:00:00Z", kind: "auto" as const, protectedFromAgent: true }];
    let finish!: (value: typeof entries) => void;
    let offline = true;
    const history = { listCached: vi.fn(async () => entries),
      list: vi.fn(() => new Promise<typeof entries>(resolve => { finish = resolve; })),
      isOffline: () => offline, get: vi.fn(async () => createBlankDocument("cached preview")),
      canRestore: () => false, restore: vi.fn() };
    const onPreviewChange = vi.fn();
    await act(async () => root.render(<VersionHistoryPanel busy={false} source={{ kind: "shared", fileId: "file_1", history }} onClose={vi.fn()} onPreviewChange={onPreviewChange} selectedVersionId={null} />));
    await flush();
    expect(container.querySelectorAll(".version-history-row")).toHaveLength(2);
    expect(container.textContent).toContain("このPCに保存した版");
    expect(container.textContent).toContain("ボット編集前（保護版）");
    await act(async () => container.querySelectorAll<HTMLButtonElement>(".version-history-row")[1].click());
    expect(onPreviewChange).toHaveBeenCalledWith(expect.objectContaining({ versionId: "cached", shared: true }));
    await act(async () => finish(entries));
    offline = false;
    history.list.mockImplementation(async () => entries);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(history.list).toHaveBeenCalledTimes(2);
    expect(container.querySelector(".version-history-warning")).toBeNull();
    await act(async () => root.render(null));
    window.dispatchEvent(new Event("online"));
    expect(history.list).toHaveBeenCalledTimes(2);
  });

});
