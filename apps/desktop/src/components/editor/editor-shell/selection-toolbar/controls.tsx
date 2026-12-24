"use client";

import { createContext, useCallback, useContext, useState, type ReactNode, type RefObject } from "react";

import { Menu, MenuContent } from "@/components/ui/Menu";
import { ToolbarPopover } from "@/components/editor/ToolbarPopover";
import {
  EditorToolbarColorButton,
  EditorToolbarIconButton,
} from "@/components/editor/EditorToolbar";
import { ColorPalette } from "@/components/editor/ColorPalette";

/** 選択バーで同時に開けるメニューは 1 つ。開いているメニューの識別子だけを持つ。 */
export function useToolbarMenus<Id extends string>() {
  const [openId, setOpenId] = useState<Id | null>(null);
  const toggle = useCallback((id: Id) => setOpenId((current) => (current === id ? null : id)), []);
  const close = useCallback((id?: Id) => setOpenId((current) => (id === undefined || current === id ? null : current)), []);
  return { openId, toggle, close };
}

export const TOOLBAR_ICON_SIZE = 16;

/**
 * 選択の操作を並べる所の都合。既定は PC のカードで、`null` のまま使う。
 * iPad の帯 (`notebook/SelectionBar`) は図形のそばに出て、指で押す。開く面は、帯から見て図形と反対の `side` に出し、
 * そこに入らないときも、選んだもの (`clearOf`) を隠さない。名前の吹き出しは iPad の側 (`notebook/ToolHints`) が出し、
 * 検索欄へ焦点を移してキーボードを出すこともしない。文字を書いている間の帯 (`notebook/TextIsland`) は `keepFocus` で、
 * 一覧を開いても焦点を本文に残す。移すとキーボードが閉じる。
 */
export const TouchTools = createContext<{ side: "top" | "bottom"; clearOf: () => DOMRect; keepFocus?: boolean } | null>(null);

/** アイコンだけのボタン。ラベルは読み上げとツールチップに使う。 */
export function ToolIconButton({
  label,
  active = false,
  disabled = false,
  disabledReason,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <EditorToolbarIconButton
      className="selection-toolbar-button"
      active={active}
      danger={danger}
      disabledReason={disabledReason}
      title={label}
      aria-label={label}
      aria-pressed={active || undefined}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {children}
    </EditorToolbarIconButton>
  );
}

/** アイコン + 文字のボタン。「トリミング」のように、何が起きるかを言葉で示したい操作用。 */
export function ToolLabelButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <EditorToolbarIconButton
      className="selection-toolbar-button selection-toolbar-labeled"
      withText
      title={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {children}
      <span>{label}</span>
    </EditorToolbarIconButton>
  );
}

/** 色を選ぶボタンとパレット。`allowTransparent` のときは「なし」が選べる。 */
export function ToolColorMenu({
  disabledReason,
  id,
  openId,
  onToggle,
  onClose,
  buttonRef,
  label,
  icon,
  swatch,
  disabled = false,
  palette,
}: {
  id: string;
  openId: string | null;
  onToggle: (id: string) => void;
  onClose: (id: string) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  label: string;
  icon: ReactNode;
  /** ボタンの下に敷く現在色の帯。 */
  swatch?: string | null;
  disabled?: boolean;
  disabledReason?: string;
  palette: (props: { close: () => void }) => ReactNode;
}) {
  const open = openId === id && !disabled;
  const touch = useContext(TouchTools);
  return (
    <div className="shape-menu-anchor">
      <EditorToolbarColorButton
        buttonRef={buttonRef}
        className="selection-toolbar-button"
        // 現在の色は自前の帯で見せる。上部ツールバーの色ボタンが持つ currentColor の帯は使わない。
        text
        active={open}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabledReason={disabledReason}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          onToggle(id);
        }}
      >
        {icon}
        {swatch !== undefined && (
          <span
            aria-hidden="true"
            className="toolbar-icon-color-stripe"
            style={{ backgroundColor: swatch ?? "transparent" }}
          />
        )}
      </EditorToolbarColorButton>
      <ToolbarPopover
        open={open}
        anchorRef={buttonRef}
        onClose={() => onClose(id)}
        className="color-popover"
        ariaLabel={label}
        placement={touch?.side ?? "top"}
        clearOf={touch?.clearOf}
      >
        {open && palette({ close: () => onClose(id) })}
      </ToolbarPopover>
    </div>
  );
}

/** 一覧から選ぶメニュー (ドロップダウン)。中身は呼び出し側が決める。 */
export function ToolMenu({
  id,
  openId,
  onClose,
  buttonRef,
  className,
  ariaLabel,
  children,
}: {
  id: string;
  openId: string | null;
  onClose: (id: string) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  className?: string;
  ariaLabel: string;
  children: ReactNode;
}) {
  const touch = useContext(TouchTools);
  return (
    <Menu open={openId === id} anchorRef={buttonRef} onOpenChange={() => onClose(id)}>
      <MenuContent aria-label={ariaLabel} className={className} side={touch?.side ?? "top"} keepFocusOutsideAnchor={touch?.keepFocus}>{children}</MenuContent>
    </Menu>
  );
}

/** 選択バーのボタンから開く、メニューではない面 (スライダー・検索欄・段のついた設定)。 */
export function ToolPopover({
  id,
  openId,
  onClose,
  buttonRef,
  className = "shape-menu",
  role = "dialog",
  ariaLabel,
  children,
}: {
  id: string;
  openId: string | null;
  onClose: (id: string) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  className?: string;
  role?: "menu" | "dialog";
  ariaLabel: string;
  children: ReactNode;
}) {
  const open = openId === id;
  const touch = useContext(TouchTools);
  return (
    <ToolbarPopover
      open={open}
      anchorRef={buttonRef}
      onClose={() => onClose(id)}
      className={className}
      role={role}
      ariaLabel={ariaLabel}
      placement={touch?.side ?? "top"}
      clearOf={touch?.clearOf}
    >
      {open && children}
    </ToolbarPopover>
  );
}

export function ToolDivider() {
  return <span className="selection-action-divider" aria-hidden="true" />;
}

export { ColorPalette };
