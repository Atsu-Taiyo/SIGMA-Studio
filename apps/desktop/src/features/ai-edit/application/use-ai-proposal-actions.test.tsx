// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SigmaDocument } from "@/features/document";
import { decideAiApprovedDocument } from "@/lib/ai-run-applier";
import { submitRejectionFeedback } from "@/lib/ai/ai-run-controller";
import { createBlankDocument } from "@/lib/blank-document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { createEmptyProposalMergeReport } from "@/lib/ai/proposal-merge-basis";
import { countPerformanceEvent } from "@/lib/performance";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type {
  DesktopAPI,
  DesktopDocumentMetadata,
  DesktopMcpEditProposalsActionResult,
  DesktopMcpEditProposalSummary,
  DesktopStorageAPI,
} from "@/types/desktop";

import type { AiEditPreviewState } from "../model/preview";
import { AI_APPLY_ADD_FLASH_MS, AI_APPLY_REMOVE_ANIMATION_MS } from "./proposal-feedback";
import { aiDocumentWriteAbandonedMessage } from "../adapters/tiptap/edit-lock-adapter";
import { useAiProposalActions, type AiProposalActionsDependencies } from "./use-ai-proposal-actions";

vi.mock("@/lib/desktop-bridge", () => ({ getDesktopBridge: vi.fn() }));
vi.mock("@/lib/ai/ai-run-controller", () => ({ submitRejectionFeedback: vi.fn() }));
vi.mock("@/lib/performance", () => ({ countPerformanceEvent: vi.fn(), measurePerformance: (_name: string, task: () => unknown) => task() }));

const cleanups: Array<() => void | Promise<void>> = [];
const pendingOperations: Promise<unknown>[] = [];
const releasePending: Array<() => void> = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => {
    for (const release of releasePending.splice(0)) release();
    if (vi.isFakeTimers()) await vi.runAllTimersAsync();
    await Promise.allSettled(pendingOperations.splice(0));
  });
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

function deferred<T>(fallback: T) {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  releasePending.push(() => resolve(fallback));
  return { promise, resolve };
}

function track<T>(operation: Promise<T>): Promise<T> {
  pendingOperations.push(operation);
  return operation;
}

function documentWithText(text: string): SigmaDocument {
  return {
    ...createBlankDocument(),
    docId: "doc",
    metadata: { title: "教材", styleUnits: { fontSize: "pt" } },
    content: [{ id: "paragraph", type: "paragraph", children: [{ type: "text", text }] }],
  };
}

function metadata(revision = 2): DesktopDocumentMetadata {
  return {
    fileId: "file", workspaceId: "workspace", folderId: null, docId: "doc", title: "教材",
    revision, createdAt: "2026-09-09T00:00:00Z", updatedAt: "2026-09-09T00:00:00Z",
  };
}

function preview(proposalIds = ["proposal"], roomId = "room"): AiEditPreviewState {
  return {
    targetId: "paragraph", proposalIds, roomId, turnId: `${roomId}-turn`, baseRevision: 1,
    providers: [], createdAt: 0, draft: { summary: "編集", plan: [], operations: [], warnings: [] },
  };
}

function citation(proposalId: string, appliedRevision?: number): DesktopMcpEditProposalSummary {
  return {
    proposalId, fileId: "file", baseRevision: 1, baseDocId: "doc", title: "教材", summary: "編集",
    plan: [], warnings: [], changedIds: ["paragraph"], provider: null,
    draft: preview().draft, status: appliedRevision === undefined ? "rejected" : "approved",
    createdAt: "2026-09-09T00:00:00Z", updatedAt: "2026-09-09T00:00:00Z",
    roomId: "history-room", turnId: "history-turn", appliedRevision,
  };
}

async function mount(overrides: Partial<AiProposalActionsDependencies> = {}) {
  const events: string[] = [];
  const originalDocument = documentWithText("変更前");
  const approvedDocument = documentWithText("AIの編集");
  const approvalResult: DesktopMcpEditProposalsActionResult = {
    ok: true, file: metadata(), document: approvedDocument,
  };
  const approve = vi.fn<DesktopStorageAPI["approveMcpEditProposals"]>(async () => {
    events.push("approve");
    return approvalResult;
  });
  const storage: Partial<DesktopStorageAPI> = { approveMcpEditProposals: approve };
  // Only the desktop boundary is replaced; proposal decisions, serialization, parsing, and React state are real.
  vi.mocked(getDesktopBridge).mockReturnValue({ storage } as DesktopAPI);
  const lastSyncedDocumentRef = { current: originalDocument };
  const busy = { current: false };
  // The editor-wide input lock (EditorShell's `aiDocumentWriteLockRef`). Events mark when it is taken and let go.
  const writeLock = { current: false };
  const endDocumentWrite = () => {
    if (writeLock.current) events.push("write-unlock");
    writeLock.current = false;
  };
  const adopt = vi.fn<AiProposalActionsDependencies["applyAiApprovedDocument"]>((params) => {
    events.push("adopt");
    return decideAiApprovedDocument({ ...params, currentDocument: params.documentAtApprovalStart });
  });
  const reset = vi.fn<AiProposalActionsDependencies["resetEditorDocument"]>(() => { events.push("reset"); });
  const save = vi.fn<AiProposalActionsDependencies["saveCurrentDocumentRecord"]>(async () => {
    events.push("save");
    return { ok: true };
  });
  const status = vi.fn<AiProposalActionsDependencies["setStatusMessage"]>((message) => { events.push(`status:${String(message)}`); });
  const deps: AiProposalActionsDependencies = {
    document: originalDocument,
    getDocument: () => deps.document,
    activeFileId: "file", activeDocumentRevision: 1, activeFileIdRef: { current: "file" },
    selectedIdRef: { current: "paragraph" }, lastSyncedDocumentRef,
    metadataByFileId: new Map([["file", metadata(1)]]),
    aiEditPreviewGroups: [preview()], staleProposalGroups: [],
    aiProposalPresentation: { previewGroups: [preview()], allVisibleProposalIds: ["proposal"], hasActiveRunForDocument: false },
    mcpProposalCitations: [], locallyResolvedProposalIdsRef: { current: new Set() },
    mcpPreviewBusyRef: busy,
    setMcpPreviewBusy: (value) => { events.push(`busy:${value}`); },
    finishMcpPreviewBusy: () => { busy.current = false; endDocumentWrite(); events.push("finish"); },
    beginDocumentWrite: async () => { writeLock.current = true; events.push("write-lock"); return true; },
    endDocumentWrite,
    // EditorShell refuses what a flush commits while the lock is held: a shape edit flushed then is lost.
    flushOverlayChanges: () => { events.push(writeLock.current ? "flush-locked" : "flush"); },
    inFlightSavePromiseRef: { current: null }, isCurrentDocumentDirty: () => false,
    saveCurrentDocumentRecord: save,
    setSaveState: (state) => { events.push(`save-state:${String(state)}`); },
    setStatusMessage: status,
    refreshDocumentMetadatas: async () => { events.push("metadata"); },
    refreshMcpEditProposals: async () => { events.push("proposals"); },
    dispatchDocumentStorageChange: (event) => { events.push(`storage-change:${event.fileId}`); },
    updateVersionHistoryCaptureStatus: (fileId) => { events.push(`version:${fileId}`); },
    applyAiApprovedDocument: adopt, resetEditorDocument: reset,
    scheduleAutosaveRetry: () => { events.push("retry"); },
    announceRecovery: () => { events.push("recovery-warning"); },
    t: createCurrentLocaleTranslator("chrome"),
    ...overrides,
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let mounted = true;
  let result!: ReturnType<typeof useAiProposalActions>;
  function Harness() {
    result = useAiProposalActions(deps);
    return null;
  }
  const rerender = async () => { await act(async () => root.render(<Harness />)); };
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => root.unmount());
    container.remove();
  };
  cleanups.push(unmount);
  await rerender();
  return { read: () => result, deps, events, approve, storage, adopt, reset, save, status, originalDocument, approvedDocument, approvalResult, rerender, unmount, writeLock };
}

describe("AI proposal action controller", () => {
  it("flushes, waits for the existing save, saves dirty changes, and adopts the approved document with the saved base", async () => {
    const inFlight = deferred<unknown>(undefined);
    const h = await mount({ inFlightSavePromiseRef: { current: inFlight.promise }, isCurrentDocumentDirty: () => true });
    const savedBase = documentWithText("承認前の打鍵");
    h.save.mockImplementation(async () => {
      h.events.push("save");
      h.deps.lastSyncedDocumentRef.current = savedBase;
      return { ok: true };
    });
    let operation!: Promise<unknown>;
    await act(async () => { operation = track(h.read().applyAiEditPreviewGroup(["proposal"])); });
    expect(h.events).toEqual(["busy:true", "flush", "write-lock", "flush-locked"]);
    expect(h.deps.mcpPreviewBusyRef.current).toBe(true);
    expect(h.approve).not.toHaveBeenCalled();
    await act(async () => { inFlight.resolve(undefined); await operation; });
    expect(h.events.filter((event) => ["flush", "save", "approve", "adopt", "metadata", "proposals", "finish"].includes(event)))
      .toEqual(["flush", "save", "approve", "adopt", "metadata", "proposals", "finish"]);
    expect(h.adopt).toHaveBeenCalledWith(expect.objectContaining({
      diskDocument: h.approvedDocument, documentAtApprovalStart: savedBase, appliedProposalIds: ["proposal"], approvedRevision: 2,
    }));
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.read().aiEditPreviewClearRequest).toMatchObject({ outcome: "applied", targets: [{ roomId: "room", turnId: "room-turn" }] });
    expect(h.deps.mcpPreviewBusyRef.current).toBe(false);
  });

  it("counts the merge fallbacks the approval IPC reports, and none for a quiet merge", async () => {
    const h = await mount();
    const mergeCounters = () => vi.mocked(countPerformanceEvent).mock.calls
      .map(([name]) => name)
      .filter((name) => name.startsWith("AiProposalMerge."));

    h.approve.mockResolvedValueOnce({ ...h.approvalResult, mergeReport: createEmptyProposalMergeReport() });
    await act(async () => { await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(mergeCounters()).toEqual([]);

    h.approve.mockResolvedValueOnce({
      ...h.approvalResult,
      mergeReport: { ...createEmptyProposalMergeReport(), editBeatsDelete: ["#paragraph"], legacyNoBase: 1 },
    });
    await act(async () => { await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(mergeCounters()).toEqual(["AiProposalMerge.editBeatsDelete", "AiProposalMerge.legacyNoBase"]);
  });

  it("counts the adoption merge only when typing during the approval overlapped the AI's change", async () => {
    const base = documentWithText("段落の本文");
    const h = await mount({ lastSyncedDocumentRef: { current: base } });
    const adoptionCounters = () => vi.mocked(countPerformanceEvent).mock.calls
      .map(([name]) => name)
      .filter((name) => name.startsWith("AiProposalMerge.adoption."))
      .sort();
    const approveWithAiText = (text: string) => h.approve.mockResolvedValueOnce({ ...h.approvalResult, document: documentWithText(text) });
    const typeDuringApproval = (current: SigmaDocument) => h.adopt.mockImplementationOnce((params) => {
      h.events.push("adopt");
      return decideAiApprovedDocument({ ...params, currentDocument: current });
    });

    // 別のブロックへの入力: 合成は起きないので、どのカウンタも動かない (MISS R3)。
    approveWithAiText("段落の新しい本文");
    typeDuringApproval({
      ...base,
      content: [...base.content, { id: "typed", type: "paragraph", children: [{ type: "text", text: "入力" }] }],
    });
    let outcome: unknown;
    await act(async () => { outcome = await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(outcome).toEqual({ ok: true });
    expect(adoptionCounters()).toEqual([]);
    const tEditor = createCurrentLocaleTranslator("editor");
    const mergeMessages = [
      tEditor("status.aiMergedKeepingBoth"),
      tEditor("status.aiMergedHumanEditsReplaced"),
      tEditor("status.aiMergedAiEditsSkipped"),
    ];
    expect(mergeMessages).not.toContain(h.status.mock.lastCall?.[0]);

    // AIが変えた段落の同じ位置への入力: 合成して両方残し、合成と重なりを数える。
    approveWithAiText("段落の新しい本文");
    typeDuringApproval(documentWithText("段落の短い本文"));
    await act(async () => { outcome = await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(outcome).toEqual({ ok: true });
    expect(adoptionCounters()).toEqual(["AiProposalMerge.adoption.mergedUnits", "AiProposalMerge.adoption.overlaps"]);
    // 両方残したことを知らせる (「AIの内容にしています」とは言わない)。
    expect(h.status).toHaveBeenLastCalledWith(tEditor("status.aiMergedKeepingBoth"));
    // 合成しても教材を増やさず、undoできる1手として採用する (全文差し替えはしない)。
    expect(h.adopt).toHaveBeenCalledTimes(2);
    expect(h.reset).not.toHaveBeenCalled();
  });

  it("tells the user when a value typed during the approval was kept over the AI's", async () => {
    const base = documentWithText("段落の本文");
    const withAlign = (align: "center" | "right"): SigmaDocument => ({
      ...base,
      content: [{ id: "paragraph", type: "paragraph", align, children: [{ type: "text", text: "段落の本文" }] }],
    });
    const h = await mount({ lastSyncedDocumentRef: { current: base } });
    h.approve.mockResolvedValueOnce({ ...h.approvalResult, document: withAlign("right") });
    h.adopt.mockImplementationOnce((params) => decideAiApprovedDocument({ ...params, currentDocument: withAlign("center") }));

    await act(async () => { await h.read().applyAiEditPreviewGroup(["proposal"]); });

    expect(h.status).toHaveBeenLastCalledWith(createCurrentLocaleTranslator("editor")("status.aiMergedAiEditsSkipped"));
    expect(vi.mocked(countPerformanceEvent).mock.calls.map(([name]) => name))
      .toContain("AiProposalMerge.adoption.droppedAiEdits");
  });

  it("rejects overlapping decisions synchronously until the original action finishes", async () => {
    const h = await mount();
    const response = deferred(h.approvalResult);
    h.approve.mockReturnValue(response.promise);
    let first!: Promise<unknown>;
    await act(async () => { first = track(h.read().applyAiEditPreviewGroup(["proposal"])); });
    let second: unknown;
    await act(async () => { second = await h.read().forceApplyStaleProposals(["other"]); });
    expect(second).toMatchObject({ ok: false });
    expect(h.approve).toHaveBeenCalledTimes(1);
    expect(h.events).not.toContain("finish");
    await act(async () => { response.resolve(h.approvalResult); await first; });
    expect(h.events.filter((event) => event === "finish")).toHaveLength(1);
  });

  it("returns a save revision conflict before approval and dispatches recovery for the initiating file", async () => {
    const h = await mount({ isCurrentDocumentDirty: () => true });
    h.save.mockResolvedValue({ ok: false, code: "revision-mismatch" });
    let outcome: unknown;
    await act(async () => { outcome = await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(outcome).toMatchObject({ ok: false });
    expect(h.approve).not.toHaveBeenCalled();
    expect(h.adopt).not.toHaveBeenCalled();
    expect(h.events).toContain("storage-change:file");
    expect(h.events.at(-1)).toBe("finish");
  });

  it("keeps a completed approval out of the document selected while IPC was pending", async () => {
    const h = await mount();
    const response = deferred(h.approvalResult);
    h.approve.mockReturnValue(response.promise);
    let operation!: Promise<unknown>;
    await act(async () => { operation = track(h.read().applyAiEditPreviewGroup(["proposal"])); });
    h.deps.activeFileIdRef.current = "other-file";
    h.deps.activeFileId = "other-file";
    h.deps.document = documentWithText("切替先の教材");
    await h.rerender();
    await act(async () => { response.resolve(h.approvalResult); await operation; });
    expect(h.adopt).not.toHaveBeenCalled();
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.status).toHaveBeenLastCalledWith("別の教材『教材』にAI編集を適用しました");
    expect(h.deps.document.content).toEqual(documentWithText("切替先の教材").content);
  });

  it("takes missing approval document and revision from one recovery snapshot", async () => {
    const h = await mount();
    h.approve.mockResolvedValue({ ok: true });
    const recovered = documentWithText("復旧した正本");
    h.storage.loadDocumentWithRecovery = vi.fn<NonNullable<DesktopStorageAPI["loadDocumentWithRecovery"]>>(async () => ({ ok: true, document: recovered, revision: 7, recoveryIssues: [] }));
    await act(async () => { await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(h.storage.loadDocumentWithRecovery).toHaveBeenCalledWith("file");
    expect(h.adopt).toHaveBeenCalledWith(expect.objectContaining({ diskDocument: recovered, approvedRevision: 7 }));
  });

  it("keeps the partial failure notice when the typing during the approval was merged keeping both", async () => {
    const base = documentWithText("段落の本文");
    const h = await mount({
      lastSyncedDocumentRef: { current: base },
      aiEditPreviewGroups: [preview(["a"], "a-room"), preview(["b"], "b-room")],
    });
    h.approve.mockResolvedValueOnce({ ...h.approvalResult, document: documentWithText("段落の新しい本文"), failed: [{ proposalId: "b", error: "競合" }] });
    h.adopt.mockImplementationOnce((params) => decideAiApprovedDocument({ ...params, currentDocument: documentWithText("段落の短い本文") }));

    await act(async () => { await h.read().applyAiEditPreviewGroup(["a", "b"]); });

    const message = String(h.status.mock.lastCall?.[0] ?? "");
    expect(message).toContain(createCurrentLocaleTranslator("editor")("status.aiMergedKeepingBoth"));
    expect(message).toContain("競合");
  });

  it("resolves only successful proposals and retains failed groups after partial approval", async () => {
    const h = await mount({ aiEditPreviewGroups: [preview(["a"], "a-room"), preview(["b"], "b-room")] });
    h.approve.mockResolvedValue({ ...h.approvalResult, ok: true, failed: [{ proposalId: "b", error: "競合" }] });
    await act(async () => { await h.read().applyAiEditPreviewGroup(["a", "b"]); });
    expect([...h.deps.locallyResolvedProposalIdsRef.current]).toEqual(["a"]);
    expect(h.adopt).toHaveBeenCalledWith(expect.objectContaining({ appliedProposalIds: ["a"] }));
    expect(h.read().aiEditPreviewClearRequest.targets).toEqual([{ roomId: "a-room", turnId: "a-room-turn" }]);
  });

  it("fades out only what the approval's merge removes: a block the human edited after the AI deleted it stays", async () => {
    vi.useFakeTimers();
    const deletion = (): AiEditPreviewState => {
      const group = preview();
      group.draft.mutationOperations = [{ operation: "deleteBlocks", summary: "削除", blockIds: ["paragraph"] }];
      group.mergeSources = [{
        proposalId: "proposal",
        createdAt: "2026-09-09T00:00:00Z",
        draft: group.draft,
        mergeBasis: { version: 1, entities: { paragraph: { kind: "block", value: { id: "paragraph", type: "paragraph", children: [{ type: "text", text: "AIが見た本文" }] } } } },
      }];
      return group;
    };

    // 文書の段落 ("変更前") は base ("AIが見た本文") から人が直したもの。合成は段落を残す (編集は削除に勝つ)。
    const edited = await mount({ aiEditPreviewGroups: [deletion()] });
    await act(async () => { track(edited.read().applyAiEditPreviewGroup(["proposal"])); });
    expect(edited.read().aiApplyAnimation?.removingBlockIds ?? []).toEqual([]);
    await act(async () => { await vi.runAllTimersAsync(); });
    await edited.unmount();

    // 人が直していなければ、従来どおり消えるアニメーションを付ける。
    const untouched = await mount({ aiEditPreviewGroups: [deletion()], document: documentWithText("AIが見た本文") });
    await act(async () => { track(untouched.read().applyAiEditPreviewGroup(["proposal"])); });
    expect(untouched.read().aiApplyAnimation?.removingBlockIds).toEqual(["paragraph"]);
  });

  it("reads the shape removals after flushing a just-made overlay edit (the 250ms debounce)", async () => {
    vi.useFakeTimers();
    const shape = { id: "shape_1", type: "geo", x: 10, y: 10, props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } };
    const withShape = (x: number): SigmaDocument => ({
      ...documentWithText("変更前"),
      pageLayout: { overlay: { overlaySnapshot: { version: 1, shapes: [{ ...shape, x }], assets: {} } } },
    } as unknown as SigmaDocument);
    const group = preview();
    group.draft.mutationOperations = [{ operation: "deleteOverlayShapes", summary: "削除", shapeIds: ["shape_1"] }];
    group.mergeSources = [{
      proposalId: "proposal", createdAt: "2026-09-09T00:00:00Z", draft: group.draft,
      mergeBasis: { version: 1, entities: { shape_1: { kind: "shape", value: structuredClone(shape) as never } } },
    }];
    // 人が図形を動かした直後 (まだ文書に入っていない) に適用を押した。flush で動かした図形が文書に入る。
    let current = withShape(10);
    const h = await mount({
      document: current,
      getDocument: () => current,
      flushOverlayChanges: () => { current = withShape(80); },
      aiEditPreviewGroups: [group],
    });

    await act(async () => { track(h.read().applyAiEditPreviewGroup(["proposal"])); });

    expect(h.read().aiApplyAnimation?.removingShapeIds ?? []).toEqual([]);
  });

  it("holds removal feedback until approval and cleans the added-content flash timer on unmount", async () => {
    vi.useFakeTimers();
    const group = preview();
    group.draft.operations = [{
      operation: "replace", targetId: "paragraph", summary: "置換",
      replacementBlock: { id: "paragraph", type: "paragraph", children: [{ type: "text", text: "新しい本文" }] },
    }];
    const h = await mount({ aiEditPreviewGroups: [group] });
    let operation!: Promise<unknown>;
    await act(async () => { operation = track(h.read().applyAiEditPreviewGroup(["proposal"])); });
    expect(h.read().aiApplyAnimation?.removingBlockIds).toEqual(["paragraph"]);
    expect(h.approve).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(AI_APPLY_REMOVE_ANIMATION_MS); await operation; });
    expect(h.read().aiApplyAnimation?.addedBlockIds).toEqual(["paragraph"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(AI_APPLY_ADD_FLASH_MS - 1); });
    expect(h.read().aiApplyAnimation).not.toBeNull();
    await h.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps one busy interval across restore and immediate approval, with the original resolution targets", async () => {
    const h = await mount({ mcpProposalCitations: [citation("a"), citation("b")] });
    h.storage.restoreMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["restoreMcpEditProposal"]>>(async (id) => {
      expect(h.deps.mcpPreviewBusyRef.current).toBe(true);
      h.events.push(`restore:${id}`);
      return { ok: true, proposal: citation(id) };
    });
    let outcome: unknown;
    await act(async () => { outcome = await h.read().restoreProposalFromHistory(["a", "a", "b"]); });
    expect(outcome).toEqual({ ok: true });
    expect(h.events.filter((event) => event.startsWith("restore:") || event === "busy:true" || event === "finish"))
      .toEqual(["busy:true", "restore:a", "restore:b", "finish"]);
    expect(h.approve).toHaveBeenCalledWith(["a", "b"], undefined);
    expect(h.read().aiEditPreviewClearRequest).toMatchObject({ outcome: "applied", includeResolved: true, targets: [{ roomId: "history-room", turnId: "history-turn" }] });
  });

  it("rolls back an earlier restored proposal when a later restore fails, without approving either", async () => {
    const h = await mount();
    h.storage.restoreMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["restoreMcpEditProposal"]>>(async (id) => id === "a"
      ? { ok: true, proposal: citation(id) }
      : { ok: false, error: "復元できません" });
    h.storage.rejectMcpEditProposals = vi.fn<NonNullable<DesktopStorageAPI["rejectMcpEditProposals"]>>(async () => ({ ok: true, proposals: [], failed: [] }));
    let outcome: unknown;
    await act(async () => { outcome = await h.read().restoreProposalFromHistory(["a", "b"]); });
    expect(outcome).toEqual({ ok: false, reason: "復元できません" });
    expect(h.storage.rejectMcpEditProposals).toHaveBeenCalledWith(["a"]);
    expect(h.approve).not.toHaveBeenCalled();
    expect(h.events.at(-1)).toBe("finish");
  });

  it.each([true, false])("routes shared proposal undo to the session without a JSON restore (%s)", async (restored) => {
    const revertSessionProposals = vi.fn(async () => restored);
    const h = await mount({ mcpProposalCitations: [citation("shared", 4)], revertSessionProposals });
    h.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async () => ({ ok: true, proposal: {} }));
    let outcome: { ok: boolean } | undefined;
    await act(async () => { outcome = await h.read().revertAppliedProposals(["shared"]); });
    expect(outcome?.ok).toBe(restored);
    expect(revertSessionProposals).toHaveBeenCalledWith(["shared"]);
    expect(h.storage.revertMcpEditProposal).not.toHaveBeenCalled();
    expect(h.reset).not.toHaveBeenCalled();
  });

  it("reverts each saved batch newest first and reloads the returned revision while retaining selection", async () => {
    const h = await mount({ mcpProposalCitations: [citation("old-a", 4), citation("old-b", 4), citation("new", 7)] });
    h.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async (id) => { h.events.push(`revert:${id}`); return { ok: true, proposal: {} }; });
    h.storage.markMcpEditProposalsReverted = vi.fn<NonNullable<DesktopStorageAPI["markMcpEditProposalsReverted"]>>(async () => ({ ok: true }));
    const recovered = documentWithText("取り消した本文");
    h.storage.loadDocumentWithRecovery = vi.fn<NonNullable<DesktopStorageAPI["loadDocumentWithRecovery"]>>(async () => ({ ok: true, document: recovered, revision: 9, recoveryIssues: [] }));
    await act(async () => { await h.read().revertAppliedProposals(["old-a", "old-b", "new"]); });
    expect(h.events.filter((event) => event.startsWith("revert:"))).toEqual(["revert:new", "revert:old-a"]);
    expect(h.storage.markMcpEditProposalsReverted).toHaveBeenCalledWith(["old-a", "old-b", "new"]);
    expect(h.reset).toHaveBeenCalledWith(expect.objectContaining({ content: recovered.content }), "paragraph", 9);
    expect(h.events.indexOf("reset")).toBeLessThan(h.events.indexOf("proposals"));
    expect(h.events.at(-1)).toBe("finish");
  });

  it("saves an unsaved local edit before main reverts the saved material, so the reverted document keeps it", async () => {
    const h = await mount({ mcpProposalCitations: [citation("applied", 4)], isCurrentDocumentDirty: () => true });
    h.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async () => { h.events.push("revert"); return { ok: true, proposal: {} }; });
    h.storage.markMcpEditProposalsReverted = vi.fn<NonNullable<DesktopStorageAPI["markMcpEditProposalsReverted"]>>(async () => ({ ok: true }));
    h.storage.loadDocumentWithRecovery = vi.fn<NonNullable<DesktopStorageAPI["loadDocumentWithRecovery"]>>(async () => ({ ok: true, document: documentWithText("取り消した本文"), revision: 6, recoveryIssues: [] }));
    await act(async () => { await h.read().revertAppliedProposals(["applied"]); });
    expect(h.events.filter((event) => ["write-lock", "flush-locked", "save", "revert", "reset", "write-unlock"].includes(event)))
      .toEqual(["write-lock", "flush-locked", "save", "revert", "reset", "write-unlock"]);
  });

  it("does not revert a local material whose unsaved edit could not be saved first", async () => {
    const h = await mount({ mcpProposalCitations: [citation("applied", 4)], isCurrentDocumentDirty: () => true });
    h.save.mockImplementation(async () => { h.events.push("save"); return { ok: false, error: "書き込めません" }; });
    h.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async () => ({ ok: true, proposal: {} }));
    let outcome: unknown;
    await act(async () => { outcome = await h.read().revertAppliedProposals(["applied"]); });
    expect(outcome).toEqual({ ok: false, reason: "書き込めません" });
    expect(h.storage.revertMcpEditProposal).not.toHaveBeenCalled();
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.events).toContain("write-unlock");
    expect(h.events).toContain("save-state:error");
  });

  it("reloads a partially reverted document without marking the remaining proposals resolved, and announces recovery last", async () => {
    const h = await mount({ mcpProposalCitations: [citation("old", 4), citation("new", 7)] });
    h.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async (id) => id === "new"
      ? { ok: true, proposal: {} }
      : { ok: false, reason: "古い変更が競合" });
    h.storage.markMcpEditProposalsReverted = vi.fn<NonNullable<DesktopStorageAPI["markMcpEditProposalsReverted"]>>(async () => ({ ok: true }));
    h.storage.loadDocumentWithRecovery = vi.fn<NonNullable<DesktopStorageAPI["loadDocumentWithRecovery"]>>(async () => ({ ok: true, document: documentWithText("部分復元"), revision: 8, recoveryIssues: [], recoveryBackupPath: "/backup" }));
    let outcome: unknown;
    await act(async () => { outcome = await h.read().revertAppliedProposals(["old", "new"]); });
    expect(outcome).toMatchObject({ ok: false });
    expect(h.storage.markMcpEditProposalsReverted).not.toHaveBeenCalled();
    expect(h.reset).toHaveBeenCalledWith(expect.objectContaining({ content: documentWithText("部分復元").content }), "paragraph", 8);
    expect(h.events.slice(-3)).toEqual([expect.stringContaining("status:"), "recovery-warning", "finish"]);
  });

  it("uses bulk rejection with reasons and records only successful IDs", async () => {
    const h = await mount({ aiEditPreviewGroups: [preview(["a", "b"])] });
    h.storage.rejectMcpEditProposals = vi.fn<NonNullable<DesktopStorageAPI["rejectMcpEditProposals"]>>(async () => ({ ok: true, proposals: [{}], failed: [{ proposalId: "b", error: "失敗" }] }));
    await act(async () => { await h.read().dismissAiEditPreviewGroup(["a", "b"], "説明を短く"); });
    expect(h.storage.rejectMcpEditProposals).toHaveBeenCalledWith(["a", "b"], "説明を短く");
    expect([...h.deps.locallyResolvedProposalIdsRef.current]).toEqual(["a"]);
    expect(h.read().aiEditPreviewClearRequest.seq).toBe(0);
    expect(submitRejectionFeedback).not.toHaveBeenCalled();
  });

  it("supports legacy per-proposal rejection failures without losing successful IDs", async () => {
    const h = await mount({ aiEditPreviewGroups: [preview(["a", "b"])] });
    h.storage.rejectMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["rejectMcpEditProposal"]>>(async (id) => {
      if (id === "b") throw new Error("失敗");
      return { ok: true, proposal: citation(id) };
    });
    await act(async () => { await h.read().dismissAiEditPreviewGroup(["a", "b"]); });
    expect(h.storage.rejectMcpEditProposal).toHaveBeenCalledTimes(2);
    expect([...h.deps.locallyResolvedProposalIdsRef.current]).toEqual(["a"]);
    expect(h.events).toContain("proposals");
    expect(h.events.at(-2)).toBe("finish");
  });

  it("keeps preview clearing stable and uses the current render's visible proposal list", async () => {
    const h = await mount();
    const clear = h.read().clearAiEditPreview;
    h.deps.aiProposalPresentation = { previewGroups: [], allVisibleProposalIds: ["new-proposal"], hasActiveRunForDocument: false };
    await h.rerender();
    expect(h.read().clearAiEditPreview).toBe(clear);
    await act(async () => { await h.read().applyAllAiEditPreviewGroups(); });
    expect(h.approve).toHaveBeenCalledWith(["new-proposal"], undefined);
    await act(async () => { clear("dismissed", [{ roomId: "other-room" }]); });
    expect(h.read().aiEditPreviewClearRequest).toMatchObject({ outcome: "dismissed", targets: [{ roomId: "other-room" }] });
  });
});

// The editor refuses input while the lock is held. It covers only the replacement of the document: held
// through the approval's re-reads of the library and the proposal list, it refused (and so lost) text typed
// after the approved document was already on the page.
describe("editor input lock during proposal actions", () => {
  const lockEvents = (events: string[]) => events.filter((event) =>
    ["write-lock", "write-unlock", "approve", "adopt", "reset", "metadata", "proposals", "finish"].includes(event) || event.startsWith("restore:"));

  it("lets go once the approved document is in the editor, before the library and proposals are read again", async () => {
    const reread = deferred<void>(undefined);
    const h = await mount({ refreshDocumentMetadatas: async () => { h.events.push("metadata"); await reread.promise; } });
    let operation!: Promise<unknown>;
    await act(async () => { operation = track(h.read().applyAiEditPreviewGroup(["proposal"])); });
    // The approval is still busy (its buttons stay disabled), but typing builds on the adopted document.
    expect(h.deps.mcpPreviewBusyRef.current).toBe(true);
    expect(h.writeLock.current).toBe(false);
    expect(lockEvents(h.events)).toEqual(["write-lock", "approve", "adopt", "write-unlock", "metadata"]);
    await act(async () => { reread.resolve(); await operation; });
    expect(lockEvents(h.events)).toEqual(["write-lock", "approve", "adopt", "write-unlock", "metadata", "proposals", "finish"]);
  });

  it("commits a shape edit made right before approving or reverting, before taking the lock", async () => {
    const h = await mount();
    await act(async () => { await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(h.events.slice(0, 3)).toEqual(["busy:true", "flush", "write-lock"]);

    const session = await mount({ mcpProposalCitations: [citation("shared", 4)], revertSessionProposals: async () => true });
    session.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async () => ({ ok: true, proposal: {} }));
    await act(async () => { await session.read().revertAppliedProposals(["shared"]); });
    expect(session.events.slice(0, 3)).toEqual(["busy:true", "flush", "write-lock"]);
  });

  it("neither approves nor reverts when the entry gave up waiting for a conversion, and lets the busy go (MISS.md R36)", async () => {
    // 入口は変換が上限を超えて続くと握らずに false を返し、やめたことを自分で知らせる。
    const gaveUp = async () => false;
    const h = await mount({ beginDocumentWrite: gaveUp });
    let approved: unknown;
    await act(async () => { approved = await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(approved).toEqual({ ok: false, reason: aiDocumentWriteAbandonedMessage() });
    expect(h.approve).not.toHaveBeenCalled();
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.events.filter((event) => event.startsWith("busy:") || event === "finish")).toEqual(["busy:true", "finish"]);

    const revert = await mount({ beginDocumentWrite: gaveUp, mcpProposalCitations: [citation("applied", 4)] });
    revert.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async () => ({ ok: true, proposal: {} }));
    let reverted: unknown;
    await act(async () => { reverted = await revert.read().revertAppliedProposals(["applied"]); });
    expect(reverted).toEqual({ ok: false, reason: aiDocumentWriteAbandonedMessage() });
    expect(revert.storage.revertMcpEditProposal).not.toHaveBeenCalled();
    expect(revert.save).not.toHaveBeenCalled();
    expect(revert.reset).not.toHaveBeenCalled();
    expect(revert.events.at(-1)).toBe("finish");
  });

  it("holds while the approval runs", async () => {
    const h = await mount();
    const response = deferred(h.approvalResult);
    h.approve.mockReturnValue(response.promise);
    let operation!: Promise<unknown>;
    await act(async () => { operation = track(h.read().applyAiEditPreviewGroup(["proposal"])); });
    expect(h.writeLock.current).toBe(true);
    await act(async () => { response.resolve(h.approvalResult); await operation; });
    expect(h.writeLock.current).toBe(false);
  });

  it("in a shared material, lets go once the session has applied the approved change, before the approval answers", async () => {
    // Main sends the server's approved change to the session, then records the proposals, then answers.
    const listeners = new Set<(proposalIds: readonly string[]) => void>();
    const applied = (proposalIds: string[]) => listeners.forEach((listener) => listener(proposalIds));
    const h = await mount({
      subscribeSessionApprovals: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    });
    const response = deferred(h.approvalResult);
    h.approve.mockImplementationOnce(() => {
      h.events.push("approve");
      return response.promise;
    });
    let operation!: Promise<unknown>;
    await act(async () => { operation = track(h.read().applyAiEditPreviewGroup(["proposal"])); });
    expect(h.writeLock.current).toBe(true);
    expect(listeners.size).toBe(1);

    // Another approval's change (another window, or a proposal not in this request) does not count.
    act(() => applied(["other"]));
    expect(h.writeLock.current).toBe(true);
    act(() => applied(["other", "proposal"]));
    expect(h.writeLock.current).toBe(false);
    expect(h.deps.mcpPreviewBusyRef.current).toBe(true);
    expect(lockEvents(h.events)).toEqual(["write-lock", "approve", "write-unlock"]);

    await act(async () => { response.resolve(h.approvalResult); await operation; });
    // The answer adopts the session's current document; nothing takes the lock again.
    expect(lockEvents(h.events)).toEqual(["write-lock", "approve", "write-unlock", "adopt", "metadata", "proposals", "finish"]);
    expect(listeners.size).toBe(0);
  });

  it("stops listening for the session's approval when the approval fails", async () => {
    const listeners = new Set<(proposalIds: readonly string[]) => void>();
    const h = await mount({
      subscribeSessionApprovals: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    });
    // Read inside the approval, checked outside it: the action catches what the approval throws.
    let listeningDuringApproval = -1;
    h.approve.mockImplementationOnce(async () => {
      listeningDuringApproval = listeners.size;
      return { ok: false, error: "承認できませんでした" };
    });
    await act(async () => { await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(listeningDuringApproval).toBe(1);
    expect(listeners.size).toBe(0);
    expect(h.writeLock.current).toBe(false);
  });

  it("lets go when the approval fails, before the proposals are read again", async () => {
    const h = await mount();
    h.approve.mockImplementationOnce(async () => {
      h.events.push("approve");
      return { ok: false, error: "承認できませんでした" };
    });
    await act(async () => { await h.read().applyAiEditPreviewGroup(["proposal"]); });
    expect(lockEvents(h.events)).toEqual(["write-lock", "approve", "write-unlock", "proposals", "finish"]);
  });

  it("takes the lock for a restored proposal only from its approval on", async () => {
    const h = await mount({ mcpProposalCitations: [citation("a")] });
    h.storage.restoreMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["restoreMcpEditProposal"]>>(async (id) => {
      h.events.push(`restore:${id}`);
      return { ok: true, proposal: citation(id) };
    });
    await act(async () => { await h.read().restoreProposalFromHistory(["a"]); });
    expect(lockEvents(h.events)).toEqual(["restore:a", "write-lock", "approve", "adopt", "write-unlock", "metadata", "proposals", "finish"]);
  });

  it("lets go once the reverted document is in the editor, before the library and proposals are read again", async () => {
    const h = await mount({ mcpProposalCitations: [citation("applied", 4)] });
    h.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async () => ({ ok: true, proposal: {} }));
    h.storage.markMcpEditProposalsReverted = vi.fn<NonNullable<DesktopStorageAPI["markMcpEditProposalsReverted"]>>(async () => ({ ok: true }));
    h.storage.loadDocumentWithRecovery = vi.fn<NonNullable<DesktopStorageAPI["loadDocumentWithRecovery"]>>(async () => ({ ok: true, document: documentWithText("取り消した本文"), revision: 5, recoveryIssues: [] }));
    await act(async () => { await h.read().revertAppliedProposals(["applied"]); });
    expect(lockEvents(h.events)).toEqual(["write-lock", "reset", "write-unlock", "metadata", "proposals", "finish"]);

    const session = await mount({ mcpProposalCitations: [citation("shared", 4)], revertSessionProposals: async () => { session.events.push("reset"); return true; } });
    session.storage.revertMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["revertMcpEditProposal"]>>(async () => ({ ok: true, proposal: {} }));
    await act(async () => { await session.read().revertAppliedProposals(["shared"]); });
    expect(lockEvents(session.events)).toEqual(["write-lock", "reset", "write-unlock", "proposals", "finish"]);
  });

  it("does not take the lock to reject or regenerate proposals, which never write the document", async () => {
    const h = await mount({ aiEditPreviewGroups: [preview(["a"])] });
    h.storage.rejectMcpEditProposals = vi.fn<NonNullable<DesktopStorageAPI["rejectMcpEditProposals"]>>(async () => {
      expect(h.writeLock.current).toBe(false);
      return { ok: true, proposals: [{}], failed: [] };
    });
    h.storage.rebaseMcpEditProposal = vi.fn<NonNullable<DesktopStorageAPI["rebaseMcpEditProposal"]>>(async () => {
      expect(h.writeLock.current).toBe(false);
      return { ok: true, proposal: citation("a") };
    });
    await act(async () => { await h.read().dismissAiEditPreviewGroup(["a"]); });
    await act(async () => { await h.read().rebaseStaleProposals(["a"]); });
    expect(h.storage.rejectMcpEditProposals).toHaveBeenCalledTimes(1);
    expect(h.storage.rebaseMcpEditProposal).toHaveBeenCalledTimes(1);
    expect(h.events).not.toContain("write-lock");
  });
});
