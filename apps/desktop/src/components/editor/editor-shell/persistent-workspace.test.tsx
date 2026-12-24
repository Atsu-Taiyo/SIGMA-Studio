// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { PersistentWorkspace } from "./persistent-workspace";

function editors() {
  const workspace = new PersistentWorkspace();
  const a = workspace.addPane("a");
  const b = workspace.addPane("b");
  a.ready = b.ready = true;
  return { workspace, a, b };
}
describe("mounted workspace document lifecycle", () => {
  it("reserves a pending pane for its file while its shell is still booting", () => {
    const { workspace, b } = editors();
    b.ready = false;
    workspace.report(b, "temporary-draft", false);
    expect(b.fileId).toBe("b");
    expect(workspace.panes.filter(pane => pane.fileId === "b")).toHaveLength(1);
  });
  it("flushes an unfocused document before permitting window close", async () => {
    const { workspace, a, b } = editors();
    b.save = vi.fn(async () => ({ ok: false, error: "disk-full" }));
    b.dirty = () => true;
    expect(await workspace.saveOthers(a.id, "app-close")).toEqual({ ok: false, error: "disk-full" });
    expect(b.save).toHaveBeenCalledWith("app-close");
  });
  it("preserves a dirty pane whose boundary save was skipped", async () => {
    const { workspace, a, b } = editors();
    b.save = async () => ({ ok: true, skipped: true, skippedReason: "ai-write-in-progress" });
    b.dirty = () => true;
    expect(await workspace.saveOthers(a.id, "app-close")).toMatchObject({ skipped: true });
    await workspace.release(b, () => true);
    expect(workspace.panes).toContain(b);
  });
  it("releases a hidden document only after a successful save and a second visibility check", async () => {
    const { workspace, b } = editors();
    let finish!: () => void;
    b.save = () => new Promise(resolve => { finish = () => resolve({ ok: true }); });
    let hidden = true;
    const releasing = workspace.release(b, () => hidden);
    expect(workspace.panes).toContain(b);
    hidden = false;
    finish();
    await releasing;
    expect(workspace.panes).toContain(b);
    const next = workspace.release(b, () => true);
    finish();
    await next;
    expect(workspace.panes).not.toContain(b);
  });
});
describe("a saved local material kept behind its tab", () => {
  function parkable() {
    const { workspace, a, b } = editors();
    for (const pane of [a, b]) {
      pane.save = vi.fn(async () => ({ ok: true }));
      pane.dirty = () => false;
      pane.canPark = () => true;
    }
    return { workspace, a, b };
  }
  it("keeps a saved pane after its save instead of releasing it, and only one", async () => {
    const { workspace, a, b } = parkable();
    await workspace.release(b, () => true);
    expect(b.save).toHaveBeenCalledWith("tab-switch");
    expect(workspace.panes).toContain(b);
    expect(b.parked).toBe(true);
    const c = workspace.addPane("c");
    c.ready = true;
    await workspace.release(a, () => true);
    expect(a.parked).toBe(true);
    expect(workspace.panes).not.toContain(b);
    expect(workspace.panes).toEqual([a, c]);
  });
  it("releases a pane that may not stay or is still dirty", async () => {
    const { workspace, a, b } = parkable();
    a.canPark = () => false;
    await workspace.release(a, () => true);
    expect(workspace.panes).not.toContain(a);
    b.dirty = () => true;
    b.save = vi.fn(async () => ({ ok: true }));
    await workspace.release(b, () => true);
    expect(workspace.panes).not.toContain(b);
  });
  it("leaves a kept pane out of saving, cleanup and the focus", async () => {
    const { workspace, a, b } = parkable();
    await workspace.release(b, () => true);
    b.cleanup = vi.fn(async () => ({ ok: true }));
    vi.mocked(b.save!).mockClear();
    await workspace.saveOthers(a.id, "app-close");
    await workspace.cleanupOthers(a.id, () => true);
    expect(b.save).not.toHaveBeenCalled();
    expect(b.cleanup).not.toHaveBeenCalled();
    workspace.panes = [b, a];
    expect(workspace.isFocused(a.id)).toBe(true);
  });
  it("refuses every write of a kept pane, throws it away and counts why", async () => {
    const { workspace, a, b } = parkable();
    expect(workspace.refuseParkedWrite(a, "save")).toBe(false);
    await workspace.release(b, () => true);
    const counters = await import("@/lib/performance");
    const count = vi.spyOn(counters, "countPerformanceEvent");
    expect(workspace.refuseParkedWrite(b, "document-write")).toBe(true);
    expect(count).toHaveBeenCalledWith("PersistentWorkspace.parkedDiscarded.document-write");
    expect(workspace.panes).not.toContain(b);
    count.mockRestore();
  });
  it("shows a kept pane again without counting, or throws it away when its tab closes", async () => {
    const { workspace, a, b } = parkable();
    await workspace.release(b, () => true);
    workspace.unpark(b);
    expect(b.parked).toBe(false);
    expect(workspace.refuseParkedWrite(b, "save")).toBe(false);
    await workspace.release(a, () => true);
    workspace.discardParked(b);
    expect(workspace.panes).toContain(b);
    workspace.discardParked(a);
    expect(workspace.panes).not.toContain(a);
  });
});
describe("body-level grid placement", () => {
  function placedGrid() {
    const workspace = new PersistentWorkspace();
    workspace.initialize();
    const shell = document.createElement("div");
    shell.className = "app-shell";
    const main = document.createElement("main");
    const slot = document.createElement("div");
    slot.getBoundingClientRect = () => new DOMRect(10, 20, 300, 400);
    main.append(slot);
    shell.append(main);
    document.body.append(shell);
    return { workspace, shell, main, slot, grid: workspace.gridRoot! };
  }
  it("makes the grid inert only while the Backstage covers the body, not while a dialog isolates <main>", () => {
    const { workspace, shell, main, slot, grid } = placedGrid();
    // Backstage は .app-shell に印を付け、<main> を inert にする。
    shell.dataset.backstageOpen = "true";
    main.inert = true;
    workspace.placeGrid(slot);
    expect(grid.inert).toBe(true);
    // 印刷プレビューなどの背面の隔離も <main> に inert を付ける。body の子のこの枠は、その間ダイアログ側で隔離される。
    delete shell.dataset.backstageOpen;
    workspace.placeGrid(slot);
    expect(grid.inert).toBe(false);
    expect(grid.style.left).toBe("10px");
    workspace.disposeFrame();
    shell.remove();
  });
  it("stays hidden while nothing in the chrome holds its place", () => {
    const { workspace, shell, slot, grid } = placedGrid();
    workspace.placeGrid(slot);
    expect(grid.style.display).toBe("");
    // 索引の復旧画面のように、本文の置き場所ごと別の面へ差し替わった間。残すと、見えないまま面のボタンを塞ぐ。
    workspace.hideGrid();
    expect(grid.style.display).toBe("none");
    workspace.placeGrid(slot);
    expect(grid.style.display).toBe("");
    workspace.disposeFrame();
    shell.remove();
  });
});
