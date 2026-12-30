// @vitest-environment happy-dom
import { ensurePageLayout,getPageMetrics,PAGE_GAP_PX,type OverlayShape,type PageOverlay } from "@/features/document";
import { EDITOR_ZOOM_CHANGE_EVENT } from "@/features/rendering/adapters/editor-zoom-event";
import { createBlankDocument } from "@/lib/blank-document";
import { act,StrictMode,useLayoutEffect } from "react";
import { createRoot,type Root } from "react-dom/client";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { acknowledgeTextFlowContent,expectTextFlowContent } from "../text-flow/measurement-revision";
import { SpaceAfterDragSession } from "./space-after-drag-session";
import { usePageCanvasMeasurement } from "./use-page-canvas-measurement";

type Inputs = Parameters<typeof usePageCanvasMeasurement>[0];
let root: Root;
let owner: ReturnType<typeof usePageCanvasMeasurement>;
let inputs: Inputs;
let flow: HTMLDivElement;
let editor: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;
let resolveFonts: () => void;
let fonts: EventTarget & { ready: Promise<void>; status?: FontFaceSetLoadStatus };
let nextFrame = 0;
const observers: Observer[] = [];
class Observer {
  disconnected = false;
  observe = vi.fn(); unobserve = vi.fn();
  constructor(readonly callback: ResizeObserverCallback) { observers.push(this); }
  disconnect() { this.disconnected = true; }
}
function Probe({ value }: { value: Inputs }) {
  const current = usePageCanvasMeasurement(value);
  useLayoutEffect(() => { owner = current; });
  return null;
}
function render() { root.render(<StrictMode><Probe value={inputs} /></StrictMode>); }
async function flushFrames() {
  await act(async () => {
    const pending = [...frames.values()]; frames.clear();
    pending.forEach(callback => callback(0));
  });
}
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  frames = new Map(); observers.length = 0;
  vi.stubGlobal("ResizeObserver", Observer);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { const id = ++nextFrame; frames.set(id, callback); return id; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { frames.delete(id); });
  fonts = Object.assign(new EventTarget(), { ready: new Promise<void>(resolve => { resolveFonts = resolve; }) });
  Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
  const pageDocument = ensurePageLayout(createBlankDocument()); pageDocument.docId = "first";
  flow = document.createElement("div"); editor = document.createElement("div"); editor.className = "ProseMirror"; flow.append(editor); document.body.append(flow);
  flow.getBoundingClientRect = () => new DOMRect(0, 0, 500, 100);
  inputs = {
    content: { pageDocument, units: [], historyRevision: 0, overlay: {}, overlaySource: undefined, pendingDeletion: null, onReanchorOverlay: vi.fn() },
    geometry: { metrics: getPageMetrics(pageDocument.pageLayout!), zoom: 100, fontSize: 16, isWhiteboard: false, isPagedRender: false },
    surface: { flowRef: { current: flow }, canvasRef: { current: flow }, flowElement: flow },
    spaceAfter: { spaceAfterSessionRef: { current: new SpaceAfterDragSession() }, setSpaceAfterDrag: vi.fn(), setBlockAffordance: vi.fn() },
  };
  root = createRoot(document.createElement("div")); await act(async () => render()); await flushFrames();
});
afterEach(async () => { await act(async () => root.unmount()); flow.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("does not adopt a different document until the live text surface acknowledges its revision", async () => {
  expect(owner.layoutViewState.input?.documentId).toBe("first");
  expectTextFlowContent(editor, "first"); acknowledgeTextFlowContent(editor, "first");
  expectTextFlowContent(editor, "second");
  inputs = { ...inputs, content: { ...inputs.content, pageDocument: { ...inputs.content.pageDocument, docId: "second", content: [] } } };
  await act(async () => render()); await flushFrames();
  expect(owner.layoutViewState.input?.documentId).toBe("first");
  await act(async () => acknowledgeTextFlowContent(editor, "second")); await flushFrames();
  expect(owner.layoutViewState.input?.documentId).toBe("second");
  expect(observers.filter(observer => !observer.disconnected)).toHaveLength(1);
});

it("cancels its scheduled frame, disconnects observers, and invalidates pending font completion on unmount", async () => {
  const live = observers.find(observer => !observer.disconnected)!;
  await act(async () => live.callback([], live as unknown as ResizeObserver));
  expect(frames.size).toBe(1);
  const revision = owner.layoutViewState.revision;
  await act(async () => root.unmount());
  expect(frames.size).toBe(0); expect(observers.every(observer => observer.disconnected)).toBe(true);
  await act(async () => { resolveFonts(); await fonts.ready; fonts.dispatchEvent(new Event("loadingdone")); });
  expect(frames.size).toBe(0); expect(owner.layoutViewState.revision).toBe(revision);
});

it("keeps a frozen baseline refresh pending until thaw and measures the latest document", async () => {
  const session = inputs.spaceAfter.spaceAfterSessionRef.current;
  session.beginCommit({ blockId: "block", px: 20, deltaPx: 10, bottomBefore: 50 });
  inputs = { ...inputs, content: { ...inputs.content, pageDocument: { ...inputs.content.pageDocument, docId: "after-drag", content: [] } } };
  await act(async () => render());
  expect(frames.size).toBe(0);
  session.cancel(); await act(async () => owner.thawSpaceAfterRecompute()); await flushFrames();
  expect(owner.layoutViewState.input?.documentId).toBe("after-drag");
});

it("re-measures once when an extension node's measure key changes without a document change", async () => {
  inputs = { ...inputs, content: { ...inputs.content, extensionMeasureKey: "card:r1" } };
  await act(async () => render()); await flushFrames();
  expect(frames.size).toBe(0);
  // 文書もユニットも同じ。拡張ノードの中身だけが (同じ高さで) 変わった。
  inputs = { ...inputs, content: { ...inputs.content, extensionMeasureKey: "card:r2" } };
  await act(async () => render());
  expect(frames.size).toBe(1);
  await flushFrames();
  inputs = { ...inputs, content: { ...inputs.content } };
  await act(async () => render());
  expect(frames.size).toBe(0);
});

it("observes extension nodes so a card resized inside an unchanged unit is re-measured once", async () => {
  // 最小高さのある問題のエリアなど、ユニットの寸法はそのままで差し込みの高さだけが変わる。
  const unit = document.createElement("div"); unit.setAttribute("data-flow-unit-id", "unit");
  const card = document.createElement("div"); card.setAttribute("data-flow-extension-node-id", "extension:card");
  unit.append(card); flow.append(unit);
  inputs = { ...inputs, content: { ...inputs.content, extensionMeasureKey: "extension:card\u0000r1" } };
  await act(async () => render()); await flushFrames();
  const live = observers.find(observer => !observer.disconnected)!;
  expect(live.observe).toHaveBeenCalledWith(card);
  const resized = [{ target: card, contentRect: new DOMRect(0, 0, 500, 40) }] as unknown as ResizeObserverEntry[];
  await act(async () => live.callback(resized, live as unknown as ResizeObserver));
  expect(frames.size).toBe(1);
  // 版の変化と寸法の変化が重なっても、測り直しは 1 回にまとまる。
  inputs = { ...inputs, content: { ...inputs.content, extensionMeasureKey: "extension:card\u0000r2" } };
  await act(async () => render());
  expect(frames.size).toBe(1);
  await flushFrames();
  card.remove();
  inputs = { ...inputs, content: { ...inputs.content, extensionMeasureKey: "" } };
  await act(async () => render()); await flushFrames();
  expect(live.unobserve).toHaveBeenCalledWith(card);
});

it("resumes a window when a later font load finishes without a loadingdone event", async () => {
  inputs = { ...inputs, content: { ...inputs.content, windowed: true, preparing: true,
    pageDocument: { ...inputs.content.pageDocument, docId: "window", content: [] } } };
  await act(async () => render());
  await flushFrames();
  const late = Promise.withResolvers<void>();
  Object.assign(fonts, { status: "loading", ready: late.promise });
  editor.dataset.measureText = "paragraph";
  inputs = { ...inputs, content: { ...inputs.content, preparing: false } };
  await act(async () => render());
  await flushFrames();
  expect(owner.opening).toBe(true);
  Object.assign(fonts, { status: "loaded" });
  await act(async () => { late.resolve(); await late.promise; });
  await flushFrames();
  expect(owner.opening).toBe(false);
  expect(owner.layoutViewState.input?.documentId).toBe("window");
});

it("measures the window at paper scale even at 67% and restores the zoom when measurement is deferred", async () => {
  const stack = document.createElement("div");
  stack.className = "page-stack";
  stack.style.transform = "scale(0.67)";
  flow.replaceWith(stack);
  stack.append(flow);
  const scales: string[] = [];
  flow.getBoundingClientRect = () => {
    scales.push(stack.style.transform);
    return new DOMRect(0, 0, 0, 0);
  };
  inputs = { ...inputs, geometry: { ...inputs.geometry, zoom: 67 }, content: { ...inputs.content, windowed: true } };
  try {
    await act(async () => render());
    await flushFrames();
    expect(scales.length).toBeGreaterThan(0);
    expect(new Set(scales)).toEqual(new Set(["scale(1)"]));
    expect(stack.style.transform).toBe("scale(0.67)");
  } finally {
    stack.remove();
  }
});

// 拡大は紙を大きく描くだけで、本文の寸法も行も変わらない。測り直すと、長い教材ではズームのたびに画面が止まる。
describe("a zoom", () => {
  const zoom = async (value: number) => {
    inputs = { ...inputs, geometry: { ...inputs.geometry, zoom: value } };
    await act(async () => render());
  };

  it("measures nothing again, and says to what floats beside the page that it was zoomed", async () => {
    const before = owner.layoutViewState, read = vi.fn(() => new DOMRect(0, 0, 1000, 200));
    flow.getBoundingClientRect = read;
    const told = vi.fn(), tell = (event: Event) => told((event as CustomEvent<{ zoom: number }>).detail.zoom);
    window.addEventListener(EDITOR_ZOOM_CHANGE_EVENT, tell);
    try {
      await zoom(200);
    } finally {
      window.removeEventListener(EDITOR_ZOOM_CHANGE_EVENT, tell);
    }
    expect(read).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(owner.layoutViewState).toBe(before);
    expect(told).toHaveBeenCalledWith(200);
  });

  // 開いた直後は、最初の計測の後に段落の中身が入る。次のフレームまで待つと、前のページ割りの紙が1度描かれてから飛ぶ。
  it("measures at once, before the page is painted, where it had to be measured again anyway", async () => {
    const live = observers.find(observer => !observer.disconnected)!, read = vi.fn(() => new DOMRect(0, 0, 500, 200));
    await act(async () => live.callback([], live as unknown as ResizeObserver));
    expect(frames.size).toBe(1);
    flow.getBoundingClientRect = read;
    await zoom(135);
    expect(read).toHaveBeenCalled();
  });

  // 指で拡大している途中と放した後の滑りのあいだは、描かれている倍率が、確定した倍率と違う。
  it("leaves all places in px of the paper, at whatever scale it is drawn while they are measured", async () => {
    const stack = document.createElement("div"), paragraph = document.createElement("p");
    paragraph.dataset.sigmaDocId = "body"; paragraph.textContent = "body";
    flow.replaceWith(stack); stack.append(flow); editor.append(paragraph);
    try {
      for (const scale of [1, 2, .5]) {
        stack.style.transform = `matrix(${scale}, 0, 0, ${scale}, 0, 0)`;
        flow.getBoundingClientRect = () => new DOMRect(0, 0, 500 * scale, 800 * scale);
        paragraph.getBoundingClientRect = () => new DOMRect(0, 90 * scale, 500 * scale, 40 * scale);
        const live = observers.find(observer => !observer.disconnected)!;
        await act(async () => { owner.markFullMeasureDirty("structural"); live.callback([], live as unknown as ResizeObserver); });
        await flushFrames();
        expect(owner.layoutViewState.blockRects.get("body"), `${scale}`).toMatchObject({ top: 90, width: 500, height: 40 });
      }
    } finally {
      stack.remove();
    }
  });

  it.each(["fonts", "structural"])("keeps the last layout while the paper glides and measures %s at rest", async reason => {
    const stack = document.createElement("div"), paragraph = document.createElement("p");
    stack.className = "page-stack";
    flow.replaceWith(stack); stack.append(flow); editor.append(paragraph);
    paragraph.dataset.sigmaDocId = "body"; paragraph.textContent = "body";
    const animations = vi.spyOn(stack, "getAnimations").mockReturnValue([]);
    let top = 34825;
    flow.getBoundingClientRect = () => new DOMRect(0, -30000, 500, 46000);
    paragraph.getBoundingClientRect = () => new DOMRect(0, top - 30000, 500, 40);
    const bodyTop = () => owner.layoutViewState.blockRects.get("body")?.top;
    try {
      await act(async () => { fonts.dispatchEvent(new Event("loadingdone")); });
      await flushFrames();
      expect(bodyTop()).toBe(34825);
      // WebKit can advance the transform between reading the scale and reading a later paragraph.
      animations.mockReturnValue([{ playState: "running" } as Animation]);
      top = 34715;
      if (reason === "fonts") {
        await act(async () => { fonts.dispatchEvent(new Event("loadingdone")); });
      } else {
        inputs = { ...inputs, content: { ...inputs.content, historyRevision: 1 } };
        await act(async () => render());
      }
      await flushFrames();
      expect(bodyTop()).toBe(34825);
      expect(owner.isLayoutSettled()).toBe(false);
      // The glide may also be cancelled without a change of the committed zoom.
      animations.mockReturnValue([]);
      top = 34845;
      await flushFrames();
      expect(bodyTop()).toBe(34845);
      expect(owner.isLayoutSettled()).toBe(true);
    } finally {
      stack.remove();
    }
  });

  it("lets go of the handle under a block, whose way was counted at the zoom before", async () => {
    const cancel = vi.fn(), session = inputs.spaceAfter.spaceAfterSessionRef.current;
    owner.cancelBlockSpaceAfterDragRef.current = cancel;
    await zoom(150);
    expect(cancel).not.toHaveBeenCalled();
    session.beginCommit({ blockId: "block", px: 20, deltaPx: 10, bottomBefore: 50 });
    await zoom(200);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

// PDF とプレビューは、これが真になってから用紙に切る。
it("calls the layout settled only when the drawn one is the newest, of this document and with the fonts in use", async () => {
  fonts.status = "loaded";
  // 本文は、教材が替わっても、同期されるまで前の教材を映している。
  expectTextFlowContent(editor, "first"); acknowledgeTextFlowContent(editor, "first");
  expectTextFlowContent(editor, "paper");
  inputs = { ...inputs, geometry: { ...inputs.geometry, isPagedRender: true }, content: { ...inputs.content, pageDocument: { ...inputs.content.pageDocument, docId: "paper" } } };
  await act(async () => render()); await flushFrames();
  expect(owner.isLayoutSettled()).toBe(false);
  await act(async () => acknowledgeTextFlowContent(editor, "paper"));
  expect(owner.isLayoutSettled()).toBe(false);
  await flushFrames();
  expect(owner.isLayoutSettled()).toBe(true);

  const live = observers.find(observer => !observer.disconnected)!;
  await act(async () => live.callback([], live as unknown as ResizeObserver));
  expect(owner.isLayoutSettled()).toBe(false);
  await flushFrames();
  expect(owner.isLayoutSettled()).toBe(true);

  // 字体が載った知らせが届かなくても、聞かれた時点で測り直しを頼む。
  Object.assign(fonts, { status: "loading", ready: new Promise<void>(() => undefined) });
  expect(owner.isLayoutSettled()).toBe(false);
  fonts.status = "loaded";
  expect(owner.isLayoutSettled()).toBe(false);
  await flushFrames();
  expect(owner.isLayoutSettled()).toBe(true);
});

// 図形の繋ぎ方は教材へ書かれる。計測した行が、いま描かれている行と同じ位置にないあいだは繋がない。
describe("connecting figures to the lines of the body", () => {
  let paragraph: HTMLElement;
  /** 段落の外形は同じまま、中の行だけがこの高さにある。 */
  let line: number;
  /** 本文がページ割りで送られた量。 */
  let sent: number;
  const commit = vi.fn((overlay: PageOverlay) => { inputs = { ...inputs, content: { ...inputs.content, overlay } }; });
  const figure = (id: string, anchor?: OverlayShape["anchor"]): OverlayShape => ({
    id, type: "geo", x: 100, y: 105, anchor,
    props: { w: 80, h: 30, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
  });
  /** 開いたばかりの教材。図形はまだどこにも繋がっていない。 */
  const open = async () => {
    inputs = { ...inputs, content: { ...inputs.content, onReanchorOverlay: commit,
      pageDocument: { ...inputs.content.pageDocument, docId: "figures" },
      overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure("fixed", { type: "page" })] } } } };
    await act(async () => render()); await flushFrames();
  };
  const insert = async (id: string) => {
    const snapshot = inputs.content.overlay.overlaySnapshot!;
    inputs = { ...inputs, content: { ...inputs.content, overlay: { overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, figure(id)] } } } };
    await act(async () => render());
  };
  /** 本文の大きさの知らせ。測り直しは次の描画を待つ。 */
  const resized = async () => {
    const live = observers.find(observer => !observer.disconnected)!;
    await act(async () => live.callback([], live as unknown as ResizeObserver));
  };
  const quiet = () => act(async () => { vi.advanceTimersByTime(300); });
  const load = () => Object.assign(fonts, { status: "loading", ready: new Promise<void>(() => undefined) });
  const lineOf = (id: string) => {
    const anchor = inputs.content.overlay.overlaySnapshot!.shapes.find(shape => shape.id === id)?.anchor;
    return anchor?.type === "block" ? anchor.line : anchor?.type;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    commit.mockClear();
    fonts.status = "loaded"; line = 100; sent = 0;
    paragraph = document.createElement("p"); paragraph.dataset.sigmaDocId = "body"; paragraph.textContent = "body";
    paragraph.getBoundingClientRect = () => new DOMRect(0, 90 + sent, 500, 40);
    vi.spyOn(Range.prototype, "getClientRects").mockImplementation(() => [new DOMRect(0, line + sent, 400, 20)] as unknown as DOMRectList);
    editor.append(paragraph);
  });
  afterEach(() => { vi.useRealTimers(); });

  it("waits for the fonts, even when the page hears of them later than it measures", async () => {
    load(); await open(); await quiet();
    expect(commit).not.toHaveBeenCalled();
    // 載ったことを知らされる前に、ほかの理由で測り直す。段落の外形は同じでも、控えた行は使えない。
    fonts.status = "loaded"; line = 97;
    await resized(); await flushFrames(); await quiet();
    expect(commit).toHaveBeenCalledOnce();
    expect(lineOf("fixed")).toEqual({ index: 0, dy: 8 });

    // 開いた後に入った錨の無い図形も、同じ決まりで繋ぐ。
    load(); await insert("loose"); await resized(); await flushFrames();
    expect(lineOf("loose")).toBeUndefined();
    fonts.status = "loaded"; line = 95;
    await resized(); await flushFrames(); await flushFrames();
    expect(lineOf("loose")).toEqual({ index: 0, dy: 10 });
  });

  it("waits for the text to be measured where pagination put it, however late the next frame is", async () => {
    await open();
    paragraph.dataset.flowDy = "60"; sent = 60;
    for (let wait = 0; wait < 40; wait += 1) await quiet();
    expect(commit).not.toHaveBeenCalled();
    await resized(); await flushFrames(); await quiet();
    expect(commit).toHaveBeenCalledOnce();
    expect(lineOf("fixed")).toEqual({ index: 0, dy: 105 - 160 });
  });

  it("waits for a measurement that is booked, and connects after it even if nothing moved", async () => {
    await open(); await resized(); await quiet();
    expect(commit).not.toHaveBeenCalled();
    await flushFrames(); await quiet();
    expect(commit).toHaveBeenCalledOnce();

    await resized(); await insert("loose");
    expect(lineOf("loose")).toBeUndefined();
    await flushFrames();
    expect(lineOf("loose")).toEqual({ index: 0, dy: 5 });
  });

  describe("when the text is about to be edited", () => {
    const press = () => act(async () => { editor.dispatchEvent(new Event("keydown", { bubbles: true })); });

    it("measures at once what is left to measure", async () => {
      load(); await open(); await press();
      expect(commit).not.toHaveBeenCalled();
      // 字体が載って行が動いた。知らせはまだ来ていない。
      Object.assign(fonts, { status: "loaded", ready: Promise.resolve() }); line = 97; await press();
      expect(commit).toHaveBeenCalledOnce();
      expect(lineOf("fixed")).toEqual({ index: 0, dy: 8 });
    });

    // 待つと、直した後の高さで繋ぐことになり、図形は横にあった文字に付いていかない。
    it("does not wait for letters which began to load after the text was measured, as those of the bar which it opens", async () => {
      await open(); load(); await quiet();
      expect(commit).not.toHaveBeenCalled();
      await press();
      expect(commit).toHaveBeenCalledOnce();
      expect(lineOf("fixed")).toEqual({ index: 0, dy: 5 });
    });

    // 島が開いて本文の大きさが変わるなど、その字体を読んでいる間に紙面を測り直しても、本文の字体は揃ったまま。
    it("does not wait for them either when the text was measured again meanwhile", async () => {
      await open(); load(); await resized(); await flushFrames(); await quiet();
      expect(commit).not.toHaveBeenCalled();
      await press();
      expect(commit).toHaveBeenCalledOnce();
      expect(lineOf("fixed")).toEqual({ index: 0, dy: 5 });
    });

    // 計測は描く直前に走り、React はその結果を、あとの仕事として描く。混んだ機械では、最初の字がその前に打たれる。
    it("draws at once what was measured and is not drawn yet", async () => {
      await open(); Object.assign(fonts, { ready: Promise.resolve() }); line = 97; await resized();
      const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        const pending = [...frames.values()]; frames.clear();
        pending.forEach(callback => callback(0));
        editor.dispatchEvent(new Event("keydown", { bubbles: true }));
      } finally {
        env.IS_REACT_ACT_ENVIRONMENT = true;
      }
      expect(commit).toHaveBeenCalledOnce();
      expect(lineOf("fixed")).toEqual({ index: 0, dy: 8 });
    });

    it("keeps a pending measurement while the paper glides even when the text fonts are ready", async () => {
      const stack = document.createElement("div");
      stack.className = "page-stack";
      flow.replaceWith(stack); stack.append(flow);
      const animations = vi.spyOn(stack, "getAnimations").mockReturnValue([]);
      try {
        await open();
        animations.mockReturnValue([{ playState: "running" } as Animation]);
        sent = 25;
        await act(async () => { fonts.dispatchEvent(new Event("loadingdone")); });
        load(); await press();
        expect(commit).not.toHaveBeenCalled();
        expect(owner.layoutViewState.blockRects.get("body")?.top).toBe(90);
        animations.mockReturnValue([]);
        sent = -3;
        await flushFrames();
        expect(owner.layoutViewState.blockRects.get("body")?.top).toBe(87);
        await press();
        expect(commit).toHaveBeenCalledOnce();
        expect(lineOf("fixed")).toEqual({ index: 0, dy: 8 });
      } finally {
        stack.remove();
      }
    });

    it("waits when the text is another one by then, whose own letters may be on their way", async () => {
      await open(); load();
      const { pageDocument } = inputs.content;
      inputs = { ...inputs, content: { ...inputs.content, pageDocument: { ...pageDocument, content: structuredClone(pageDocument.content) } } };
      await act(async () => render()); await flushFrames(); await press();
      expect(commit).not.toHaveBeenCalled();
    });
  });

  it("hangs no figure on the text of another page while the pages have changed places and are not measured yet", async () => {
    const page = inputs.geometry.metrics.page.heightPx + PAGE_GAP_PX;
    /** 本文と図形が、同じ一度の描画で変わる。 */
    const show = async (content: typeof inputs.content.pageDocument.content, ...shapes: OverlayShape[]) => {
      inputs = { ...inputs, content: { ...inputs.content, units: [], pageDocument: { ...inputs.content.pageDocument, content }, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } };
      await act(async () => render());
    };
    await open(); await quiet(); commit.mockClear();
    const { content } = inputs.content.pageDocument;
    // 本文は1ページ目、図形は本文のない2ページ目にある。
    await show(content, { ...figure("alone"), y: page + 105 }); await flushFrames();
    // ページが入れ替わる。図形は、さっきまで本文があった1ページ目に来る。
    await show(structuredClone(content), figure("alone"));
    expect(commit).not.toHaveBeenCalled();
    sent = page; await flushFrames();
    expect(owner.layoutViewState.blockRects.get("body")?.top).toBe(90 + page);
    expect(commit).not.toHaveBeenCalled();

    // 本文の隣に入った図形は、行が動かなくても、いまの本文を測ったところで繋ぐ。
    await show(structuredClone(content), figure("alone"), { ...figure("beside"), y: page + 105 });
    expect(lineOf("beside")).toBeUndefined();
    await flushFrames();
    expect(lineOf("beside")).toEqual({ index: 0, dy: 5 });
    expect(lineOf("alone")).toBeUndefined();
  });
});
