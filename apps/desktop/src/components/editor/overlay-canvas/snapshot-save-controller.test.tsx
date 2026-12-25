// @vitest-environment happy-dom
import type { MeasuredBlock } from "./anchor";
import { createResolvedOverlayView } from "./view-cache";
import { DocumentHistoryController, mergeOverlaySnapshot, type PageOverlay } from "@/features/document";
import { createGraph3DSpecPreset, FingerPull } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import type { Editor } from "@tiptap/core";
import { act, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayChangeOptions, OverlaySelectionStylePatch } from "../page-overlay-types";
import { DocumentWriteReport, DocumentWriteReportContext } from "../document-session-context";
import { OwnSurfacesContext } from "../editor-input-context";
import { FLUSH_OVERLAY_CHANGES_EVENT, settleOwnSurfaces } from "../page-overlay-types";
import { createInitialOverlayInteractionMode, overlayInteractionModeReducer, type OverlayInteractionAction, type OverlayInteractionMode } from "./interaction-mode";
import type { Graph3DPictureRequests } from "./graph3d-picture";
import type { OverlayShape } from "./types";
import { useDocumentSnapshotSync } from "./use-document-snapshot-sync";
import { useOverlayMutations } from "./use-overlay-mutations";
import { useOverlaySaveController } from "./use-overlay-save-controller";
import { useOverlaySaveEffects } from "./use-overlay-save-effects";
import type { OverlayPointerSession } from "./use-pointer-session";
import { useOverlaySnapshotState } from "./use-snapshot-state";

const shape: OverlayShape = { id: "text", type: "text", x: 10, y: 20, props: { w: 220, h: 16, color: "black", size: "m", blocks: [{ id: "paragraph", type: "paragraph", children: [{ type: "text", text: "A" }] }] } };
function overlay(shapes: OverlayShape[]): PageOverlay { return { overlaySnapshot: { version: 1, shapes, assets: {} } }; }
function harness(preservedShapeIds?: ReadonlySet<string>, blocks: MeasuredBlock[] = [], report = new DocumentWriteReport()) {
  let api!: ReturnType<typeof useOverlaySnapshotState> & ReturnType<typeof useOverlaySaveController> & ReturnType<typeof useOverlayMutations> & { mode: OverlayInteractionMode; transitionMode(action: OverlayInteractionAction): void };
  const requests: Graph3DPictureRequests = new Map(); const ownSurfaces = new EventTarget(); const dragPointerRef: OverlayPointerSession["dragPointerRef"] = { current: null };
  const host = document.createElement("div"); const root = createRoot(host); const changed = vi.fn<(overlay: PageOverlay, options?: OverlayChangeOptions) => void>();
  function Harness({ source, revision = 0 }: { source: PageOverlay; revision?: number }) {
    const state = useOverlaySnapshotState({ overlay: source, canvasWidth: 800, canvasHeight: 600, documentId: "doc", externalRevision: revision, onChange: changed });
    const canvasRef = useRef<HTMLDivElement | null>(null);
    const [mode, setMode] = useState(createInitialOverlayInteractionMode); const modeRef = useRef(mode);
    const transitionMode = useCallback((action: OverlayInteractionAction) => { modeRef.current = overlayInteractionModeReducer(modeRef.current, action); setMode(modeRef.current); }, []);
    const save = useOverlaySaveController({ ...state, graph3DPictureRequests: requests, canvasRef, syncBlockAnchors: false, getBlockAnchorScope: useCallback(() => null, []), getLastDrawnBlockRects: useCallback(() => null, []), bodyLinesAreSettled: useCallback(() => true, []), getPreservedShapeIds: useCallback(() => preservedShapeIds, []), modeRef, mode, dragPointerRef });
    const [selectedIds, setSelectedIds] = useState<string[]>([]); const selectedIdsRef = useRef(selectedIds);
    const [, setPreview] = useState<{ style: OverlaySelectionStylePatch; targetIds: Set<string> } | null>(null);
    const [, setAppliedSnapshotRevision] = useState(0); const [, setRegionSelection] = useState<{ documentId: string | undefined; revision: number; bounds: { x: number; y: number; w: number; h: number } } | null>(null);
    const activeTextEditorRef = useRef<Editor | null>(null); const focusedGroupIdRef = useRef<string | null>(null); const anchorMeasurementsRef = useRef({ rects: new Map(blocks.map(block => [block.id, block])), ordered: blocks });
    useDocumentSnapshotSync({ ...state, ...save, setPreview, modeRef, selectedIdsRef, setSelectedIds, setAppliedSnapshotRevision, transitionMode, activeTextEditorRef, anchorMeasurementsRef, overlay: source, externalRevision: revision, mode });
    useOverlaySaveEffects({ ...state, ...save });
    const mutations = useOverlayMutations({ ...state, ...save, setRegionSelection, modeRef, selectedIdsRef, setSelectedIds, focusedGroupIdRef, transitionMode, activeTextEditorRef, anchorMeasurementsRef, onSelectedCountChange: undefined });
    api = { ...state, ...save, ...mutations, mode, transitionMode };
    return <div data-shapes={JSON.stringify(state.shapes)} />;
  }
  return { root, host, changed, requests, ownSurfaces, dragPointerRef, current: () => api, render: async (source: PageOverlay, revision = 0, key = "mounted") => { await act(async () => root.render(<DocumentWriteReportContext.Provider value={report}><OwnSurfacesContext.Provider value={ownSurfaces}><Harness key={key} source={source} revision={revision} /></OwnSurfacesContext.Provider></DocumentWriteReportContext.Provider>)); } };
}
/** The save options without `base` (what the layer's copy was made from; checked on its own). */
function historyOptions(options: OverlayChangeOptions | undefined) { const rest = { ...options }; delete rest.base; return rest; }
beforeEach(() => { vi.useFakeTimers(); (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => vi.useRealTimers());

function cell(rowId: string, columnId: string, text: string) {
  return { id: `${rowId}-${columnId}`, rowId, columnId, content: [{ type: "paragraph", id: `${rowId}-${columnId}-p`, children: [{ type: "text", text }] }] };
}
function scoreTable(classA: string) {
  const rows = [["", "Math"], ["Class A", classA]];
  return {
    version: 1, kind: "plain",
    columns: ["c1", "c2"].map((id) => ({ id, width: { mode: "auto" } })),
    rows: ["r1", "r2"].map((id) => ({ id, height: { mode: "auto" } })),
    cells: rows.flatMap((row, rowIndex) => row.map((text, columnIndex) => cell(`r${rowIndex + 1}`, `c${columnIndex + 1}`, text))),
    grid: { borderColor: "#000000", borderWidth: 1 }, defaultCellStyle: {},
  };
}
const STALE_CHART_DATA = { labels: ["old"], series: [{ id: "c2", name: "Old", values: [1] }] };
const tableShape = { id: "table", type: "tableShape", x: 0, y: 0, props: { w: 200, h: 100, table: scoreTable("80") } } as unknown as OverlayShape;
const chartShape = {
  id: "chart", type: "chartShape", x: 0, y: 200,
  props: { w: 200, h: 130, spec: { version: 1, kind: "bar", orientation: "columns", headerRow: true, labelColumn: true, legend: true, seriesColors: {} }, sourceTableShapeId: "table", dataSnapshot: STALE_CHART_DATA },
} as unknown as OverlayShape;

describe("the picture of a 3D figure", () => {
  const picture = { id: "picture", type: "image", props: { w: 320, h: 240, name: "図", src: "data:image/png;base64,AAAA", isAnimated: false, mimeType: "image/png", fileSize: 3 } };
  const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
  const figure = (w: number, h: number) => ({
    id: "figure", type: "graph3dShape", x: 0, y: 0, props: { w, h, previewAssetId: "picture", spec },
  }) as OverlayShape;

  it("is asked for by the edit that is written, whatever wrote it, and by no undo", async () => {
    const source = (shapes: OverlayShape[]) => ({ overlaySnapshot: { version: 1, shapes, assets: { picture } } }) as PageOverlay;
    const h = harness(); await h.render(source([figure(160, 120)]));
    const resize = async (w: number, height: number) => {
      await act(async () => {
        const next = [figure(w, height)];
        h.current().shapesRef.current = next;
        h.current().setShapes(next);
      });
      await act(async () => vi.advanceTimersByTime(500));
      return h.requests.get("figure");
    };
    expect(await resize(320, 240)).toBeUndefined();
    expect(await resize(400, 240)).toEqual(figure(400, 240));
    // The rest of a drag that was saved on its way.
    expect(await resize(500, 240)).toEqual(figure(500, 240));
    expect(h.changed).toHaveBeenCalledTimes(3);

    h.requests.clear();
    await h.render(source([figure(400, 240)]), 1);
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.requests.size).toBe(0);
    expect(h.changed).toHaveBeenCalledTimes(3);
    await act(async () => h.root.unmount());
  });
});

describe("a drag that rests on its way (item 404)", () => {
  const resized = (w: number, x = shape.x) => ({ ...shape, x, props: { ...shape.props, w } }) as OverlayShape;
  const startResize = (shapes: OverlayShape[] = [shape]): OverlayInteractionAction => ({ type: "startResize", shapes, handle: "se", start: { x: 230, y: 36 }, bounds: { x: 10, y: 20, w: 220, h: 16 } });
  async function edit(h: ReturnType<typeof harness>, next: OverlayShape[]) {
    await act(async () => { h.current().shapesRef.current = next; h.current().setShapes(next); });
  }
  /** Writes the saves the way the editor does (`DocumentHistoryController`, one step per group), and undoes once. */
  function undoOnce(h: ReturnType<typeof harness>, before: PageOverlay) {
    const history = new DocumentHistoryController<PageOverlay, null>(10);
    let current = before;
    for (const [written, options] of h.changed.mock.calls) {
      history.record({ document: current, selection: null }, options?.historyGroup ? { coalescingKey: options.historyGroup } : undefined);
      current = written;
    }
    return history.undo({ document: current, selection: null })?.document;
  }

  it("is saved while it rests, and one undo takes the whole drag back", async () => {
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => h.current().transitionMode(startResize()));
    await edit(h, [resized(260)]);
    // The pointer rests for a second: the layer saves the drag so far, as before.
    await act(async () => vi.advanceTimersByTime(1000));
    expect(h.changed).toHaveBeenCalledOnce();
    await edit(h, [resized(300)]);
    await act(async () => h.current().transitionMode({ type: "select" }));
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).toHaveBeenCalledTimes(2);
    const [first, last] = h.changed.mock.calls.map(([, options]) => options?.historyGroup);
    expect(first).toEqual(expect.any(String));
    expect(last).toBe(first);
    const undone = undoOnce(h, overlay([shape]));
    expect(undone?.overlaySnapshot?.shapes).toEqual([shape]);

    // The next edit is a step of its own.
    await edit(h, [resized(300, 50)]);
    await act(async () => vi.advanceTimersByTime(500));
    expect(historyOptions(h.changed.mock.calls[2][1])).toEqual({ history: "record" });
    expect(undoOnce(h, overlay([shape]))?.overlaySnapshot?.shapes).toEqual([resized(300)]);
    await act(async () => h.root.unmount());
  });

  it("does not pass its group on when it ends where it rested", async () => {
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => h.current().transitionMode(startResize()));
    await edit(h, [resized(260)]);
    await act(async () => vi.advanceTimersByTime(1000));
    await act(async () => h.current().transitionMode({ type: "select" }));
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).toHaveBeenCalledOnce();
    await edit(h, [resized(260, 50)]);
    await act(async () => vi.advanceTimersByTime(500));
    expect(historyOptions(h.changed.mock.calls[1][1])).toEqual({ history: "record" });
    expect(undoOnce(h, overlay([shape]))?.overlaySnapshot?.shapes).toEqual([resized(260)]);
    await act(async () => h.root.unmount());
  });

  it("leaves a move still queued as it starts out of its step", async () => {
    const h = harness(); await h.render(overlay([shape]));
    const moved = resized(shape.props.w as number, 50);
    await edit(h, [moved]);
    // The resize starts before the move's save (250ms) is written.
    await act(async () => vi.advanceTimersByTime(50));
    await act(async () => h.current().transitionMode(startResize([moved])));
    await edit(h, [{ ...moved, props: { ...moved.props, w: 300 } } as OverlayShape]);
    await act(async () => vi.advanceTimersByTime(1000));
    await act(async () => h.current().transitionMode({ type: "select" }));
    await act(async () => vi.advanceTimersByTime(500));
    expect(undoOnce(h, overlay([shape]))?.overlaySnapshot?.shapes).toEqual([moved]);
    await act(async () => h.root.unmount());
  });

  it("is not saved while a finger rests, which can still be one of two: they put it back, and nothing is left to undo", async () => {
    const h = harness(); await h.render(overlay([shape]));
    const pull = async (w: number) => {
      h.dragPointerRef.current = { pointerId: 2, startClientX: 0, startClientY: 0, autoScrollArmed: false, finger: new FingerPull({ x: 0, y: 0 }, 0) };
      await act(async () => h.current().transitionMode(startResize()));
      await edit(h, [resized(w)]);
      await act(async () => vi.advanceTimersByTime(1000));
      expect(h.changed).not.toHaveBeenCalled();
      h.dragPointerRef.current = null;
    };
    await pull(260);
    await edit(h, [shape]);
    await act(async () => h.current().transitionMode({ type: "select" }));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(h.changed).not.toHaveBeenCalled();
    // One which leaves has moved it, in one step of undo.
    await pull(300);
    await act(async () => h.current().transitionMode({ type: "select" }));
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).toHaveBeenCalledOnce();
    expect(h.changed.mock.calls[0][0].overlaySnapshot?.shapes).toEqual([resized(300)]);
    expect(undoOnce(h, overlay([shape]))?.overlaySnapshot?.shapes).toEqual([shape]);
    await act(async () => h.root.unmount());
  });

  it("gives each drag its own group", async () => {
    const h = harness(); await h.render(overlay([shape]));
    for (const w of [260, 300]) {
      await act(async () => h.current().transitionMode(startResize([...h.current().shapesRef.current])));
      await edit(h, [resized(w)]);
      await act(async () => vi.advanceTimersByTime(1000));
      await act(async () => h.current().transitionMode({ type: "select" }));
      await act(async () => vi.advanceTimersByTime(500));
    }
    const [first, second] = h.changed.mock.calls.map(([, options]) => options?.historyGroup);
    expect(second).not.toBe(first);
    expect(undoOnce(h, overlay([shape]))?.overlaySnapshot?.shapes).toEqual([resized(260)]);
    await act(async () => h.root.unmount());
  });
});

describe("a shape a feature preserves", () => {
  it("keeps its chart data as saved when the visible source table is edited (the save is not refused)", async () => {
    // 「適用後だけ」で隠したグラフは、元の表を人が直しても保存のまま (書き換えると変更口が保存全体を断る)。
    const h = harness(new Set(["chart"])); await h.render(overlay([tableShape, chartShape]));
    await act(async () => h.current().updateShape({ id: "table", type: "tableShape", props: { table: scoreTable("95") } } as never, { commit: true }));
    const saved = h.changed.mock.calls.at(-1)![0].overlaySnapshot!.shapes;
    expect((saved[0] as { props: { table: unknown } }).props.table).toEqual(scoreTable("95"));
    expect(saved[1]).toEqual(chartShape);
    await act(async () => h.root.unmount());
  });

  it("still refreshes the chart data of a shape nobody preserves", async () => {
    const h = harness(); await h.render(overlay([tableShape, chartShape]));
    await act(async () => h.current().updateShape({ id: "table", type: "tableShape", props: { table: scoreTable("95") } } as never, { commit: true }));
    const saved = h.changed.mock.calls.at(-1)![0].overlaySnapshot!.shapes;
    expect((saved[1] as { props: { dataSnapshot: { labels: string[] } } }).props.dataSnapshot.labels).toEqual(["Class A"]);
    await act(async () => h.root.unmount());
  });
});

describe("overlay derived session and single save boundary", () => {
  it("shows an external AI snapshot at the same resolved positions as the reading view without saving the projection", async () => {
    const blocks = [{ id: "body", top: 140, left: 40, width: 300 }];
    const h = harness(undefined, blocks);
    await h.render(overlay([]));
    const incoming = overlay([
      { ...shape, anchor: { type: "block", blockId: "body", dx: 20, dy: 30 }, x: 0, y: 0 },
      { ...shape, id: "no_anchor", x: 120, y: 250 },
    ]);
    const view = createResolvedOverlayView(incoming, new Map(blocks.map(block => [block.id, block])), {
      canvasWidth: 800, canvasHeight: 600, pageHeightPx: 600, pageGapPx: 36, revision: 0,
    });
    await h.render(incoming);
    expect(h.current().shapes.map(item => ({ id: item.id, x: item.x, y: item.y })))
      .toEqual(view.shapes.map(item => ({ id: item.id, x: item.x, y: item.y })));
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).not.toHaveBeenCalled();
    await act(async () => h.root.unmount());
  });

  it("does not save a superseded local render after Undo adopts an empty snapshot", async () => {
    const h = harness();
    const original: PageOverlay = {};
    await h.render(original);
    await act(async () => {
      const pasted = [shape];
      h.current().shapesRef.current = pasted;
      h.current().setShapes(pasted);
      await h.render(original, 1);
    });
    expect(h.current().shapes).toEqual([]);
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).not.toHaveBeenCalled();
    await act(async () => {
      const nextPaste = [{ ...shape, x: 40 }];
      h.current().shapesRef.current = nextPaste;
      h.current().setShapes(nextPaste);
    });
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).toHaveBeenCalledOnce();
    expect(h.changed.mock.calls[0][0].overlaySnapshot?.shapes[0].x).toBe(40);
    await act(async () => h.root.unmount());
  });

  describe("an edit made while the save before it comes back", () => {
    const set = (h: ReturnType<typeof harness>, shapes: OverlayShape[]) => { h.current().shapesRef.current = shapes; h.current().setShapes(shapes); };
    const lastWritten = (h: ReturnType<typeof harness>) => h.changed.mock.calls.at(-1)![0];
    /** What the editor hands back after a write: a checked copy (`ensurePageLayout`), not the shapes that were written. */
    const comesBack = (written: PageOverlay) => structuredClone(written);

    it("stays on the page and is saved", async () => {
      const h = harness(); await h.render(overlay([shape]));
      const first = { ...shape, x: 40 }, second = { ...first, y: 90 };
      await act(async () => set(h, [first]));
      await act(async () => {
        vi.advanceTimersByTime(250);
        set(h, [second]);
        await h.render(comesBack(lastWritten(h)));
      });
      expect(h.current().shapes).toEqual([second]);
      await act(async () => vi.advanceTimersByTime(250));
      expect(h.changed).toHaveBeenCalledTimes(2);
      expect(lastWritten(h).overlaySnapshot!.shapes).toEqual([second]);
      await act(async () => h.root.unmount());
    });

    it("is saved when that save also changed what the layer shows", async () => {
      // The chart follows its table as the table is saved, so the layer shows another copy after the save.
      const h = harness(); await h.render(overlay([tableShape, chartShape]));
      const scored = { ...tableShape, props: { ...tableShape.props, table: scoreTable("95") } } as OverlayShape;
      await act(async () => set(h, [scored, chartShape]));
      const moved = { ...scored, x: 70 } as OverlayShape;
      await act(async () => {
        vi.advanceTimersByTime(250);
        set(h, [moved, h.current().shapesRef.current[1]]);
        await h.render(comesBack(lastWritten(h)));
      });
      expect(h.current().shapes[0].x).toBe(70);
      await act(async () => vi.advanceTimersByTime(250));
      expect(h.changed).toHaveBeenCalledTimes(2);
      expect(lastWritten(h).overlaySnapshot!.shapes[0].x).toBe(70);
      await act(async () => h.root.unmount());
    });

    it("does not hide what others changed meanwhile", async () => {
      const other: OverlayShape = { ...shape, id: "other", x: 300 };
      const h = harness(); await h.render(overlay([shape, other]));
      const first = { ...shape, x: 40 }, second = { ...first, y: 90 };
      await act(async () => set(h, [first, other]));
      const theirs = { ...other, x: 500 };
      await act(async () => {
        vi.advanceTimersByTime(250);
        set(h, [second, other]);
        await h.render(overlay([first, theirs]));
      });
      await act(async () => vi.advanceTimersByTime(250));
      const [written, options] = h.changed.mock.calls.at(-1)!;
      // What the writer puts in the document (`EditorShell.writeOverlay`), and the layer gets back.
      const merged = mergeOverlaySnapshot(options!.base!, written.overlaySnapshot!, overlay([first, theirs]).overlaySnapshot!);
      expect(merged.shapes).toEqual([second, theirs]);
      await h.render({ overlaySnapshot: merged });
      expect(h.current().shapes).toEqual([second, theirs]);
      await act(async () => vi.advanceTimersByTime(500));
      expect(h.changed).toHaveBeenCalledTimes(2);
      await act(async () => h.root.unmount());
    });
  });

  it("saves nothing on the way of a change that is only shown until it ends, however long the hand rests", async () => {
    const h = harness(); await h.render(overlay([shape]));
    // The box follows the space below a paragraph while that is dragged.
    for (const height of [20, 28, 40]) {
      await act(async () => h.current().updateShape({ id: shape.id, type: "text", props: { h: height } }, { preview: true }));
      expect(h.current().shapes[0].props).toMatchObject({ h: height });
      await act(async () => vi.advanceTimersByTime(1000));
    }
    expect(h.changed).not.toHaveBeenCalled();

    const blocks = [{ id: "paragraph", type: "paragraph" as const, spaceAfterPx: 24, children: [{ type: "text" as const, text: "A" }] }];
    await act(async () => h.current().updateShape({ id: shape.id, type: "text", props: { blocks } }, { commit: true }));
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).toHaveBeenCalledOnce();
    expect(historyOptions(h.changed.mock.calls[0][1])).toEqual({ history: "record" });
    expect(h.changed.mock.calls[0][0].overlaySnapshot!.shapes[0].props).toMatchObject({ h: 40, blocks });
    await act(async () => h.root.unmount());
  });

  it("saves an edit that is drawn together with a change that is only shown", async () => {
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => {
      h.current().updateShape({ id: shape.id, type: "text", x: 40 });
      h.current().updateShape({ id: shape.id, type: "text", props: { h: 28 } }, { preview: true });
    });
    await act(async () => vi.advanceTimersByTime(250));
    expect(h.changed).toHaveBeenCalledOnce();
    expect(h.changed.mock.calls[0][0].overlaySnapshot!.shapes[0].x).toBe(40);
    await act(async () => h.root.unmount());
  });

  it("commits each text edit once, preserves undo granularity and reloads the saved snapshot", async () => {
    const h = harness(); await h.render(overlay([shape]));
    for (const text of ["AB", "ABC"]) {
      await act(async () => h.current().updateShape({ id: shape.id, type: "text", props: { blocks: [{ id: "paragraph", type: "paragraph", children: [{ type: "text", text }] }] } }, { commit: true }));
    }
    expect(h.changed).toHaveBeenCalledTimes(2);
    expect(h.changed.mock.calls.map(call => historyOptions(call[1]))).toEqual([{ history: "record" }, { history: "record" }]);
    await act(async () => vi.advanceTimersByTime(500)); expect(h.changed).toHaveBeenCalledTimes(2);
    const saved = JSON.parse(JSON.stringify(h.changed.mock.calls[1][0])) as PageOverlay;
    await h.render(saved, 0, "reloaded"); expect(h.current().shapes).toEqual(saved.overlaySnapshot!.shapes);
    await act(async () => h.root.unmount()); expect(h.changed).toHaveBeenCalledTimes(2);
  });
  it("closes mixed paste history at its commit and does not attach its key to the next edit", async () => {
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => { h.current().queueOverlaySave({ history: "coalesce" }); h.current().pendingOverlaySaveHistoryGroupRef.current = "mixed-paste"; const next = [{ ...shape, x: 30 }]; h.current().shapesRef.current = next; h.current().setShapes(next); });
    expect(h.changed).toHaveBeenCalledTimes(1); expect(historyOptions(h.changed.mock.calls[0][1])).toEqual({ history: "record", historyGroup: "mixed-paste" });
    await act(async () => h.current().updateShape({ id: shape.id, type: "text", x: 40 }, { commit: true }));
    expect(historyOptions(h.changed.mock.calls[1][1])).toEqual({ history: "record" });
    await act(async () => h.root.unmount());
  });
  it("adopts external same-revision changes and defers them while an editing mode is active", async () => {
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: shape.id }));
    const external = overlay([{ ...shape, x: 90 }]); await h.render(external);
    expect(h.current().shapes[0].x).toBe(10);
    await act(async () => h.current().transitionMode({ type: "select" })); expect(h.current().shapes[0].x).toBe(90);
    expect(h.changed).not.toHaveBeenCalled();
    await h.render(overlay([{ ...shape, x: 120 }]), 1); expect(h.current().shapes[0].x).toBe(120); expect(h.changed).not.toHaveBeenCalled();
    await act(async () => h.root.unmount());
  });
  it("shows shapes others add while one shape is being edited, and writes only its own change after them (MISS.md R33)", async () => {
    const other: OverlayShape = { ...shape, id: "other", x: 300 };
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: shape.id }));
    const edited = h.current().shapes[0];
    const external = overlay([shape, other]); await h.render(external);
    expect(h.current().shapes.map(item => item.id)).toEqual(["text", "other"]);
    // The shape being edited keeps its object, so its editor is not reloaded.
    expect(h.current().shapes[0]).toBe(edited);
    await act(async () => vi.advanceTimersByTime(500)); expect(h.changed).not.toHaveBeenCalled();
    await act(async () => h.current().updateShape({ id: shape.id, type: "text", x: 40 }, { commit: true }));
    expect(h.changed).toHaveBeenCalledOnce();
    // The writer merges against what the layer last took in, so the shape it took in is not its edit.
    expect(h.changed.mock.calls[0][1]?.base?.shapes.map(item => item.id)).toEqual(["text", "other"]);
    await act(async () => h.root.unmount());
  });
  it("shows shapes others add even when the document changed the shape being edited, and its next write keeps both changes to that shape (MISS.md R33)", async () => {
    const other: OverlayShape = { ...shape, id: "other", x: 300 };
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: shape.id }));
    const edited = h.current().shapes[0];
    // The document's copy of the edited shape differs (another device's change, or parts the shared
    // document renamed after this layer inserted the shape), and another shape arrives with it.
    const external = overlay([{ ...shape, props: { ...shape.props, color: "red" } } as OverlayShape, other]);
    await h.render(external);
    expect(h.current().shapes.map(item => item.id)).toEqual(["text", "other"]);
    expect(h.current().shapes[0]).toBe(edited);
    await act(async () => vi.advanceTimersByTime(500)); expect(h.changed).not.toHaveBeenCalled();
    await act(async () => h.current().updateShape({ id: shape.id, type: "text", x: 40 }, { commit: true }));
    const [written, options] = h.changed.mock.calls[0];
    const merged = mergeOverlaySnapshot(options!.base!, written.overlaySnapshot!, external.overlaySnapshot!);
    expect(merged.shapes.map(item => item.id)).toEqual(["text", "other"]);
    expect(merged.shapes[0]).toMatchObject({ x: 40, props: { color: "red" } });
    await act(async () => h.root.unmount());
  });
  it("ends the editing of a shape which the document has lost, and goes on following the document (MISS.md R33)", async () => {
    const line: OverlayShape = { ...shape, id: "line", x: 300 }, next: OverlayShape = { ...shape, id: "next", x: 500 };
    const h = harness(); await h.render(overlay([shape, line]));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: shape.id }));
    // The page of the box went, with all that was on it.
    await h.render(overlay([next]));
    expect(h.current().shapes.map(item => item.id)).toEqual(["next"]);
    expect(h.current().mode.id).toBe("overlay.select");
    // What comes and goes after that is shown as well.
    await h.render(overlay([next, line]));
    expect(h.current().shapes.map(item => item.id)).toEqual(["next", "line"]);
    await h.render(overlay([]));
    expect(h.current().shapes).toEqual([]);
    await act(async () => vi.advanceTimersByTime(500)); expect(h.changed).not.toHaveBeenCalled();
    await act(async () => h.root.unmount());
  });
  it("goes on editing a new shape until the document has it, and after the document was replaced as a whole with the shape in it", async () => {
    const other: OverlayShape = { ...shape, id: "other", x: 300 }, editing = { id: "overlay.textEditing", shapeId: shape.id };
    const h = harness(); await h.render(overlay([other]));
    await act(async () => {
      h.current().shapesRef.current = [other, shape]; h.current().setShapes([other, shape]);
      h.current().transitionMode({ type: "editText", shapeId: shape.id }); h.current().commitOverlayChangeNow();
    });
    expect(h.changed).toHaveBeenCalledOnce();
    // Someone else's edit comes first, twice.
    for (const x of [400, 500]) {
      await h.render(overlay([{ ...other, x }]));
      expect(h.current().mode).toMatchObject(editing);
      expect(h.current().shapes).toContainEqual(shape);
    }
    // It is there now, and the whole document is read again: as others' edits come, and as after an undo.
    for (const revision of [0, 1]) {
      await h.render(structuredClone(overlay([{ ...other, x: 600 + revision }, shape])), revision);
      expect(h.current().mode).toMatchObject(editing);
      expect(h.current().shapes).toEqual([{ ...other, x: 600 + revision }, shape]);
    }
    expect(h.changed).toHaveBeenCalledOnce();
    await h.render(overlay([other]), 1);
    expect(h.current().mode.id).toBe("overlay.select");
    expect(h.current().shapes).toEqual([other]);
    await act(async () => h.root.unmount());
  });
  it("moves what it did not change with the document while one shape is being edited, so its next write keeps another writer's extensions (MISS.md R33)", async () => {
    const withExtensions = (enabled: boolean): PageOverlay => ({ overlaySnapshot: { version: 1, shapes: [shape], assets: {}, extensions: { "vendor.example": { enabled } } } });
    const h = harness(); await h.render(withExtensions(true));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: shape.id }));
    // Another writer changes only the extensions while this layer edits the text box.
    const external = withExtensions(false); await h.render(external);
    await act(async () => vi.advanceTimersByTime(500)); expect(h.changed).not.toHaveBeenCalled();
    await act(async () => h.current().updateShape({ id: shape.id, type: "text", x: 40 }, { commit: true }));
    expect(h.changed).toHaveBeenCalledOnce();
    const [written, options] = h.changed.mock.calls[0];
    // What the writer puts in the document (`EditorShell.writeOverlay`): this layer's move, the other writer's value.
    const merged = mergeOverlaySnapshot(options!.base!, written.overlaySnapshot!, external.overlaySnapshot!);
    expect(merged.extensions).toEqual({ "vendor.example": { enabled: false } });
    expect(merged.shapes[0].x).toBe(40);
    await act(async () => h.root.unmount());
  });
  it("writes an image it added only once when a shared document gives it back under another address", async () => {
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: shape.id }));
    const image = (src: string) => ({ picture: { id: "picture", type: "image" as const, props: { w: 32, h: 24, name: "図", src, isAnimated: false, mimeType: "image/png", fileSize: 3 } } });
    const changed = [{ ...shape, x: 40 }];
    await act(async () => {
      const { assetsRef, commitOverlayChangeNow, explicitlySavedShapeStatesRef, setAssets, setShapes, shapesRef } = h.current();
      const added = image("data:image/png;base64,AAAA");
      shapesRef.current = changed;
      assetsRef.current = added;
      explicitlySavedShapeStatesRef.current.add(changed);
      setShapes(changed);
      setAssets(added);
      commitOverlayChangeNow();
      await h.render({ overlaySnapshot: { version: 1, shapes: changed, assets: image("sigma-doc-storage://image") } });
    });
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.current().assets.picture!.props.src).toBe("sigma-doc-storage://image");
    expect(h.changed).toHaveBeenCalledOnce();
    await act(async () => h.current().updateShape({ id: shape.id, type: "text", x: 50 }, { commit: true }));
    expect(h.changed).toHaveBeenCalledTimes(2);
    await act(async () => h.root.unmount());
  });
  it("writes an edit once while other figures move along with the text, and then the next edit", async () => {
    // The text is drawn a hair below the place the note was written at. Taken in after every write, that is no edit.
    const block: MeasuredBlock = { id: "body", top: 100.0001, left: 0, width: 400 };
    const hung = { ...shape, id: "hung", y: 150, anchor: { type: "block", blockId: "body", dx: 10, dy: 50 } } as OverlayShape;
    const h = harness(undefined, [block]); await h.render(overlay([tableShape, chartShape, hung]));
    await act(async () => h.current().transitionMode({ type: "editTable", shapeId: "table" }));
    const back = async () => {
      // A note with handwriting comes back from the document in arrays of its own.
      const { shapes } = h.changed.mock.calls.at(-1)![0].overlaySnapshot!;
      await h.render(overlay(structuredClone(shapes)));
    };
    for (const [writes, score] of [[1, "95"], [2, "60"]] as const) {
      await act(async () => {
        // The layer moves on by itself with its write (the chart follows its table), and again with the document.
        h.current().updateShape({ id: "table", type: "tableShape", props: { table: scoreTable(score) } } as never, { commit: true });
        await back();
      });
      expect(h.current().shapes[2].y).toBeCloseTo(150.0001, 6);
      await act(async () => vi.advanceTimersByTime(2000));
      expect(h.changed).toHaveBeenCalledTimes(writes);
    }
    // What is entered after that is not taken for one of these.
    await act(async () => h.current().updateShape({ id: "hung", type: "text", x: 70 }));
    await act(async () => vi.advanceTimersByTime(500));
    expect(h.changed).toHaveBeenCalledTimes(3);
    expect(h.changed.mock.calls[2][0].overlaySnapshot!.shapes[2].x).toBe(70);
    await act(async () => h.root.unmount());
  });
  it("writes a queued edit before its own surface is taken away, and leaves the one beside it to finish its change", async () => {
    const [beside, shown] = [harness(), harness()]; const both = [beside, shown];
    for (const h of both) await h.render(overlay([shape]));
    const moveTo = (h: typeof beside, x: number) => act(async () => h.current().updateShape({ id: shape.id, type: "text", x }));
    const written = (h: typeof beside) => h.changed.mock.calls.map(([next]) => next.overlaySnapshot!.shapes[0]!.x);
    for (const h of both) await moveTo(h, 50);
    await act(async () => vi.advanceTimersByTime(100));
    await act(async () => settleOwnSurfaces(shown.ownSurfaces));
    expect(written(shown)).toEqual([50]);
    await moveTo(beside, 90);
    await act(async () => vi.advanceTimersByTime(500));
    expect(written(beside)).toEqual([90]);
    expect(written(shown)).toEqual([50]);
    for (const h of both) await act(async () => h.root.unmount());
    shown.ownSurfaces.dispatchEvent(new Event(FLUSH_OVERLAY_CHANGES_EVENT));
    expect([written(beside), written(shown)]).toEqual([[90], [50]]);
  });
  it("flushes a queued edit once on unmount and removes its flush event listener", async () => {
    const h = harness(); await h.render(overlay([shape]));
    await act(async () => h.current().updateShape({ id: shape.id, type: "text", x: 50 }));
    expect(h.changed).not.toHaveBeenCalled(); await act(async () => h.root.unmount()); expect(h.changed).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event(FLUSH_OVERLAY_CHANGES_EVENT)); await act(async () => vi.advanceTimersByTime(500)); expect(h.changed).toHaveBeenCalledOnce();
    expect(h.changed.mock.calls[0][0].overlaySnapshot!.shapes[0].x).toBe(50);
  });
});

describe("a write that the shared material could not take (MISS R39)", () => {
  const moved: OverlayShape = { ...shape, x: 90 };
  const other: OverlayShape = { ...shape, id: "other", x: 300 };
  /** A layer whose writes fail while `fails` is set. */
  async function open(source: PageOverlay) {
    const report = new DocumentWriteReport();
    const h = harness(undefined, [], report);
    const state = { fails: true };
    h.changed.mockImplementation(() => { if (state.fails) report.markFailed(); });
    await h.render(source);
    const set = (...shapes: OverlayShape[]) => act(async () => { h.current().shapesRef.current = shapes; h.current().setShapes(shapes); });
    const save = () => act(async () => vi.advanceTimersByTime(250));
    const lastWrite = () => {
      const [written, options] = h.changed.mock.calls.at(-1)!;
      return { shapes: written.overlaySnapshot!.shapes, base: options!.base!.shapes };
    };
    return { ...h, state, set, save, lastWrite };
  }

  it("takes the layer back to the material, and writes the next edit without it", async () => {
    const h = await open(overlay([shape]));
    await h.set(moved);
    await h.save();
    expect(h.changed).toHaveBeenCalledTimes(1);
    expect(h.current().shapes).toEqual([shape]);
    // Going back is no edit.
    await h.save();
    expect(h.changed).toHaveBeenCalledTimes(1);

    h.state.fails = false;
    await h.set(shape, other);
    await h.save();
    expect(h.lastWrite()).toEqual({ shapes: [shape, other], base: [shape] });
    expect(h.current().shapes).toEqual([shape, other]);
    await act(async () => h.root.unmount());
  });

  it("takes back the first figure of a page", async () => {
    const h = await open({});
    await h.set(shape);
    await h.save();
    expect(h.changed).toHaveBeenCalledTimes(1);
    expect(h.current().shapes).toEqual([]);
    await act(async () => h.root.unmount());
  });

  it("leaves a shape whose text is being edited, and writes it again with the next letter", async () => {
    const h = await open(overlay([shape]));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: "text" }));
    await h.set(moved);
    await h.save();
    expect(h.current().shapes).toEqual([moved]);

    h.state.fails = false;
    const further = { ...moved, y: 50 };
    await h.set(further);
    await h.save();
    expect(h.lastWrite()).toEqual({ shapes: [further], base: [shape] });

    // What is there when the editing ends is what the material has.
    h.state.fails = true;
    await h.render(overlay([further]));
    await h.set({ ...further, y: 60 });
    await h.save();
    expect(h.current().shapes).toEqual([{ ...further, y: 60 }]);
    await act(async () => h.current().transitionMode({ type: "select" }));
    expect(h.current().shapes).toEqual([further]);
    await act(async () => h.root.unmount());
  });

  it("leaves a new shape whose text is being edited, though the material never had it", async () => {
    const h = await open(overlay([other]));
    await act(async () => h.current().transitionMode({ type: "editText", shapeId: "text" }));
    await h.set(other, shape);
    await h.save();
    expect(h.current().shapes).toEqual([other, shape]);
    await h.render(overlay([{ ...other, x: 400 }]));
    expect(h.current().shapes).toContainEqual(shape);

    h.state.fails = false;
    await h.set(other, moved);
    await h.save();
    expect(h.lastWrite()).toEqual({ shapes: [other, moved], base: [other] });
    await act(async () => h.root.unmount());
  });

  it("keeps what the layer derived by itself, which it would derive again", async () => {
    const h = await open(overlay([shape]));
    await act(async () => h.current().updateShape({ id: "text", type: "text", props: { h: 40 } }, { history: "coalesce" }));
    await h.save();
    expect(h.changed).toHaveBeenCalledTimes(1);
    expect(h.current().shapes[0].props).toMatchObject({ h: 40 });
    await h.save();
    expect(h.changed).toHaveBeenCalledTimes(1);

    h.state.fails = false;
    const [derived] = h.current().shapes;
    await h.set(derived, other);
    await h.save();
    expect(h.lastWrite()).toEqual({ shapes: [derived, other], base: [shape] });
    await act(async () => h.root.unmount());
  });
});
