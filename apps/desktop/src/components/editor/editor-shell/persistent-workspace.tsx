"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { WorkspaceTabGroupGrid, type WorkspaceTabGroupGridProps } from "../WorkspaceTabGroupGrid";
import { workspaceLayoutOpenFileIds, type WorkspaceLayoutV2 } from "@/lib/workspace-tab-groups";
import { countPerformanceEvent } from "@/lib/performance";
import type { EditorTabViewState } from "./editor-tab-view-state";

type BoundaryResult = { ok: boolean; error?: string; skipped?: boolean; skippedReason?: import("./workspace-request").DocumentBoundarySkipReason };
interface Pane {
  id: string;
  initialFileId?: string;
  fileId?: string;
  ready: boolean;
  canvas: HTMLDivElement;
  save?: (reason: "tab-switch" | "app-close") => Promise<BoundaryResult>;
  dirty?: () => boolean;
  cleanup?: (isCurrent: () => boolean) => Promise<BoundaryResult>;
  close?: (fileId: string) => Promise<void>;
  /** Whether this pane may stay mounted behind the visible one after its tab is left (a saved local material). */
  canPark?: () => boolean;
  /** About how much memory keeping it behind takes, in MB (`estimateParkedMemoryMB`). */
  parkCost?: () => number;
  /** Records where its view is (scroll, caret) in `viewStates`, before its document leaves the grid. */
  captureView?: () => void;
  grid?: WorkspaceTabGroupGridProps;
  /** Kept behind after its tab was left; nothing in it may write or save until it is shown again (`refuseParkedWrite`). */
  parked?: boolean;
}

/** Names of the counters for a parked pane thrown away (R3): `PersistentWorkspace.parkedDiscarded.<reason>`. */
export const PARKED_DISCARD_COUNTER = "PersistentWorkspace.parkedDiscarded";
type DiscardReason = "document-write" | "save" | "timeout" | "low-memory";

/** A kept pane goes after this long behind: coming back later opens the material again, as before. */
export const PARKED_LIFETIME_MS = 5 * 60_000;
/** How often a kept pane checks its time and the system's memory. */
export const PARKED_CHECK_MS = 30_000;
/** Memory the system must still have to spare with a pane kept behind. */
export const PARKED_MIN_AVAILABLE_MB = 1_024;
/** Where the system's memory cannot be read, only machines with more than this keep a pane behind. */
export const PARKED_MIN_TOTAL_MB = 8_192;
/** A material that would take more than this kept behind is not kept. */
export const PARKED_MAX_COST_MB = 600;

/**
 * How much memory a material kept behind may take, in MB: the most measured on the renderer of a material with figures
 * spread over its pages, 600 MB at 40 pages and 2,200 figures, 330 MB at 20 pages and 1,100 (it varies by 200 MB).
 */
export function estimateParkedMemoryMB({ pages, figures }: { pages: number; figures: number }): number {
  return 60 + 6.75 * pages + 0.1227 * figures;
}

export interface SystemMemory { availableMB: number | null; totalMB: number | null }
function readSystemMemory(): SystemMemory {
  const memory = typeof window === "undefined" ? null : window.desktopAPI?.systemMemory?.() ?? null;
  return memory ? { availableMB: memory.availableKB / 1024, totalMB: memory.totalKB / 1024 } : { availableMB: null, totalMB: null };
}
/** Whether the system can spare `cost` MB more for a kept pane (0 for one already kept). */
export function memoryAllowsParking(memory: SystemMemory, cost: number): boolean {
  if (memory.availableMB !== null) return memory.availableMB - cost >= PARKED_MIN_AVAILABLE_MB;
  return memory.totalMB !== null && memory.totalMB > PARKED_MIN_TOTAL_MB;
}

/** Mounted editors belong to visible documents, independently of the focused chrome. */
export class PersistentWorkspace {
  layout: WorkspaceLayoutV2 | null = null;
  panes: Pane[] = [];
  gridRoot: HTMLDivElement | null = null;
  /** Where a pane's document waits while no tab shows it, with the grid's size, so that nothing in it is measured as 0. */
  holdRoot: HTMLDivElement | null = null;
  /** Where each material's view was left, shared by the panes: a tab opened in another pane comes back to it. */
  readonly viewStates = new Map<string, EditorTabViewState>();
  private frame: HTMLDivElement | null = null;
  private sequence = 0;
  private listeners = new Set<() => void>();
  private paneListeners = new Set<() => void>();
  private gridListeners = new Set<() => void>();
  private gridRevision = 0;
  private parkedCheck: ReturnType<typeof setInterval> | null = null;
  constructor(private readonly systemMemory: () => SystemMemory = readSystemMemory) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  subscribePanes = (listener: () => void) => { this.paneListeners.add(listener); return () => this.paneListeners.delete(listener); };
  subscribeGrid = (listener: () => void) => { this.gridListeners.add(listener); return () => this.gridListeners.delete(listener); };
  getLayout = () => this.layout;
  getPanes = () => this.panes;
  getGridRevision = () => this.gridRevision;
  private refreshGrid() { this.gridRevision++; this.gridListeners.forEach(listener => listener()); }
  setLayout = (layout: WorkspaceLayoutV2) => {
    if (layout === this.layout) return;
    this.layout = layout;
    this.listeners.forEach(listener => listener());
    this.refreshGrid();
  };
  focusedFile() {
    const group = this.layout?.groups.find(group => group.id === this.layout?.focusedGroupId);
    const tab = group?.tabs.find(tab => tab.id === group.activeTabId);
    return tab?.kind === "document" ? tab.fileId : this.layout?.lastDocumentFileId;
  }
  isFocused = (id: string) => {
    const focused = this.panes.find(pane => pane.fileId === this.focusedFile());
    return (focused ?? this.livePanes()[0])?.id === id;
  };
  findFile = (fileId: string) => this.panes.find(pane => pane.fileId === fileId && pane.ready);
  /** Panes that take part in saving, closing and the focus: all but the one kept behind. */
  private livePanes() { return this.panes.filter(pane => !pane.parked); }
  initialize() {
    this.gridRoot ??= document.createElement("div");
    this.gridRoot.className = "workspace-persistent-grid";
    this.frame ??= document.createElement("div");
    this.frame.className = "app-shell workspace-panes-frame";
    this.frame.appendChild(this.gridRoot);
    this.holdRoot ??= document.createElement("div");
    this.holdRoot.className = "workspace-parked-panes";
    this.holdRoot.inert = true;
    this.frame.appendChild(this.holdRoot);
    document.body.appendChild(this.frame);
    if (this.panes.length === 0) this.addPane();
  }
  disposeFrame() { this.frame?.remove(); this.stopParkedCheck(); }
  placeGrid(slot: HTMLDivElement) {
    if (!this.gridRoot || !this.frame) return;
    const bounds = slot.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const shell = slot.closest<HTMLElement>(".app-shell");
    if (shell) {
      // Rewriting a layout attribute invalidates styles throughout the document.
      for (const name of ["uiLayout", "pocket"]) {
        const value = shell.dataset[name];
        if (this.frame.dataset[name] === value) continue;
        if (value === undefined) delete this.frame.dataset[name];
        else this.frame.dataset[name] = value;
      }
      if (this.frame.style.cssText !== shell.style.cssText) this.frame.style.cssText = shell.style.cssText;
      // Backstage が本文 (<main inert>) を覆う間だけ、body に置いた枠の中の本文も不活性にする。
      // <main> の inert そのものは写さない。印刷プレビューの背面の隔離も <main> に inert を付けるが、
      // その間この枠は body の子として隔離済みで、写すと閉じたあとも残って焦点が本文へ戻れない。
      const inert = shell.dataset.backstageOpen === "true";
      if (this.gridRoot.inert !== inert) this.gridRoot.inert = inert;
    }
    const place = { left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px` };
    Object.assign(this.gridRoot.style, { display: "", ...place });
    if (this.holdRoot) Object.assign(this.holdRoot.style, place);
  }
  /** 置き場所 (slot) が無い間は隠す。編集画面の代わりに出した面 (索引の復旧画面) の上に、見えない枠を残さない。 */
  hideGrid() { if (this.gridRoot) this.gridRoot.style.display = "none"; }
  addPane(initialFileId?: string) {
    const canvas = document.createElement("div");
    canvas.className = "workspace-document-editor";
    const pane: Pane = { id: `pane-${++this.sequence}`, initialFileId, fileId: initialFileId, ready: false, canvas };
    this.panes = [...this.panes, pane];
    this.paneListeners.forEach(listener => listener());
    return pane;
  }
  report(pane: Pane, fileId: string, ready: boolean) {
    // During the first load the shell still holds its empty draft; reserve the requested file.
    if (!ready && pane.initialFileId) return;
    if (pane.fileId === fileId && pane.ready === ready) return;
    pane.fileId = fileId; pane.ready = ready;
    this.panes = [...this.panes];
    this.paneListeners.forEach(listener => listener());
    this.listeners.forEach(listener => listener());
    this.refreshGrid();
  }
  publishGrid(pane: Pane, grid: WorkspaceTabGroupGridProps) { pane.grid = grid; this.refreshGrid(); }
  async saveOthers(id: string, reason: "tab-switch" | "app-close"): Promise<BoundaryResult> {
    for (const pane of this.livePanes()) {
      if (pane.id === id || !pane.ready) continue;
      const result = await pane.save?.(reason);
      if (result && (!result.ok || (result.skipped && pane.dirty?.()))) return result;
    }
    return { ok: true };
  }
  async cleanupOthers(id: string, isCurrent: () => boolean): Promise<BoundaryResult> {
    for (const pane of this.livePanes()) {
      if (pane.id === id) continue;
      const result = await pane.cleanup?.(isCurrent);
      if (result && !result.ok) return result;
    }
    return { ok: true };
  }
  /** Moves a document out of the grid without taking it out of the page (a pane mount is going away). */
  hold(canvas: HTMLDivElement) {
    this.panes.find(pane => pane.canvas === canvas)?.captureView?.();
    // Moving an element out of its place resets its scrolling: the editor's is put back when it is shown (`show`).
    const scroller = canvas.querySelector<HTMLElement>(".editor-canvas");
    if (scroller) this.scrolls.set(canvas, [scroller.scrollTop, scroller.scrollLeft]);
    this.holdRoot?.appendChild(canvas);
  }
  show(canvas: HTMLDivElement, mount: HTMLElement) {
    mount.appendChild(canvas);
    const scroll = this.scrolls.get(canvas);
    const scroller = canvas.querySelector<HTMLElement>(".editor-canvas");
    if (scroll && scroller) [scroller.scrollTop, scroller.scrollLeft] = scroll;
    this.scrolls.delete(canvas);
  }
  private scrolls = new WeakMap<HTMLDivElement, [number, number]>();
  /**
   * Flush before releasing a pane. Failed saves keep their controller mounted. A saved local material is kept behind
   * instead (one at most), so that coming back to its tab shows it without building its editors again.
   */
  async release(pane: Pane, stillHidden: () => boolean) {
    let result: BoundaryResult | undefined;
    try { result = await pane.save?.("tab-switch"); } catch { return; }
    if (!result?.ok || (result.skipped && pane.dirty?.()) || !stillHidden()) return;
    if (pane.canPark?.() && !pane.dirty?.()) {
      for (const other of this.panes) if (other.parked) this.drop(other);
      pane.parked = true;
      if (!memoryAllowsParking(this.systemMemory(), pane.parkCost?.() ?? 0)) { this.discard(pane, "low-memory"); return; }
      this.paneListeners.forEach(listener => listener());
      const since = Date.now();
      this.parkedCheck = setInterval(() => {
        if (Date.now() - since >= PARKED_LIFETIME_MS) this.discard(pane, "timeout");
        else if (!memoryAllowsParking(this.systemMemory(), 0)) this.discard(pane, "low-memory");
      }, PARKED_CHECK_MS);
      return;
    }
    this.drop(pane);
  }
  /** Throws a kept pane away without counting it: its tab is being closed. */
  discardParked(pane: Pane) { if (pane.parked) this.drop(pane); }
  /** Shows a kept pane again: its tab is visible. */
  unpark(pane: Pane) { pane.parked = false; this.stopParkedCheck(); }
  /**
   * The one entrance every write and save of a pane goes through while it is kept behind: it refuses and throws the
   * pane away, so that its tab opens the material again from the file. Returns whether it refused.
   */
  refuseParkedWrite(pane: Pane, reason: "document-write" | "save"): boolean {
    if (!pane.parked) return false;
    this.discard(pane, reason);
    return true;
  }
  /** Throws a kept pane away and counts why. Every way a kept pane goes, but the closing of its tab, comes here. */
  private discard(pane: Pane, reason: DiscardReason) {
    countPerformanceEvent(`${PARKED_DISCARD_COUNTER}.${reason}`);
    // Also on the page in every build, for the e2e tests: `data-discarded-<reason>`.
    const attribute = `data-discarded-${reason}`;
    this.holdRoot?.setAttribute(attribute, String(Number(this.holdRoot.getAttribute(attribute) ?? 0) + 1));
    this.drop(pane);
  }
  private stopParkedCheck() {
    if (this.parkedCheck !== null) clearInterval(this.parkedCheck);
    this.parkedCheck = null;
  }
  private drop(pane: Pane) {
    if (pane.parked) this.stopParkedCheck();
    pane.parked = false;
    this.panes = this.panes.filter(candidate => candidate !== pane);
    this.paneListeners.forEach(listener => listener());
    this.refreshGrid();
  }
}

const PaneContext = createContext<{ workspace: PersistentWorkspace; pane: Pane } | null>(null);
export function usePersistentWorkspacePane() {
  const context = useContext(PaneContext);
  const workspace = context?.workspace;
  useSyncExternalStore(workspace?.subscribe ?? emptySubscribe, workspace?.getLayout ?? emptySnapshot, emptySnapshot);
  // A shell reporting its loaded file can change the owner of the chrome without changing layout.
  useSyncExternalStore(workspace?.subscribePanes ?? emptySubscribe, workspace?.getPanes ?? emptySnapshot, emptySnapshot);
  return context;
}
const emptySubscribe = () => () => {};
const emptySnapshot = () => null;

export function PersistentWorkspaceEditors({ renderPane }: { renderPane: () => ReactNode }) {
  const [workspace] = useState(() => new PersistentWorkspace());
  const panes = useSyncExternalStore(workspace.subscribePanes, workspace.getPanes, workspace.getPanes);
  const layout = useSyncExternalStore(workspace.subscribe, workspace.getLayout, workspace.getLayout);
  const releasing = useRef(new Set<string>());
  useLayoutEffect(() => {
    workspace.initialize();
    return () => { workspace.disposeFrame(); };
  }, [workspace]);
  useLayoutEffect(() => {
    if (!layout || !panes.some(pane => pane.ready)) return;
    const visibleFiles = visibleDocumentFiles(layout);
    for (const fileId of visibleFiles) {
      if (!workspace.panes.some(pane => pane.fileId === fileId)) workspace.addPane(fileId);
    }
    for (const pane of panes) {
      if (pane.parked && pane.fileId && visibleFiles.has(pane.fileId)) workspace.unpark(pane);
      if (!pane.ready || !pane.fileId || pane.parked || visibleFiles.has(pane.fileId) || releasing.current.has(pane.id)) continue;
      releasing.current.add(pane.id);
      void workspace.release(pane, () => !visibleDocumentFiles(workspace.layout).has(pane.fileId ?? ""))
        .finally(() => releasing.current.delete(pane.id));
    }
  }, [layout, panes, workspace]);
  return <>
    {panes.map(pane => <PaneProvider key={pane.id} workspace={workspace} pane={pane}>{renderPane()}</PaneProvider>)}
    <PersistentGrid workspace={workspace} />
  </>;
}
function PaneProvider({ workspace, pane, children }: { workspace: PersistentWorkspace; pane: Pane; children: ReactNode }) {
  const [value] = useState(() => ({ workspace, pane }));
  return <PaneContext.Provider value={value}>{children}</PaneContext.Provider>;
}
function visibleDocumentFiles(layout: WorkspaceLayoutV2 | null): Set<string> {
  const files = new Set(layout?.groups.flatMap(group => {
    const tab = group.tabs.find(tab => tab.id === group.activeTabId);
    return tab?.kind === "document" ? [tab.fileId] : [];
  }) ?? []);
  // AI tabs still use the most recent document's chrome and command owner.
  if (layout?.lastDocumentFileId) files.add(layout.lastDocumentFileId);
  return files;
}
function PaneMount({ workspace, element }: { workspace: PersistentWorkspace; element?: HTMLDivElement }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const mount = ref.current;
    if (!element || !mount) return;
    workspace.show(element, mount);
    // Out of the page, its editors and figures would be measured as 0 and laid out again: keep it in the page.
    return () => { if (element.parentElement === mount) workspace.hold(element); };
  }, [element, workspace]);
  return <div className="workspace-document-mount" ref={ref} />;
}
function PersistentGrid({ workspace }: { workspace: PersistentWorkspace }) {
  useSyncExternalStore(workspace.subscribeGrid, workspace.getGridRevision, workspace.getGridRevision);
  const pane = workspace.panes.find(pane => workspace.isFocused(pane.id));
  const grid = pane?.grid;
  if (!workspace.gridRoot || !grid || !workspace.layout) return null;
  return createPortal(<WorkspaceTabGroupGrid {...grid} layout={workspace.layout} activeFileId={workspace.focusedFile() ?? grid.activeFileId}
    renderDocumentPane={fileId => <PaneMount workspace={workspace} element={workspace.panes.find(pane => pane.fileId === fileId)?.canvas} />}
  >{null}</WorkspaceTabGroupGrid>, workspace.gridRoot);
}

/** The portal target stays fixed, even when the surrounding split tree or focused chrome changes. */
export function PersistentWorkspaceCanvas(props: WorkspaceTabGroupGridProps) {
  const context = usePersistentWorkspacePane();
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!context) return;
    context.workspace.publishGrid(context.pane, props);
    if (context.workspace.isFocused(context.pane.id) && slot.current) context.workspace.placeGrid(slot.current);
  });
  useLayoutEffect(() => {
    if (!context || !slot.current) return;
    const update = () => { if (context.workspace.isFocused(context.pane.id) && slot.current) context.workspace.placeGrid(slot.current); };
    const observer = new ResizeObserver(update);
    observer.observe(slot.current);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      if (context.workspace.isFocused(context.pane.id)) context.workspace.hideGrid();
    };
  }, [context]);
  if (!context) return <WorkspaceTabGroupGrid {...props} />;
  return <>
    <div ref={slot} className="workspace-persistent-grid-slot" />
    {createPortal(props.children, context.pane.canvas)}
  </>;
}

export function usePersistentPaneLifecycle(fileId: string, ready: boolean, ports: Pick<Pane, "save" | "dirty" | "cleanup" | "close" | "canPark" | "parkCost" | "captureView">) {
  const context = usePersistentWorkspacePane();
  useLayoutEffect(() => {
    if (!context) return;
    Object.assign(context.pane, ports);
    context.workspace.report(context.pane, fileId, ready);
  });
}

export function workspacePersistenceState(layout: WorkspaceLayoutV2) {
  return { openFileIds: workspaceLayoutOpenFileIds(layout), activeFileId: layout.lastDocumentFileId, layout };
}
