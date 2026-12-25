// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutputFormats } from "@/components/transfer/output-formats";
import { createEmptyEditorDocument } from "@/lib/blank-document";
import * as bridge from "@/lib/desktop-bridge";
import { createTranslator } from "@/lib/i18n";
import { setAppLocale } from "@/lib/i18n/react";
import type { DesktopAPI, DesktopMcpEditProposalSummary, DesktopPageExportPayload } from "@/types/desktop";
import { useAiSurfaceController } from "./use-ai-surface-controller";
import { useDocumentPrintController } from "./use-document-print-controller";
import { useMcpProposalController } from "./use-mcp-proposal-controller";

type ProposalPorts = Parameters<typeof useMcpProposalController>[0];
const services = {
  groupMcpProposalsForPreview: () => ({ groups: [], stale: [] }),
  useAiRunSessions: () => new Map(),
  deriveAiProposalPresentation: () => ({ previewGroups: [] }),
  isAiRunStatusActive: () => false,
  buildSourceReferencesByTurnId: () => new Map(),
  buildInsertedShapePreviewsByTurnId: () => new Map(),
  buildRestorableProposalsByTurnId: () => new Map(),
  buildAppliedTurnChangesByTurnId: () => new Map(),
} as unknown as ProposalPorts["services"];
let root: Root;
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; vi.useFakeTimers(); root = createRoot(document.createElement("div")); });
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks(); });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

describe("MCP proposal display owner", () => {
  let current: ReturnType<typeof useMcpProposalController>;
  let activeFileId: string;
  const getActiveFileId = () => activeFileId;
  function Probe() { current = useMcpProposalController({ activeFileId, activeDocumentRevision: 7, overlayShapes: [], getActiveFileId, services }); return null; }
  beforeEach(() => { activeFileId = "one"; });
  it("coalesces watcher and approval refreshes into one trailing batch", async () => {
    const list = vi.fn(async () => []);
    vi.spyOn(bridge, "getDesktopBridge").mockReturnValue({ storage: { listMcpEditProposals: list } } as unknown as DesktopAPI);
    act(() => root.render(<Probe />));
    const first = current.refreshMcpEditProposals(); const second = current.refreshMcpEditProposals();
    expect(first).toBe(second); expect(list).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(75); await first; });
    expect(list).toHaveBeenCalledExactlyOnceWith({ status: "all", fileId: "one" });
  });
  it("settles a queued batch and clears its timer when disposed", async () => {
    const list = vi.fn(async () => []);
    vi.spyOn(bridge, "getDesktopBridge").mockReturnValue({ storage: { listMcpEditProposals: list } } as unknown as DesktopAPI);
    act(() => root.render(<Probe />)); const waiting = current.refreshMcpEditProposals();
    act(() => root.render(null)); await waiting;
    expect(vi.getTimerCount()).toBe(0); expect(list).not.toHaveBeenCalled();
  });
  it("discards a response scoped to a document that has since switched", async () => {
    const pending = deferred<DesktopMcpEditProposalSummary[]>();
    vi.spyOn(bridge, "getDesktopBridge").mockReturnValue({ storage: { listMcpEditProposals: () => pending.promise } } as unknown as DesktopAPI);
    act(() => root.render(<Probe />)); const refresh = current.refreshMcpEditProposals();
    await act(async () => { await vi.advanceTimersByTimeAsync(75); });
    activeFileId = "two"; act(() => root.render(<Probe />));
    await act(async () => { pending.resolve([{ proposalId: "old", fileId: "one", status: "pending" } as DesktopMcpEditProposalSummary]); await refresh; });
    expect(current.mcpEditProposals).toEqual([]); expect(current.mcpProposalCitations).toEqual([]);
  });
});

describe("print/export owner", () => {
  type PrintPorts = Parameters<typeof useDocumentPrintController>[0];
  type Write = Parameters<ReturnType<typeof useDocumentPrintController>["output"]>[0];
  let current: ReturnType<typeof useDocumentPrintController>;
  const formats = listOutputFormats({ isDesktopApp: true, isEmbedded: false, isNotebook: false }, createTranslator("ja", "chrome"));
  const write = vi.fn<Write>(async () => ({ done: true }));
  beforeEach(() => { window.localStorage.clear(); setAppLocale("ja"); write.mockClear(); });
  function fixture(save: PrintPorts["saveCurrentDocumentRecord"], more: Partial<PrintPorts> = {}) {
    let fileId = "one";
    const inFlightSavePromiseRef: { current: Promise<unknown> | null } = { current: null };
    const exportFile = (filePath: string) => vi.fn<(payload: DesktopPageExportPayload) => Promise<{ filePath: string }>>(async () => ({ filePath }));
    const exportPdf = exportFile("/output.pdf"); const exportTex = exportFile("/output.zip");
    vi.spyOn(bridge, "getDesktopBridge").mockReturnValue({ file: { exportPdf, exportTex } } as unknown as DesktopAPI);
    const getDocument = () => createEmptyEditorDocument(); const getActiveFileId = () => fileId;
    function Probe() { current = useDocumentPrintController({ formats, getDocument, getActiveFileId, hasDocumentOpenFailed: () => false, flushOverlayChanges: vi.fn(), inFlightSavePromiseRef, saveCurrentDocumentRecord: save, setSaveState: vi.fn(), setStatusMessage: vi.fn(), ...more }); return null; }
    act(() => root.render(<Probe />));
    act(() => current.setPrintPreviewRenderState({ state: "ready", surfaceId: "surface", revision: 2, pageCount: 1, pageWidthMm: 210, pageHeightMm: 297, problems: ["1ページ: 図"], hidesContent: false }));
    return { exportPdf, exportTex, inFlightSavePromiseRef, switchFile: () => { fileId = "two"; } };
  }
  it("waits for autosave to publish the new revision before saving for export", async () => {
    const pending = deferred<number>();
    let revision = 1;
    const save = vi.fn(async () => ({ ok: revision === 2 }));
    const f = fixture(save);
    f.inFlightSavePromiseRef.current = pending.promise.then((next) => {
      revision = next;
      f.inFlightSavePromiseRef.current = null;
    });
    await act(async () => {
      const exporting = current.output(write);
      pending.resolve(2);
      await exporting;
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(f.exportPdf).toHaveBeenCalledTimes(1);
  });
  it("does not save a different file if the tab changes during autosave", async () => {
    const pending = deferred<void>();
    const save = vi.fn(async () => ({ ok: true }));
    const f = fixture(save);
    f.inFlightSavePromiseRef.current = pending.promise.then(() => { f.inFlightSavePromiseRef.current = null; });
    await act(async () => {
      const exporting = current.output(write);
      f.switchFile();
      pending.resolve();
      await exporting;
    });
    expect(save).not.toHaveBeenCalled();
    expect(f.exportPdf).not.toHaveBeenCalled();
  });
  it("reports a remaining revision conflict without retrying or exporting", async () => {
    const save = vi.fn(async () => ({ ok: false, error: "revision conflict" }));
    const f = fixture(save);
    await act(async () => current.output(write));
    expect(save).toHaveBeenCalledTimes(1);
    expect(f.exportPdf).not.toHaveBeenCalled();
    expect(current.pdfExportError).toBe("revision conflict");
  });
  it("does not export after disposal while the save boundary is awaiting", async () => {
    const pending = deferred<{ ok: boolean }>(); const f = fixture(() => pending.promise);
    let exporting!: Promise<void>; act(() => { exporting = current.output(write); }); act(() => root.render(null));
    await act(async () => { pending.resolve({ ok: true }); await exporting; });
    expect(f.exportPdf).not.toHaveBeenCalled();
  });
  it("does not export a prior preview under a new file identity", async () => {
    const pending = deferred<{ ok: boolean }>(); const f = fixture(() => pending.promise);
    let exporting!: Promise<void>; act(() => { exporting = current.output(write); }); f.switchFile();
    await act(async () => { pending.resolve({ ok: true }); await exporting; });
    expect(f.exportPdf).not.toHaveBeenCalled(); expect(current.pdfExporting).toBe(false);
  });
  it("uses the settled preview surface after the existing save boundary", async () => {
    const order: string[] = []; const f = fixture(async () => { order.push("save"); return { ok: true }; });
    f.exportPdf.mockImplementation(async () => { order.push("export"); return { filePath: "/output.pdf" }; });
    await act(async () => current.output(write));
    expect(order).toEqual(["save", "export"]); expect(f.exportPdf).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: "surface", revision: 2, pageCount: 1 }));
    expect(current.exportedFile).toEqual({ filePath: "/output.pdf", problems: ["1ページ: 図"], format: "pdf" });
  });
  it("tells the TeX export whether the pages it writes leave something out, and the PDF export nothing of it", async () => {
    const f = fixture(async () => ({ ok: true }));
    await act(async () => current.output(write));
    expect(f.exportPdf.mock.lastCall![0]).not.toHaveProperty("texExpandMacros");
    act(() => current.openPrintPreview("tex"));
    for (const hidesContent of [true, false]) {
      act(() => current.setPrintPreviewRenderState((state) => ({ ...state, hidesContent })));
      await act(async () => current.output(write));
      expect(f.exportTex.mock.lastCall![0].texExpandMacros).toBe(hidesContent);
    }
  });
  it("has the app around the editor write the TeX project, under its name for the document, once that is saved", async () => {
    const order: string[] = [];
    const exportTex = vi.fn<(payload: DesktopPageExportPayload) => Promise<boolean>>(async () => { order.push("export"); return true; });
    const f = fixture(async () => { order.push("save"); return { ok: true }; }, { host: { name: "ノート 2", exportTex } });
    act(() => current.openPrintPreview("tex"));
    expect(current.previewOpen).toBe(true);
    await act(async () => current.output(write));
    expect(order).toEqual(["save", "export"]);
    expect(exportTex).toHaveBeenCalledWith({ suggestedName: "ノート 2.zip", texPreamble: undefined, texExpandMacros: false, surfaceId: "surface", revision: 2, pageCount: 1, pageWidthMm: 210, pageHeightMm: 297 });
    // The app asked where the file goes. There is nothing more to say.
    expect(current).toMatchObject({ previewOpen: false, exportedFile: null, pdfExportError: null, pdfExporting: false });
    expect(f.exportTex).not.toHaveBeenCalled();

    exportTex.mockRejectedValueOnce(new Error(""));
    await act(async () => current.output(write));
    expect(current.pdfExportError).toBe("TeXを出力できませんでした");
    expect(current.pdfExporting).toBe(false);
  });
  describe("a TeX project of the app around the editor", () => {
    const doc = (title: string) => ({ ...createEmptyEditorDocument(), docId: "doc", metadata: { title } });
    const shown = (of: ReturnType<typeof doc>, revision: number, state: "ready" | "pending" = "ready") =>
      act(() => current.setPrintPreviewRenderState(now => ({ ...now, state, revision, pageCount: revision, document: state === "ready" ? of : undefined })));
    function texFixture(first: ReturnType<typeof doc>) {
      const now = { document: first }, saved: string[] = [], pending: ReturnType<typeof deferred<void>>[] = [];
      const exportTex = vi.fn<(payload: DesktopPageExportPayload) => Promise<boolean>>(async () => true);
      fixture(async () => {
        const wait = deferred<void>(); pending.push(wait); saved.push(now.document.metadata.title);
        await wait.promise;
        return { ok: true };
      }, { host: { name: "ノート", exportTex }, getDocument: () => now.document });
      act(() => current.openPrintPreview("tex"));
      shown(first, 2);
      let exporting!: Promise<void>;
      act(() => { exporting = current.output(write); });
      return { now, saved, exportTex, exporting, savedNow: () => act(async () => { pending.at(-1)!.resolve(); await vi.advanceTimersByTimeAsync(0); }), later: (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }) };
    }
    it("waits for pages which are broken again while the note is saved", async () => {
      const f = texFixture(doc("A"));
      shown(f.now.document, 2, "pending");
      await f.savedNow(); await f.later(1_000);
      expect(f.exportTex).not.toHaveBeenCalled();
      shown(f.now.document, 3); await f.later(200); await f.exporting;
      expect(f.exportTex).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ revision: 3, pageCount: 3 }));
      expect([current.pdfExportError, f.saved]).toEqual([null, ["A"]]);
    });
    it("writes only the pages of the document which was saved last", async () => {
      const f = texFixture(doc("A")), old = f.now.document;
      f.now.document = doc("B");
      // The pages of A are ready, and A was saved: B is saved as well, and its pages are waited for.
      shown(old, 3, "pending");
      await f.savedNow(); await f.later(200);
      expect(f.saved).toEqual(["A", "B"]);
      shown(old, 4); await f.savedNow(); await f.later(1_000);
      expect(f.exportTex).not.toHaveBeenCalled();
      shown(f.now.document, 5); await f.later(200); await f.exporting;
      expect(f.exportTex).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ revision: 5 }));
    });
    it("gives up after a while, offers another try, and tells the numbers without the material", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const f = texFixture(doc("秘密の題"));
      shown(f.now.document, 2, "pending");
      await f.savedNow(); await f.later(21_000); await f.exporting;
      expect(f.exportTex).not.toHaveBeenCalled();
      expect([current.pdfExportError, current.pdfExporting]).toEqual(["TeXを出力できませんでした", false]);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { pressed: 2, revision: 2, state: "pending", otherDocument: false });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("秘密の題");
    });
  });
  it("does not export when saving the document was skipped", async () => {
    const f = fixture(async () => ({ ok: true, skippedReason: "document-open-failed" }));
    await act(async () => current.output(write));
    expect(f.exportPdf).not.toHaveBeenCalled();
    expect(current.exportedFile).toBeNull();
    expect(current.pdfExporting).toBe(false);
    // #549: the dialog covers the status badge, so the dialog is given the reason itself.
    expect(current.pdfExportError).toBeTruthy();
  });
  it("gives the dialog the reason an export produced no file, and clears it on the next attempt", async () => {
    const f = fixture(async () => ({ ok: true }));
    f.exportPdf.mockRejectedValueOnce(new Error("Error invoking remote method 'file:export-pdf': Error: 紙面が更新されたため、出力を中止しました。もう一度お試しください。"));
    await act(async () => current.output(write));
    expect(current.pdfExportError).toBe("紙面が更新されたため、出力を中止しました。もう一度お試しください。");
    expect(current.exportedFile).toBeNull(); expect(current.pdfExporting).toBe(false);
    await act(async () => current.output(write));
    expect(current.pdfExportError).toBeNull(); expect(current.exportedFile).toEqual({ filePath: "/output.pdf", problems: ["1ページ: 図"], format: "pdf" });
  });
  it("gives the dialog the reason when the save before the export fails", async () => {
    const f = fixture(async () => ({ ok: false, error: "保存できませんでした" }));
    await act(async () => current.output(write));
    expect(f.exportPdf).not.toHaveBeenCalled();
    expect(current.pdfExportError).toBe("保存できませんでした");
    // The reason was about the format that failed: choosing another one takes it away.
    act(() => current.setFormat("tex"));
    expect(current.pdfExportError).toBeNull();
  });
  it("closes after the file is written, and stays open to choose again when it was cancelled or failed", async () => {
    const f = fixture(async () => ({ ok: true }));
    act(() => current.openPrintPreview("pdf"));
    f.exportPdf.mockResolvedValueOnce(null as never);
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: true, exportedFile: null, pdfExportError: null });
    f.exportPdf.mockRejectedValueOnce(new Error("容量が足りません"));
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: true, pdfExportError: "容量が足りません" });
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: false, exportedFile: { filePath: "/output.pdf" }, pdfExportError: null });
  });
  it("leaves the material file and its text to the file commands, by the same rule", async () => {
    const f = fixture(async () => ({ ok: true }));
    act(() => current.openPrintPreview("sigma"));
    write.mockResolvedValueOnce({});
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: true, pdfExporting: false, pdfExportError: null });
    write.mockResolvedValueOnce({ error: "保存できませんでした" });
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: true, pdfExportError: "保存できませんでした" });
    act(() => current.setFormat("text"));
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: false, exportedFile: null });
    expect(write.mock.calls).toEqual([["sigma"], ["sigma"], ["text"]]);
    expect(f.exportPdf).not.toHaveBeenCalled();
  });
  it("opens on the format used last, and on the asked one when a key or a menu names it", async () => {
    fixture(async () => ({ ok: true }));
    act(() => current.openPrintPreview());
    expect(current.format).toBe("pdf");
    act(() => current.setFormat("tex"));
    // Looking at a format is not using it.
    act(() => current.openPrintPreview());
    expect(current.format).toBe("pdf");
    act(() => current.setFormat("tex"));
    await act(async () => current.output(write));
    act(() => current.openPrintPreview());
    expect(current.format).toBe("tex");
    act(() => current.openPrintPreview("pdf"));
    expect(current.format).toBe("pdf");
  });
  it("takes the tape off for one output only", () => {
    fixture(async () => ({ ok: true }));
    act(() => current.openPrintPreview());
    act(() => current.setWithoutTape(true));
    act(() => current.openPrintPreview());
    expect(current.withoutTape).toBe(false);
  });
  it("has the app around the editor write the PDF by the rule of its TeX project", async () => {
    const order: string[] = [];
    const exportPdf = vi.fn<(payload: DesktopPageExportPayload) => Promise<boolean>>(async () => { order.push("export"); return true; });
    const f = fixture(async () => { order.push("save"); return { ok: true }; }, { host: { name: "ノート 2", exportPdf } });
    act(() => current.openPrintPreview("pdf"));
    await act(async () => current.output(write));
    expect(order).toEqual(["save", "export"]);
    expect(exportPdf).toHaveBeenCalledWith({ suggestedName: "ノート 2.pdf", surfaceId: "surface", revision: 2, pageCount: 1, pageWidthMm: 210, pageHeightMm: 297 });
    expect(current).toMatchObject({ previewOpen: false, exportedFile: null, pdfExportError: null, pdfExporting: false });
    expect(f.exportPdf).not.toHaveBeenCalled();

    // Called off at the question where it goes: the dialog is still there with its settings, as on the desktop.
    act(() => current.openPrintPreview("pdf"));
    exportPdf.mockResolvedValueOnce(false);
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: true, format: "pdf", pdfExportError: null, pdfExporting: false });

    exportPdf.mockRejectedValueOnce(new Error(""));
    await act(async () => current.output(write));
    expect(current).toMatchObject({ previewOpen: true, pdfExportError: "PDFを出力できませんでした", pdfExporting: false });
  });
});

describe("AI display owner", () => {
  let current: ReturnType<typeof useAiSurfaceController>;
  function fixture() {
    const clearAiEditPinnedReferences = vi.fn(); const clearAiEditPreview = vi.fn();
    function Probe() { current = useAiSurfaceController({ isDesktopApp: true, transitions: {
      openInline: () => ({ displayMode: "inline", aiSidebarOpen: false, aiInlineOpen: true }),
      promoteToSidebar: () => ({ displayMode: "sidebar", aiSidebarOpen: true, aiInlineOpen: false }),
      closeSurface: () => ({ displayMode: "inline", aiSidebarOpen: false, aiInlineOpen: false }),
    }, dismissVersionHistory: vi.fn(), clearRunAnchor: vi.fn(), hasRunAnchor: () => false, clearAiEditPinnedReferences, clearAiEditPreview }); return null; }
    act(() => root.render(<Probe />)); return { clearAiEditPinnedReferences, clearAiEditPreview };
  }
  it("reopening inline input cancels the preceding close animation", () => {
    const f = fixture(); act(() => current.openAiInline(null)); act(() => current.closeAiSurface());
    act(() => current.openAiInline({ left: 10, top: 20 })); act(() => vi.advanceTimersByTime(200));
    expect(current.aiInlineOpen).toBe(true); expect(current.aiInlineClosing).toBe(false); expect(current.aiInlineSessionId).toBe(2);
    expect(f.clearAiEditPinnedReferences).not.toHaveBeenCalled(); expect(f.clearAiEditPreview).not.toHaveBeenCalled();
  });
  it("disposing an inline close clears the timer and preserves previews", () => {
    const f = fixture(); act(() => current.openAiInline(null)); act(() => current.closeAiSurface()); act(() => root.render(null));
    expect(vi.getTimerCount()).toBe(0); act(() => vi.advanceTimersByTime(200)); expect(f.clearAiEditPreview).not.toHaveBeenCalled();
  });
});
