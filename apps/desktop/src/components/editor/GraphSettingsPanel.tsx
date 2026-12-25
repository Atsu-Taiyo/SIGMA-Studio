"use client";

import { X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { OverlayGraphSettings, type SelectedOverlayGraph } from "@/components/editor/EditorSettings";
import {
  GRAPH_SETTINGS_GRID_PANEL_WIDTH_PX,
  GRAPH_SETTINGS_PANEL_MARGIN_PX,
  GRAPH_SETTINGS_PANEL_WIDTH_PX,
  getGraphSettingsPanelAnchor,
  getGraphSettingsPanelPlacement,
  type GraphSettingsPanelOffset,
  type GraphSettingsPanelPlacement,
  type GraphSettingsPanelRect,
  type GraphSettingsPanelViewport,
} from "@/components/editor/graph-settings-panel-placement";
import { IconButton } from "@/components/ui/Button";

import styles from "./GraphSettingsPanel.module.css";
import { useT } from "@/lib/i18n/react";

/** 画面の上で、パネルが道具に重ならない範囲 (描画ごとに作り直さない)。 */
type GraphSettingsPanelRoom = () => Omit<GraphSettingsPanelViewport, "width" | "height">;

const FALLBACK_PANEL_HEIGHT_PX = 520;
/** 打っている欄の枠まで見せるための、欄の上下のゆとり。 */
const FOCUSED_FIELD_ROOM_PX = 24;

function subscribeToHydration(): () => void {
  return () => undefined;
}

/**
 * パネルが覆ってはいけない矩形。
 *
 * `.graph-shape` の描画矩形は軸ラベルのぶん `.overlay-shape` の外へはみ出しうるし、
 * 逆に選択枠やハンドルは `.overlay-shape` 側にある。どちらか一方だけを見ると
 * 数 px の重なりが残るので、両方の和集合を避ける。
 */
function getGraphAnchorElements(shapeId: string): HTMLElement[] {
  if (typeof document === "undefined") {
    return [];
  }

  const escaped = CSS.escape(shapeId);
  // アンカーハンドル (`[data-overlay-anchor-handle]`) も同じ shape id を持つが、
  // 本文カラム全幅に伸びるので避ける対象に含めてはいけない。
  return [
    ...document.querySelectorAll<HTMLElement>(
      `.overlay-shape[data-overlay-shape-id="${escaped}"]`,
    ),
    ...document.querySelectorAll<HTMLElement>(`.graph-shape[id="${escaped}"]`),
  ];
}

/** パネルを置ける範囲。キーボードに合わせるときは、見えている範囲の下端までにする。 */
function visibleViewportSize(fitVisibleViewport: boolean): { width: number; height: number } {
  const viewport = fitVisibleViewport ? window.visualViewport : null;
  return viewport
    ? { width: window.innerWidth, height: Math.min(window.innerHeight, viewport.offsetTop + viewport.height) }
    : { width: window.innerWidth, height: window.innerHeight };
}

function getGraphAnchorRect(elements: readonly HTMLElement[]): GraphSettingsPanelRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const element of elements) {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 && box.height <= 0) {
      continue;
    }
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.right);
    bottom = Math.max(bottom, box.bottom);
  }

  if (!Number.isFinite(left) || !Number.isFinite(top)) {
    return null;
  }

  return { left, top, width: right - left, height: bottom - top };
}

/**
 * ドラッグ量を「実際に動いた分」に丸める。
 * 生のポインタ差分をそのまま溜めると、viewport 端で押し込んだぶんが次のドラッグの
 * 始めに空走りとして現れる。
 */
function clampManualOffset(
  anchor: GraphSettingsPanelRect | null,
  offset: GraphSettingsPanelOffset,
  panelWidth: number,
  panelMinWidth: number,
  panelHeight: number | undefined,
  viewportRoom: GraphSettingsPanelRoom | undefined,
): GraphSettingsPanelOffset {
  const graphRect = anchor
    ?? { left: GRAPH_SETTINGS_PANEL_MARGIN_PX, top: GRAPH_SETTINGS_PANEL_MARGIN_PX, width: 0, height: 0 };
  const panelSize = {
    width: panelWidth,
    minWidth: panelMinWidth,
    height: panelHeight || FALLBACK_PANEL_HEIGHT_PX,
  };
  const viewport = { width: window.innerWidth, height: window.innerHeight, ...viewportRoom?.() };
  const base = getGraphSettingsPanelPlacement(graphRect, panelSize, viewport, null);
  const moved = getGraphSettingsPanelPlacement(graphRect, panelSize, viewport, offset);

  return { dx: moved.left - base.left, dy: moved.top - base.top };
}

/**
 * グラフ設定の非モーダル浮遊パネル。
 *
 * `ModalFrame` を使わないのが本質: backdrop・`inert` による背面隔離・フォーカストラップは
 * 「グラフを見ながら編集する」「原点指定や塗りつぶし中にキャンバスを触る」と両立しない。
 * `role="dialog"` と `aria-label` は維持しつつ `aria-modal` は付けない。
 */
export function GraphSettingsPanel({
  selectedOverlayGraph,
  onClose,
  fitVisibleViewport,
}: {
  selectedOverlayGraph: SelectedOverlayGraph;
  onClose: () => void;
  /** タブレット用。画面のキーボードが出ている間は、その上の見えている範囲に収める。 */
  fitVisibleViewport?: boolean;
}) {
  const t = useT("shape");
  return (
    <GraphSettingsPanelFrame
      shapeId={selectedOverlayGraph.shapeId}
      title={t("graphPanel.title")}
      ariaLabel={t("graphPanel.title")}
      closeLabel={t("common.close")}
      onClose={onClose}
      width={GRAPH_SETTINGS_GRID_PANEL_WIDTH_PX}
      minWidth={GRAPH_SETTINGS_PANEL_WIDTH_PX}
      closeOpenPickerOnEscape
      fitVisibleViewport={fitVisibleViewport}
    >
      <OverlayGraphSettings selectedOverlayGraph={selectedOverlayGraph} />
    </GraphSettingsPanelFrame>
  );
}

export function GraphSettingsPanelFrame({
  shapeId,
  title,
  ariaLabel,
  closeLabel,
  children,
  /** 既定はグラフ設定と同じ幅。要素が多いパネルだけ広げる。 */
  width = GRAPH_SETTINGS_PANEL_WIDTH_PX,
  /** 横に置けないときに縮んでよい下限。広いパネルはこれを下げてグラフを覆わずに済ませる。 */
  minWidth = width,
  headerActions,
  closeOpenPickerOnEscape = false,
  fitVisibleViewport = false,
  anchorElements,
  anchorRect,
  avoidRect,
  placementKey,
  viewportRoom,
  keepFocus = false,
  onClose,
}: {
  shapeId: string;
  title: string;
  ariaLabel: string;
  closeLabel?: string;
  children: ReactNode;
  width?: number;
  minWidth?: number;
  headerActions?: ReactNode;
  /**
   * 2D グラフの設定だけが使う。パネル内のメニューが開いていれば Escape でそれを先に閉じる
   * (線種・太さのトリガーはマウスで focus を取らず、メニュー自身が Escape を受けられないため)。
   */
  closeOpenPickerOnEscape?: boolean;
  /** 画面のキーボードで隠れる下端を除いた、見えている範囲に置く (タブレット)。既定はウィンドウ全体。 */
  fitVisibleViewport?: boolean;
  /** 覆ってはいけない要素。省略すると `shapeId` の図形。複数の図形を選んだときの選択枠など (描画ごとに作り直さない)。 */
  anchorElements?: () => HTMLElement[];
  /** 要素ではなく、画面の上の範囲で覆ってはいけない所を渡すとき (書いている行など)。`anchorElements` より優先する。 */
  anchorRect?: () => GraphSettingsPanelRect | null;
  /** できれば覆いたくない所 (編集中の道具の帯など)。重なる置き場所になるときは、覆ってはいけない所と合わせて避ける。 */
  avoidRect?: () => GraphSettingsPanelRect | null;
  /** 覆ってはいけないものの場所を表す値。変わったら置き直す (場所だけの変化は大きさの監視では分からない)。 */
  placementKey?: string;
  /** 道具に重ならない範囲。置くたびに測る。省略すると、道具にも重なる。 */
  viewportRoom?: GraphSettingsPanelRoom;
  /** 書いている文字のキャレットを残す。開いてもフォーカスを取らず、入力欄のほかを押しても文字の側から奪わない。 */
  keepFocus?: boolean;
  onClose: () => void;
}) {
  const t = useT("shape");
  const resolvedCloseLabel = closeLabel ?? t("common.close");
  const panelRef = useRef<HTMLDivElement | null>(null);
  const manualOffsetRef = useRef<GraphSettingsPanelOffset | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originOffset: GraphSettingsPanelOffset;
  } | null>(null);
  const placementFrameRef = useRef<number | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<GraphSettingsPanelPlacement | null>(null);
  // Modal.tsx の BodyPortal と同じ hydration ガード。body portal は水和後にしか張れない。
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);

  const getAnchors = useCallback(
    () => anchorElements ? anchorElements() : getGraphAnchorElements(shapeId),
    [anchorElements, shapeId],
  );
  const readAnchor = useCallback(
    () => anchorRect ? anchorRect() : getGraphAnchorRect(getAnchors()),
    [anchorRect, getAnchors],
  );

  const updatePlacement = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }

    const panelBox = panelRef.current?.getBoundingClientRect();
    const graphRect = readAnchor()
      // グラフ要素がまだ描画されていないときは、左上寄りの安全な仮位置に置く。
      ?? { left: GRAPH_SETTINGS_PANEL_MARGIN_PX, top: GRAPH_SETTINGS_PANEL_MARGIN_PX, width: 0, height: 0 };

    const panelSize = { width, minWidth, height: panelBox?.height || FALLBACK_PANEL_HEIGHT_PX };
    const viewport = { ...visibleViewportSize(fitVisibleViewport), ...viewportRoom?.() };
    const next = getGraphSettingsPanelPlacement(
      getGraphSettingsPanelAnchor(graphRect, avoidRect?.(), panelSize, viewport),
      panelSize,
      viewport,
      manualOffsetRef.current,
    );

    setPlacement((current) => (
      current
        && current.left === next.left
        && current.top === next.top
        && current.width === next.width
        && current.maxHeight === next.maxHeight
        && current.side === next.side
        ? current
        : next
    ));
  }, [avoidRect, fitVisibleViewport, minWidth, readAnchor, viewportRoom, width]);

  useEffect(() => {
    const viewport = fitVisibleViewport ? window.visualViewport : null;
    if (!viewport) {
      return;
    }
    // キーボードの出し入れはウィンドウの resize にならず、visualViewport だけが変わる。
    viewport.addEventListener("resize", updatePlacement);
    viewport.addEventListener("scroll", updatePlacement);
    return () => {
      viewport.removeEventListener("resize", updatePlacement);
      viewport.removeEventListener("scroll", updatePlacement);
    };
  }, [fitVisibleViewport, updatePlacement]);

  // ズームは CSS transform なのでレイアウトサイズが変わらず ResizeObserver も
  // resize も発火しない。変化を起こしうる入力のあとに1フレームだけ遅らせて測り直す。
  const schedulePlacement = useCallback(() => {
    if (placementFrameRef.current !== null) {
      return;
    }
    placementFrameRef.current = requestAnimationFrame(() => {
      placementFrameRef.current = null;
      updatePlacement();
    });
  }, [updatePlacement]);

  useLayoutEffect(() => {
    updatePlacement();
    return () => {
      if (placementFrameRef.current !== null) {
        cancelAnimationFrame(placementFrameRef.current);
        placementFrameRef.current = null;
      }
    };
  }, [placementKey, updatePlacement]);

  // キーボードが出てパネルが縮むと、押した欄がパネルの下の端へ隠れる。打っている欄を見える所へ送る。
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const field = document.activeElement;
    if (!fitVisibleViewport || !body || !field || !body.contains(field)) {
      return;
    }
    const view = body.getBoundingClientRect();
    const own = field.getBoundingClientRect();
    if (own.bottom + FOCUSED_FIELD_ROOM_PX > view.bottom) {
      body.scrollTop += own.bottom - view.bottom + FOCUSED_FIELD_ROOM_PX;
    } else if (own.top - FOCUSED_FIELD_ROOM_PX < view.top) {
      body.scrollTop -= view.top - own.top + FOCUSED_FIELD_ROOM_PX;
    }
  }, [fitVisibleViewport, placement]);

  useEffect(() => {
    // body 末尾へ portal されるので、開いた時点でフォーカスを移さないと
    // キーボード操作では文書全体を tab しないと到達できない。
    // コンテキストメニューが閉じたあとにキャンバスがフォーカスを取り戻すため、
    // 次のフレームまで待ってから移す。
    if (keepFocus) return;
    const frame = requestAnimationFrame(() => {
      panelRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [keepFocus, shapeId]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    // グラフはページのスクロール・ズームで動く。カード側から追従する。
    // 非モーダルなのでパネルを開いたままグラフをドラッグ・リサイズできる。
    // ドラッグ中の毎フレーム再計算は避け、pointerup で置き直す。
    // 指のクリックは pointerup より後に、その場所にあるものへ届く。パネルの中を押した指を離したときに
    // 動くと隣のボタンを押してしまうので、タブレットではパネルの外で離したときだけ置き直す。
    const handlePointerUp = (event: PointerEvent) => {
      if (!fitVisibleViewport || !panelRef.current?.contains(event.target as Node)) updatePlacement();
    };
    window.addEventListener("scroll", updatePlacement, true);
    window.addEventListener("resize", updatePlacement);
    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("keyup", schedulePlacement, true);
    window.addEventListener("wheel", schedulePlacement, { capture: true, passive: true });
    return () => {
      window.removeEventListener("scroll", updatePlacement, true);
      window.removeEventListener("resize", updatePlacement);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("keyup", schedulePlacement, true);
      window.removeEventListener("wheel", schedulePlacement, true);
    };
  }, [fitVisibleViewport, schedulePlacement, updatePlacement]);

  // 高さ・大きさが変わったら測り直す。対象は3つ:
  // パネル自身 (本文セクションの開閉)、グラフ (リサイズ)、ページキャンバス (ズーム)。
  // ズームは scroll / resize / pointerup のどれも発火しないので、キャンバスを見る必要がある。
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => updatePlacement());
    observer.observe(panel);
    for (const element of getAnchors()) {
      observer.observe(element);
      const canvas = element.closest(".overlay-canvas-editor");
      if (canvas) {
        observer.observe(canvas);
      }
    }

    return () => observer.disconnect();
  }, [getAnchors, updatePlacement]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      // ポップオーバー等が先に Escape を処理していれば、そちらに任せる。
      if (event.target instanceof Element && event.target.closest("[data-toolbar-popover]")) {
        return;
      }
      // パネルの中で開いているメニュー (線種・太さ・軸の先端など) があれば、パネルではなくそれを閉じる。
      // ツールバーと共通のトリガーはマウスでは focus を取らないので、focus が別の部品に残ったまま
      // メニューが開いていることがある (ポップオーバー自身の Escape は自分の中からのキーしか受けない)。
      // トリガーをもう一度押すのと同じ操作で閉じ、focus をトリガーへ戻す。
      // `⋯` (hover で開くカードの操作) は自分で Escape を受けるので対象外。
      // 無効になったトリガー (軸を消したときの先端など) は押せないので対象にしない。
      const openTrigger = closeOpenPickerOnEscape && panelRef.current?.querySelector<HTMLElement>(
        "[data-toolbar-popover-anchor-open]:not(.graph-item-actions-trigger):not(:disabled)",
      );
      if (openTrigger) {
        event.preventDefault();
        openTrigger.click();
        openTrigger.focus({ preventScroll: true });
        return;
      }
      onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeOpenPickerOnEscape, onClose]);

  const handleDragStart = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // 閉じるボタン上の pointerdown までヘッダーが奪うと、クリックが成立しなくなる
    // (target はボタン内の svg になりうるので closest で見る)。
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) {
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originOffset: manualOffsetRef.current ?? { dx: 0, dy: 0 },
    };
  }, []);

  const handleDragMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    manualOffsetRef.current = clampManualOffset(
      readAnchor(),
      {
        dx: drag.originOffset.dx + event.clientX - drag.startX,
        dy: drag.originOffset.dy + event.clientY - drag.startY,
      },
      width,
      minWidth,
      panelRef.current?.getBoundingClientRect().height,
      viewportRoom,
    );
    updatePlacement();
  }, [minWidth, readAnchor, updatePlacement, viewportRoom, width]);

  const handleDragEnd = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    dragStateRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  if (!hydrated) {
    return null;
  }

  const panel = (
    <div
      ref={panelRef}
      className={styles.panel}
      role="dialog"
      aria-label={ariaLabel}
      data-graph-settings-panel=""
      data-non-modal-surface=""
      data-side={placement?.side ?? "right"}
      tabIndex={-1}
      onMouseDown={keepFocus ? (event) => {
        if (!(event.target instanceof Element && event.target.closest("input, textarea, [contenteditable]"))) event.preventDefault();
      } : undefined}
      style={{
        left: placement?.left ?? GRAPH_SETTINGS_PANEL_MARGIN_PX,
        top: placement?.top ?? GRAPH_SETTINGS_PANEL_MARGIN_PX,
        width: placement?.width ?? width,
        maxHeight: placement?.maxHeight,
        visibility: placement ? undefined : "hidden",
      }}
    >
      <header
        className={styles.header}
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
      >
        <h2 className={styles.title}>{title}</h2>
        <div className={styles.headerActions}>
          {headerActions}
          <IconButton label={resolvedCloseLabel} tone="ghost" size="sm" onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </IconButton>
        </div>
      </header>
      <div className={styles.body} ref={bodyRef}>
        {children}
      </div>
    </div>
  );

  return createPortal(panel, document.body);
}
