"use client";

import type { ComponentPropsWithoutRef, RefObject } from "react";

import type { ShapeGalleryItem, ShapeGallerySection } from "@/components/editor/overlay-canvas/shape-gallery";
import { Icon, type IconSize } from "@/components/ui/Icon";
import { Menu, MenuContent, MenuGroup, MenuItem, MenuLabel } from "@/components/ui/Menu";

/**
 * 図形の一覧のメニュー。区分ごとに見出しを付け、絵だけのマスを並べる。
 *
 * 編集画面の「図形」と「図形の種類を変更」、ノート (Σigma Note・手書きツール) の「ほかの図形」が、どれもこれを出す。
 * iPad で違うのは、マスが指で押せる広さになることだけ (`apps/ipad/tablet.css`)。
 */
export function ShapeGalleryMenu({ open, anchorRef, label, sections, current, side, within, iconSize, onSelect, onClose }: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  label: string;
  sections: readonly ShapeGallerySection[];
  /** いま持っている道具。 */
  current?: string;
  side?: ComponentPropsWithoutRef<typeof MenuContent>["side"];
  /** 画面のうち、一覧がはみ出さない範囲。渡さなければ画面全体。 */
  within?: Element | null;
  iconSize?: IconSize;
  onSelect: (item: ShapeGalleryItem) => void;
  onClose: () => void;
}) {
  return (
    <Menu open={open} anchorRef={anchorRef} onOpenChange={onClose}>
      <MenuContent aria-label={label} className="shape-gallery" side={side} collisionBoundary={within}>
        {sections.map((section) => (
          <MenuGroup className="shape-gallery-section" key={section.id} aria-label={section.label}>
            <MenuLabel aria-hidden="true">{section.label}</MenuLabel>
            <div className="shape-gallery-grid" role="presentation">
              {section.items.map((item) => (
                <MenuItem
                  key={item.command ?? item.label}
                  title={item.label}
                  aria-label={item.label}
                  data-current={(item.command !== undefined && item.command === current) || undefined}
                  onSelect={() => onSelect(item)}
                >
                  <Icon picture={item.icon} size={iconSize} />
                </MenuItem>
              ))}
            </div>
          </MenuGroup>
        ))}
      </MenuContent>
    </Menu>
  );
}
