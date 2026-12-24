import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ensurePageLayout, type SigmaDocument } from "@/features/document";
import { areWholeDocumentsEquivalent, wholeDocumentFingerprint } from "@/lib/whole-document-equivalence";
import type { DesktopStorageChangeEvent } from "@/types/desktop";

import type { DocumentStorageChangeEvent } from "./document-lifecycle-types";
import { createCompositionClock } from "../../../../tests/helpers/composition-clock";
import { noteWithStrokes, strokeNames, writeStrokes, writeText } from "../../../../tests/helpers/handwriting";
import { createDocumentReplacementGate, type DocumentReplacementReason } from "./document-replacement-gate";
import type { AutoAppliedWrite } from "./document-state-sync";
import { registerDocumentStorageSynchronization, type DocumentStorageSynchronizationOptions } from "./document-storage-sync";
import type { DegradedWatcherScope } from "./workspace-request";

const runtime = vi.hoisted(() => ({
  subscribe: vi.fn<(listener: (event: DesktopStorageChangeEvent) => void) => () => void>(),
  saveWorkspace: vi.fn<() => Promise<void>>(),
}));
vi.mock("@/lib/runtime/app-runtime", () => ({ getAppRuntime: () => ({ library: { onChange: runtime.subscribe } }) }));

const cleanups: Array<() => void> = [];
const releasePending: Array<() => void> = [];

function deferred<T>(fallback: T) {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  releasePending.push(() => resolve(fallback));
  return { promise, resolve };
}

function documentWith(first = "元の段落", second = "次の段落"): SigmaDocument {
  return ensurePageLayout({
    version: "2.0", docId: "document-a", metadata: { title: "同期", styleUnits: { fontSize: "pt" } },
    content: [
      { type: "paragraph", id: "first", children: [{ type: "text", text: first }] },
      { type: "paragraph", id: "second", children: [{ type: "text", text: second }] },
    ],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  });
}

/** AI の自動承認が `document` を書いたときに main が通知へ載せるもの (提案 ID と、書いた版の指紋)。 */
function autoAppliedWrite(proposalIds: string[], document: SigmaDocument): AutoAppliedWrite {
  return { proposalIds, contentFingerprint: wholeDocumentFingerprint(document) };
}

/** 入口の時刻は既定では本物の setTimeout で進む。時刻を制御するときは `isComposing` と `delay` を偽の時計から渡す。 */
function setup({ isComposing = () => false, delay }: { isComposing?: () => boolean; delay?: (milliseconds: number) => Promise<void> } = {}) {
  let listener!: (event: DesktopStorageChangeEvent) => void;
  const unsubscribe = vi.fn();
  runtime.subscribe.mockImplementation((callback) => { listener = callback; return unsubscribe; });
  const order: string[] = [];
  let scopes: DegradedWatcherScope[] = [];
  const base = documentWith();
  const loaded = { document: documentWith("外部の段落"), observedRevision: 5 };
  // 差し替えの入口は本物を使い、退避と差し替えだけを記録する。入力を断っている理由も記録する。
  const locks: Array<DocumentReplacementReason | null> = [];
  const gate = createDocumentReplacementGate<SigmaDocument>({
    isComposing,
    flushPendingEdits: () => { order.push("flush"); },
    onLockChange: (reason) => { locks.push(reason); },
    announceRefusedInput: () => {},
    announceAbandoned: (reason) => { order.push(`abandoned:${reason}`); },
    ...(delay ? { delay } : {}),
  });
  const options: DocumentStorageSynchronizationOptions & {
    saveUnsavedEditBackup(): Promise<{ fileId: string } | null>;
    resetEditorDocument(document: SigmaDocument, selectedId?: string | null, revision?: number | null): void;
  } = {
    activeFileIdRef: { current: "file-a" }, documentRef: { current: base }, lastSyncedDocumentRef: { current: base },
    documentObservedRevisionRef: { current: 4 }, selectedIdRef: { current: "second" }, openFileIdsRef: { current: ["file-a"] },
    workspaceReadyRef: { current: true }, externalChangeFileIdsRef: { current: new Set() },
    pendingAutoAppliedWritesByFileRef: { current: new Map() }, inFlightSavePromiseRef: { current: null },
    successfulDocumentSavesRef: { current: new Map() }, documentStorageChangeProcessorRef: { current: null },
    blockOperationPorts: { now: () => "2026-09-09T00:00:00.000Z", createId: (prefix) => `${prefix}-normalized` },
    refreshDocumentMetadatas: vi.fn(async () => { order.push("metadata"); }),
    refreshMcpEditProposals: vi.fn(async () => undefined),
    switchAwayFromDeletedFile: vi.fn(async () => { order.push("deleted"); }),
    loadWorkspaceDocument: vi.fn(async () => { order.push("load"); return loaded; }),
    isCurrentDocumentDirty: vi.fn(() => false),
    saveUnsavedEditBackup: vi.fn(async () => { order.push("backup"); return null; }),
    runDocumentReplacement: (reason, work) => gate.run(reason, {
      save: async () => true,
      setAside: () => options.saveUnsavedEditBackup(),
      replace: (next, selection, revision) => options.resetEditorDocument(next, selection, revision),
    }, work),
    applyAutoApprovedExternalDocument: vi.fn((next) => {
      order.push("history"); options.documentRef.current = next.nextDocument;
      options.documentObservedRevisionRef.current = next.syncedRevision;
    }),
    applyMergedExternalDocument: vi.fn((next, _synced, revision) => {
      order.push("merge"); options.documentRef.current = next;
      options.documentObservedRevisionRef.current = revision;
    }),
    // EditorShell と同じく、読み直した文書を次のマージの基準にする。
    resetEditorDocument: vi.fn((next, _selection, revision) => {
      order.push("reset"); options.documentRef.current = next; options.lastSyncedDocumentRef.current = next;
      options.documentObservedRevisionRef.current = revision ?? null;
    }),
    setOpenFileIds: vi.fn((ids) => { options.openFileIdsRef.current = ids; }),
    setActiveFileId: vi.fn((id) => { options.activeFileIdRef.current = id; }),
    saveWorkspaceState: runtime.saveWorkspace,
    setSaveState: vi.fn(), setStatusMessage: vi.fn(), addUnopenedBackup: vi.fn(),
    setDegradedWatcherScopes: vi.fn((update) => { scopes = typeof update === "function" ? update(scopes) : update; }),
    // EditorShell の dispatch と同じく、開いている教材への自動承認の通知は、書いた版と組で溜めてから流す。
    dispatchDocumentStorageChange: vi.fn((event) => {
      if (event.fileId === options.activeFileIdRef.current && event.autoAppliedWrite?.proposalIds.length) {
        const pending = options.pendingAutoAppliedWritesByFileRef.current;
        pending.set(event.fileId, [...(pending.get(event.fileId) ?? []), event.autoAppliedWrite]);
      }
      options.documentStorageChangeProcessorRef.current?.(event);
    }),
    tEditor: ((key: string) => key) as DocumentStorageSynchronizationOptions["tEditor"],
  };
  const dispose = registerDocumentStorageSynchronization(options);
  cleanups.push(dispose);
  const change = (patch: Partial<DocumentStorageChangeEvent> = {}): DocumentStorageChangeEvent => ({
    type: "document", change: "changed", fileId: "file-a", timestamp: 1, ...patch,
  });
  const emit = (event = change()) => listener(event);
  const settled = async () => vi.waitFor(() => expect(options.externalChangeFileIdsRef.current.size).toBe(0));
  return { options, base, loaded, emit, change, settled, dispose, unsubscribe, order, locks, scopes: () => scopes, listener: () => listener };
}

beforeEach(() => {
  vi.clearAllMocks();
  runtime.saveWorkspace.mockResolvedValue(undefined);
});
afterEach(async () => {
  for (const dispose of cleanups.splice(0)) dispose();
  for (const release of releasePending.splice(0)) release();
  await Promise.resolve();
});

describe("document storage synchronization", () => {
  it("routes workspace, proposals, and watcher health while respecting readiness", async () => {
    const h = setup();
    h.options.workspaceReadyRef.current = false;
    h.emit();
    expect(h.options.dispatchDocumentStorageChange).not.toHaveBeenCalled();
    h.options.workspaceReadyRef.current = true;
    h.listener()({ type: "workspace", timestamp: 1 });
    h.listener()({ type: "library", timestamp: 2 });
    h.listener()({ type: "mcpProposal", change: "changed", timestamp: 3 });
    h.listener()({ type: "watcher", scope: "documents", change: "failed", timestamp: 4 });
    expect(h.scopes()).toEqual(["documents"]);
    h.listener()({ type: "watcher", scope: "documents", change: "recovered", timestamp: 5 });
    h.listener()({ type: "documentVersion", fileId: "file-a", change: "captured", timestamp: 6 });
    expect(h.scopes()).toEqual([]);
    expect(h.options.refreshDocumentMetadatas).toHaveBeenCalledTimes(2);
    expect(h.options.refreshMcpEditProposals).toHaveBeenCalledTimes(1);
    expect(h.options.loadWorkspaceDocument).not.toHaveBeenCalled();
  });

  it("drains successive saves before reading and classifying the document", async () => {
    const h = setup();
    const first = deferred(undefined), second = deferred(undefined);
    const waitForFirst = vi.spyOn(first.promise, "catch");
    const waitForSecond = vi.spyOn(second.promise, "catch");
    h.options.inFlightSavePromiseRef.current = first.promise;
    h.emit();
    await vi.waitFor(() => expect(waitForFirst).toHaveBeenCalledOnce());
    expect(h.options.loadWorkspaceDocument).not.toHaveBeenCalled();
    h.options.inFlightSavePromiseRef.current = second.promise;
    first.resolve(undefined);
    // 2本目が未完了のまま待機されたことを確認する。単なる microtask 待ちは
    // ループが2本目を読む前に ref を空にでき、1回だけ待つ実装でも通ってしまう。
    await vi.waitFor(() => expect(waitForSecond).toHaveBeenCalledOnce());
    expect(h.options.loadWorkspaceDocument).not.toHaveBeenCalled();
    h.options.inFlightSavePromiseRef.current = null;
    second.resolve(undefined);
    await h.settled();
    expect(h.options.loadWorkspaceDocument).toHaveBeenCalledTimes(1);
    expect(h.options.documentRef.current).toEqual(h.loaded.document);
  });

  it.each(["dispose", "switch"] as const)("does not adopt after %s while loading", async (operation) => {
    const h = setup(), pending = deferred(h.loaded);
    vi.mocked(h.options.loadWorkspaceDocument).mockReturnValue(pending.promise);
    h.emit();
    await vi.waitFor(() => expect(h.options.loadWorkspaceDocument).toHaveBeenCalled());
    if (operation === "dispose") h.dispose();
    else h.options.activeFileIdRef.current = "file-b";
    pending.resolve(h.loaded);
    await h.settled();
    expect(h.options.documentRef.current).toBe(h.base);
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(h.options.applyAutoApprovedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.setSaveState).not.toHaveBeenCalled();
  });

  it("ignores an older notification without consuming the newer automation identities", async () => {
    const h = setup(), oldLoad = deferred(h.loaded), newLoad = deferred(h.loaded);
    vi.mocked(h.options.loadWorkspaceDocument).mockReturnValueOnce(oldLoad.promise).mockReturnValueOnce(newLoad.promise);
    const first = autoAppliedWrite(["p1"], documentWith("最初の承認"));
    const second = autoAppliedWrite(["p2"], h.loaded.document);
    h.emit(h.change({ autoAppliedWrite: first }));
    await vi.waitFor(() => expect(h.options.loadWorkspaceDocument).toHaveBeenCalledTimes(1));
    h.emit(h.change({ timestamp: 2, autoAppliedWrite: second }));
    await vi.waitFor(() => expect(h.options.loadWorkspaceDocument).toHaveBeenCalledTimes(2));
    oldLoad.resolve(h.loaded);
    await Promise.resolve();
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.get("file-a")).toEqual([first, second]);
    newLoad.resolve(h.loaded);
    // 読んだ版は 2 つ目の承認が書いた版。その前の承認も、この版の下に入っているので 1 手にまとめる。
    await vi.waitFor(() => expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledWith({
      nextDocument: h.loaded.document, syncedDocument: h.loaded.document, syncedRevision: 5, proposalIds: ["p1", "p2"],
    }));
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
    expect(h.options.saveUnsavedEditBackup).not.toHaveBeenCalled();
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
  });

  it("retains the latest revision for a save echo without altering the current edit or history", async () => {
    const h = setup();
    h.options.documentRef.current = documentWith("保存後の入力");
    h.options.documentObservedRevisionRef.current = 7;
    h.options.successfulDocumentSavesRef.current.set("file-a", { fileId: "file-a", document: h.loaded.document, revision: 6, dirtyRevision: 1 });
    h.emit();
    await h.settled();
    expect(h.options.documentObservedRevisionRef.current).toBe(7);
    expect(h.options.lastSyncedDocumentRef.current).toEqual(h.loaded.document);
    expect(h.options.documentRef.current).toEqual(documentWith("保存後の入力"));
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(h.options.applyMergedExternalDocument).not.toHaveBeenCalled();
  });

  it("accepts the disk revision even when it moves backwards for equivalent content", async () => {
    const h = setup();
    h.options.documentRef.current = { ...h.loaded.document, updatedAt: "2026-09-08T00:00:00.000Z" };
    h.options.documentObservedRevisionRef.current = 12;
    h.emit();
    await h.settled();
    expect(h.options.documentObservedRevisionRef.current).toBe(5);
    expect(h.options.lastSyncedDocumentRef.current).toEqual(h.loaded.document);
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
  });

  it("merges an independent foreign edit without creating an undo entry or discarding local input", async () => {
    const h = setup();
    h.options.documentRef.current = documentWith("元の段落", "未保存の入力");
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    h.emit();
    await h.settled();
    expect(h.options.documentRef.current).toEqual(documentWith("外部の段落", "未保存の入力"));
    expect(h.options.applyMergedExternalDocument).toHaveBeenCalledTimes(1);
    expect(h.options.applyAutoApprovedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(h.options.saveUnsavedEditBackup).not.toHaveBeenCalled();
    expect(h.options.addUnopenedBackup).not.toHaveBeenCalled();
  });

  it("backs up a conflicting foreign edit before resetting and saves both tab identities", async () => {
    const h = setup();
    h.options.documentRef.current = documentWith("競合する入力");
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => { h.order.push("backup"); return { fileId: "backup-a" }; });
    h.emit();
    await h.settled();
    expect(h.order.indexOf("backup")).toBeLessThan(h.order.indexOf("reset"));
    expect(h.options.resetEditorDocument).toHaveBeenCalledWith(h.loaded.document, "second", 5);
    expect(runtime.saveWorkspace).toHaveBeenCalledWith({ openFileIds: ["file-a", "backup-a"], activeFileId: "file-a" });
    expect(h.options.setStatusMessage).toHaveBeenLastCalledWith("status.externalLoadedSetAside");
    expect(h.options.addUnopenedBackup).toHaveBeenCalledExactlyOnceWith("backup-a");
    expect(h.options.applyAutoApprovedExternalDocument).not.toHaveBeenCalled();
  });

  it("refuses input from before the set-aside until the reloaded document is in (MISS.md R36)", async () => {
    const h = setup();
    h.options.documentRef.current = documentWith("競合する入力");
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => { h.order.push(`backup:${h.locks.at(-1)}`); return { fileId: "backup-a" }; });
    vi.mocked(h.options.resetEditorDocument).mockImplementation(() => { h.order.push(`reset:${h.locks.at(-1)}`); });
    h.emit();
    await h.settled();
    // 図形の編集を流し込んで断り始めてから採り方を決め、退避し、文書を入れたら受け付ける。
    expect(h.order.filter((step) => step !== "metadata")).toEqual(["load", "flush", "backup:outsideChange", "reset:outsideChange"]);
    expect(h.locks).toEqual(["outsideChange", null]);
  });

  it("merges inside the entry, accepting input as soon as the merged document is in", async () => {
    const h = setup();
    h.options.documentRef.current = documentWith("元の段落", "未保存の入力");
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    vi.mocked(h.options.applyMergedExternalDocument).mockImplementation(() => { h.order.push(`merge:${h.locks.at(-1)}`); });
    h.emit();
    await h.settled();
    expect(h.order.filter((step) => step !== "metadata")).toEqual(["load", "flush", "merge:outsideChange"]);
    expect(h.locks).toEqual(["outsideChange", null]);
  });

  it("takes its own save back without the entry, so a long conversion does not hold it or end in a notice", async () => {
    const h = setup({ isComposing: () => true });
    h.options.documentRef.current = documentWith("保存後の入力");
    h.options.successfulDocumentSavesRef.current.set("file-a", { fileId: "file-a", document: h.loaded.document, revision: 6, dirtyRevision: 1 });
    h.options.pendingAutoAppliedWritesByFileRef.current.set("file-a", [autoAppliedWrite(["p1"], h.loaded.document)]);
    h.emit();
    await h.settled();
    expect(h.options.documentObservedRevisionRef.current).toBe(5);
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
    expect(h.locks).toEqual([]);
    expect(h.order.filter((step) => step !== "metadata")).toEqual(["load"]);
  });

  it("does not merge while a conversion that started during the wait for the previous one is still going (MISS.md R36)", async () => {
    // 1 つ目の変換が 100ms で終わり、確定した文字を待つ 60ms の間 (130ms) に次の変換が始まって 400ms まで続く。
    // 変換が終わるたびに、確定した文字が文書に入る。
    const confirm = (second: string) => () => {
      h.options.documentRef.current = documentWith("元の段落", second);
      vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    };
    const clock = createCompositionClock([
      { from: 0, to: 100, onConfirmed: confirm("次の段落日本語") },
      { from: 130, to: 400, onConfirmed: confirm("次の段落日本語を続けて") },
    ]);
    const h = setup({ isComposing: clock.isComposing, delay: clock.delay });
    vi.mocked(h.options.applyMergedExternalDocument).mockImplementation((next) => {
      h.order.push(clock.stamp("merge"));
      h.options.documentRef.current = next;
    });
    h.emit();
    await h.settled();
    expect(h.order.filter((step) => step.startsWith("merge"))).toEqual(["merge@470"]);
    expect(h.options.documentRef.current).toEqual(documentWith("外部の段落", "次の段落日本語を続けて"));
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
  });

  it("does not set aside and reload while a conversion that started during the wait for the previous one is still going (MISS.md R36)", async () => {
    const confirm = (first: string) => () => {
      h.options.documentRef.current = documentWith(first);
      vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    };
    const clock = createCompositionClock([
      { from: 0, to: 100, onConfirmed: confirm("競合する入力") },
      { from: 130, to: 400, onConfirmed: confirm("競合する入力を続けて") },
    ]);
    const h = setup({ isComposing: clock.isComposing, delay: clock.delay });
    const backedUp: SigmaDocument[] = [];
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => {
      h.order.push(clock.stamp("backup"));
      backedUp.push(h.options.documentRef.current);
      return { fileId: "backup-a" };
    });
    vi.mocked(h.options.resetEditorDocument).mockImplementation(() => { h.order.push(clock.stamp("reset")); });
    h.emit();
    await h.settled();
    expect(h.order.filter((step) => step.startsWith("backup") || step.startsWith("reset"))).toEqual(["backup@470", "reset@470"]);
    expect(backedUp).toEqual([documentWith("競合する入力を続けて")]);
  });

  it("gives up taking an outside change, and says so, when a conversion goes on past the limit", async () => {
    const clock = createCompositionClock([{ from: 0, to: Infinity }]);
    const h = setup({ isComposing: clock.isComposing, delay: clock.delay });
    h.options.documentRef.current = documentWith("競合する入力");
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    const write = autoAppliedWrite(["p1"], h.loaded.document);
    h.options.pendingAutoAppliedWritesByFileRef.current.set("file-a", [write]);
    h.emit();
    await h.settled();
    expect(h.order.filter((step) => step !== "metadata")).toEqual(["load", "flush", "abandoned:outsideChange"]);
    expect(h.options.applyMergedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.applyAutoApprovedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.saveUnsavedEditBackup).not.toHaveBeenCalled();
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(h.options.documentRef.current).toEqual(documentWith("競合する入力"));
    // 読み込みをやめたので、承認はまだ使っていない。次の読み込み (次の保存の revision 不一致から来る) が、書いた後の
    // 最初の読み込みになる。同じ版を読めば自分たちの適用、別の版を読めばそこで使い切る (下の検査)。
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.get("file-a")).toEqual([write]);
    expect(h.options.setSaveState).not.toHaveBeenCalled();
    expect(h.locks).toEqual(["outsideChange", null]);
  });

  it("sets aside input confirmed after a given-up AI notification when a different version arrives, instead of resolving it for the AI (#597 review)", async () => {
    // AI の自動承認が第 2 段落を書き換えた。その通知は、変換が 30 秒を超えて続いたので取り込まずにやめる。
    // 変換が終わって第 1 段落の日本語が確定し、保存の前に、外部から同じ第 1 段落を変えた新しい版が届く。
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    const outsideVersion = documentWith("外部で変えた段落", "AIが書き換えた段落");
    const typed = documentWith("元の段落に確定した日本語");
    const clock = createCompositionClock([{
      from: 0,
      to: 30_010,
      onConfirmed: () => {
        h.options.documentRef.current = typed;
        vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
      },
    }]);
    const h = setup({ isComposing: clock.isComposing, delay: clock.delay });
    vi.mocked(h.options.loadWorkspaceDocument)
      .mockResolvedValueOnce({ document: aiVersion, observedRevision: 5 })
      .mockResolvedValueOnce({ document: outsideVersion, observedRevision: 6 });
    const backedUp: SigmaDocument[] = [];
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => {
      backedUp.push(h.options.documentRef.current);
      return { fileId: "backup-a" };
    });
    const write = autoAppliedWrite(["p1"], aiVersion);
    h.emit(h.change({ autoAppliedWrite: write }));
    await h.settled();
    expect(h.order).toContain("abandoned:outsideChange");
    h.emit(h.change({ timestamp: 2 }));
    await h.settled();
    // 読んだ版は承認が書いた版ではないので、ふつうの外部の変更。競合した第 1 段落は、確定した文字ごと退避してから
    // 読み直す。承認の側 (prefer-theirs) で解くと、確定した文字が退避されずに外部の文で上書きされていた。
    expect(backedUp).toEqual([typed]);
    expect(h.options.resetEditorDocument).toHaveBeenCalledWith(outsideVersion, "second", 6);
    expect(h.options.applyAutoApprovedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.applyMergedExternalDocument).not.toHaveBeenCalled();
    // 承認は、書いた後の最初の読み込みで、一致しなくても使い切る。
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
  });

  it("still takes a normal AI auto-approval as one undo step, merged with the input beside it", async () => {
    const h = setup();
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    h.options.documentRef.current = documentWith("利用者の入力");
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue({ document: aiVersion, observedRevision: 5 });
    h.emit(h.change({ autoAppliedWrite: autoAppliedWrite(["p1"], aiVersion) }));
    await h.settled();
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledWith({
      nextDocument: documentWith("利用者の入力", "AIが書き換えた段落"),
      syncedDocument: aiVersion,
      syncedRevision: 5,
      proposalIds: ["p1"],
    });
    expect(h.options.setStatusMessage).toHaveBeenLastCalledWith("status.aiMerged");
    expect(h.options.saveUnsavedEditBackup).not.toHaveBeenCalled();
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(h.options.applyMergedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
  });

  it("after giving up, still takes the AI's version as its own step when the next read finds that same version", async () => {
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    const clock = createCompositionClock([{
      from: 0,
      to: 30_010,
      onConfirmed: () => {
        h.options.documentRef.current = documentWith("確定した入力");
        vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
      },
    }]);
    const h = setup({ isComposing: clock.isComposing, delay: clock.delay });
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue({ document: aiVersion, observedRevision: 5 });
    h.emit(h.change({ autoAppliedWrite: autoAppliedWrite(["p1"], aiVersion) }));
    await h.settled();
    expect(h.order).toContain("abandoned:outsideChange");
    // 次の保存の revision 不一致から来る読み直し。通知に提案 ID は載っていない。
    h.emit(h.change({ timestamp: 2 }));
    await h.settled();
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledWith({
      nextDocument: documentWith("確定した入力", "AIが書き換えた段落"),
      syncedDocument: aiVersion,
      syncedRevision: 5,
      proposalIds: ["p1"],
    });
    expect(h.options.saveUnsavedEditBackup).not.toHaveBeenCalled();
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
  });

  it("sets aside input that conflicts with an AI auto-approval in the same paragraph, keeping the approval one undo step (#597 third review)", async () => {
    // 退避するかは、だれが書いたかを見ない。AI の承認でも、未保存の入力と同じ段落で競合したら退避する。
    const h = setup();
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    const typed = documentWith("元の段落", "次の段落に打った文字");
    h.options.documentRef.current = typed;
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue({ document: aiVersion, observedRevision: 5 });
    const backedUp: SigmaDocument[] = [];
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => {
      backedUp.push(h.options.documentRef.current);
      return { fileId: "backup-a" };
    });
    h.emit(h.change({ autoAppliedWrite: autoAppliedWrite(["p1"], aiVersion) }));
    await h.settled();
    expect(backedUp).toEqual([typed]);
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledWith({
      nextDocument: aiVersion, syncedDocument: aiVersion, syncedRevision: 5, proposalIds: ["p1"],
    });
    expect(runtime.saveWorkspace).toHaveBeenCalledWith({ openFileIds: ["file-a", "backup-a"], activeFileId: "file-a" });
    expect(h.options.setStatusMessage).toHaveBeenLastCalledWith("status.externalLoadedSetAside");
    expect(h.options.addUnopenedBackup).toHaveBeenCalledExactlyOnceWith("backup-a");
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
  });

  it("sets aside input confirmed, while the entry waited, in the paragraph an AI auto-approval rewrote (#597 third review)", async () => {
    // AI の自動承認が第 2 段落を書き換えた通知を受けたとき、利用者は変換中だった。入口が確定を待つ間の 400ms に、
    // 同じ第 2 段落への日本語が確定する。承認の側で競合を解いていた頃は、画面には AI の文だけが入り、確定した
    // 文字は退避されなかった (取り消しの履歴には残るが、表示は「AIの編集を取り込みました」だけ)。
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    const typed = documentWith("元の段落", "次の段落に確定した日本語");
    const clock = createCompositionClock([{
      from: 0,
      to: 400,
      onConfirmed: () => {
        h.options.documentRef.current = typed;
        vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
      },
    }]);
    const h = setup({ isComposing: clock.isComposing, delay: clock.delay });
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue({ document: aiVersion, observedRevision: 5 });
    const backedUp: SigmaDocument[] = [];
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => {
      backedUp.push(h.options.documentRef.current);
      return { fileId: "backup-a" };
    });
    h.emit(h.change({ autoAppliedWrite: autoAppliedWrite(["p1"], aiVersion) }));
    await h.settled();
    expect(backedUp).toEqual([typed]);
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledWith({
      nextDocument: aiVersion, syncedDocument: aiVersion, syncedRevision: 5, proposalIds: ["p1"],
    });
    expect(h.options.setStatusMessage).toHaveBeenLastCalledWith("status.externalLoadedSetAside");
  });

  it("uses a given-up approval only for the next read, so an outside write back to the AI's content is not taken for it (#597 third review)", async () => {
    // AI の自動承認の通知は、変換が 30 秒を超えて続いたので取り込まずにやめる。次に届いた外部の版を取り込み、
    // 利用者が第 2 段落に打つ (未保存)。その後、外部から承認と同じ中身へ戻す。戻した版は承認の書いた版と指紋が
    // 一致するが、承認は間に別の版を取り込んだ時点で使い切っているので、ふつうの外部の変更として取り込む。
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    const outsideVersion = documentWith("元の段落", "外部で変えた段落");
    const typed = documentWith("元の段落", "外部で変えた段落に打った文字");
    const clock = createCompositionClock([{ from: 0, to: 30_010 }]);
    const h = setup({ isComposing: clock.isComposing, delay: clock.delay });
    vi.mocked(h.options.loadWorkspaceDocument)
      .mockResolvedValueOnce({ document: aiVersion, observedRevision: 5 })
      .mockResolvedValueOnce({ document: outsideVersion, observedRevision: 6 })
      .mockResolvedValueOnce({ document: aiVersion, observedRevision: 7 });
    const backedUp: SigmaDocument[] = [];
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => {
      if (!h.options.isCurrentDocumentDirty()) return null;
      backedUp.push(h.options.documentRef.current);
      return { fileId: "backup-a" };
    });
    h.emit(h.change({ autoAppliedWrite: autoAppliedWrite(["p1"], aiVersion) }));
    await h.settled();
    expect(h.order).toContain("abandoned:outsideChange");
    h.emit(h.change({ timestamp: 2 }));
    await h.settled();
    expect(h.options.resetEditorDocument).toHaveBeenLastCalledWith(outsideVersion, "second", 6);
    h.options.documentRef.current = typed;
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    h.emit(h.change({ timestamp: 3 }));
    await h.settled();
    expect(backedUp).toEqual([typed]);
    expect(h.options.resetEditorDocument).toHaveBeenLastCalledWith(aiVersion, "second", 7);
    expect(h.options.applyAutoApprovedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
  });

  it("keeps taking the displayed material's AI auto-approval when another material is notified during the set-aside (#597 fourth review)", async () => {
    // 2 つの教材に自動承認待ちの提案がある。表示中の教材の承認は、未保存の入力と同じ段落で競合したので退避する。
    // 退避の書き込みを待つ間に、main が別の教材の提案を承認し、その通知が届く。別の教材の通知で表示中の教材の
    // 取り込みをやめていた頃は、承認が取り込まれず、同じ版の次の読み込みが外部の書き込みとして取り消しの履歴を消した。
    const h = setup();
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    const typed = documentWith("元の段落", "次の段落に打った文字");
    h.options.documentRef.current = typed;
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue({ document: aiVersion, observedRevision: 5 });
    const settingAside = deferred<{ fileId: string } | null>(null);
    const backedUp: SigmaDocument[] = [];
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(() => {
      backedUp.push(h.options.documentRef.current);
      return backedUp.length === 1 ? settingAside.promise : Promise.resolve({ fileId: `backup-${backedUp.length}` });
    });
    h.emit(h.change({ autoAppliedWrite: autoAppliedWrite(["p1"], aiVersion) }));
    await vi.waitFor(() => expect(h.options.saveUnsavedEditBackup).toHaveBeenCalledTimes(1));
    const refreshes = vi.mocked(h.options.refreshDocumentMetadatas).mock.calls.length;
    h.emit(h.change({ fileId: "file-b", timestamp: 2, autoAppliedWrite: autoAppliedWrite(["p2"], documentWith("別の教材の承認")) }));
    await vi.waitFor(() => expect(h.options.refreshDocumentMetadatas).toHaveBeenCalledTimes(refreshes + 1));
    settingAside.resolve({ fileId: "backup-a" });
    await h.settled();
    // 同じ保存を見た fs watcher の一般通知が、後から届く。読むのは同じ版。
    h.emit(h.change({ timestamp: 3 }));
    await h.settled();
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledTimes(1);
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledWith({
      nextDocument: aiVersion, syncedDocument: aiVersion, syncedRevision: 5, proposalIds: ["p1"],
    });
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(h.options.applyMergedExternalDocument).not.toHaveBeenCalled();
    expect(backedUp).toEqual([typed]);
    expect(h.options.setStatusMessage).toHaveBeenLastCalledWith("status.externalLoadedSetAside");
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
  });

  it("takes an AI auto-approval as one undo step when the same version is notified again during the set-aside (#597 fourth review)", async () => {
    // main の自動承認の通知のすぐ後に、同じ保存を見た fs watcher の一般通知が届く。最初の読み込みは退避の書き込みを
    // 待っていて、後の通知に追い越されてやめる。承認を採用の前に使い切っていた頃は、同じ版を読んだ後の読み込みが
    // 外部の書き込みになり、取り消しの履歴を消した。
    const h = setup();
    const aiVersion = documentWith("元の段落", "AIが書き換えた段落");
    const typed = documentWith("元の段落", "次の段落に打った文字");
    h.options.documentRef.current = typed;
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue({ document: aiVersion, observedRevision: 5 });
    const settingAside = deferred<{ fileId: string } | null>(null);
    const backedUp: SigmaDocument[] = [];
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(() => {
      backedUp.push(h.options.documentRef.current);
      return backedUp.length === 1 ? settingAside.promise : Promise.resolve({ fileId: `backup-${backedUp.length}` });
    });
    h.emit(h.change({ autoAppliedWrite: autoAppliedWrite(["p1"], aiVersion) }));
    await vi.waitFor(() => expect(h.options.saveUnsavedEditBackup).toHaveBeenCalledTimes(1));
    h.emit(h.change({ timestamp: 2 }));
    await vi.waitFor(() => expect(h.options.loadWorkspaceDocument).toHaveBeenCalledTimes(2));
    settingAside.resolve({ fileId: "backup-a" });
    await vi.waitFor(() => expect(h.options.setStatusMessage).toHaveBeenCalled());
    await h.settled();
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledTimes(1);
    expect(h.options.applyAutoApprovedExternalDocument).toHaveBeenCalledWith({
      nextDocument: aiVersion, syncedDocument: aiVersion, syncedRevision: 5, proposalIds: ["p1"],
    });
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    expect(h.options.applyMergedExternalDocument).not.toHaveBeenCalled();
    // 打った文字のある文書を 1 度だけ退避し、後の読み込みはその教材をタブに開く。
    expect(backedUp).toEqual([typed]);
    expect(h.options.openFileIdsRef.current).toEqual(["file-a", "backup-a"]);
    expect(h.options.setStatusMessage).toHaveBeenLastCalledWith("status.externalLoadedSetAside");
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.has("file-a")).toBe(false);
  });

  it("decides how to take an outside change only after an IME conversion is confirmed (MISS.md R36)", async () => {
    const composing = { current: true };
    const h = setup({ isComposing: () => composing.current });
    h.emit();
    await vi.waitFor(() => expect(h.options.loadWorkspaceDocument).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.options.applyMergedExternalDocument).not.toHaveBeenCalled();
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
    // 変換が確定し、確定した文字が文書に入る。
    h.options.documentRef.current = documentWith("元の段落", "次の段落日本語");
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(true);
    composing.current = false;
    await h.settled();
    expect(h.options.documentRef.current).toEqual(documentWith("外部の段落", "次の段落日本語"));
    expect(h.options.resetEditorDocument).not.toHaveBeenCalled();
  });

  it("clears pending identities on deletion and delegates switching away", async () => {
    const h = setup();
    h.options.pendingAutoAppliedWritesByFileRef.current.set("file-a", [autoAppliedWrite(["p1"], h.loaded.document)]);
    h.emit(h.change({ change: "deleted" }));
    await h.settled();
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.size).toBe(0);
    expect(h.options.switchAwayFromDeletedFile).toHaveBeenCalledWith("file-a");
    expect(h.options.loadWorkspaceDocument).not.toHaveBeenCalled();
  });

  it("reports failed reads and releases the in-flight marker without adopting a document", async () => {
    const h = setup();
    h.options.pendingAutoAppliedWritesByFileRef.current.set("file-a", [autoAppliedWrite(["p1"], h.loaded.document)]);
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue(null);
    h.emit();
    await h.settled();
    expect(h.options.pendingAutoAppliedWritesByFileRef.current.size).toBe(0);
    expect(h.options.setSaveState).toHaveBeenLastCalledWith("error");
    expect(h.options.setStatusMessage).toHaveBeenLastCalledWith("status.externalLoadFailed");
    expect(h.options.documentRef.current).toBe(h.base);
  });

  it("reports rejected reads and releases the in-flight marker", async () => {
    const h = setup();
    vi.mocked(h.options.loadWorkspaceDocument).mockRejectedValue(new Error("read failed"));
    h.emit();
    await vi.waitFor(() => expect(h.options.setStatusMessage).toHaveBeenCalledWith("read failed"));
    expect(h.options.externalChangeFileIdsRef.current.size).toBe(0);
    expect(h.options.documentRef.current).toBe(h.base);
  });

  it("unsubscribes without clearing a newer subscription's processor", () => {
    const h = setup();
    const newer = vi.fn();
    h.options.documentStorageChangeProcessorRef.current = newer;
    h.dispose();
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.options.documentStorageChangeProcessorRef.current).toBe(newer);
  });
});

// 判定が手書きを見ていなかったので、線だけの変更は「変わっていない」になり、どれも黙って消えていた。
describe("strokes in the open material (MISS.md R41)", () => {
  /** 線「a1」のある教材を開いていて、`current` まで書いたところに、ほかのアプリが `outside` を保存した。 */
  async function changedOutside(note: SigmaDocument, current: SigmaDocument, outside: SigmaDocument, ownSave?: SigmaDocument, firstSetAsideFails?: string) {
    const h = setup(), backedUp: SigmaDocument[] = [];
    h.options.documentRef.current = current;
    h.options.lastSyncedDocumentRef.current = note;
    // EditorShell と同じ比べ方。
    vi.mocked(h.options.isCurrentDocumentDirty).mockReturnValue(!areWholeDocumentsEquivalent(current, note));
    vi.mocked(h.options.saveUnsavedEditBackup).mockImplementation(async () => {
      backedUp.push(h.options.documentRef.current);
      return { fileId: "backup-a" };
    });
    if (firstSetAsideFails) vi.mocked(h.options.saveUnsavedEditBackup).mockRejectedValueOnce(new Error(firstSetAsideFails));
    vi.mocked(h.options.loadWorkspaceDocument).mockResolvedValue({ document: JSON.parse(JSON.stringify(outside)) as SigmaDocument, observedRevision: 5 });
    if (ownSave) h.options.successfulDocumentSavesRef.current.set("file-a", { fileId: "file-a", document: ownSave, revision: 5, dirtyRevision: 1 });
    h.emit();
    await h.settled();
    return { ...h, backedUp, shown: h.options.documentRef.current };
  }

  it("shows the ones that another app added, so the next save does not take them away", async () => {
    const note = noteWithStrokes("a1");
    const { shown, options, backedUp } = await changedOutside(note, note, writeStrokes(note, "outside"));
    expect(strokeNames(shown)).toEqual(["a1", "outside"]);
    expect(options.resetEditorDocument).toHaveBeenCalledOnce();
    expect(options.documentObservedRevisionRef.current).toBe(5);
    expect(backedUp).toEqual([]);
  });

  it("keeps the ones being written when another app changes the text", async () => {
    const note = noteWithStrokes("a1");
    const { shown, options, backedUp } = await changedOutside(note, writeStrokes(note, "a2", "a3"), writeText(note, "a", "外部の文"));
    expect(strokeNames(shown)).toEqual(["a1", "a2", "a3"]);
    expect(shown.content).toEqual(writeText(note, "a", "外部の文").content);
    expect(options.applyMergedExternalDocument).toHaveBeenCalledOnce();
    expect(options.resetEditorDocument).not.toHaveBeenCalled();
    expect(backedUp).toEqual([]);
  });

  it("puts the ones being written into a material of their own when another app wrote strokes too", async () => {
    const note = noteWithStrokes("a1"), current = writeStrokes(note, "a2");
    const { shown, options, backedUp } = await changedOutside(note, current, writeStrokes(note, "outside"));
    expect(backedUp).toEqual([current]);
    expect(strokeNames(shown)).toEqual(["a1", "outside"]);
    expect(runtime.saveWorkspace).toHaveBeenCalledWith({ openFileIds: ["file-a", "backup-a"], activeFileId: "file-a" });
    expect(options.setStatusMessage).toHaveBeenLastCalledWith("status.externalLoadedSetAside");
  });

  it("sets the ones being written aside again when the first try failed", async () => {
    const note = noteWithStrokes("a1"), current = writeStrokes(note, "a2");
    const { options, emit, settled } = await changedOutside(note, current, writeStrokes(note, "outside"), undefined, "ディスクがいっぱい");
    expect(options.documentRef.current).toBe(current);
    expect(options.setStatusMessage).toHaveBeenLastCalledWith("ディスクがいっぱい");
    emit();
    await settled();
    expect(options.saveUnsavedEditBackup).toHaveBeenCalledTimes(2);
    expect(strokeNames(options.documentRef.current)).toEqual(["a1", "outside"]);
  });

  it("does not take the material's own save for another app's while writing goes on", async () => {
    const note = noteWithStrokes("a1"), saved = writeStrokes(note, "a2"), current = writeStrokes(saved, "a3");
    const { shown, order } = await changedOutside(note, current, saved, saved);
    expect(shown).toBe(current);
    // 読んだだけで、取り込みも退避もしない。
    expect(order.filter((step) => step !== "metadata")).toEqual([]);
  });
});
