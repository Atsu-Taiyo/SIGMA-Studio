// @vitest-environment happy-dom
import { ensurePageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { createEmptyEditorDocument } from "@/lib/blank-document";
import { areWholeDocumentsEquivalent } from "@/lib/whole-document-equivalence";
import { createTranslator } from "@/lib/i18n";
import * as storage from "@/lib/storage";
import { act, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDocumentSaveBoundary } from "./use-document-save-boundary";
import { resolveWindowCloseOutcome } from "./window-close-save";
import { eraseStrokes, noteWithStrokes, strokeNames, writeStrokes } from "../../../../tests/helpers/handwriting";

type Ports = Parameters<typeof useDocumentSaveBoundary>[0];
type Boundary = ReturnType<typeof useDocumentSaveBoundary>;

const FILE_ID = "file_close";

function documentWithShape(patch: { x?: number; y?: number; props?: Record<string, unknown> } = {}): SigmaDocument {
  const document = ensurePageLayout({
    version: "2.0", docId: "doc_close", metadata: { title: "閉じる直前" },
    content: [{ type: "paragraph", id: "body", children: [{ type: "text", text: "本文" }] }],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  } as SigmaDocument);
  const shape = {
    id: "shape_text", type: "text", x: patch.x ?? 100, y: patch.y ?? 220, rotation: 0,
    props: {
      w: 260, h: 36, color: "#111111", size: "m",
      blocks: [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "答" }] }],
      ...patch.props,
    },
  } as OverlayShape;
  document.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [shape] } };
  return document;
}

function savedShape(document: SigmaDocument | undefined) {
  return document?.pageLayout?.overlay?.overlaySnapshot?.shapes[0] as (OverlayShape & { props: { h: number } }) | undefined;
}

function documentWithBody(text: string): SigmaDocument {
  return {
    ...documentWithShape(),
    content: [{ type: "paragraph", id: "body", children: [{ type: "text", text }] }],
  };
}

let root: Root;
let boundary: Boundary;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * The shell's side of a boundary save, with one overlay editor whose edit is still waiting on its
 * save debounce. `expireDebounce` is that timer running out; the storage stubs call it while their
 * write is in flight, which is the window the close-time save used to lose.
 */
function setup(initial: SigmaDocument, saved: SigmaDocument, configure?: (ports: Ports) => void) {
  const ref = <T,>(current: T) => ({ current }) as RefObject<T>;
  const documentRef = ref(initial);
  const lastSavedDocumentRef = ref(saved);
  const documentDirtyRevisionRef = ref(areWholeDocumentsEquivalent(initial, saved) ? 0 : 1);
  const lastSavedDirtyRevisionRef = ref(0);
  const isCurrentDocumentDirty = () => !areWholeDocumentsEquivalent(documentRef.current, lastSavedDocumentRef.current);

  let pending: SigmaDocument | null = null;
  const commit = (next: SigmaDocument) => {
    documentRef.current = next;
    documentDirtyRevisionRef.current += 1;
  };
  const overlay = {
    hold(next: SigmaDocument) { pending = next; },
    /** `FLUSH_OVERLAY_CHANGES_EVENT`: what the editor holds goes in now. */
    flush() {
      if (!pending) return;
      const next = pending;
      pending = null;
      commit(next);
    },
    expireDebounce() { overlay.flush(); },
  };

  const writes: SigmaDocument[] = [];
  vi.spyOn(storage, "saveDocumentRecord").mockImplementation(async (write) => {
    overlay.expireDebounce();
    writes.push(write.document);
    return { ok: true, revision: write.observedRevision + 1 } as Awaited<ReturnType<typeof storage.saveDocumentRecord>>;
  });
  vi.spyOn(storage, "captureDocumentVersion").mockImplementation(async () => {
    overlay.expireDebounce();
    return { ok: true } as Awaited<ReturnType<typeof storage.captureDocumentVersion>>;
  });

  const ports: Ports = {
    setVersionHistoryWarnings: vi.fn(),
    t: createTranslator("ja", "chrome"),
    documentOpenFailureRef: ref(null),
    activeFileIdRef: ref(FILE_ID),
    documentDirtyRevisionRef,
    embeddedHostRef: ref(undefined),
    documentRef,
    lastSavedDocumentRef,
    lastSavedDirtyRevisionRef,
    lastSyncedDocumentRef: ref(saved),
    tEditor: createTranslator("ja", "editor"),
    documentObservedRevisionRef: ref(1),
    inFlightSavePromiseRef: ref(null),
    successfulDocumentSavesRef: ref(new Map()),
    workspaceReadyRef: ref(true),
    externalChangeFileIdsRef: ref(new Set()),
    mcpPreviewBusyRef: ref(false),
    isCurrentDocumentDirty,
    flushPendingEdits: () => overlay.flush(),
    isEmbedded: false,
    setSaveState: vi.fn(),
    setStatusMessage: vi.fn(),
    dispatchDocumentStorageChange: vi.fn(),
    autosave: {
      activeFileId: FILE_ID,
      document: initial,
      workspaceReady: true,
      blocked: false,
      isDesktopApp: true,
      openFileIds: [FILE_ID],
      setOpenFileIds: vi.fn(),
      saveWorkspaceState: vi.fn(async () => ({ ok: true })),
      refreshDocumentMetadatas: vi.fn(async () => undefined),
    },
  };
  configure?.(ports);
  function Probe() { boundary = useDocumentSaveBoundary(ports); return null; }
  // Reuse this component type so rerenders exercise effect cleanup on the same hook instance.
  const rerender = () => act(() => root.render(<Probe />));
  rerender();

  const closeOutcome = async () => {
    let result!: Awaited<ReturnType<Boundary["attemptBoundarySave"]>>;
    await act(async () => { result = await boundary.attemptBoundarySave("app-close"); });
    return resolveWindowCloseOutcome({
      saveOk: result.ok,
      saveError: result.error,
      timedOut: false,
      dirty: isCurrentDocumentDirty(),
      skipped: result.skipped === true,
      skippedReason: result.skippedReason,
    });
  };
  return { overlay, writes, documentRef, isCurrentDocumentDirty, closeOutcome, ports, commit, rerender };
}

it("skips writes, autosave and close history for a view missing unknown figures", async () => {
  const { writes } = setup(documentWithBody("表示用"), documentWithBody("原本"), ports => {
    ports.isUnsupportedFile = fileId => fileId === FILE_ID;
  });
  await advanceTime(3000);
  expect.soft(writes).toEqual([]);
  expect.soft(await boundary.saveCurrentDocumentRecord()).toMatchObject({ ok: true, skipped: true });
  expect.soft(await boundary.attemptBoundarySave("app-close")).toMatchObject({ ok: true, skipped: true });
  expect.soft(await boundary.attemptBoundarySave("tab-switch")).toMatchObject({ ok: true, skipped: true });
  expect(storage.captureDocumentVersion).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});

// MISS.md R41: 線だけの変更は「保存済み」とみなされ、書いてすぐ離れると消えた。終了と、アプリの更新での再起動は "app-close"、
// タブを閉じる・別の教材へ移るときは "tab-switch"。
describe("strokes written just before the material is left", () => {
  const saved = noteWithStrokes("a1", "a2");
  it.each([["written", writeStrokes(saved, "a3")], ["erased", eraseStrokes(saved, "a1")]] as const)("are saved when %s", async (_name, current) => {
    const closing = setup(current, saved);
    expect(closing.isCurrentDocumentDirty()).toBe(true);
    expect(await closing.closeOutcome()).toBe("ready");
    expect(closing.writes.map(strokeNames)).toEqual([strokeNames(current)]);
    expect(closing.isCurrentDocumentDirty()).toBe(false);

    act(() => root.unmount());
    root = createRoot(document.createElement("div"));
    const leaving = setup(current, saved);
    let left = false;
    await act(async () => { left = await boundary.saveCurrentDocumentBeforeReplacement(); });
    expect(left).toBe(true);
    expect(leaving.writes.map(strokeNames)).toEqual([strokeNames(current)]);
  });
});

async function advanceTime(milliseconds: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
}

describe("ordinary autosave without a document session or embedded host", () => {
  it("A009-01 restarts the 450ms wait after editing and saves body B once", async () => {
    const saved = documentWithBody("保存済み");
    const bodyA = documentWithBody("本文A");
    const bodyB = documentWithBody("本文B");
    const fixture = setup(bodyA, saved);
    const { ports } = fixture;
    let finishSave!: (result: Awaited<ReturnType<typeof storage.saveDocumentRecord>>) => void;
    vi.mocked(storage.saveDocumentRecord).mockImplementationOnce(() => new Promise((resolve) => {
      finishSave = resolve;
    }));

    // t=0: dirty render schedules a save, but no storage request has started.
    expect(storage.saveDocumentRecord).not.toHaveBeenCalled();
    await advanceTime(300);
    expect(storage.saveDocumentRecord).not.toHaveBeenCalled();
    fixture.commit(bodyB);
    ports.autosave.document = bodyB;
    fixture.rerender();

    await advanceTime(150); // t=450: the old deadline was cancelled.
    expect(storage.saveDocumentRecord).not.toHaveBeenCalled();
    await advanceTime(299); // t=749: 449ms since the latest edit is still waiting.
    expect(storage.saveDocumentRecord).not.toHaveBeenCalled();
    await advanceTime(1); // t=750: the valid deadline starts the save.
    expect(storage.saveDocumentRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fileId: FILE_ID,
      document: expect.objectContaining({ content: bodyB.content }),
      observedRevision: 1,
    }));
    const write = vi.mocked(storage.saveDocumentRecord).mock.calls[0][0];
    expect(areWholeDocumentsEquivalent(write.document, bodyB)).toBe(true);
    expect(ports.inFlightSavePromiseRef.current).not.toBeNull();
    expect(ports.lastSavedDocumentRef.current).toBe(saved);
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(0);
    expect(ports.documentObservedRevisionRef.current).toBe(1);

    const saving = ports.inFlightSavePromiseRef.current;
    await act(async () => { finishSave({ ok: true, revision: 2 }); await saving; });
    expect(ports.lastSavedDocumentRef.current).toBe(write.document);
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(2);
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(ports.documentDirtyRevisionRef.current);
    expect(ports.documentObservedRevisionRef.current).toBe(2);
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
    expect(ports.inFlightSavePromiseRef.current).toBeNull();

    await advanceTime(900);
    expect(storage.saveDocumentRecord).toHaveBeenCalledTimes(1);
  });

  it("A009-01 reads the latest body and edit revision from refs before a deferred render", async () => {
    const bodyA = documentWithBody("本文A");
    const bodyB = documentWithBody("本文B");
    const fixture = setup(bodyA, documentWithBody("保存済み"));
    await advanceTime(300);
    // EditorShell.commitDocumentChange updates both refs before startTransition renders state.
    // Keep the rendered document at A while that deferred render is still pending.
    fixture.commit(bodyB);
    expect(fixture.ports.autosave.document).toBe(bodyA);
    await advanceTime(150);

    expect(storage.saveDocumentRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fileId: FILE_ID,
      document: expect.objectContaining({ content: bodyB.content }),
      observedRevision: 1,
    }));
    expect(areWholeDocumentsEquivalent(fixture.ports.lastSavedDocumentRef.current, bodyB)).toBe(true);
    expect(fixture.ports.lastSavedDirtyRevisionRef.current).toBe(2);
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
  });

  it("keeps a newer edit unsaved until its own autosave succeeds", async () => {
    const bodyA = documentWithBody("本文A");
    const bodyB = documentWithBody("本文B");
    const fixture = setup(bodyA, documentWithBody("保存済み"));
    const { ports } = fixture;
    type SaveResult = Awaited<ReturnType<typeof storage.saveDocumentRecord>>;
    const firstSave = Promise.withResolvers<SaveResult>();
    const secondSave = Promise.withResolvers<SaveResult>();
    const save = vi.mocked(storage.saveDocumentRecord);
    save.mockImplementationOnce(() => firstSave.promise)
      .mockImplementationOnce(() => secondSave.promise);

    await advanceTime(450);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      document: expect.objectContaining({ content: bodyA.content }),
      observedRevision: 1,
    }));
    fixture.commit(bodyB);
    ports.autosave.document = bodyB;
    fixture.rerender();
    await advanceTime(450);
    expect(save).toHaveBeenCalledTimes(1);

    await act(async () => { firstSave.resolve({ ok: true, revision: 7 }); });
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(1);
    expect(ports.lastSavedDocumentRef.current?.content).toEqual(bodyA.content);
    expect(fixture.isCurrentDocumentDirty()).toBe(true);
    expect(ports.setSaveState).not.toHaveBeenCalledWith("saved");
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(2, expect.objectContaining({
      fileId: FILE_ID,
      document: expect.objectContaining({ content: bodyB.content }),
      observedRevision: 7,
    }));

    await act(async () => { secondSave.resolve({ ok: true, revision: 11 }); });
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(2);
    expect(ports.documentObservedRevisionRef.current).toBe(11);
    expect(ports.lastSavedDocumentRef.current?.content).toEqual(bodyB.content);
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
    expect(ports.setSaveState).toHaveBeenLastCalledWith("saved");
  });

  describe("the status line after an autosave", () => {
    type SaveResult = Awaited<ReturnType<typeof storage.saveDocumentRecord>>;
    function withStatusLine() {
      const fixture = setup(documentWithBody("本文A"), documentWithBody("保存済み"), ports => {
        ports.setStatusMessage = vi.fn((update: string | ((current: string) => string)) => {
          status.current = typeof update === "function" ? update(status.current) : update;
        });
      });
      const status = { current: "準備完了" };
      const save = Promise.withResolvers<SaveResult>();
      vi.mocked(storage.saveDocumentRecord).mockImplementationOnce(() => save.promise);
      return { fixture, status, save };
    }

    it("keeps the result of a file export made while the autosave was writing", async () => {
      const { fixture, status, save } = withStatusLine();
      await advanceTime(450);
      expect(storage.saveDocumentRecord).toHaveBeenCalledTimes(1);
      // The export's own save dialog and write finish first and report where the file went.
      fixture.ports.setStatusMessage("保存しました: /tmp/構造式の編集.sigma");
      await act(async () => { save.resolve({ ok: true, revision: 2 }); });

      expect(fixture.ports.setSaveState).toHaveBeenLastCalledWith("saved");
      expect(status.current).toBe("保存しました: /tmp/構造式の編集.sigma");
    });

    it("says the material was autosaved when nothing else was reported meanwhile", async () => {
      const { status, save } = withStatusLine();
      await advanceTime(450);
      await act(async () => { save.resolve({ ok: true, revision: 2 }); });

      expect(status.current).toBe("このPCに自動保存済み");
    });

    it("still reports a failed autosave over the export result", async () => {
      const { fixture, status, save } = withStatusLine();
      await advanceTime(450);
      fixture.ports.setStatusMessage("保存しました: /tmp/構造式の編集.sigma");
      await act(async () => { save.resolve({ ok: false, error: "ディスクに空きがありません" } as SaveResult); });

      expect(status.current).toBe("ディスクに空きがありません");
    });

    it("does not show what the system said when the autosave breaks", async () => {
      const { fixture, status, save } = withStatusLine();
      const failure = new Error("Error invoking remote method 'storage:save-workspace': Error: EACCES: permission denied");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await advanceTime(450);
      await act(async () => { save.reject(failure); });

      expect(fixture.ports.setSaveState).toHaveBeenLastCalledWith("error");
      expect(status.current).toBe("教材を保存できませんでした。もう一度お試しください。");
      expect(log).toHaveBeenCalledWith(expect.any(String), failure);
      log.mockRestore();
    });
  });

  describe("the save mark when the edit was rendered only after its save had begun", () => {
    type SaveResult = Awaited<ReturnType<typeof storage.saveDocumentRecord>>;
    const bodyA = documentWithBody("本文A");
    const bodyB = documentWithBody("本文B");

    /**
     * The autosave of A comes due when B is in the refs already but not on screen yet
     * (`commitDocumentChange` renders in a transition), so the one write holds B.
     */
    async function writeAheadOfRender(configure?: (ports: Ports) => void) {
      const mark = { current: "saved" as string };
      const status = { current: "準備完了" };
      const fixture = setup(bodyA, documentWithBody("保存済み"), ports => {
        ports.setSaveState = vi.fn((update: string | ((current: string) => string)) => {
          mark.current = typeof update === "function" ? update(mark.current) : update;
        }) as Ports["setSaveState"];
        ports.setStatusMessage = vi.fn((update: string | ((current: string) => string)) => {
          status.current = typeof update === "function" ? update(status.current) : update;
        });
        configure?.(ports);
      });
      const save = Promise.withResolvers<SaveResult>();
      vi.mocked(storage.saveDocumentRecord).mockImplementationOnce(() => save.promise);
      await advanceTime(300);
      fixture.commit(bodyB);
      await advanceTime(150);
      expect(storage.saveDocumentRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        document: expect.objectContaining({ content: bodyB.content }),
      }));
      const renderB = () => {
        fixture.ports.autosave.document = bodyB;
        fixture.rerender();
      };
      const finishSave = () => act(async () => { save.resolve({ ok: true, revision: 2 }); });
      return { fixture, mark, status, renderB, finishSave };
    }

    it("turns to saved when the render comes while the write is running", async () => {
      const { fixture, mark, status, renderB, finishSave } = await writeAheadOfRender();
      renderB();
      await advanceTime(10);
      expect(mark.current).toBe("saving");
      await finishSave();

      expect(fixture.isCurrentDocumentDirty()).toBe(false);
      expect(mark.current).toBe("saved");
      expect(status.current).toBe("このPCに自動保存済み");
      await advanceTime(1000);
      expect(storage.saveDocumentRecord).toHaveBeenCalledTimes(1);
      expect(mark.current).toBe("saved");
    });

    it("stays saved when the write ends before the new render's autosave has marked anything", async () => {
      const { mark, renderB, finishSave } = await writeAheadOfRender();
      renderB();
      await finishSave();
      await advanceTime(1000);

      expect(mark.current).toBe("saved");
      expect(storage.saveDocumentRecord).toHaveBeenCalledTimes(1);
    });

    it("turns to saved when the render comes while the library list is brought up to date", async () => {
      const list = Promise.withResolvers<undefined>();
      const { mark, renderB, finishSave } = await writeAheadOfRender((ports) => {
        ports.autosave.refreshDocumentMetadatas = vi.fn(() => list.promise);
      });
      await finishSave();
      renderB();
      await act(async () => { list.resolve(undefined); });
      await advanceTime(1000);

      expect(mark.current).toBe("saved");
    });

    it("leaves the mark to the next autosave while a newer edit is unsaved", async () => {
      const { fixture, mark, status, finishSave } = await writeAheadOfRender();
      const bodyC = documentWithBody("本文C");
      fixture.commit(bodyC);
      fixture.ports.autosave.document = bodyC;
      fixture.rerender();
      await advanceTime(10);
      await finishSave();
      expect(mark.current).toBe("saving");
      expect(status.current).toBe("準備完了");

      await advanceTime(450);
      expect(storage.saveDocumentRecord).toHaveBeenCalledTimes(2);
      expect(mark.current).toBe("saved");
    });

    it("does not put a tab back that was closed while its last write was running", async () => {
      const { fixture, renderB, finishSave } = await writeAheadOfRender((ports) => {
        ports.autosave.openFileIds = ["file_other"];
      });
      renderB();
      boundary.cancelPendingAutosaveRef.current();
      await finishSave();

      expect(fixture.ports.autosave.setOpenFileIds).not.toHaveBeenCalled();
    });
  });

  it.each([
    { when: "before the autosave came due", laterEdit: false },
    { when: "together with an edit not rendered yet", laterEdit: true },
  ])("turns the mark to saved when another save wrote the edit $when", async ({ laterEdit }) => {
    const mark = { current: "saved" as string };
    const fixture = setup(documentWithBody("本文A"), documentWithBody("保存済み"), ports => {
      ports.setSaveState = vi.fn((update: string | ((current: string) => string)) => {
        mark.current = typeof update === "function" ? update(mark.current) : update;
      }) as Ports["setSaveState"];
    });
    await advanceTime(100);
    expect(mark.current).toBe("saving");
    const bodyB = documentWithBody("本文B");
    if (laterEdit) fixture.commit(bodyB);
    // The list of materials saves what is open before it reads the library.
    await act(async () => { await boundary.saveCurrentDocumentRecord(); });
    if (laterEdit) {
      fixture.ports.autosave.document = bodyB;
      fixture.rerender();
    }
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
    await advanceTime(450);

    expect(storage.saveDocumentRecord).toHaveBeenCalledTimes(1);
    expect(mark.current).toBe("saved");
  });

  it("waits for a replacement in-flight save before taking the autosave snapshot", async () => {
    const bodyA = documentWithBody("本文A");
    const bodyB = documentWithBody("本文B");
    const fixture = setup(bodyA, documentWithBody("保存済み"));
    const { ports } = fixture;
    const firstSave = Promise.withResolvers<void>();
    const replacementSave = Promise.withResolvers<void>();
    const firstWait = vi.spyOn(firstSave.promise, "catch");
    const replacementWait = vi.spyOn(replacementSave.promise, "catch");
    const save = vi.mocked(storage.saveDocumentRecord);
    ports.inFlightSavePromiseRef.current = firstSave.promise;

    await advanceTime(450);
    expect(firstWait).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();

    // A separate save takes ownership while the autosave is waiting on the first one.
    // Commit updates the document and edit revision together before React renders them.
    ports.inFlightSavePromiseRef.current = replacementSave.promise;
    fixture.commit(bodyB);
    await act(async () => { firstSave.resolve(); });
    expect(replacementWait).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();

    // The preceding save publishes its storage revision before releasing its slot.
    await act(async () => {
      ports.documentObservedRevisionRef.current = 7;
      ports.inFlightSavePromiseRef.current = null;
      replacementSave.resolve();
    });
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fileId: FILE_ID,
      document: expect.objectContaining({ content: bodyB.content }),
      observedRevision: 7,
    }));
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(2);
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
  });

  it.each([
    { id: "A009-02", condition: "clean", dirty: false, workspaceReady: true, blocked: false, openFailed: false },
    { id: "A009-03", condition: "workspace not ready", dirty: true, workspaceReady: false, blocked: false, openFailed: false },
    { id: "A009-04", condition: "blocked hook argument", dirty: true, workspaceReady: true, blocked: true, openFailed: false },
    { id: "A009-05", condition: "active file failed to load", dirty: true, workspaceReady: true, blocked: false, openFailed: true },
  ])("$id does not save when $condition", async ({ dirty, workspaceReady, blocked, openFailed }) => {
    const saved = documentWithBody("保存済み");
    const savedSnapshot = structuredClone(saved);
    const fixture = setup(dirty ? documentWithBody("未保存の本文") : saved, saved, (ports) => {
      ports.autosave.workspaceReady = workspaceReady;
      ports.autosave.blocked = blocked;
      if (openFailed) {
        ports.documentOpenFailureRef.current = {
          fileId: FILE_ID, title: "読込失敗", error: "Invalid JSON", kind: "json", failures: [],
        };
      }
    });
    const { ports } = fixture;
    const savedDirtyRevision = ports.lastSavedDirtyRevisionRef.current;
    expect(fixture.isCurrentDocumentDirty()).toBe(dirty);
    expect(ports.documentDirtyRevisionRef.current).toBe(dirty ? 1 : savedDirtyRevision);

    await advanceTime(1000);

    expect(storage.saveDocumentRecord).not.toHaveBeenCalled();
    expect(ports.lastSavedDocumentRef.current).toBe(saved);
    expect(ports.lastSavedDocumentRef.current).toEqual(savedSnapshot);
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(savedDirtyRevision);
  });
});

describe("boundary save and edits still on the overlay's save debounce", () => {
  it("saves a shape edit made just before closing instead of finding it unsaved after the save", async () => {
    // A drag ended a moment ago: the document is still the saved one, the move waits on the debounce.
    const before = documentWithShape();
    const fixture = setup(before, before);
    const moved = documentWithShape({ x: 160, y: 260 });
    fixture.overlay.hold(moved);

    expect(await fixture.closeOutcome()).toBe("ready");
    expect(fixture.writes).toHaveLength(1);
    expect(savedShape(fixture.writes[0])).toMatchObject({ x: 160, y: 260 });
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
  });

  it("saves the height a shape measured after a format change together with the change", async () => {
    // The format is in the document; the height its text then measured is still held back.
    const saved = documentWithShape();
    const formatted = documentWithShape({ props: { blocks: [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "答", marks: ["bold"] }] }] } });
    const fixture = setup(formatted, saved);
    fixture.overlay.hold(documentWithShape({ props: {
      h: 37,
      blocks: [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "答", marks: ["bold"] }] }],
    } }));

    expect(await fixture.closeOutcome()).toBe("ready");
    expect(fixture.writes).toHaveLength(1);
    expect(savedShape(fixture.writes[0])?.props.h).toBe(37);
    expect(JSON.stringify(savedShape(fixture.writes[0])?.props)).toContain("bold");
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
  });

  it("saves an edit that arrives after the save has read the document, then closes", async () => {
    // Nothing failed to be written, so closing must not stop at the save-failure dialog.
    const before = documentWithShape();
    const fixture = setup(before, before);
    vi.mocked(storage.captureDocumentVersion).mockImplementation(async () => {
      fixture.documentRef.current = documentWithShape({ x: 300 });
      return { ok: true } as Awaited<ReturnType<typeof storage.captureDocumentVersion>>;
    });

    expect(await fixture.closeOutcome()).toBe("ready");
    expect(fixture.writes).toHaveLength(1);
    expect(savedShape(fixture.writes[0])).toMatchObject({ x: 300 });
  });

  it("still reports an edit that could not be saved or that never stops arriving", async () => {
    // Not something to hide: closing must not claim that what is still unsaved was saved.
    const before = documentWithShape();
    const failing = setup(before, before);
    vi.mocked(storage.captureDocumentVersion).mockImplementation(async () => {
      failing.documentRef.current = documentWithShape({ x: 300 });
      return { ok: true } as Awaited<ReturnType<typeof storage.captureDocumentVersion>>;
    });
    vi.mocked(storage.saveDocumentRecord).mockResolvedValue({ ok: false, error: "disk full" });
    expect(await failing.closeOutcome()).toBe("dialog");
    expect(storage.saveDocumentRecord).toHaveBeenCalledTimes(1);

    const endless = setup(documentWithShape({ x: 1 }), before);
    let x = 1;
    vi.mocked(storage.saveDocumentRecord).mockImplementation(async (write) => {
      endless.documentRef.current = documentWithShape({ x: x += 1 });
      return { ok: true, revision: write.observedRevision + 1 } as Awaited<ReturnType<typeof storage.saveDocumentRecord>>;
    });
    expect(await endless.closeOutcome()).toBe("dialog");
    expect(x).toBeLessThan(10);
  });
});

describe("boundary save waiting for an earlier autosave", () => {
  it.each([false, true])("flushes edits queued during the earlier save (reject=%s)", async (reject) => {
    const before = documentWithShape();
    const fixture = setup(before, before);
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const earlier = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    fixture.ports.inFlightSavePromiseRef.current = earlier;
    // The real autosave clears its ref in finally, including on failure.
    void earlier.finally(() => { fixture.ports.inFlightSavePromiseRef.current = null; }).catch(() => {});
    fixture.overlay.hold(documentWithShape({ x: 140 }));
    const closing = fixture.closeOutcome();
    expect(fixture.documentRef.current).toMatchObject({ pageLayout: { overlay: { overlaySnapshot: { shapes: [expect.objectContaining({ x: 140 })] } } } });
    expect(fixture.writes).toHaveLength(0);
    fixture.overlay.hold(documentWithShape({ x: 220 }));
    await act(async () => { if (reject) fail(new Error("save failed")); else finish(); });
    expect(await closing).toBe("ready");
    expect(fixture.writes).toHaveLength(1);
    expect(savedShape(fixture.writes[0])).toMatchObject({ x: 220 });
    expect(fixture.isCurrentDocumentDirty()).toBe(false);
  });
});

describe("document open failure save guard", () => {
  const OTHER_FILE_ID = "file_open_failed";
  const EDITED_BODY = "編集後の本文";

  function documentWithBody(text: string): SigmaDocument {
    return {
      ...createEmptyEditorDocument(),
      docId: "doc_save_boundary",
      content: [{ type: "paragraph", id: "body", children: [{ type: "text", text }] }],
    };
  }

  function readSaveState(ports: Ports) {
    return {
      lastSavedDocument: ports.lastSavedDocumentRef.current,
      lastSavedDirtyRevision: ports.lastSavedDirtyRevisionRef.current,
      documentObservedRevision: ports.documentObservedRevisionRef.current,
      lastSyncedDocument: ports.lastSyncedDocumentRef.current,
      successfulDocumentSaves: ports.successfulDocumentSavesRef.current,
    };
  }

  function setupOpenFailure(initial: SigmaDocument, failedFileId = FILE_ID) {
    const saved = documentWithBody("保存済みの本文");
    let initialSaveState!: ReturnType<typeof readSaveState>;
    const fixture = setup(initial, saved, (ports) => {
      ports.documentOpenFailureRef.current = {
        fileId: failedFileId,
        title: "読込に失敗した教材",
        error: "JSON parse failed",
        kind: "json",
        failures: [],
      };
      ports.successfulDocumentSavesRef.current.set(FILE_ID, {
        fileId: FILE_ID,
        document: saved,
        revision: 1,
        dirtyRevision: 0,
      });
      initialSaveState = structuredClone(readSaveState(ports));
    });
    expect(fixture.isCurrentDocumentDirty()).toBe(true);
    return { ...fixture, initialSaveState };
  }

  function expectSaveSuppressed({ ports, initialSaveState }: ReturnType<typeof setupOpenFailure>) {
    expect(storage.saveDocumentRecord).not.toHaveBeenCalled();
    expect(storage.captureDocumentVersion).not.toHaveBeenCalled();
    expect(readSaveState(ports)).toEqual(initialSaveState);
  }

  function expectDocumentSaved(ports: Ports) {
    const calls = vi.mocked(storage.saveDocumentRecord).mock.calls;
    expect(calls).toHaveLength(1);
    const [[write]] = calls;
    expect(write).toMatchObject({
      fileId: FILE_ID,
      document: {
        content: [{ type: "paragraph", id: "body", children: [{ type: "text", text: EDITED_BODY }] }],
      },
      observedRevision: 1,
    });
    expect(ports.lastSavedDocumentRef.current).toEqual(write.document);
    expect(ports.lastSyncedDocumentRef.current).toEqual(write.document);
    expect(ports.lastSavedDirtyRevisionRef.current).toBe(1);
    expect(ports.documentObservedRevisionRef.current).toBe(2);
    expect(ports.isCurrentDocumentDirty()).toBe(false);
  }

  it("suppresses a direct save for the failed file", async () => {
    const fixture = setupOpenFailure(createEmptyEditorDocument());

    await act(async () => {
      expect(await boundary.saveCurrentDocumentRecord()).toEqual({
        ok: true,
        skipped: true,
        skippedReason: "document-open-failed",
      });
    });

    expectSaveSuppressed(fixture);
  });

  it("suppresses autosave for the failed file", async () => {
    const fixture = setupOpenFailure(createEmptyEditorDocument());

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });

    expectSaveSuppressed(fixture);
  });

  it.each(["tab-switch", "app-close"] as const)("skips the %s boundary save for the failed file", async (origin) => {
    const fixture = setupOpenFailure(createEmptyEditorDocument());

    await act(async () => {
      expect(await boundary.attemptBoundarySave(origin)).toMatchObject({
        ok: true,
        skipped: true,
        skippedReason: "document-open-failed",
      });
    });

    expectSaveSuppressed(fixture);
  });

  it("saves directly when the open failure belongs to another file", async () => {
    const { ports } = setupOpenFailure(documentWithBody(EDITED_BODY), OTHER_FILE_ID);

    await act(async () => {
      const result = await boundary.saveCurrentDocumentRecord();
      expect(result).toMatchObject({ ok: true, revision: 2 });
      expect(result).not.toHaveProperty("skipped");
    });

    expectDocumentSaved(ports);
  });

  it("autosaves after 450 ms when the open failure belongs to another file", async () => {
    const { ports } = setupOpenFailure(documentWithBody(EDITED_BODY), OTHER_FILE_ID);

    await act(async () => { await vi.advanceTimersByTimeAsync(449); });
    expect(storage.saveDocumentRecord).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });

    expectDocumentSaved(ports);
  });

  it.each(["tab-switch", "app-close"] as const)("saves at the %s boundary when the open failure belongs to another file", async (origin) => {
    const { ports } = setupOpenFailure(documentWithBody(EDITED_BODY), OTHER_FILE_ID);

    await act(async () => {
      const result = await boundary.attemptBoundarySave(origin);
      expect(result).toMatchObject({ ok: true, revision: 2 });
      expect(result.skipped).not.toBe(true);
    });

    expectDocumentSaved(ports);
    expect(storage.saveDocumentRecord).toHaveBeenCalledWith(expect.anything(), { origin });
  });
});
