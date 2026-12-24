"use client";

import { useRef, useState } from "react";

import { EditorToolbarMenuButton } from "@/components/editor/EditorToolbar";
import { Icon, type IconSize } from "@/components/ui/Icon";
import { buildShapeTypeChangeSections } from "@/components/editor/overlay-canvas/shape-gallery";
import { isShapeTypeChangeCommand, type ShapeTypeChangeCommand } from "@/components/editor/overlay-canvas/shape-type-change";
import { ShapeGalleryMenu } from "@/components/editor/shape-gallery-menu";
import { useT } from "@/lib/i18n/react";

/**
 * 選んだ図形の種類を変える (四角→円、直線→矢印など) ボタンとメニュー。
 *
 * 上部ツールバー・リボン・選択バーで同じアイコン・同じ一覧を使うための共有部品。
 * `open` を渡すと呼び出し側が開閉を持ち (選択バーは同時に1つのメニューだけ開く)、
 * 渡さなければ自分で持つ (クロームは描画関数で state を持てないため)。
 */
export function ShapeTypeMenuButton({
  disabled = false,
  open: controlledOpen,
  onToggle,
  onSelect,
  placement,
  iconSize = 18,
  className,
}: {
  disabled?: boolean;
  open?: boolean;
  onToggle?: () => void;
  onSelect: (command: ShapeTypeChangeCommand) => void;
  placement?: "bottom" | "top";
  iconSize?: IconSize;
  className?: string;
}) {
  const t = useT("shape");
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = controlledOpen !== undefined;
  const open = !disabled && (controlled ? controlledOpen : ownOpen);
  const label = t("menu.changeShapeType");
  const close = () => {
    if (controlled) {
      if (open) onToggle?.();
    } else {
      setOwnOpen(false);
    }
  };

  return (
    <div className="shape-menu-anchor">
      <EditorToolbarMenuButton
        buttonRef={buttonRef}
        className={className}
        active={open}
        tooltip={{ label }}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          if (controlled) {
            onToggle?.();
          } else {
            setOwnOpen((current) => !current);
          }
        }}
      >
        <Icon name="shape" size={iconSize} />
      </EditorToolbarMenuButton>
      <ShapeGalleryMenu
        open={open}
        anchorRef={buttonRef}
        label={label}
        sections={buildShapeTypeChangeSections(t)}
        side={placement}
        onSelect={({ command }) => {
          if (command && isShapeTypeChangeCommand(command)) onSelect(command);
        }}
        onClose={close}
      />
    </div>
  );
}
