"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEventHandler,
  ReactNode,
  RefObject,
} from "react";
import { createPortal } from "react-dom";

/** Layout effects must not run during SSR; fall back to a no-op effect on the server. */
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
/** With no room beside what it should keep in sight, a popover goes beyond that when it ends this close to its anchor. */
const BEYOND_PX = 120;
/** A list which is at least this high can be used: it scrolls there rather than to lie over what should stay in sight. */
const ENOUGH_PX = 160;
/** Settings of this width can be used: they get narrower beside their button rather than to lie over it. */
const WIDE_ENOUGH_PX = 240;
/** How much of the window is seen above a keyboard on the screen. A page which fingers have zoomed counts as a whole. */
const seenHeight = () => {
  const view = window.visualViewport;
  return view?.scale === 1 ? Math.min(window.innerHeight, view.offsetTop + view.height) : window.innerHeight;
};
const POPOVER_FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

interface ToolbarPopoverProps {
  /** Whether the popover is visible. */
  open: boolean;
  /** The trigger button the popover is positioned against. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Called when a click lands outside both the popover and its anchor. */
  onClose: (event?: Event) => void;
  /** Horizontal alignment of the popover relative to the anchor. */
  align?: "left" | "right";
  /** Vertical gap between the anchor and the popover, in px. */
  gap?: number;
  /** Preferred side of the anchor. It flips to the other one when space is insufficient. */
  placement?: "bottom" | "top" | "left" | "right";
  /** The part of the window it stays in, such as the paper below its bar. Without it that is the whole window. */
  within?: () => { left: number; top: number; right: number; bottom: number } | undefined;
  /** What should stay in sight, such as the figure whose color is chosen here: a popover which would cover it goes beside it, or beyond it, where there is room. */
  clearOf?: () => DOMRect;
  /** Places the popover by the caller's own rule instead, given the height of all its content. `null` keeps the default. */
  place?: (contentHeight: number) => { left: number; top: number; width: number; maxHeight: number } | null;
  /** Allows portalled menus to participate in the app's overlay layer order. */
  zIndex?: CSSProperties["zIndex"];
  className?: string;
  role?: "dialog" | "menu";
  ariaLabel?: string;
  onMouseEnter?: MouseEventHandler<HTMLDivElement>;
  onMouseLeave?: MouseEventHandler<HTMLDivElement>;
  children: ReactNode;
}

/**
 * Renders a toolbar popover into the nearest modal backdrop, or `document.body`,
 * so it cannot be clipped by a toolbar or dialog surface. Position is fixed to
 * the viewport and recomputed from the anchor on scroll/resize.
 */
export function ToolbarPopover({
  open,
  anchorRef,
  onClose,
  align = "left",
  gap = 7,
  placement = "bottom",
  within,
  clearOf,
  place,
  zIndex = 200,
  className,
  role = "dialog",
  ariaLabel,
  onMouseEnter,
  onMouseLeave,
  children,
}: ToolbarPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose), withinRef = useRef(within), clearOfRef = useRef(clearOf), placeRef = useRef(place);
  const restoreFocusOnCleanupRef = useRef(false);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);

  useIsomorphicLayoutEffect(() => {
    onCloseRef.current = onClose;
    withinRef.current = within;
    clearOfRef.current = clearOf;
    placeRef.current = place;
  }, [onClose, within, clearOf, place]);

  useIsomorphicLayoutEffect(() => {
    if (!open) {
      setPortalHost(null);
      return;
    }
    const nextPortalHost = anchorRef.current?.closest<HTMLElement>("[data-modal-backdrop]")
      ?? document.body;
    setPortalHost(nextPortalHost);
  }, [open, anchorRef]);

  useIsomorphicLayoutEffect(() => {
    if (!open) {
      setStyle(null);
      return;
    }
    const anchor = anchorRef.current;
    if (!anchor) return;

    const update = () => {
      // A portalled palette must stay above its menu even when it flips over the menu items.
      const layer = anchor.closest("[data-radix-menu-content]") ? "var(--z-tooltip)" : zIndex;
      const popover = popoverRef.current;
      const placed = placeRef.current?.(popover ? popover.scrollHeight + popover.offsetHeight - popover.clientHeight : 0);
      if (placed) {
        setStyle({ position: "fixed", ...placed, zIndex: layer });
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const popoverWidth = popover?.offsetWidth ?? 0;
      const popoverHeight = popover?.offsetHeight ?? 0;
      const margin = 8, part = withinRef.current?.();
      /** As far as it may go to each side, and not under a keyboard on the screen. */
      const first = { left: (part?.left ?? 0) + margin, top: (part?.top ?? 0) + margin };
      const last = { right: (part?.right ?? window.innerWidth) - margin, bottom: Math.min(part?.bottom ?? Infinity, seenHeight()) - margin };
      const above = rect.top - gap - first.top, below = last.bottom - rect.bottom - gap;
      /** The room where the popover covers nothing which should stay in sight. */
      let free = 0;
      const horizontalPlacement = placement === "left" || placement === "right";
      /** How wide it may be beside its anchor. */
      const across = Math.floor(Math.max(rect.left - first.left, last.right - rect.right) - gap);
      let top: number;
      let left: number;
      if (horizontalPlacement) {
        const preferredLeft = placement === "right" ? rect.right + gap : rect.left - gap - popoverWidth;
        const fallbackLeft = placement === "right" ? rect.left - gap - popoverWidth : rect.right + gap;
        const preferredFits = preferredLeft >= first.left && preferredLeft + popoverWidth <= last.right;
        left = preferredFits ? preferredLeft : fallbackLeft;
        left = Math.max(first.left, Math.min(left, last.right - popoverWidth));
        top = Math.max(first.top, Math.min(rect.top, last.bottom - popoverHeight));
      } else {
        const preferredTop = placement === "top" ? rect.top - gap - popoverHeight : rect.bottom + gap;
        const fallbackTop = placement === "top" ? rect.bottom + gap : rect.top - gap - popoverHeight;
        top = preferredTop >= first.top && preferredTop + popoverHeight <= last.bottom
          ? preferredTop
          : Math.max(first.top, Math.min(fallbackTop, last.bottom - popoverHeight));
        left = align === "right" ? rect.right - popoverWidth : rect.left;
        const maxLeft = last.right - popoverWidth;
        left = Math.max(first.left, Math.min(left, maxLeft));
        const clear = clearOfRef.current?.();
        if (clear) {
          const beside = [clear.right + gap, clear.left - gap - popoverWidth].filter((at) => at >= first.left && at <= maxLeft);
          const under = clear.top >= rect.bottom, near = Math.max(clear.bottom - rect.bottom, rect.top - clear.top) <= BEYOND_PX;
          const beyond = !near ? 0 : under ? last.bottom - clear.bottom - gap : clear.top - gap - first.top;
          if (!beside.length) free = Math.max(under ? above : below, beyond);
          if (left < clear.right && left + popoverWidth > clear.left && top < clear.bottom && top + popoverHeight > clear.top) {
            if (beside.length) left = beside.toSorted((a, b) => Math.abs(a - rect.left) - Math.abs(b - rect.left))[0];
            else if (popoverHeight <= beyond) top = under ? clear.bottom + gap : clear.top - gap - popoverHeight;
          }
        }
      }
      // A long list can be given this height, so that it scrolls instead of lying over its anchor.
      const room = Math.floor(horizontalPlacement ? last.bottom - first.top : free >= ENOUGH_PX ? free : Math.max(above, below));
      setStyle({ position: "fixed", top, left, zIndex: layer, "--toolbar-popover-room": `${room}px`,
        ...(horizontalPlacement && across >= WIDE_ENOUGH_PX && { "--toolbar-popover-across": `${across}px` }) } as CSSProperties);
    };

    update();
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(update);
    if (popoverRef.current) {
      resizeObserver?.observe(popoverRef.current);
    }
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
    };
  }, [open, align, gap, placement, zIndex, anchorRef, portalHost]);

  useIsomorphicLayoutEffect(() => {
    if (!open || anchorRef.current !== document.activeElement) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const popover = popoverRef.current;
      const initialFocus = popover?.querySelector<HTMLElement>("[data-popover-initial-focus]")
        ?? popover?.querySelector<HTMLElement>(POPOVER_FOCUSABLE_SELECTOR);
      initialFocus?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, anchorRef, portalHost]);

  useEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    anchor?.setAttribute("data-toolbar-popover-anchor-open", "");
    restoreFocusOnCleanupRef.current = Boolean(popoverRef.current?.contains(document.activeElement));
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      restoreFocusOnCleanupRef.current = Boolean(target && popoverRef.current?.contains(target));
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onCloseRef.current(event);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as Node | null;
      if (event.key !== "Escape" || !target) return;
      if (!popoverRef.current?.contains(target) && !anchorRef.current?.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current(event);
      anchorRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      const restoreFocus = restoreFocusOnCleanupRef.current;
      restoreFocusOnCleanupRef.current = false;
      anchor?.removeAttribute("data-toolbar-popover-anchor-open");
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      if (restoreFocus) {
        anchor?.focus({ preventScroll: true });
      }
    };
  }, [open, anchorRef]);

  const handlePopoverKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const nestedScope = target?.closest<HTMLElement>("[role='menu'], [role='dialog']");
    const scope = nestedScope && popoverRef.current?.contains(nestedScope) ? nestedScope : popoverRef.current;
    const focusable = scope ? Array.from(scope.querySelectorAll<HTMLElement>(POPOVER_FOCUSABLE_SELECTOR)) : [];
    if (focusable.length === 0) {
      return;
    }
    event.preventDefault();
    const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
    const offset = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = currentIndex >= 0
      ? (currentIndex + offset + focusable.length) % focusable.length
      : event.key === "ArrowDown" ? 0 : focusable.length - 1;
    focusable[nextIndex]?.focus({ preventScroll: true });
  };

  if (!open || typeof document === "undefined" || !portalHost) return null;

  return createPortal(
    <div
      ref={popoverRef}
      className={className}
      role={role}
      aria-label={ariaLabel}
      data-toolbar-popover=""
      data-placement={placement}
      onKeyDown={handlePopoverKeyDown}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      // Rendered off-screen for the first layout pass so it can be measured without flashing.
      style={style ?? { position: "fixed", top: -9999, left: -9999, zIndex }}
    >
      {children}
    </div>,
    portalHost,
  );
}
