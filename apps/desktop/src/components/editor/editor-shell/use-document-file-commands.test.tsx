// @vitest-environment happy-dom

import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { SigmaDocument } from "@/features/document";
import * as clipboard from "@/lib/clipboard-text";
import type { ExtensionBridge } from "@/lib/extension-contracts";
import * as desktop from "@/lib/desktop-bridge";
import { createTranslator } from "@/lib/i18n";
import { leaveImportNotes } from "@/lib/import-notes";
import * as storage from "@/lib/storage";
import * as workspaceRepository from "@/lib/workspace-repository";
import { ExtensionImportLoading } from "../ExtensionImportLoading";
import type { EmbeddedEditorHost } from "./document-lifecycle-types";
import { useDocumentFileCommands, type DocumentFileCommandOptions } from "./use-document-file-commands";

let root: Root;
let container: HTMLDivElement;
let actions: ReturnType<typeof useDocumentFileCommands>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Probe({ options }: { options: DocumentFileCommandOptions }) {
  const result = useDocumentFileCommands(options);
  useLayoutEffect(() => { actions = result; });
  return result.extensionImportBusy ? <ExtensionImportLoading /> : null;
}

function render(options: DocumentFileCommandOptions) {
  act(() => root.render(<Probe options={options} />));
}

function sigma(title = "旧タイトル"): SigmaDocument {
  return {
    version: "2.0", docId: "source", metadata: { title },
    content: [{ type: "paragraph", id: "paragraph", children: [{ type: "text", text: "本文" }] }],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
}

/** 取り込みのダイアログは開いたまま。 */
const { signal } = new AbortController();

/** 入口の手順 (保存・開く・差し替え) を記録する。 */
type FixtureOptions = DocumentFileCommandOptions & {
  saveCurrentDocumentBeforeReplacement: Mock<() => Promise<boolean>>;
  openDocumentAsTab: Mock<(record: storage.DocumentFileRecord, status: string) => Promise<void>>;
  resetEditorDocument: Mock<(document: SigmaDocument, selectedId?: string | null, revision?: number | null) => void>;
};

function fixture() {
  const events: string[] = [];
  const options: FixtureOptions = {
    documentRef: { current: sigma() }, embeddedHostRef: { current: undefined },
    workspaceReady: true, activeFileId: "open-file",
    flushOverlayChanges: vi.fn(() => { events.push("flush"); }),
    saveCurrentDocumentBeforeReplacement: vi.fn(async () => { events.push("save"); return true; }),
    openDocumentAsTab: vi.fn(async () => { events.push("open"); }),
    resetEditorDocument: vi.fn(),
    openCreatedDocument: async ({ saveFirst, create, status }) => {
      if (saveFirst && !(await options.saveCurrentDocumentBeforeReplacement())) return null;
      const record = await create();
      await options.openDocumentAsTab(record, status);
      return record;
    },
    runDocumentReplacement: (_reason, work) => work({
      save: () => options.saveCurrentDocumentBeforeReplacement(),
      setAside: async () => null,
      replace: (next, selectedId, revision) => options.resetEditorDocument(next, selectedId, revision),
      landed: () => {},
    }),
    setOpenFileIds: vi.fn(), setActiveFileId: vi.fn(),
    setActiveMenu: vi.fn(), setSaveState: vi.fn(), setStatusMessage: vi.fn(),
    announceRecovery: vi.fn(() => { events.push("recovery"); }),
    insertIntoDocument: vi.fn(async () => { events.push("insert"); return "inserted" as const; }),
    DOCUMENT_BLOCK_OPERATION_PORTS: { now: () => "2026-09-09T00:00:00.000Z", createId: (prefix) => `${prefix}-imported` },
    tEditor: createTranslator("ja", "editor"),
    tChrome: createTranslator("ja", "chrome"),
  };
  const create = vi.spyOn(storage, "createDocumentFromSigmaDocument").mockImplementation(async (document) => {
    events.push("create");
    return {
      fileId: "imported-file", document,
      metadata: {
        fileId: "imported-file", docId: document.docId, workspaceId: "workspace", folderId: null,
        title: document.metadata.title, revision: 1, createdAt: "2026-09-09T00:00:00.000Z", updatedAt: "2026-09-09T00:00:00.000Z",
      },
    };
  });
  return { options, events, create };
}

describe("document file commands", () => {
  it("asks before exporting a copy without unknown figures and respects cancellation", async () => {
    const { options } = fixture();
    const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    options.confirmIncompleteCopy = confirm;
    vi.spyOn(desktop, "getDesktopBridge").mockReturnValue(null);
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    render(options);
    await act(async () => { expect(await actions.exportJson()).toEqual({}); });
    expect.soft(confirm).toHaveBeenCalledOnce();
    expect.soft(download).not.toHaveBeenCalled();
    await act(async () => { await actions.exportJson(); });
    expect(download).toHaveBeenCalledOnce();
  });

  it("keeps a browser export readable after the click, then releases its URL", async () => {
    vi.useFakeTimers();
    const f = fixture();
    vi.spyOn(desktop, "getDesktopBridge").mockReturnValue(null);
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:lesson-export");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.isConnected).toBe(true);
      expect(this.download).toBe("旧タイトル.sigma");
    });
    render(f.options);
    await act(async () => { await actions.exportJson(); });
    expect(click).toHaveBeenCalledOnce();
    const blob = createUrl.mock.calls[0][0];
    if (!(blob instanceof Blob)) throw new Error("Expected a document Blob");
    expect(JSON.parse(await blob.text())).toEqual(f.options.documentRef.current);
    expect(revokeUrl).not.toHaveBeenCalled();
    expect(document.querySelector('a[download]')).toBeNull();
    vi.runAllTimers();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:lesson-export");
    expect(f.options.setSaveState).not.toHaveBeenCalled();
  });

  it("reports browser download errors and cleans up without replacing the material", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const original = f.options.documentRef.current;
    vi.spyOn(desktop, "getDesktopBridge").mockReturnValue(null);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:failed-export");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => { throw new Error("download failed"); });
    render(f.options);
    await act(async () => { expect(await actions.exportJson()).toEqual({ error: "download failed" }); });
    expect(f.options.documentRef.current).toBe(original);
    expect(f.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(document.querySelector('a[download]')).toBeNull();
    vi.runAllTimers();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:failed-export");
  });

  it("keeps an OS request pending if saving fails, then imports a separate library copy on retry", async () => {
    const f = fixture();
    const original = f.options.documentRef.current;
    const pending = { id: 1, filePath: "/Downloads/配布教材.sigma.json", data: JSON.stringify(sigma()) };
    render(f.options);
    vi.mocked(f.options.saveCurrentDocumentBeforeReplacement).mockResolvedValueOnce(false);
    expect(await actions.openExternalDocument(pending)).toBe(false);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.options.openDocumentAsTab).not.toHaveBeenCalled();
    expect(f.options.documentRef.current).toBe(original);
    expect(await actions.openExternalDocument(pending)).toBe(true);
    expect(f.events).toEqual(["save", "create", "open", "recovery"]);
    expect(f.create.mock.calls[0][0].metadata.title).toBe("配布教材");
    expect(f.create.mock.calls[0][0].docId).not.toBe(original.docId);
    expect(f.create.mock.calls[0][0].content).toEqual(original.content);
  });

  it("reports unreadable or invalid OS files without saving or replacing the active material", async () => {
    const f = fixture();
    render(f.options);
    expect(await actions.openExternalDocument({ id: 1, filePath: "/missing.sigma", error: "ENOENT" })).toBe(true);
    expect(await actions.openExternalDocument({ id: 2, filePath: "/invalid.sigma", data: '{"unrelated":true}' })).toBe(true);
    expect(f.options.setStatusMessage).toHaveBeenCalledTimes(2);
    expect(f.options.saveCurrentDocumentBeforeReplacement).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.options.resetEditorDocument).not.toHaveBeenCalled();
  });

  it("saves first, then asks main to create the material a public-site link fetched, and names where it came from", async () => {
    const f = fixture();
    const original = f.options.documentRef.current;
    const showCreatedMaterialLocation = vi.fn();
    const showMaterialLinkFailure = vi.fn();
    const issue = { kind: "overlayAsset" as const, path: "overlays[0]", message: "画像を外しました" };
    const createLinkedMaterial = vi.fn(async (id: number) => {
      f.events.push(`create:${id}`);
      const document = { ...sigma("東大 第5問"), docId: "doc_linked" };
      return {
        document, recoveryIssues: [issue],
        file: {
          fileId: "linked-file", docId: document.docId, workspaceId: "workspace", folderId: null, title: "東大 第5問",
          revision: 1, createdAt: "2026-09-09T00:00:00.000Z", updatedAt: "2026-09-09T00:00:00.000Z",
        },
      };
    });
    vi.spyOn(desktop, "getDesktopBridge").mockReturnValue({ file: { createLinkedMaterial } } as unknown as NonNullable<ReturnType<typeof desktop.getDesktopBridge>>);
    vi.spyOn(workspaceRepository, "listWorkspaceOverview").mockResolvedValue({ state: "ready", overview: {
      activeWorkspaceId: "workspace", workspaces: [{ id: "workspace", name: "マイ教材" }], folders: [], files: [],
    } } as unknown as Awaited<ReturnType<typeof workspaceRepository.listWorkspaceOverview>>);
    render({ ...f.options, showCreatedMaterialLocation, showMaterialLinkFailure });
    const source = { url: "https://sigma.chocoschools.com/math/a/todai-2022-rikei-5.sigma", host: "sigma.chocoschools.com" };
    const pending = { id: 7, filePath: "todai-2022-rikei-5.sigma", source, ready: true as const };

    // A save the user cancels keeps the link pending and creates nothing.
    f.options.saveCurrentDocumentBeforeReplacement.mockResolvedValueOnce(false);
    expect(await actions.openExternalDocument(pending)).toBe(false);
    expect(createLinkedMaterial).not.toHaveBeenCalled();

    expect(await actions.openExternalDocument(pending)).toBe(true);
    expect(f.events).toEqual(["save", "create:7", "open", "recovery"]);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.options.openDocumentAsTab).toHaveBeenCalledWith(expect.objectContaining({ fileId: "linked-file" }), expect.any(String));
    expect(f.options.announceRecovery).toHaveBeenCalledWith([issue]);
    expect(f.options.documentRef.current).toBe(original);
    expect(showCreatedMaterialLocation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: "link", title: "東大 第5問", workspaceName: "マイ教材", sourceHost: "sigma.chocoschools.com",
    }));
    expect(showMaterialLinkFailure).not.toHaveBeenCalled();
  });

  it("explains a refused or failed public-site link without saving or creating anything", async () => {
    const f = fixture();
    const showCreatedMaterialLocation = vi.fn();
    const showMaterialLinkFailure = vi.fn();
    const createLinkedMaterial = vi.fn(async () => { throw new Error("保存先に作れませんでした。"); });
    vi.spyOn(desktop, "getDesktopBridge").mockReturnValue({ file: { createLinkedMaterial } } as unknown as NonNullable<ReturnType<typeof desktop.getDesktopBridge>>);
    render({ ...f.options, showCreatedMaterialLocation, showMaterialLinkFailure });
    const source = { url: "https://example.com/a.sigma", host: "example.com" };
    expect(await actions.openExternalDocument({ id: 1, filePath: "a.sigma", error: "origin", source })).toBe(true);
    expect(await actions.openExternalDocument({ id: 2, filePath: "a.sigma", error: "unexpected", source })).toBe(true);
    expect(await actions.openExternalDocument({ id: 3, filePath: "material.sigma", error: "invalid", source: { url: "", host: "" } })).toBe(true);
    expect(showMaterialLinkFailure.mock.calls).toEqual([
      [{ reason: "origin", host: "example.com" }], [{ reason: "network", host: "example.com" }], [{ reason: "invalid", host: "" }],
    ]);
    expect(f.options.saveCurrentDocumentBeforeReplacement).not.toHaveBeenCalled();
    expect(createLinkedMaterial).not.toHaveBeenCalled();
    // A material main accepted but the library could not take is reported like any other failed import.
    expect(await actions.openExternalDocument({ id: 4, filePath: "a.sigma", ready: true, source })).toBe(true);
    expect(createLinkedMaterial).toHaveBeenCalledOnce();
    expect(f.options.setSaveState).toHaveBeenLastCalledWith("error");
    expect(f.options.setStatusMessage).toHaveBeenLastCalledWith("保存先に作れませんでした。");
    expect(showMaterialLinkFailure).toHaveBeenCalledTimes(3);
    expect(f.create).not.toHaveBeenCalled();
    expect(showCreatedMaterialLocation).not.toHaveBeenCalled();
    const t = createTranslator("en", "editor");
    expect([t("materialLink.failedTitle"), t("materialLink.failure.origin"), t("materialLink.downloadHint")]).toEqual([
      "Couldn't open the material", "Materials from this site can't be opened from a link.",
      "You can also download the material file (.sigma) from the site and open it.",
    ]);
  });

  it("flushes overlays before reading the current document for export and clipboard fallback", async () => {
    const f = fixture();
    const exported = sigma("flush 後のタイトル");
    vi.mocked(f.options.flushOverlayChanges).mockImplementation(() => { f.options.documentRef.current = exported; });
    const saveSigmaDoc = vi.fn(async (request: { suggestedName: string; data: string }) => ({ filePath: `/tmp/${request.suggestedName}` }));
    vi.spyOn(desktop, "getDesktopBridge").mockReturnValue({ file: { saveSigmaDoc } } as unknown as NonNullable<ReturnType<typeof desktop.getDesktopBridge>>);
    const write = vi.spyOn(clipboard, "writeTextToClipboard").mockResolvedValue(false);
    render(f.options);

    await act(async () => { await actions.exportJson(); await actions.copyDocumentText(); });
    const payload = saveSigmaDoc.mock.calls[0]?.[0] as { suggestedName: string; data: string };
    expect(payload.suggestedName).toBe("flush 後のタイトル.sigma");
    expect(JSON.parse(payload.data).metadata.title).toBe("flush 後のタイトル");
    expect(write).toHaveBeenCalledWith(payload.data);
    expect(actions.documentTextCopyFallback).toBe(payload.data);
    expect(f.options.flushOverlayChanges).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed input before asking to save or creating a workspace file", async () => {
    const f = fixture();
    render(f.options);
    await act(async () => { expect(await actions.importDocumentFileWithResult(new File(["{broken"], "教材.json"))).toBe("error"); });
    expect(f.options.setSaveState).toHaveBeenLastCalledWith("error");
    expect(f.options.saveCurrentDocumentBeforeReplacement).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.options.openDocumentAsTab).not.toHaveBeenCalled();
  });

  it.each([true, false])("waits for the replacement save before import acceptance (%s)", async (accepted) => {
    const f = fixture();
    let allowSave!: (value: boolean) => void;
    vi.mocked(f.options.saveCurrentDocumentBeforeReplacement).mockImplementation(() => {
      f.events.push("save");
      return new Promise((resolve) => { allowSave = resolve; });
    });
    render(f.options);
    const file = new File([JSON.stringify(sigma())], "数学.第1回.sigmadoc.json");
    const pending = actions.importFile(file, "fresh", vi.fn(), signal);
    await vi.waitFor(() => expect(f.options.saveCurrentDocumentBeforeReplacement).toHaveBeenCalledOnce());
    expect(f.create).not.toHaveBeenCalled();
    expect(f.options.openDocumentAsTab).not.toHaveBeenCalled();
    allowSave(accepted);
    await act(async () => { expect(await pending).toBe(accepted ? "imported" : "cancelled"); });

    expect(f.events).toEqual(accepted ? ["save", "create", "open", "recovery"] : ["save"]);
    if (accepted) {
      expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ title: "数学.第1回" }), content: sigma().content }));
      expect(f.options.openDocumentAsTab).toHaveBeenCalledWith(expect.objectContaining({ fileId: "imported-file", metadata: expect.objectContaining({ title: "数学.第1回" }) }), f.options.tEditor("status.jsonImported"));
    }
  });

  it("reads the embedded host after decoding and adopts without creating a workspace file", async () => {
    const f = fixture();
    const file = new File([], "ホスト教材.json");
    let finishRead!: (source: string) => void;
    vi.spyOn(file, "text").mockReturnValue(new Promise((resolve) => { finishRead = resolve; }));
    render(f.options);
    const pending = actions.importFile(file, "fresh", vi.fn(), signal);
    f.options.embeddedHostRef.current = { document: sigma(), onChange: vi.fn() };
    finishRead(JSON.stringify(sigma()));
    await act(async () => { await pending; });

    expect(f.options.resetEditorDocument).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ title: "ホスト教材" }) }), undefined, null);
    expect(f.options.setActiveFileId).toHaveBeenCalledWith(expect.any(String));
    expect(f.options.announceRecovery).toHaveBeenCalledWith([]);
    expect(f.options.saveCurrentDocumentBeforeReplacement).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.options.openDocumentAsTab).not.toHaveBeenCalled();
  });

  it("leaves everything as it is when the dialog was closed before the file was read", async () => {
    const f = fixture();
    render(f.options);
    const closed = AbortSignal.abort();
    const file = new File([JSON.stringify(sigma())], "教材.sigma");
    expect([await actions.importFile(file, "fresh", vi.fn(), closed), await actions.importFile(file, "here", vi.fn(), closed)]).toEqual(["cancelled", "cancelled"]);
    expect(f.events).toEqual([]);
  });

  it("tells once what an import on the material list left out, when that material is shown here", async () => {
    const f = fixture();
    const recoveryIssues = [{ kind: "block", path: "content.0", type: "hologram", message: "unknown" }] as unknown as Parameters<typeof f.options.announceRecovery>[0];
    const importIssues = [{ code: "font-substitution", detail: "Example Mincho" }];
    leaveImportNotes("imported-file", { recoveryIssues, importIssues });
    const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

    render({ ...f.options, activeFileId: "imported-file", workspaceReady: false });
    await settle();
    render(f.options);
    await settle();
    expect(f.options.announceRecovery).not.toHaveBeenCalled();
    render({ ...f.options, activeFileId: "imported-file" });
    await settle();
    expect(f.options.announceRecovery).toHaveBeenCalledExactlyOnceWith(recoveryIssues);
    expect(actions.importNotice).toEqual(importIssues);
    render(f.options);
    await settle();
    render({ ...f.options, activeFileId: "imported-file" });
    await settle();
    expect(f.options.announceRecovery).toHaveBeenCalledOnce();
  });

  it("puts the chosen file into the open material without saving, creating or opening another one", async () => {
    const f = fixture();
    render(f.options);
    const file = new File([JSON.stringify(sigma("差し込む教材"))], "差し込む教材.sigma");
    await act(async () => { expect(await actions.importFile(file, "here", vi.fn(), signal)).toBe("imported"); });
    expect(f.events).toEqual(["insert", "recovery"]);
    expect(f.options.insertIntoDocument).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: sigma().content }));
    expect(f.options.setStatusMessage).toHaveBeenLastCalledWith(f.options.tEditor("status.jsonImported"));
  });

  it("tells the dialog why a file could not go into the open material, and whether a new one can take it", async () => {
    const f = fixture();
    render(f.options);
    const read = (document: unknown) => actions.importFile(new File([JSON.stringify(document)], "教材.sigma"), "here", vi.fn(), signal);
    const freshOnly = { error: f.options.tChrome("transfer.import.freshOnly"), freshOnly: true };
    // Pages placed by coordinates cannot be mixed into a flowing body: nothing is even tried.
    expect(await read({ ...sigma(), content: [], pageLayout: { preset: "whiteboard" } })).toEqual(freshOnly);
    expect(f.options.insertIntoDocument).not.toHaveBeenCalled();
    vi.mocked(f.options.insertIntoDocument).mockResolvedValueOnce("figures");
    expect(await read(sigma())).toEqual(freshOnly);
    vi.mocked(f.options.insertIntoDocument).mockResolvedValueOnce("failed");
    expect(await read(sigma())).toEqual({ error: f.options.tChrome("transfer.import.hereFailed") });
    expect(await actions.importFile(new File(["{broken"], "教材.sigma"), "here", vi.fn(), signal)).toEqual({ error: expect.any(String) });
    // The dialog shows the reason itself, so the save badge does not turn red.
    expect(f.options.setSaveState).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  describe("inside the app of a note", () => {
    const sent = vi.fn(), told = vi.fn();
    const tell = (event: Event) => told((event as CustomEvent).detail);
    beforeEach(() => {
      Object.assign(window, { webkit: { messageHandlers: { notebook: { postMessage: sent } } } });
      window.addEventListener("sigma-status", tell);
    });
    afterEach(() => {
      Reflect.deleteProperty(window, "webkit");
      window.removeEventListener("sigma-status", tell);
      sent.mockClear();
      told.mockClear();
    });
    const inNote = (host: Partial<EmbeddedEditorHost>) => {
      const f = fixture();
      f.options.embeddedHostRef.current = { notebook: true, document: sigma(), name: "ノート 2", onChange: vi.fn(), contents: (document) => `中身: ${document.docId}`, ...host };
      vi.spyOn(desktop, "getDesktopBridge").mockReturnValue(null);
      render(f.options);
      return f;
    };

    it("hands the file to the app, under its name for the note and as it keeps the note", async () => {
      inNote({});
      await act(async () => { expect(await actions.exportJson()).toEqual({ done: true }); });
      const [[{ data, ...message }]] = sent.mock.calls;
      expect(message).toEqual({ action: "file", name: "ノート 2.sigma" });
      expect(new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))).toBe("中身: source");
    });

    it("copies the text by way of the app, which tells it, and shows the text where that is refused", async () => {
      const copyText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce().mockRejectedValueOnce(new Error("refused"));
      inNote({ copyText });
      await act(async () => { await actions.copyDocumentText(); });
      expect(copyText).toHaveBeenLastCalledWith("中身: source");
      expect(told.mock.calls).toEqual([["テキストでコピーしました"]]);
      expect(actions.documentTextCopyFallback).toBeNull();
      await act(async () => { await actions.copyDocumentText(); });
      expect(told).toHaveBeenCalledOnce();
      expect(actions.documentTextCopyFallback).toBe("中身: source");
    });

    it("calls it a note when a file does not fit into it", async () => {
      const f = inNote({});
      vi.mocked(f.options.insertIntoDocument).mockResolvedValueOnce("figures");
      expect(await actions.importFile(new File([JSON.stringify(sigma())], "教材.sigma"), "here", vi.fn(), signal))
        .toEqual({ error: "このノートには入れられない内容です。新しいノートに取り込みます。", freshOnly: true });
    });
  });

  describe("extension menu items", () => {
    const withBridge = (run: ExtensionBridge["run"]) => {
      window.sigmaExtensions = { menu: async () => [], run, onMenuChange: () => () => undefined };
    };
    afterEach(() => { delete window.sigmaExtensions; });

    it("shows a loading dialog through conversion and opening, and prevents duplicate imports", async () => {
      const f = fixture();
      let finishConversion!: (result: Awaited<ReturnType<ExtensionBridge["run"]>>) => void;
      let finishOpening!: () => void;
      const run = vi.fn(() => new Promise<Awaited<ReturnType<ExtensionBridge["run"]>>>(resolve => { finishConversion = resolve; }));
      vi.mocked(f.options.openDocumentAsTab).mockImplementation(() => new Promise<void>(resolve => { finishOpening = resolve; }));
      withBridge(run);
      render(f.options);
      act(() => {
        actions.runExtensionItem("sample-tool", "import-sample");
        actions.runExtensionItem("sample-tool", "import-sample");
      });
      expect(run).toHaveBeenCalledOnce();
      expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("教材を読み込み中…");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(actions.extensionImportBusy).toBe(true);
      await act(async () => { finishConversion({ ok: true, document: sigma(), issues: [], sourceName: "a.smp" }); });
      expect(f.options.openDocumentAsTab).toHaveBeenCalledOnce();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      await act(async () => { finishOpening(); });
      expect(actions.extensionImportBusy).toBe(false);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    it("receives folder progress, keeps results separate from document import, and unsubscribes", async () => {
      const f = fixture();
      const unsubscribe = vi.fn();
      const result = { ok: true as const, kind: "folder" as const, jobId: "job", outputDirectory: "/output", counts: { success: 1, skipped: 0, failed: 0 }, entries: [], truncated: false };
      let progress!: Parameters<NonNullable<ExtensionBridge["onFolderProgress"]>>[0];
      let finish!: (value: typeof result) => void;
      withBridge(() => new Promise(resolve => { finish = resolve; }));
      window.sigmaExtensions!.onFolderProgress = listener => { progress = listener; return unsubscribe; };
      render(f.options);
      act(() => actions.runExtensionItem("sample-tool", "folder"));
      act(() => progress({ phase: "converting", counts: result.counts, completed: 1, total: 1 }));
      expect(actions.folderProgress?.completed).toBe(1);
      await act(async () => finish(result));
      expect(actions.folderResult).toEqual(result);
      expect(actions.folderProgress).toBeNull();
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(f.create).not.toHaveBeenCalled();
      expect(f.options.saveCurrentDocumentBeforeReplacement).not.toHaveBeenCalled();
      expect(f.options.openDocumentAsTab).not.toHaveBeenCalled();
      expect(f.options.setStatusMessage).toHaveBeenCalledWith("成功 1件 / スキップ 0件 / 失敗 0件");
    });

    it("removes loading when the host rejects, allowing retry", async () => {
      const f = fixture();
      const run = vi.fn<ExtensionBridge["run"]>().mockRejectedValueOnce(new Error("host failed"))
        .mockResolvedValueOnce({ ok: false, error: "canceled" });
      withBridge(run);
      render(f.options);
      await act(async () => { actions.runExtensionItem("sample-tool", "import-sample"); });
      expect(actions.extensionImportBusy).toBe(false);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await act(async () => { actions.runExtensionItem("sample-tool", "import-sample"); });
      expect(run).toHaveBeenCalledTimes(2);
      expect(actions.extensionImportBusy).toBe(false);
    });

    it("opens the returned document as a separate library copy and shows the diagnostics notice", async () => {
      const f = fixture();
      const issues = [{ code: "font-substitution", detail: "Example Mincho" }];
      const run = vi.fn(async () => ({ ok: true as const, document: sigma("拡張機能の教材"), issues, sourceName: "元の教材.smp" }));
      withBridge(run);
      render(f.options);
      await act(async () => { actions.runExtensionItem("sample-tool", "import-sample"); });
      await act(async () => undefined);
      expect(run).toHaveBeenCalledWith("sample-tool", "import-sample");
      expect(f.events).toEqual(["save", "create", "open", "recovery"]);
      expect(f.create.mock.calls[0][0].metadata.title).toBe("元の教材");
      expect(f.create.mock.calls[0][0].docId).not.toBe("source");
      expect(f.options.setActiveMenu).toHaveBeenCalledWith(null);
      expect(actions.importNotice).toEqual(issues);
      actions.setImportNotice(null);
    });

    it("clears the busy status when the picker is canceled and does not touch the current document", async () => {
      const f = fixture();
      withBridge(vi.fn(async () => ({ ok: false as const, error: "canceled" as const })));
      render(f.options);
      await act(async () => { actions.runExtensionItem("sample-tool", "import-sample"); });
      await act(async () => undefined);
      expect(vi.mocked(f.options.setStatusMessage).mock.calls.map(([message]) => message)).toEqual(["拡張機能で取り込んでいます…", ""]);
      expect(f.create).not.toHaveBeenCalled();
      expect(f.options.saveCurrentDocumentBeforeReplacement).not.toHaveBeenCalled();
      expect(actions.extensionImportBusy).toBe(false);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    it.each([
      ["busy", "別の取り込みを実行中です"],
      ["forbidden", "このアカウントではこの拡張機能を使えません"],
      ["unauthorized", "ログインしてください"],
      ["timeout", "時間内に完了しませんでした"],
    ] as const)("explains a %s failure without creating a document", async (error, message) => {
      const f = fixture();
      withBridge(vi.fn(async () => ({ ok: false as const, error })));
      render(f.options);
      await act(async () => { actions.runExtensionItem("sample-tool", "import-sample"); });
      await act(async () => undefined);
      expect(vi.mocked(f.options.setStatusMessage).mock.calls.at(-1)?.[0]).toContain(message);
      expect(actions.extensionImportBusy).toBe(false);
      expect(f.create).not.toHaveBeenCalled();
    });

    it("reports a malformed result instead of opening it, and keeps the unsaved document if saving is declined", async () => {
      const f = fixture();
      withBridge(vi.fn(async () => ({ ok: true as const, document: { version: "unknown" }, issues: [], sourceName: "a.smp" })));
      render(f.options);
      await act(async () => { actions.runExtensionItem("sample-tool", "import-sample"); });
      await act(async () => undefined);
      expect(f.options.setSaveState).toHaveBeenCalledWith("error");
      expect(f.create).not.toHaveBeenCalled();
      vi.mocked(f.options.saveCurrentDocumentBeforeReplacement).mockResolvedValueOnce(false);
      withBridge(vi.fn(async () => ({ ok: true as const, document: sigma(), issues: [], sourceName: "a.smp" })));
      await act(async () => { actions.runExtensionItem("sample-tool", "import-sample"); });
      await act(async () => undefined);
      expect(f.create).not.toHaveBeenCalled();
      expect(vi.mocked(f.options.setStatusMessage).mock.calls.at(-1)?.[0]).toBe("");
    });

    it("does nothing without the desktop bridge", () => {
      const f = fixture();
      render(f.options);
      act(() => actions.runExtensionItem("sample-tool", "import-sample"));
      expect(f.options.setStatusMessage).not.toHaveBeenCalled();
    });
  });
});
