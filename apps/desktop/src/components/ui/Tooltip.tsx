"use client";

import {
  cloneElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { CSSProperties, FocusEvent, KeyboardEvent, ReactElement, Ref } from "react";
import { createPortal } from "react-dom";

import { useT } from "@/lib/i18n/react";

import styles from "./Tooltip.module.css";

const TOOLTIP_GAP = 8;
const VIEWPORT_MARGIN = 8;

export interface TooltipContent {
  /** 操作後に何が起きるかを一行で示す短い説明。 */
  label: string;
  /** 現在有効なショートカット。未割り当てなら表示しない。 */
  shortcut?: string | null;
}

interface TooltipTriggerProps {
  "aria-describedby"?: string;
  title?: string;
}

interface TooltipProps extends TooltipContent {
  children: ReactElement<TooltipTriggerProps>;
  delay?: number;
  placement?: "top" | "bottom";
}

interface TooltipPosition {
  left: number;
  side: TooltipSide;
  top: number;
}

type TooltipSide = "top" | "bottom" | "left" | "right";
const OTHER_SIDE = { top: "bottom", bottom: "top", left: "right", right: "left" } as const satisfies Record<TooltipSide, TooltipSide>;

/** 対象の下 (または上・左・右) の中央。入らない側には出さず、画面の端では内側へ寄せる。 */
export function placeTooltip(anchor: DOMRect, tooltip: DOMRect, placement: TooltipSide = "bottom"): TooltipPosition {
  const available = { top: anchor.top, bottom: window.innerHeight - anchor.bottom, left: anchor.left, right: window.innerWidth - anchor.right };
  const fits = (side: TooltipSide) =>
    available[side] - VIEWPORT_MARGIN >= (side === "top" || side === "bottom" ? tooltip.height : tooltip.width) + TOOLTIP_GAP;
  const side = fits(placement) || !fits(OTHER_SIDE[placement]) ? placement : OTHER_SIDE[placement];
  const middle = { left: anchor.left + (anchor.width - tooltip.width) / 2, top: anchor.top + (anchor.height - tooltip.height) / 2 };
  const beside = {
    top: { ...middle, top: anchor.top - tooltip.height - TOOLTIP_GAP },
    bottom: { ...middle, top: anchor.bottom + TOOLTIP_GAP },
    left: { ...middle, left: anchor.left - tooltip.width - TOOLTIP_GAP },
    right: { ...middle, left: anchor.right + TOOLTIP_GAP },
  };
  return { ...keepTooltipOnScreen(beside[side], tooltip), side };
}

/** 画面の外へ出る分だけ内側へ寄せる。 */
export function keepTooltipOnScreen({ left, top }: { left: number; top: number }, { width, height }: { width: number; height: number }) {
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  return {
    left: Math.min(Math.max(left, VIEWPORT_MARGIN), maxLeft),
    top: Math.min(Math.max(top, VIEWPORT_MARGIN), maxTop),
  };
}

interface TooltipSurfaceProps extends TooltipContent {
  ref?: Ref<HTMLDivElement>;
  id?: string;
  /** 名前だけでは分からない操作の、一行の補足。 */
  detail?: string;
  side?: TooltipSide;
  /** 位置が決まるまでは画面の外で大きさを測る。 */
  position?: { left: number; top: number } | null;
}

/** Tooltip の面。対象を包まずに出すもの (iPad のペンのホバーと長押し) も、これで同じ見た目にする。 */
export function TooltipSurface({ ref, id, label, detail, shortcut, side = "bottom", position }: TooltipSurfaceProps) {
  const t = useT("common");
  return (
    <div
      ref={ref}
      id={id}
      className={styles.tooltip}
      role="tooltip"
      data-side={side}
      style={(position
        ? { left: position.left, top: position.top }
        : { left: -9999, top: -9999 }) as CSSProperties}
    >
      {detail ? <span className={styles.text}><span className={styles.label}>{label}</span><span className={styles.detail}>{detail}</span></span>
        : <span className={styles.label}>{label}</span>}
      {shortcut ? <kbd className={styles.shortcut} aria-label={t("shortcutAria", { shortcut })}>{shortcut}</kbd> : null}
    </div>
  );
}

/**
 * 曖昧なアイコン操作へ、短い結果説明と現在のキー割り当てだけを補う共通Tooltip。
 * 操作の選定やショートカット解決は呼び出し側に残し、すべてのボタンへ自動適用しない。
 */
export function Tooltip({
  children,
  label,
  shortcut,
  delay = 420,
  placement = "bottom",
}: TooltipProps) {
  const tooltipId = useId();
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const suppressFocusRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  const clearOpenTimer = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  };
  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };
  const closeImmediately = () => {
    clearOpenTimer();
    clearCloseTimer();
    setOpen(false);
    setPortalHost(null);
    setPosition(null);
  };
  const openImmediately = () => {
    const anchor = anchorRef.current;
    setPortalHost(anchor?.closest<HTMLElement>("[data-modal-backdrop]") ?? document.body);
    setOpen(true);
  };
  const scheduleOpen = () => {
    clearCloseTimer();
    if (open || openTimerRef.current !== null) {
      return;
    }
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      openImmediately();
    }, delay);
  };
  const scheduleClose = () => {
    clearOpenTimer();
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
      setPortalHost(null);
      setPosition(null);
    }, 60);
  };

  useEffect(() => () => {
    clearOpenTimer();
    clearCloseTimer();
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      return;
    }

    const updatePosition = () => {
      const anchor = anchorRef.current;
      const tooltip = tooltipRef.current;
      if (!anchor || !tooltip) {
        return;
      }

      setPosition(placeTooltip(anchor.getBoundingClientRect(), tooltip.getBoundingClientRect(), placement));
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [label, open, placement, portalHost, shortcut]);

  const handlePointerEnter = () => {
    hoveredRef.current = true;
    scheduleOpen();
  };
  const handlePointerLeave = () => {
    hoveredRef.current = false;
    if (!focusedRef.current) {
      scheduleClose();
    }
  };
  const handleFocus = () => {
    focusedRef.current = true;
    clearCloseTimer();
    if (!suppressFocusRef.current) {
      clearOpenTimer();
      openImmediately();
    }
  };
  const handleBlur = (event: FocusEvent<HTMLSpanElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    focusedRef.current = false;
    if (!hoveredRef.current) {
      scheduleClose();
    }
  };
  const handlePointerDown = () => {
    suppressFocusRef.current = true;
    closeImmediately();
    window.setTimeout(() => {
      suppressFocusRef.current = false;
    }, 0);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === "Escape") {
      closeImmediately();
    }
  };

  const describedBy = open
    ? [children.props["aria-describedby"], tooltipId].filter(Boolean).join(" ")
    : children.props["aria-describedby"];
  const trigger = cloneElement(children, {
    "aria-describedby": describedBy || undefined,
    // A custom tooltip replaces the browser's delayed native title bubble.
    title: undefined,
  });
  return (
    <span
      ref={anchorRef}
      className={styles.trigger}
      data-tooltip-trigger=""
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
    >
      {trigger}
      {open && portalHost ? createPortal(
        <TooltipSurface ref={tooltipRef} id={tooltipId} label={label} shortcut={shortcut} side={position?.side ?? placement} position={position}/>,
        portalHost,
      ) : null}
    </span>
  );
}
