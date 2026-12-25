// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { DocumentSessionHost } from "@/features/document-session/contracts";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "../model/shared-document";
import { toBase64 } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import type { CollaborationBridge, SessionInfo } from "../model/bridge";
import { DesktopEditor } from "./DesktopEditor";
import { FLUSH_OVERLAY_CHANGES_EVENT } from "@/components/editor/page-overlay-types";
import { registerInlineMathDraftCommit } from "@/components/tiptap/inline-math-draft-commit";

let host: DocumentSessionHost;
let bridge: CollaborationBridge;
vi.mock("@/lib/desktop-bridge", () => ({ getDesktopBridge: () => ({ collaboration: bridge }) }));
vi.mock("@/components/editor/EditorShell", () => ({ EditorShell: (props: { sessionHost: DocumentSessionHost }) => { host = props.sessionHost; return null; } }));
vi.mock("@/components/editor/editor-shell/editor-host", () => ({ EditorHostProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/editor/editor-shell/desktop-editor-host", () => ({ DESKTOP_EDITOR_HOST: {} }));
vi.mock("./SelectionLinkButton", () => ({ SelectionLinkButton: () => null }));
vi.mock("./SharingControls", () => ({ SharingControls: () => null }));
vi.mock("./CollaborationAccountControl", () => ({ CollaborationAccountControl: () => null }));

function snapshot(fileId: string): SessionInfo {
  const document = createBlankDocument();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: fileId, epoch: 1 });
  const state = toBase64(shared.snapshot());
  shared.destroy();
  return { binding: { protocol: 1, epoch: 1, sharedDocumentId: fileId, docId: document.docId, localFileId: fileId }, state, role: "editor", status: "saved", actorId: "actor", assets: {} };
}

it("attaches B after reset while viewing A still waits for the network", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const a = snapshot("file-a");
  const b = snapshot("file-b");
  let snapshots = [a];
  let receive!: Parameters<CollaborationBridge["onEvent"]>[0];
  let finishView!: () => void;
  const viewing = new Promise<void>((resolve) => { finishView = resolve; });
  bridge = {
    info: vi.fn(async () => ({ configured: true, user: null, sessions: snapshots, restrictedFileIds: snapshots.map((s) => s.binding.localFileId) })),
    view: vi.fn(async (fileId) => { if (fileId === "file-a") await viewing; }),
    presence: vi.fn(async () => {}), visibleFiles: vi.fn(async () => {}),
    onEvent: vi.fn((listener) => { receive = listener; return () => {}; }),
  } as unknown as CollaborationBridge;
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<DesktopEditor />));
    // This call is deliberately not awaited: A is still synchronizing.
    void host.setActiveFile!("file-a");
    await act(async () => receive({ type: "reset", fileId: "file-a" }));
    expect(bridge.view).toHaveBeenCalledWith("file-a");
    snapshots = [a, b];
    await act(async () => receive({ type: "reset", fileId: "file-b" }));
    await host.attachSession!("file-b", true);
    expect(host.get("file-b")).toBeDefined();
  } finally {
    await act(async () => { finishView(); });
    await act(async () => root.unmount());
  }
});

// Review of #574, again: a shape moved just before the switch waits 250ms before the figure layer writes it.
// The window answered once the session's own writes were saved, so the copy was made without the move, and
// the switch replaced the document the move waited in. The layer now writes it before input stops.
it("writes what a figure layer still holds before it stops input, and answers once that is saved", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const a = snapshot("file-a");
  let receive!: Parameters<CollaborationBridge["onEvent"]>[0];
  const writes: { resolve: () => void }[] = [];
  bridge = {
    info: vi.fn(async () => ({ configured: true, user: null, sessions: [a], restrictedFileIds: ["file-a"] })),
    view: vi.fn(async () => {}), presence: vi.fn(async () => {}), visibleFiles: vi.fn(async () => {}),
    update: vi.fn(() => new Promise<void>((resolve) => { writes.push({ resolve }); })),
    flush: vi.fn(async () => {}),
    inputPaused: vi.fn(async () => {}),
    onEvent: vi.fn((listener) => { receive = listener; return () => {}; }),
  } as unknown as CollaborationBridge;
  const root = createRoot(document.createElement("div"));
  // A figure layer with a moved shape waiting for its save, as `useOverlaySaveEffects` listens.
  let held = true;
  const layer = () => {
    if (!held) return;
    held = false;
    const session = host.get("file-a")!;
    const before = session.project();
    session.change(before, { ...before, content: [...before.content, { type: "paragraph", id: "p_moved", children: [{ type: "text", text: "図形を動かした" }] }] } as typeof before);
  };
  window.addEventListener(FLUSH_OVERLAY_CHANGES_EVENT, layer);
  try {
    await act(async () => root.render(<DesktopEditor />));
    await host.attachSession!("file-a", true);
    const session = host.get("file-a")!;

    await act(async () => receive({ type: "input", fileId: "file-a", pauseId: "pause-1", paused: true }));
    // The layer wrote while the session still took edits, and input then stopped.
    expect(held).toBe(false);
    expect(writes).toHaveLength(1);
    expect(JSON.stringify(session.project())).toContain("図形を動かした");
    expect(session.writable).toBe(false);
    expect(bridge.inputPaused).not.toHaveBeenCalled();
    await act(async () => { writes[0]!.resolve(); });
    expect(bridge.inputPaused).toHaveBeenCalledWith("file-a", "pause-1", true);
  } finally {
    window.removeEventListener(FLUSH_OVERLAY_CHANGES_EVENT, layer);
    await act(async () => root.unmount());
  }
});

// Review of #574: main switches a document's record only after the window stopped input and every edit it
// took reached main. The window answers the stop once its queued edits were saved, and says when one was not.
it("stops input while main switches the record, and answers once the edits it took are saved", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const a = snapshot("file-a");
  let receive!: Parameters<CollaborationBridge["onEvent"]>[0];
  const writes: { resolve: () => void; reject: (error: Error) => void }[] = [];
  bridge = {
    info: vi.fn(async () => ({ configured: true, user: null, sessions: [a], restrictedFileIds: ["file-a"] })),
    view: vi.fn(async () => {}), presence: vi.fn(async () => {}), visibleFiles: vi.fn(async () => {}),
    update: vi.fn(() => new Promise<void>((resolve, reject) => { writes.push({ resolve, reject }); })),
    flush: vi.fn(async () => {}),
    inputPaused: vi.fn(async () => {}),
    onEvent: vi.fn((listener) => { receive = listener; return () => {}; }),
  } as unknown as CollaborationBridge;
  const root = createRoot(document.createElement("div"));
  const typed = (session: NonNullable<ReturnType<DocumentSessionHost["get"]>>, text: string) => {
    const before = session.project();
    session.change(before, { ...before, content: [...before.content, { type: "paragraph", id: `p_${text.length}_${writes.length}`, children: [{ type: "text", text }] }] } as typeof before);
  };
  try {
    await act(async () => root.render(<DesktopEditor />));
    await host.attachSession!("file-a", true);
    const session = host.get("file-a")!;
    typed(session, "停止の直前の入力");
    expect(writes).toHaveLength(1);

    await act(async () => receive({ type: "input", fileId: "file-a", pauseId: "pause-1", paused: true }));
    expect(session.writable).toBe(false);
    expect(() => typed(session, "停止中の入力")).toThrow("READ_ONLY");
    expect(writes).toHaveLength(1);
    // The edit taken before the stop has not reached main yet: no answer.
    expect(bridge.inputPaused).not.toHaveBeenCalled();
    await act(async () => { writes[0]!.resolve(); });
    expect(bridge.inputPaused).toHaveBeenCalledWith("file-a", "pause-1", true);

    await act(async () => receive({ type: "input", fileId: "file-a", pauseId: "pause-1", paused: false }));
    expect(session.writable).toBe(true);

    // An edit that could not be saved: the window says so, and main gives the switch up.
    typed(session, "保存できない入力");
    await act(async () => receive({ type: "input", fileId: "file-a", pauseId: "pause-2", paused: true }));
    await act(async () => { writes[1]!.reject(new Error("LOCAL_SAVE_FAILED")); });
    expect(bridge.inputPaused).toHaveBeenLastCalledWith("file-a", "pause-2", false);
  } finally {
    await act(async () => root.unmount());
  }
});

// MISS.md R44: when the material goes on to another version, the session takes no more input. A stroke that was being drawn
// then, and a formula in an open field, were refused as they were done.
it("writes what is being made in the window before the material goes on to another version", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const a = snapshot("file-a");
  let receive!: Parameters<CollaborationBridge["onEvent"]>[0];
  const saved: (() => void)[] = [];
  bridge = {
    info: vi.fn(async () => ({ configured: true, user: null, sessions: [a], restrictedFileIds: ["file-a"] })),
    view: vi.fn(async () => {}), presence: vi.fn(async () => {}), visibleFiles: vi.fn(async () => {}),
    update: vi.fn(() => new Promise<void>((resolve) => { saved.push(resolve); })),
    flush: vi.fn(async () => {}),
    inputPaused: vi.fn(async () => {}),
    onEvent: vi.fn((listener) => { receive = listener; return () => {}; }),
  } as unknown as CollaborationBridge;
  const root = createRoot(document.createElement("div"));
  const page = document.createElement("div");
  page.className = "page-canvas";
  document.body.append(page);
  const pointer = (type: string) => page.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1 }));
  const status = (status: "epoch-error" | "saved") => act(async () => receive({ type: "status", fileId: "file-a", status, role: "editor" }));
  try {
    await act(async () => root.render(<DesktopEditor />));
    await host.attachSession!("file-a", true);
    const session = host.get("file-a")!;
    const write = (id: string) => {
      const before = session.project();
      session.change(before, { ...before, content: [...before.content, { type: "paragraph", id, children: [{ type: "text", text: id }] }] } as typeof before);
    };
    const [first] = session.project().content;
    const later = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });

    // Only its connection was closed as if it had moved: when the stroke is done, there is nothing to stop for any more.
    pointer("pointerdown");
    await status("epoch-error");
    await status("saved");
    pointer("pointerup");
    await later();
    expect(session.writable).toBe(true);

    pointer("pointerdown");
    await status("epoch-error");
    await act(async () => receive({ type: "input", fileId: "file-a", pauseId: "pause-1", paused: true }));
    expect(session.writable).toBe(true);
    // The canvas writes the stroke as the pointer goes up.
    page.addEventListener("pointerup", () => write("p_stroke"), { once: true });
    pointer("pointerup");
    const field = {} as Parameters<typeof registerInlineMathDraftCommit>[0];
    const closed = registerInlineMathDraftCommit(field, () => { write("p_formula"); closed(); });
    const release = host.retainVisibleFile!("file-a");
    await later();
    expect(session.writable).toBe(false);
    expect(session.project().content.map(({ id }) => id)).toEqual([first!.id, "p_stroke", "p_formula"]);
    // Main goes on when it has both.
    expect(bridge.inputPaused).not.toHaveBeenCalled();
    for (let index = 0; index < 2; index++) await act(async () => { saved[index]!(); });
    expect(bridge.inputPaused).toHaveBeenCalledWith("file-a", "pause-1", true);

    // A formula stays open when it is another material, not on screen, that goes on.
    release();
    await act(async () => receive({ type: "input", fileId: "file-a", pauseId: "pause-1", paused: false }));
    await status("saved");
    expect(session.writable).toBe(true);
    const open = vi.fn(), close = registerInlineMathDraftCommit(field, open);
    await status("epoch-error");
    close();
    expect([session.writable, open.mock.calls]).toEqual([false, []]);
  } finally {
    page.remove();
    await act(async () => root.unmount());
  }
});
