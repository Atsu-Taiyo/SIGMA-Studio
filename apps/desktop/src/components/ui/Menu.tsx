"use client";

import { Check, ChevronRight } from "lucide-react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { createContext, useContext, useRef, useState } from "react";
import type { ComponentPropsWithoutRef, RefObject } from "react";

import styles from "./Menu.module.css";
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

/**
 * アプリ内のメニュー (`role="menu"`)。Radix DropdownMenu (shadcn/ui や Orca と同じ土台) に、
 * DESIGN.md の「Menus And Popovers」の見た目を足した薄い部品。
 *
 * 矢印キーでの移動、文字入力での移動、サブメニュー、Esc で閉じて開いた元へ焦点を戻すこと、
 * 外側の操作で閉じることは Radix が持つ。項目の中身・選んだ後の処理は呼び出し側が持つ。
 *
 * 既定は `modal={false}`。アプリのほかのメニュー (ToolbarPopover) と同じく、開いている間も画面の
 * ほかの部分は読み上げ・スクロールから外さず、外側を押すとメニューが閉じてその操作もそのまま効く。
 */
export function Menu({ children, onOpenChange, modal = false, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.Root>) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  return (
    <TriggerRefContext.Provider value={triggerRef}>
      <PortalHostContext.Provider value={portalHost}>
        <MenuPrimitive.Root
          {...props}
          modal={modal}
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

/** メニューの面。位置と画面端での反転・高さの上限は Radix (Floating UI) が決める。 */
export function MenuContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  onEscapeKeyDown,
  ...props
}: ComponentPropsWithoutRef<typeof MenuPrimitive.Content>) {
  const portalHost = useContext(PortalHostContext);
  return (
    <MenuPrimitive.Portal container={portalHost ?? undefined}>
      <MenuPrimitive.Content
        {...props}
        {...POPOVER_LAYER_PROPS}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={join("ui-menu", styles.content, className)}
        onEscapeKeyDown={stopEscapePropagation(onEscapeKeyDown)}
      />
    </MenuPrimitive.Portal>
  );
}

export function MenuItem({ className, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.Item>) {
  return <MenuPrimitive.Item {...props} className={join(styles.item, className)} />;
}

export const MenuGroup = MenuPrimitive.Group;
export const MenuRadioGroup = MenuPrimitive.RadioGroup;

/** 排他の選択肢 (`role="menuitemradio"`)。選択中は末尾にチェックを出す。 */
export function MenuRadioItem({ className, children, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.RadioItem>) {
  return (
    <MenuPrimitive.RadioItem {...props} className={join(styles.item, className)}>
      {children}
      <MenuPrimitive.ItemIndicator className={styles.indicator}>
        <Check size={13} aria-hidden="true" />
      </MenuPrimitive.ItemIndicator>
    </MenuPrimitive.RadioItem>
  );
}

/** 切り替えの選択肢 (`role="menuitemcheckbox"`)。オンのときは末尾にチェックを出す。 */
export function MenuCheckboxItem({ className, children, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.CheckboxItem>) {
  return (
    <MenuPrimitive.CheckboxItem {...props} className={join(styles.item, className)}>
      {children}
      <MenuPrimitive.ItemIndicator className={styles.indicator}>
        <Check size={13} aria-hidden="true" />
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
export function MenuSubTrigger({ className, children, ...props }: ComponentPropsWithoutRef<typeof MenuPrimitive.SubTrigger>) {
  return (
    <MenuPrimitive.SubTrigger {...props} className={join(styles.item, styles.subTrigger, className)}>
      {children}
      <ChevronRight className={styles.subChevron} size={13} aria-hidden="true" />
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
        onEscapeKeyDown={stopEscapePropagation(onEscapeKeyDown)}
      />
    </MenuPrimitive.Portal>
  );
}
