// @vitest-environment happy-dom
import * as bridge from "@/lib/desktop-bridge";
import { createTranslator } from "@/lib/i18n";
import type { DesktopAPI } from "@/types/desktop";
import { act } from "react";
import { createRoot,type Root } from "react-dom/client";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { CLOSE_CLEANUP_TIMEOUT_MS,useWindowCloseBoundary } from "./use-window-close-boundary";

type Ports = Parameters<typeof useWindowCloseBoundary>[0];
let root: Root;
const tE = createTranslator("ja", "editor");
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks(); });
describe("window-close transaction lifetime", () => {
  let current: ReturnType<typeof useWindowCloseBoundary>;
  function Probe(props: Ports) { current = useWindowCloseBoundary(props); return null; }
function setup(overrides: Partial<Ports> = {}) {
  const notifyCloseReady = vi.fn(async () => true);
  const cancelCloseRequest = vi.fn(async () => true);
  const unsubscribe = vi.fn();
  vi.spyOn(bridge, "getDesktopBridge").mockReturnValue({ app: { notifyCloseReady, cancelCloseRequest, onCloseRequested: () => unsubscribe } } as unknown as DesktopAPI);
  const ports: Ports = { attemptBoundarySave: vi.fn(async () => ({ ok: true })), isCurrentDocumentDirty: () => false, cleanupUntouchedDraftsBeforeClose: vi.fn(async () => ({ ok: true })), tE, ...overrides };
  act(() => root.render(<Probe {...ports} />));
  return { ports, notifyCloseReady, cancelCloseRequest, unsubscribe };
}

  it("never cleans or notifies after disposal while boundary save is pending", async () => {
    const pending = deferred<{ ok: boolean }>();
    const fixture = setup({ attemptBoundarySave: () => pending.promise });
    let attempt!: Promise<void>;
    act(() => { attempt = current.attemptWindowCloseSave(); });
    act(() => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { pending.resolve({ ok: true }); await attempt; });
    expect(fixture.ports.cleanupUntouchedDraftsBeforeClose).not.toHaveBeenCalled();
    expect(fixture.notifyCloseReady).not.toHaveBeenCalled();
    expect(fixture.unsubscribe).toHaveBeenCalledOnce();
  });
  it("a cancel wins over a draft cleanup that was already awaiting", async () => {
    const pending = deferred<{ ok: boolean }>();
    const fixture = setup({ cleanupUntouchedDraftsBeforeClose: () => pending.promise });
    let attempt!: Promise<void>;
    await act(async () => { attempt = current.attemptWindowCloseSave(); });
    await act(async () => current.finishWindowCloseSave("cancel"));
    await act(async () => { pending.resolve({ ok: true }); await attempt; });
    expect(fixture.cancelCloseRequest).toHaveBeenCalledOnce();
    expect(fixture.notifyCloseReady).not.toHaveBeenCalled();
    expect(current.windowCloseSaveDialog).toBeNull();
  });
  it("a newer retry wins over an older cleanup result", async () => {
    const pending = deferred<{ ok: boolean }>();
    const cleanup = vi.fn().mockImplementationOnce(() => pending.promise).mockResolvedValue({ ok: true });
    const fixture = setup({ cleanupUntouchedDraftsBeforeClose: cleanup });
    let oldAttempt!: Promise<void>;
    await act(async () => { oldAttempt = current.attemptWindowCloseSave(); });
    await act(async () => current.attemptWindowCloseSave());
    await act(async () => { pending.resolve({ ok: false }); await oldAttempt; });
    expect(fixture.notifyCloseReady).toHaveBeenCalledOnce();
    expect(current.windowCloseSaveDialog).toBeNull();
  });
  it("cannot notify after disposal during draft cleanup", async () => {
    const pending = deferred<{ ok: boolean }>();
    const fixture = setup({ cleanupUntouchedDraftsBeforeClose: () => pending.promise });
    let attempt!: Promise<void>;
    await act(async () => { attempt = current.attemptWindowCloseSave(); });
    act(() => root.render(null));
    await act(async () => { pending.resolve({ ok: true }); await attempt; });
    expect(fixture.notifyCloseReady).not.toHaveBeenCalled();
  });
  it("closes a saved window even when the draft cleanup never answers", async () => {
    let isCurrent!: () => boolean;
    const fixture = setup({ cleanupUntouchedDraftsBeforeClose: (current) => { isCurrent = current; return new Promise(() => undefined); } });
    act(() => { void current.attemptWindowCloseSave(); });
    await act(async () => vi.advanceTimersByTimeAsync(CLOSE_CLEANUP_TIMEOUT_MS - 1));
    expect(fixture.notifyCloseReady).not.toHaveBeenCalled();
    expect(isCurrent()).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(fixture.notifyCloseReady).toHaveBeenCalledOnce();
    // A late cleanup must not delete anything once the window has moved on.
    expect(isCurrent()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("saves again when something was written while the cleanup was not answering", async () => {
    let dirty = false;
    const attemptBoundarySave = vi.fn(async () => { dirty = false; return { ok: true }; });
    const fixture = setup({
      attemptBoundarySave,
      isCurrentDocumentDirty: () => dirty,
      cleanupUntouchedDraftsBeforeClose: vi.fn().mockImplementationOnce(() => new Promise(() => undefined)).mockResolvedValue({ ok: true }),
    });
    fixture.notifyCloseReady.mockImplementation(async () => { expect(dirty).toBe(false); return true; });
    await act(async () => { void current.attemptWindowCloseSave(); });
    dirty = true;
    await act(async () => vi.advanceTimersByTimeAsync(CLOSE_CLEANUP_TIMEOUT_MS));
    expect(attemptBoundarySave).toHaveBeenCalledTimes(2);
    expect(fixture.notifyCloseReady).toHaveBeenCalledOnce();
  });
  it("keeps the window open with the choices when the edits could not be saved", async () => {
    const cleanup = vi.fn(async () => ({ ok: true }));
    const fixture = setup({ attemptBoundarySave: async () => ({ ok: false, error: "disk full" }), isCurrentDocumentDirty: () => true, cleanupUntouchedDraftsBeforeClose: cleanup });
    await act(async () => current.attemptWindowCloseSave());
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(cleanup).not.toHaveBeenCalled();
    expect(fixture.notifyCloseReady).not.toHaveBeenCalled();
    expect(current.windowCloseSaveDialog).toEqual({ error: "disk full", saving: false });
  });
  it("does not show what the system said when the save itself breaks", async () => {
    const failure = new Error("Error invoking remote method 'storage:save-document': Error: EACCES: permission denied");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ attemptBoundarySave: async () => { throw failure; }, isCurrentDocumentDirty: () => true });
    await act(async () => current.attemptWindowCloseSave());
    expect(current.windowCloseSaveDialog).toEqual({ error: tE("windowCloseSave.unknownError"), saving: false });
    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
  });
  it("offers the choices when the draft cleanup throws", async () => {
    const fixture = setup({ cleanupUntouchedDraftsBeforeClose: async () => { throw new Error("cannot read"); } });
    await act(async () => current.attemptWindowCloseSave());
    expect(fixture.notifyCloseReady).not.toHaveBeenCalled();
    expect(current.windowCloseSaveDialog).toEqual({ error: "cannot read", saving: false });
  });
  it("saves and cleans before reporting ready on a legitimate close", async () => {
    const order: string[] = [];
    const fixture = setup({ attemptBoundarySave: async () => { order.push("save"); return { ok: true }; }, cleanupUntouchedDraftsBeforeClose: async () => { order.push("cleanup"); return { ok: true }; } });
    fixture.notifyCloseReady.mockImplementation(async () => { order.push("ready"); return true; });
    await act(async () => current.attemptWindowCloseSave());
    expect(order).toEqual(["save", "cleanup", "ready"]);
  });

  it("checks browser edits only at exit and stops guarding on disable or unmount", () => {
    vi.spyOn(bridge, "getDesktopBridge").mockReturnValue(null);
    let dirty = false;
    const shouldWarnBeforeUnload = vi.fn(() => dirty);
    const props: Ports = {
      attemptBoundarySave: vi.fn(async () => ({ ok: true })),
      isCurrentDocumentDirty: () => dirty,
      cleanupUntouchedDraftsBeforeClose: vi.fn(async () => ({ ok: true })),
      shouldWarnBeforeUnload, tE,
    };
    const leaves = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    act(() => root.render(<Probe {...props} />));
    expect(shouldWarnBeforeUnload).not.toHaveBeenCalled();
    expect(leaves()).toBe(true);
    dirty = true;
    expect(leaves()).toBe(false);
    dirty = false;
    expect(leaves()).toBe(true);
    dirty = true;
    act(() => root.render(<Probe {...props} enabled={false} />));
    expect(leaves()).toBe(true);
    act(() => root.render(<Probe {...props} shouldWarnBeforeUnload={undefined} />)); // embedded
    expect(leaves()).toBe(true);
    act(() => root.render(<Probe {...props} />));
    expect(leaves()).toBe(false);
    act(() => root.render(null));
    expect(leaves()).toBe(true);
    expect(shouldWarnBeforeUnload).toHaveBeenCalledTimes(4);
    expect(props.attemptBoundarySave).not.toHaveBeenCalled();
  });

  it("does not add the browser prompt to Electron's close transaction", () => {
    const shouldWarnBeforeUnload = vi.fn(() => true);
    setup({ shouldWarnBeforeUnload, isCurrentDocumentDirty: () => true });
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    expect(shouldWarnBeforeUnload).not.toHaveBeenCalled();
  });
});
