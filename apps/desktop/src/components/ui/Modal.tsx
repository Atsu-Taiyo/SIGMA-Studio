"use client";

import { ChevronLeft, X } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { HTMLAttributes, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "./Button";
import { wasLastInputKey } from "./last-input";
import { isComposingKeyboardEvent } from "@/lib/composing-key";
import { useT } from "@/lib/i18n/react";

import styles from "./Modal.module.css";

interface ModalFrameProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  open: boolean;
  onDismiss: () => void;
  /** `paper` は紙面の見本を載せる面 (出力する)。高さが決まっていて、開くときに縮めず、印刷では紙面だけを紙へ流す。 */
  size?: "sm" | "md" | "lg" | "xl" | "paper";
  embedded?: boolean;
  /**
   * false のときは body へ移さず、置いた場所に描く。印刷で紙面をアプリの中の位置に流す面
   * (出力する) だけが使う。背面の隔離は、面から body までの各段で面を含まない兄弟を対象にする。
   */
  portal?: boolean;
  layer?: "base" | "nested";
  /** 一時的なキー記録など、Escapeを内容側で処理する間だけfalseにする。 */
  closeOnEscape?: boolean;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  /** 面 (`role="dialog"`) の説明として読ませる要素の id。 */
  ariaDescribedBy?: string;
  surfaceClassName?: string;
  children: ReactNode;
}

const ModalTitleIdContext = createContext<string | null>(null);
interface OpenModalEntry {
  id: symbol;
  surface: HTMLDivElement;
  backdrop: HTMLDivElement;
  previouslyFocused: HTMLElement | null;
}

interface IsolationSnapshot {
  hadInert: boolean;
  inertValue: string | null;
  ariaHidden: string | null;
}

const openModalStack: OpenModalEntry[] = [];
const isolatedElements = new Map<HTMLElement, IsolationSnapshot>();
let isolationObserver: MutationObserver | null = null;
let observedScope: HTMLElement[] = [];

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[tabindex]",
].join(", ");

/** 中の部品ごと焦点を受けない所。最後の1つは、閉じた `<details>` の見出しより下。 */
const UNREACHABLE_SELECTOR = '[hidden], [inert], [aria-hidden="true"], details:not([open]) > :not(summary)';

/**
 * いま焦点を受けられる部品か。受けられない部品を面の端と数えると、Tab がそこで折り返せずに面の外へ抜ける。
 * `visibility: hidden` の部品 (「出力する」の紙面のつまみなど) と閉じた `<details>` の中は、見えなくても
 * 大きさを持ったままなので、`getClientRects` だけでは見分けられない。
 */
function isAvailableFocusTarget(element: HTMLElement): boolean {
  if (!element.isConnected || element.matches(":disabled") || element.closest(UNREACHABLE_SELECTOR)) {
    return false;
  }
  return element.getClientRects().length > 0 && !["hidden", "collapse"].includes(getComputedStyle(element).visibility);
}

/** ラジオの群で Tab が止まるのは選んである1つだけで、ほかへは矢印キーで移る。 */
function isSkippedRadio(element: HTMLElement): boolean {
  return element instanceof HTMLInputElement && element.type === "radio" && !element.checked && element.name !== ""
    && Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked'))
      .some((chosen) => chosen.name === element.name && chosen.form === element.form);
}

/** Tab で止まる部品を、DOM の順に返す。 */
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => element.tabIndex >= 0 && isAvailableFocusTarget(element) && !isSkippedRadio(element));
}

/**
 * 面を、同じ段 (`layer`) の中で見た目の下から上の順に積む。同じ段の面は z-index が同じなので、DOM で後ろにある面が
 * 手前に描かれる。body へ移す面は開いた順に body の末尾へ足されるが、置いた場所に描く面 (「出力する」) はアプリの
 * 中にあるので、先に開いた body の面より下に描かれる。開いた順に積むと、見た目で手前の面が隔離されて焦点も `Esc` も
 * 届かなくなる。DOM での位置は開いたあと変わらないので、開いたときに一度だけ比べればよい。
 */
function insertInPaintOrder(entry: OpenModalEntry): void {
  const layer = entry.backdrop.dataset.layer;
  const above = openModalStack.findIndex((other) => (
    other.backdrop.dataset.layer === layer
    && other.backdrop.isConnected
    && (entry.backdrop.compareDocumentPosition(other.backdrop) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  ));
  if (above < 0) {
    openModalStack.push(entry);
  } else {
    openModalStack.splice(above, 0, entry);
  }
}

function getTopModal(includeDisconnected = false): OpenModalEntry | undefined {
  let latestBase: OpenModalEntry | undefined;
  for (let index = openModalStack.length - 1; index >= 0; index -= 1) {
    const entry = openModalStack[index];
    if (!includeDisconnected && (!entry.surface.isConnected || !entry.backdrop.isConnected)) {
      continue;
    }
    // Match Modal.module.css: nested is above base regardless of opening order.
    // Within a layer the stack is in paint order (insertInPaintOrder), so the last entry is the one drawn on top.
    if (entry.backdrop.dataset.layer === "nested") {
      return entry;
    }
    latestBase ??= entry;
  }
  return latestBase;
}

function restoreIsolatedElement(element: HTMLElement): void {
  const snapshot = isolatedElements.get(element);
  if (!snapshot) {
    return;
  }
  if (snapshot.hadInert) {
    element.setAttribute("inert", snapshot.inertValue ?? "");
  } else {
    element.removeAttribute("inert");
  }
  if (snapshot.ariaHidden === null) {
    element.removeAttribute("aria-hidden");
  } else {
    element.setAttribute("aria-hidden", snapshot.ariaHidden);
  }
  isolatedElements.delete(element);
}

function restoreAllIsolatedElements(): void {
  for (const element of Array.from(isolatedElements.keys())) {
    restoreIsolatedElement(element);
  }
}

/** 面の背面: 面から body までの各段で、面を含まない兄弟。body へ移した面なら body のほかの子になる。 */
function getBackgroundElements(backdrop: HTMLElement): HTMLElement[] {
  const background: HTMLElement[] = [];
  for (let node: HTMLElement = backdrop; node.parentElement; node = node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling !== node && sibling instanceof HTMLElement) {
        background.push(sibling);
      }
    }
    if (node.parentElement === document.body) {
      break;
    }
  }
  return background;
}

/** 面から body までの祖先。ここへ子が足されたら、背面を隔離し直す。 */
function getIsolationScope(backdrop: HTMLElement): HTMLElement[] {
  const scope: HTMLElement[] = [];
  for (let parent = backdrop.parentElement; parent; parent = parent.parentElement) {
    scope.push(parent);
    if (parent === document.body) {
      break;
    }
  }
  return scope;
}

function observeIsolationScope(scope: HTMLElement[]): void {
  if (scope.length === observedScope.length && scope.every((element, index) => element === observedScope[index])) {
    return;
  }
  isolationObserver ??= new MutationObserver(() => syncModalIsolation());
  isolationObserver.disconnect();
  for (const element of scope) {
    isolationObserver.observe(element, { childList: true });
  }
  observedScope = scope;
}

function stopIsolationObserver(): void {
  isolationObserver?.disconnect();
  isolationObserver = null;
  observedScope = [];
}

function updateModalSemantics(topModal: OpenModalEntry | undefined): void {
  for (const entry of openModalStack) {
    if (entry.surface.isConnected) {
      entry.surface.setAttribute("aria-modal", entry === topModal ? "true" : "false");
    }
  }
}

function syncModalIsolation(): void {
  const topModal = getTopModal();
  updateModalSemantics(topModal);
  if (!topModal) {
    restoreAllIsolatedElements();
    if (openModalStack.length > 0) {
      observeIsolationScope([document.body]);
    }
    return;
  }

  const nextIsolated = new Set(getBackgroundElements(topModal.backdrop));

  for (const element of Array.from(isolatedElements.keys())) {
    if (!nextIsolated.has(element)) {
      restoreIsolatedElement(element);
    }
  }
  for (const element of nextIsolated) {
    if (!isolatedElements.has(element)) {
      isolatedElements.set(element, {
        hadInert: element.hasAttribute("inert"),
        inertValue: element.getAttribute("inert"),
        ariaHidden: element.getAttribute("aria-hidden"),
      });
    }
    element.setAttribute("inert", "");
    element.setAttribute("aria-hidden", "true");
  }
  observeIsolationScope(getIsolationScope(topModal.backdrop));
}

function focusElement(element: HTMLElement | null, options?: FocusOptions): boolean {
  if (!element || !isAvailableFocusTarget(element)) {
    return false;
  }
  element.focus({ preventScroll: true, ...options });
  return document.activeElement === element;
}

/**
 * 開いたときの焦点。本文を書いている途中にマウスで開くと、ブラウザはキーで動いた焦点とみなし、× などの
 * ボタンに焦点の輪を出す。直前の操作がポインターなら、ボタンの輪は出さない。入力欄の枠は変えない。
 */
function focusOnOpen(element: HTMLElement | null): boolean {
  const options: FocusOptions & { focusVisible?: boolean } | undefined = wasLastInputKey() || !element?.matches("button, a")
    ? undefined
    : { focusVisible: false };
  return focusElement(element, options);
}

function focusModal(entry: OpenModalEntry): boolean {
  const preferred = entry.surface.querySelector<HTMLElement>("[data-modal-initial-focus]");
  return focusOnOpen(preferred) || getFocusableElements(entry.surface).some(focusOnOpen) || focusElement(entry.surface);
}

/**
 * 戻り先がどこにも無いときは body に焦点を置く。文書で最初のボタン (ワークスペースの切り替えなど) へ移すと、
 * 続けて押した `Space` や `Enter` が、利用者の選んでいない操作を実行してしまう。
 */
function focusDocumentFallback(): void {
  const previousTabIndex = document.body.getAttribute("tabindex");
  document.body.setAttribute("tabindex", "-1");
  document.body.focus({ preventScroll: true });
  if (previousTabIndex === null) {
    document.body.removeAttribute("tabindex");
  } else {
    document.body.setAttribute("tabindex", previousTabIndex);
  }
}

/**
 * メニューの項目から開いたダイアログの戻り先を、メニューを開く前に焦点のあった所 (`target`) にする。
 * 項目はダイアログと同時に消えるので、ダイアログが開いたときの焦点 (body) は戻り先にならない。
 * `within` を含む面のうち、戻り先がまだ無い (body・消えた要素・面の中) ときだけ書き換える。
 */
export function returnModalFocusTo(within: Element, target: HTMLElement): boolean {
  for (let index = openModalStack.length - 1; index >= 0; index -= 1) {
    const entry = openModalStack[index];
    if (!entry.backdrop.contains(within)) {
      continue;
    }
    const current = entry.previouslyFocused;
    const hasReturnTarget = current !== null && current !== document.body && current.isConnected && !entry.backdrop.contains(current);
    if (hasReturnTarget || entry.backdrop.contains(target)) {
      return false;
    }
    entry.previouslyFocused = target;
    return true;
  }
  return false;
}

function subscribeToHydration(): () => void {
  return () => undefined;
}

function BodyPortal({ children }: { children: ReactNode }) {
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  return hydrated ? createPortal(children, document.body) : null;
}

/**
 * body portal、背面の操作隔離、フォーカス対象となる面、幅、影を統一する土台。
 * 見出しや本文構成はModalHeader / ModalBodyへ分け、業務フローは持たない。
 */
export function ModalFrame({
  open,
  onDismiss,
  size = "md",
  embedded = false,
  portal = true,
  layer = "base",
  closeOnEscape = true,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  surfaceClassName,
  className,
  children,
  onMouseDown,
  onPointerDown,
  ...props
}: ModalFrameProps) {
  if (!open) {
    return null;
  }

  const frame = (
    <OpenModalFrame
      onDismiss={onDismiss}
      size={size}
      embedded={embedded}
      layer={layer}
      closeOnEscape={closeOnEscape}
      ariaLabel={ariaLabel}
      ariaLabelledBy={ariaLabelledBy}
      ariaDescribedBy={ariaDescribedBy}
      surfaceClassName={surfaceClassName}
      className={className}
      onMouseDown={onMouseDown}
      onPointerDown={onPointerDown}
      {...props}
    >
      {children}
    </OpenModalFrame>
  );
  return embedded || !portal ? frame : <BodyPortal>{frame}</BodyPortal>;
}

function OpenModalFrame({
  onDismiss,
  size,
  embedded,
  layer,
  closeOnEscape,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  surfaceClassName,
  className,
  children,
  onMouseDown,
  onPointerDown,
  ...props
}: Omit<ModalFrameProps, "open">) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const stackId = useRef(Symbol("modal"));
  const onDismissRef = useRef(onDismiss);
  const closeOnEscapeRef = useRef(closeOnEscape);
  // 開いたときに焦点のあった所 (戻り先)。開発時の StrictMode は、開いた直後に effect を一度片付けて付け直す。
  // 片付けで焦点が下の面へ移るので、付け直しで測り直すと戻り先がその面 (の最初の操作) になってしまう。
  // 同じ面のあいだは、最初に測った戻り先 (と、その後に受け継いだ戻り先) を持ち越す。
  const returnFocusRef = useRef<{ element: HTMLElement | null } | null>(null);

  useEffect(() => {
    onDismissRef.current = onDismiss;
    closeOnEscapeRef.current = closeOnEscape;
  }, [closeOnEscape, onDismiss]);

  useEffect(() => {
    if (embedded) {
      return;
    }

    const modalId = stackId.current;
    const surface = surfaceRef.current;
    const backdrop = backdropRef.current;
    if (!surface || !backdrop) {
      return;
    }
    returnFocusRef.current ??= { element: document.activeElement instanceof HTMLElement ? document.activeElement : null };
    const returnFocus = returnFocusRef.current;
    const entry = {
      id: modalId,
      surface,
      backdrop,
      previouslyFocused: returnFocus.element,
    };
    insertInPaintOrder(entry);
    const topModal = getTopModal();
    if (topModal && topModal !== entry) {
      // A dialog opened behind the current one should return focus past it when both close.
      entry.previouslyFocused = topModal.previouslyFocused;
    }
    // 焦点を先に移してから背面を隔離する。隔離した直後に焦点を確かめると、大きな背面のスタイルの組み直しを
    // 待つぶん面に焦点が届くのが遅れる。置いた場所に描く面は、前の面の隔離で祖先が inert のままだと
    // 焦点を受けられないので、隔離し直してからもう一度試す。
    const focusedBeforeIsolation = topModal === entry && focusElement(surface);
    syncModalIsolation();
    if (topModal === entry && !focusedBeforeIsolation) {
      focusElement(surface);
    }

    const frame = window.requestAnimationFrame(() => {
      if (getTopModal()?.id === modalId) {
        focusModal(entry);
      }
    });

    const onDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (getTopModal()?.id !== modalId) {
        return;
      }
      if (event.key === "Escape" && closeOnEscapeRef.current) {
        // 変換中の Esc は変換の取り消し。ダイアログは閉じない。
        if (isComposingKeyboardEvent(event)) {
          return;
        }
        // The open Select handles Escape at document capture too. Let it close
        // its menu before a subsequent Escape dismisses the owning dialog.
        if (backdrop.querySelector('[data-ui-select-open="true"]')) {
          return;
        }
        const target = event.target instanceof Element ? event.target : null;
        // `data-owns-escape`: 中の部品が自分で Esc を使う所 (入力中の取り消し、図の編集面など)。
        if (target?.closest("[data-toolbar-popover], [data-toolbar-popover-anchor-open], [data-owns-escape]")) {
          return;
        }
        // 数式入力中の Escape は編集の取り消しであり、モーダルを閉じない。
        if (target?.closest("math-field")) {
          return;
        }
        event.preventDefault();
        // Dismissal can reveal another modal before its document listener runs.
        event.stopImmediatePropagation();
        onDismissRef.current();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }

      // Portalled controls owned by this modal are appended to its backdrop so
      // they can escape the surface's overflow without becoming inert. Include
      // those controls in the same focus scope as the dialog surface.
      const focusable = getFocusableElements(backdrop);
      const first = focusable[0];
      const last = focusable.at(-1);
      const activeElement = document.activeElement;
      // 送る向きに部品が残っていなければ折り返す。いまの焦点が一覧に無いとき (スクロールする面、
      // `tabindex="-1"` の部品) もあるので、端の部品と同じかどうかではなく DOM の前後で見る。
      const ahead = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
      if (!first || !last) {
        event.preventDefault();
        focusElement(surface);
      } else if (
        !activeElement
        || !backdrop.contains(activeElement)
        || !focusable.some((element) => (activeElement.compareDocumentPosition(element) & ahead) !== 0)
      ) {
        event.preventDefault();
        focusElement(event.shiftKey ? last : first);
      }
    };
    const onDocumentFocusIn = (event: FocusEvent) => {
      if (getTopModal()?.id !== modalId || backdrop.contains(event.target as Node)) {
        return;
      }
      focusModal(entry);
    };
    document.addEventListener("keydown", onDocumentKeyDown, true);
    document.addEventListener("focusin", onDocumentFocusIn, true);

    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onDocumentKeyDown, true);
      document.removeEventListener("focusin", onDocumentFocusIn, true);
      returnFocus.element = entry.previouslyFocused;
      // React may already have removed the portal when this cleanup runs.
      const wasTopModal = getTopModal(true) === entry;
      const index = openModalStack.indexOf(entry);
      if (index >= 0) {
        openModalStack.splice(index, 1);
      }
      // この面の中を戻り先にしていた面 (ここから開いた面や、その戻り先を受け継いで後ろに開いた面) は、閉じた面の
      // 戻り先を受け継ぐ。閉じた面の中のボタンはもう無いので、たどった先 (開く前の本文など) へ戻す。
      for (const other of openModalStack) {
        if (other.previouslyFocused && backdrop.contains(other.previouslyFocused)) {
          other.previouslyFocused = entry.previouslyFocused;
        }
      }
      const nextTopModal = getTopModal();
      syncModalIsolation();

      if (wasTopModal) {
        const restoredPreviousFocus = (!nextTopModal || nextTopModal.backdrop.contains(entry.previouslyFocused))
          && focusElement(entry.previouslyFocused);
        if (!restoredPreviousFocus && nextTopModal) {
          focusModal(nextTopModal);
        } else if (!restoredPreviousFocus && !nextTopModal) {
          focusDocumentFallback();
        }
      }

      if (openModalStack.length === 0) {
        stopIsolationObserver();
      }
    };
  }, [embedded]);

  const surface = (
    <div
      ref={surfaceRef}
      className={[styles.surface, surfaceClassName].filter(Boolean).join(" ")}
      data-size={size}
      data-embedded={embedded}
      role={embedded ? undefined : "dialog"}
      aria-modal={embedded ? undefined : true}
      aria-label={embedded ? undefined : ariaLabel}
      aria-labelledby={embedded || ariaLabel ? undefined : ariaLabelledBy ?? titleId}
      aria-describedby={embedded ? undefined : ariaDescribedBy}
      tabIndex={embedded ? undefined : -1}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <ModalTitleIdContext.Provider value={titleId}>{children}</ModalTitleIdContext.Provider>
    </div>
  );

  if (embedded) {
    return surface;
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    onPointerDown?.(event);
    if (!event.defaultPrevented && event.target === event.currentTarget) {
      onDismiss();
    }
  };

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    onMouseDown?.(event);
  };

  return (
    <div
      {...props}
      ref={backdropRef}
      className={[styles.backdrop, className].filter(Boolean).join(" ")}
      data-layer={layer}
      data-size={size}
      data-modal-backdrop=""
      role="presentation"
      onPointerDown={handlePointerDown}
      onMouseDown={handleMouseDown}
    >
      {surface}
    </div>
  );
}

interface ModalHeaderProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title: ReactNode;
  description?: ReactNode;
  /** 同じダイアログの中で1つ前の面へ戻る操作。見出しの左に置く (閉じる × は右)。 */
  back?: { label: string; onClick: () => void };
  onClose: () => void;
  hideCloseButton?: boolean;
  actions?: ReactNode;
  titleId?: string;
}

/**
 * ダイアログの見出し階層と、必要に応じた右上の閉じる操作を固定するヘッダー。
 * 閉じる操作を本文やフッターへ重複させないための共通境界でもある。
 */
export function ModalHeader({
  title,
  description,
  back,
  onClose,
  hideCloseButton = false,
  actions,
  titleId,
  className,
  ...props
}: ModalHeaderProps) {
  const t = useT("common");
  const contextTitleId = useContext(ModalTitleIdContext);
  const generatedTitleId = useId();
  return (
    <header {...props} className={[styles.header, className].filter(Boolean).join(" ")}>
      {back ? (
        <IconButton className={styles.back} label={back.label} tone="ghost" size="sm" onClick={back.onClick}>
          <ChevronLeft size={18} aria-hidden="true" />
        </IconButton>
      ) : null}
      <div className={styles.heading}>
        <h2 className={styles.title} id={titleId ?? contextTitleId ?? generatedTitleId}>{title}</h2>
        {description ? <p className={styles.description}>{description}</p> : null}
      </div>
      {actions || !hideCloseButton ? (
        <div className={styles.actions}>
          {actions}
          {!hideCloseButton ? (
            <IconButton className={styles.close} label={t("actions.close")} tone="ghost" size="sm" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}

/**
 * モーダル本文のスクロール領域と標準内側余白を管理する。
 * セクション間隔は本文内のStackなどへ委ねる。
 */
export function ModalBody({
  className,
  padding = "xl",
  scroll = "auto",
  onScroll,
  ...props
}: HTMLAttributes<HTMLDivElement> & { padding?: "none" | "lg" | "xl"; scroll?: "auto" | "hidden" | "visible" }) {
  // 見出しの下の線は、本文を送っている間だけ出す。
  const [scrolled, setScrolled] = useState(false);
  return (
    <div
      {...props}
      onScroll={(event) => {
        setScrolled(event.currentTarget.scrollTop > 0);
        onScroll?.(event);
      }}
      className={[styles.body, className].filter(Boolean).join(" ")}
      data-padding={padding}
      data-scroll={scroll}
      data-scrolled={scrolled || undefined}
    />
  );
}
