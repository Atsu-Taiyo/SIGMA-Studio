// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDocumentRecovery } from "./use-document-recovery";

vi.mock("@/lib/storage", () => ({ listSavedDocuments: vi.fn(async () => []), loadDocumentByFileIdWithRecovery: vi.fn() }));

let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

it("hands startup a recorded open failure without putting it on screen", () => {
  // Startup puts the failure on screen only through its gate; taking it must not change the screen first.
  let recovery!: ReturnType<typeof useDocumentRecovery>;
  function Probe() {
    recovery = useDocumentRecovery({ announceRecovery: vi.fn(), rememberPristineDraft: vi.fn(), activateFailedDocument: vi.fn(async () => {}) });
    return null;
  }
  act(() => root.render(<Probe />));
  const failed = { ok: false as const, error: "壊れています", failureKind: "json" as const, title: "壊れた教材" };
  act(() => recovery.recordDocumentOpenFailure("file_a", failed));
  let taken: ReturnType<typeof recovery.takeRecordedDocumentOpenFailure> = null;
  act(() => { taken = recovery.takeRecordedDocumentOpenFailure("file_a"); });
  expect(taken).toEqual(expect.objectContaining({ fileId: "file_a", title: "壊れた教材" }));
  expect(recovery.documentOpenFailure).toBeNull();
  expect(recovery.documentOpenFailureRef.current).toBeNull();
  // Taken once: navigation that shows a failure finds nothing left to show.
  expect(recovery.takeRecordedDocumentOpenFailure("file_a")).toBeNull();

  act(() => recovery.recordDocumentOpenFailure("file_b", failed));
  act(() => { recovery.showRecordedDocumentOpenFailure("file_b"); });
  expect(recovery.documentOpenFailure).toEqual(expect.objectContaining({ fileId: "file_b" }));
});
