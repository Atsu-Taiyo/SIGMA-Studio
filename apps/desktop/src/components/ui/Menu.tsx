"use client";

import { Check, ChevronRight } from "lucide-react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentPropsWithoutRef, CSSProperties, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";

import styles from "./Menu.module.css";
import { wasLastInputKey } from "./last-input";
import { returnModalFocusTo } from "./Modal";
import { POPOVER_LAYER_PROPS, stopEscapePropagation } from "./popover-layer";

function join(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(" ");
}

// 開いたメニューの置き場所。ダイアログの中のトリガーなら、そのダイアログの背面 (フォーカスの範囲)、
// それ以外は body。Select と同じ決まりで、開くときにトリガーから決める。
const PortalHostContext = createContext<HTMLElement | null>(null);
/** 右クリックメニュー (`ContextMenu`) が、開いた所から決めた置き場所をサブメニューへ渡すためのもの。 */
export const MenuPortalHostProvider = PortalHostContext.Provider;
const TriggerRefContext = createContext<RefObject<HTMLButtonElement | null> | null>(null);

/** `anchorRef` で開いたメニューの、開いたボタンと、開く前に焦点があった所。 */
interface MenuAnchor {
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusRef: RefObject<HTMLElement | null>;
}
const MenuAnchorContext = createContext<MenuAnchor | null>(null);

/**
 * 焦点を戻す。本文 (ProseMirror) は、項目の操作で段落の見た目が変わると DOM の選択が作り直しで隣へずれる。
 * そのまま `focus()` するとずれた所をカーソルの位置として読み込むので、エディタの `focus()` で、
 * エディタが持つ選択を DOM へ書き戻す。`editor` は Tiptap が本文の要素に付ける。
 */
function focusWithSelection(target: HTMLElement) {
  const { editor } = target as HTMLElement & { editor?: { isDestroyed?: boolean; view?: { focus?: () => void } } };
  target.focus({ preventScroll: true });
  if (editor && !editor.isDestroyed) editor.view?.focus?.();
}

/**
 * 閉じたメニューの焦点の始末。焦点がメニューと一緒に消えていれば `target` へ戻す。項目の操作が焦点を別の所へ
 * 移していれば動かさず、ダイアログを開いたときは、そのダイアログを閉じたら `target` へ戻るようにする。
 */
export function restoreFocusAfterMenu(content: HTMLElement | null, target: HTMLElement | null) {
  if (!target?.isConnected) return;
  const active = document.activeElement;
  const focusLeftWithMenu = !active || active === document.body || Boolean(content?.contains(active));
  if (focusLeftWithMenu) focusWithSelection(target);
  else returnModalFocusTo(active, target);
}

// 項目の処理のために焦点を先に戻している間。外側へ出た焦点で面を閉じない (閉じるのは項目の側)。
let returningFocus = false;

function focusBeforeSelect(target: HTMLElement) {
  returningFocus = true;
  focusWithSelection(target);
  returningFocus = false;
}

/**
 * 本文を書いている途中で開いたメニューは、項目の処理を呼ぶ前に焦点を本文へ戻す。書式などの命令は、焦点のある
 * 本文のカーソルに効く。焦点がメニューにあるまま呼ぶと、本文はカーソルを失ったとみなして段落全体を選ぶ。
 */
function useSelectFromAnchor(onSelect: ((event: Event) => void) | undefined): (event: Event) => void {
  const anchored = useContext(MenuAnchorContext);
  return (event) => {
    const target = anchored?.returnFocusRef.current;
    const returned = target?.isConnected && target.isContentEditable && document.activeElement !== target;
    if (returned) focusBeforeSelect(target);
    onSelect?.(event);
    if (!returned || !event.defaultPrevented) return;
    // 閉じない項目 (チェックの切り替えなど) なら、続けて矢印キーで動けるように項目へ戻す。
    const item = event.currentTarget;
    setTimeout(() => {
      if (item instanceof HTMLElement && item.isConnected && document.activeElement === target) item.focus({ preventScroll: true });
    });
  };
}

function readAnchorStyle(anchor: HTMLElement | null): CSSProperties {
  const rect = anchor?.getBoundingClientRect();
  return { position: "fixed", left: rect?.left ?? 0, top: rect?.top ?? 0, width: rect?.width ?? 0, height: rect?.height ?? 0, pointerEvents: "none" };
}

/** 呼び出し側のボタンに重ねる見えない基準点。Radix はトリガーからしか面の位置を決められない。 */
function AnchorOverlay({ anchorRef, returnFocusRef, returnFocusToAnchor, host }: MenuAnchor & { returnFocusToAnchor: boolean; host: HTMLElement | null }) {
  const [style, setStyle] = useState<CSSProperties>(() => readAnchorStyle(null));
  useLayoutEffect(() => {
    let anchor: HTMLElement | null = null;
    const active = document.activeElement;
    returnFocusRef.current = !returnFocusToAnchor && active instanceof HTMLElement && active !== document.body ? active : anchorRef.current;
    const leave = () => {
      anchor?.removeAttribute("data-toolbar-popover-anchor-open");
      observer?.disconnect();
    };
    const update = () => {
      // 窓の幅が変わると、同じボタンが別の要素に描き直されることがある。今あるほうへ付け替え、もう無ければ動かない。
      if (!anchorRef.current?.isConnected) return;
      if (anchor !== anchorRef.current) {
        leave();
        anchor = anchorRef.current;
        // ダイアログとグラフの設定は、この印のあるボタンの Esc と焦点をメニューに譲る (`ToolbarPopover` と同じ)。
        anchor.setAttribute("data-toolbar-popover-anchor-open", "");
        observer?.observe(anchor);
      }
      setStyle(readAnchorStyle(anchor));
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      leave();
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [anchorRef, returnFocusRef, returnFocusToAnchor]);
  return createPortal(
    <MenuPrimitive.Trigger asChild>
      <span aria-hidden="true" data-menu-anchor="" style={style} />
    </MenuPrimitive.Trigger>,
    host ?? document.body,
  );
}

/**
 * アプリ内のメニュー (`role="menu"`)。Radix DropdownMenu (shadcn/ui や Orca と同じ土台) に、
 * DESIGN.md の「Menus And Popovers」の見た目を足した薄い部品。
 *
 * 矢印キーでの移動、文字入力での移動、サブメニュー、Esc で閉じて開いた元へ焦点を戻すこと、
 * 外側の操作で閉じることは Radix が持つ。項目の中身・選んだ後の処理は呼び出し側が持つ。
 *
 * 既定は `modal={false}`。アプリのほかのメニュー (ToolbarPopover) と同じく、開いている間も画面の
 * ほかの部分は読み上げ・スクロールから外さず、外側を押すとメニューが閉じてその操作もそのまま効く。
 *
 * 開くボタンは `MenuTrigger` で包む。ツールバーのように、押したときの処理・補足の吹き出し・同時に開く
 * 面の管理を呼び出し側が持つボタンは、包まずに `anchorRef` で渡して `open` と `onOpenChange` で開閉する。
 * そのときは `aria-haspopup` と `aria-expanded` もボタン側が付ける。閉じた焦点は、開く前にあった所
 * (本文を書いていたら本文、ボタンから開いたらボタン) へ戻る。
 */
export function Menu({
  children,
  onOpenChange,
  modal = false,
  anchorRef,
  returnFocusToAnchor = false,
  ...props
}: ComponentPropsWithoutRef<typeof MenuPrimitive.Root> & {
  anchorRef?: RefObject<HTMLElement | null>;
  /** `anchorRef` のとき、閉じた焦点を開く前の所ではなくボタンへ戻す。戻すと選択が変わる所 (表の罫線) で使う。 */
  returnFocusToAnchor?: boolean;
}) {
  if (anchorRef) {
    return (
      <AnchoredMenu {...props} modal={modal} anchorRef={anchorRef} returnFocusToAnchor={returnFocusToAnchor} onOpenChange={onOpenChange}>
        {children}
      </AnchoredMenu>
    );
  }
  return <TriggeredMenu {...props} modal={modal} onOpenChange={onOpenChange}>{children}</TriggeredMenu>;
}

function AnchoredMenu({
  children,
  open = false,
  anchorRef,
  returnFocusToAnchor,
  ...props
}: ComponentPropsWithoutRef<typeof MenuPrimitive.Root> & { anchorRef: RefObject<HTMLElement | null>; returnFocusToAnchor: boolean }) {
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  // 置き場所は開くたびに決め直す。決まるまでは面を作らない (作ってから移すと、焦点が外れて閉じる)。
  const [hostReady, setHostReady] = useState(false);
  useLayoutEffect(() => {
    setPortalHost(open ? anchorRef.current?.closest<HTMLElement>("[data-modal-backdrop]") ?? null : null);
    setHostReady(open);
  }, [open, anchorRef]);
  if (!open || !hostReady) return null;
  return (
    <MenuAnchorContext.Provider value={{ anchorRef, returnFocusRef }}>
      <PortalHostContext.Provider value={portalHost}>
        <MenuPrimitive.Root {...props} open>
          <AnchorOverlay anchorRef={anchorRef} returnFocusRef={returnFocusRef} returnFocusToAnchor={returnFocusToAnchor} host={portalHost} />
          {children}
        </MenuPrimitive.Root>
      </PortalHostContext.Provider>
    </MenuAnchorContext.Provider>
  );
}

function TriggeredMenu({ children, onOpenChange, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.Root>) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  return (
    <TriggerRefContext.Provider value={triggerRef}>
      <PortalHostContext.Provider value={portalHost}>
        <MenuPrimitive.Root
          {...props}
          onOpenChange={(open) => {
            if (open) setPortalHost(triggerRef.current?.closest<HTMLElement>("[data-modal-backdrop]") ?? null);
            onOpenChange?.(open);
          }}
        >
          {children}
        </MenuPrimitive.Root>
      </PortalHostContext.Provider>
    </TriggerRefContext.Provider>
  );
}

/**
 * メニューを開くボタン。既存のボタンをそのまま使うときは `asChild` で包み、ref はその子に付ける
 * (Radix が子の ref と合成する)。
 */
export function MenuTrigger(props: ComponentPropsWithoutRef<typeof MenuPrimitive.Trigger>) {
  const triggerRef = useContext(TriggerRefContext);
  return <MenuPrimitive.Trigger {...props} ref={triggerRef} />;
}

/**
 * 焦点が外へ出て閉じるのは、キーで動いたときだけにする。教材を開いた直後などは、アプリが本文へ焦点を移す。
 * それで閉じると、ちょうど押していた項目が何も起こさずに消える。外側を押したときは `onInteractOutside` が閉じる。
 */
export function keepOpenWhenAppMovesFocus(event: Event) {
  if (!wasLastInputKey()) event.preventDefault();
}

/**
 * サブメニューも、アプリが本文へ焦点を移しただけでは閉じない (起動直後に、開いた中の項目が空振りする)。
 * マウスが親のメニューのほかの項目へ移ると、焦点はメニューの中で動く。そのときは今までどおり閉じる。
 */
function keepSubmenuOpenWhenAppMovesFocus(event: Event) {
  const target = event.target;
  const movedWithinMenus = target instanceof Element && Boolean(target.closest('[role="menu"]'));
  if (!movedWithinMenus) keepOpenWhenAppMovesFocus(event);
}

function firstItem(content: HTMLElement | null): HTMLElement | null {
  return content?.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])') ?? null;
}

/**
 * `anchorRef` で開いたときの焦点。ボタンからキーで開いたら、`MenuTrigger` と同じく先頭の項目へ移す。
 * `keepFocus` なら、焦点がボタンに無いとき動かさない。
 */
function focusOpenedMenu(event: Event, anchor: HTMLElement | null, content: HTMLElement | null, keepFocus: boolean) {
  if (!anchor?.contains(document.activeElement)) {
    if (keepFocus) event.preventDefault();
    return;
  }
  // `anchorRef` のメニューは開くときに初めて作られ、Radix は開いたキーを知らないので、ここで見る。
  const first = wasLastInputKey() ? firstItem(content) : null;
  if (!first) return;
  event.preventDefault();
  first.focus({ preventScroll: true });
}

/** メニューの面。位置と画面端での反転・高さの上限は Radix (Floating UI) が決める。 */
export function MenuContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  onEscapeKeyDown,
  onInteractOutside,
  onCloseAutoFocus,
  keepFocusOutsideAnchor = false,
  ...props
}: ComponentPropsWithoutRef<typeof MenuPrimitive.Content> & {
  /** 開いたとき、焦点が開くボタンに無ければ動かさない。マウスを重ねて開くメニュー (`anchorRef`) に使う。 */
  keepFocusOutsideAnchor?: boolean;
}) {
  const portalHost = useContext(PortalHostContext);
  const anchored = useContext(MenuAnchorContext);
  const contentRef = useRef<HTMLDivElement | null>(null);
  // マウスを重ねて開いたメニューは焦点がボタンに残る。そこで ↓ を押したら先頭の項目へ入る。
  const anchorRef = anchored?.anchorRef;
  useEffect(() => {
    const anchor = anchorRef?.current;
    if (!anchor) return;
    const enter = (event: KeyboardEvent) => {
      const first = event.key === "ArrowDown" ? firstItem(contentRef.current) : null;
      if (!first) return;
      event.preventDefault();
      first.focus({ preventScroll: true });
    };
    anchor.addEventListener("keydown", enter);
    return () => anchor.removeEventListener("keydown", enter);
  }, [anchorRef]);
  // Radix の `Menu` の面は `onOpenAutoFocus` を受け取るが、型には出していない (react-menu の
  // MenuContentImplPrivateProps)。効いていることは `Menu.test.tsx` が見る。
  const anchoredProps: object | null = anchored ? {
    onOpenAutoFocus: (event: Event) => focusOpenedMenu(event, anchored.anchorRef.current, contentRef.current, keepFocusOutsideAnchor),
  } : null;
  return (
    <MenuPrimitive.Portal container={portalHost ?? undefined}>
      <MenuPrimitive.Content
        // 見えない基準点は名前を持たないので、`anchorRef` で開いたメニューの名前は `aria-label` で付ける。
        {...(anchored ? { align: "start", "aria-labelledby": undefined } as const : null)}
        {...anchoredProps}
        {...props}
        ref={contentRef}
        onFocusOutside={keepOpenWhenAppMovesFocus}
        onInteractOutside={(event) => {
          if (returningFocus) {
            event.preventDefault();
            return;
          }
          onInteractOutside?.(event);
          // 開いたボタンを押し直したときは、ボタンの側が閉じる。ここでも閉じると、続くクリックで開き直す。
          if (event.target instanceof Node && anchored?.anchorRef.current?.contains(event.target)) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (!anchored || event.defaultPrevented) return;
          event.preventDefault();
          restoreFocusAfterMenu(contentRef.current, anchored.returnFocusRef.current);
        }}
        {...POPOVER_LAYER_PROPS}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={join("ui-menu", styles.content, className)}
        onEscapeKeyDown={stopEscapePropagation(onEscapeKeyDown)}
      />
    </MenuPrimitive.Portal>
  );
}

interface MenuItemFace {
  /** 文言の前のアイコン (16px)。読み上げない。 */
  icon?: ReactNode;
  /** 末尾の、この操作のキーや印。読み上げない。 */
  shortcut?: ReactNode;
}

function ItemFace({ icon, shortcut, children }: MenuItemFace & { children?: ReactNode }) {
  if (!icon && !shortcut) return children;
  return (
    <>
      {icon && <span className={styles.icon} aria-hidden="true">{icon}</span>}
      <span className={styles.text}>{children}</span>
      {typeof shortcut === "string" && shortcut !== "" && <kbd className={styles.shortcut} aria-hidden="true">{shortcut}</kbd>}
      {typeof shortcut !== "string" && shortcut && <span className={styles.shortcut} aria-hidden="true">{shortcut}</span>}
    </>
  );
}

/** 項目。`danger` は削除などの取り消しにくい操作で、はじめから赤で示す。 */
export function MenuItem({
  icon,
  shortcut,
  danger = false,
  className,
  children,
  onSelect,
  ...props
}: ComponentPropsWithoutRef<typeof MenuPrimitive.Item> & MenuItemFace & { danger?: boolean }) {
  const select = useSelectFromAnchor(onSelect);
  return (
    <MenuPrimitive.Item {...props} onSelect={select} className={join(styles.item, danger && styles.danger, className)}>
      <ItemFace icon={icon} shortcut={shortcut}>{children}</ItemFace>
    </MenuPrimitive.Item>
  );
}

export const MenuGroup = MenuPrimitive.Group;
export const MenuRadioGroup = MenuPrimitive.RadioGroup;

/** 排他の選択肢 (`role="menuitemradio"`)。選択中は末尾にチェックを出す。 */
export function MenuRadioItem({ icon, className, children, onSelect, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.RadioItem> & Pick<MenuItemFace, "icon">) {
  const select = useSelectFromAnchor(onSelect);
  return (
    <MenuPrimitive.RadioItem {...props} onSelect={select} className={join(styles.item, className)}>
      <ItemFace icon={icon}>{children}</ItemFace>
      <MenuPrimitive.ItemIndicator className={styles.indicator}>
        <Check size={14} aria-hidden="true" />
      </MenuPrimitive.ItemIndicator>
    </MenuPrimitive.RadioItem>
  );
}

/** 切り替えの選択肢 (`role="menuitemcheckbox"`)。オンのときは末尾にチェックを出す。 */
export function MenuCheckboxItem({ icon, className, children, onSelect, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.CheckboxItem> & Pick<MenuItemFace, "icon">) {
  const select = useSelectFromAnchor(onSelect);
  return (
    <MenuPrimitive.CheckboxItem {...props} onSelect={select} className={join(styles.item, className)}>
      <ItemFace icon={icon}>{children}</ItemFace>
      <MenuPrimitive.ItemIndicator className={styles.indicator}>
        <Check size={14} aria-hidden="true" />
      </MenuPrimitive.ItemIndicator>
    </MenuPrimitive.CheckboxItem>
  );
}

export function MenuLabel({ className, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.Label>) {
  return <MenuPrimitive.Label {...props} className={join(styles.label, className)} />;
}

export function MenuSeparator({ className, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator {...props} className={join(styles.separator, className)} />;
}

export const MenuSub = MenuPrimitive.Sub;

/** サブメニューを開く項目。→ キー・ホバー・クリックで開き、末尾に `ChevronRight` を出す。 */
export function MenuSubTrigger({ icon, className, children, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.SubTrigger> & Pick<MenuItemFace, "icon">) {
  return (
    <MenuPrimitive.SubTrigger {...props} className={join(styles.item, styles.subTrigger, className)}>
      <ItemFace icon={icon}>{children}</ItemFace>
      <ChevronRight className={styles.subChevron} size={14} aria-hidden="true" />
    </MenuPrimitive.SubTrigger>
  );
}

export function MenuSubContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  onEscapeKeyDown,
  ...props
}: ComponentPropsWithoutRef<typeof MenuPrimitive.SubContent>) {
  const portalHost = useContext(PortalHostContext);
  return (
    <MenuPrimitive.Portal container={portalHost ?? undefined}>
      <MenuPrimitive.SubContent
        {...props}
        {...POPOVER_LAYER_PROPS}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={join("ui-menu", styles.content, className)}
        onFocusOutside={keepSubmenuOpenWhenAppMovesFocus}
        onEscapeKeyDown={stopEscapePropagation(onEscapeKeyDown)}
      />
    </MenuPrimitive.Portal>
  );
}
