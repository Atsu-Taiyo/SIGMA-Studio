"use client";
import { type LayoutSectionNode } from "@/features/document";
import { type PageBreakMarkerKind } from "@/features/text-editing";
import { useT } from "@/lib/i18n/react";
import {
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/ContextMenu";
import { Columns3,Copy,CornerDownRight,Heading,PackagePlus,ScanLine,Settings2,Trash2 } from "lucide-react";
import { getLayoutSectionColumnCount } from "./render-units";

/**
 * Whether a manual break at this spot is a column break (改段) rather than a page break
 * (改ページ): either the whole page uses multi-column flow, or the block sits inside a local
 * (段組) layoutSection with more than one column. Shared by the body and problem context menus
 * so their item labels always agree with what `getColumnBreakBeforeBlockIdForContextMenu` /
 * the on-canvas marker actually do.
 */
export function resolveContextMenuBreaksToColumn(isColumnFlow: boolean, layoutSection: LayoutSectionNode | null): boolean {
  return isColumnFlow || (!!layoutSection && getLayoutSectionColumnCount(layoutSection) > 1);
}

/** 段組の中かどうかで区切りの**種別**を決める (表示文言は描画側が作る)。 */
export function resolvePageBreakMarkerKind(isColumnBreak: boolean): PageBreakMarkerKind {
  return isColumnBreak ? "columnBreak" : "pageBreak";
}

/**
 * Block-scoped menu items shared by the body ("本文操作") and problem ("問題操作") context
 * menus: "ここを段組にする" / "段組を変更"+"段組を解除" / block-scoped "素材に追加" / the
 * 改ページ・改段 挿入・解除 pair. The problem menu renders this only when its target is a
 * concrete block inside prompt/hints/solution (not `lead`, and not the problem-wide actions
 * like copying the whole problem or saving it as a material).
 */
export function BlockContextMenuItems({
  targetBlockId,
  selectionBlockIds,
  layoutSection,
  canWrapInColumns,
  canEditColumns,
  breakKind,
  showInsertBreak,
  showRemoveBreak,
  onWrapBlockInColumns,
  onUnwrapColumns,
  onColumnCountChange,
  onColumnRuleSettings,
  onMaterialSaveRequest,
  onSelectionMaterialSaveRequest,
  boxId,
  onBoxTitleEditRequest,
  onBoxSettingsRequest,
  onBoxCopy,
  onBoxUnwrap,
  onBoxDelete,
  onInsertBreak,
  onRemoveBreak,
  onClose,
}: {
  targetBlockId: string;
  selectionBlockIds: string[];
  layoutSection: LayoutSectionNode | null;
  canWrapInColumns: boolean;
  canEditColumns: boolean;
  /**
   * 区切りの**種別**。表示文言を型の判別子にすると、訳した瞬間に型が変わって
   * 分岐が壊れる (`page-break-gap-extension.ts` で実際に起きていた形)。
   * 文言はメニュー側が種別から作る。
   */
  breakKind: PageBreakMarkerKind;
  showInsertBreak: boolean;
  showRemoveBreak: boolean;
  onWrapBlockInColumns?: (blockIds: string[], columnCount: number) => void;
  onUnwrapColumns?: (sectionId: string) => void;
  onColumnCountChange: (sectionId: string, columnCount: number) => void;
  onColumnRuleSettings: (sectionId: string, blockId: string) => void;
  onMaterialSaveRequest?: (targetBlockId?: string | null) => void;
  onSelectionMaterialSaveRequest?: (blockIds: string[]) => void;
  boxId?: string | null;
  onBoxTitleEditRequest?: (boxId: string) => void;
  onBoxSettingsRequest?: (boxId: string) => void;
  onBoxCopy?: (boxId: string) => void;
  onBoxUnwrap?: (boxId: string) => void;
  onBoxDelete?: (boxId: string) => void;
  onInsertBreak: () => void;
  onRemoveBreak: () => void;
  onClose: () => void;
}) {
  const tEditor = useT("editor");
  const tSettings = useT("settings");
  // 「改ページ」「改段」は本文編集面の語彙 (`editor` namespace)。
  const breakLabel = breakKind === "columnBreak"
    ? tEditor("pagination.columnBreak")
    : tEditor("pagination.pageBreak");
  const layoutSectionColumnCount = layoutSection ? getLayoutSectionColumnCount(layoutSection) : 1;

  return (
    <>
      {canWrapInColumns && (
        <ContextMenuSub>
          <ContextMenuSubTrigger icon={<Columns3 size={15} />}>
            {tEditor(selectionBlockIds.length > 1 ? "pageMenu.wrapSelectionInColumns" : "pageMenu.wrapInColumns")}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="page-context-menu-submenu-panel" aria-labelledby={undefined} aria-label={tEditor("pageMenu.columns")}>
            {[2, 3, 4].map((columnCount) => (
              <ContextMenuItem
                key={columnCount}
                onSelect={() => {
                  onWrapBlockInColumns?.(
                    selectionBlockIds.length > 0 ? selectionBlockIds : [targetBlockId],
                    columnCount,
                  );
                  onClose();
                }}
              >
                {tEditor("block.columns", { replace: { columns: columnCount } })}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
      {canEditColumns && layoutSection && (
        <>
          <ContextMenuItem icon={<Settings2 size={15} />} onSelect={() => { onColumnRuleSettings(layoutSection.id, targetBlockId); onClose(); }}>
            {tSettings("columnRule.title")}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger icon={<Columns3 size={15} />}>{tEditor("pageMenu.changeColumns")}</ContextMenuSubTrigger>
            <ContextMenuSubContent className="page-context-menu-submenu-panel" aria-labelledby={undefined} aria-label={tEditor("pageMenu.changeColumns")}>
              <ContextMenuRadioGroup
                value={String(layoutSectionColumnCount)}
                onValueChange={(value) => {
                  onColumnCountChange(layoutSection.id, Number(value));
                  onClose();
                }}
              >
                {[2, 3, 4].map((columnCount) => (
                  <ContextMenuRadioItem key={columnCount} value={String(columnCount)}>
                    {tEditor("block.columns", { replace: { columns: columnCount } })}
                  </ContextMenuRadioItem>
                ))}
              </ContextMenuRadioGroup>
            </ContextMenuSubContent>
          </ContextMenuSub>
          {onUnwrapColumns && (
            <ContextMenuItem
              icon={<Columns3 size={15} />}
              onSelect={() => {
                onUnwrapColumns(layoutSection.id);
                onClose();
              }}
            >
              {tEditor("pageMenu.unwrapColumns")}
            </ContextMenuItem>
          )}
        </>
      )}
      {boxId && onBoxTitleEditRequest && (
        <ContextMenuItem
          icon={<Heading size={15} />}
          onSelect={() => {
            onBoxTitleEditRequest(boxId);
            onClose();
          }}
        >
          {tEditor("pageMenu.boxEditTitle")}
        </ContextMenuItem>
      )}
      {boxId && onBoxSettingsRequest && (
        <ContextMenuItem
          icon={<Settings2 size={15} />}
          onSelect={() => {
            onBoxSettingsRequest(boxId);
            onClose();
          }}
        >
          {tEditor("pageMenu.boxSettings")}
        </ContextMenuItem>
      )}
      {boxId && onBoxCopy && (
        <ContextMenuItem
          icon={<Copy size={15} />}
          onSelect={() => {
            onBoxCopy(boxId);
            onClose();
          }}
        >
          {tEditor("pageMenu.boxCopy")}
        </ContextMenuItem>
      )}
      {boxId && onBoxUnwrap && (
        <ContextMenuItem
          icon={<ScanLine size={15} />}
          onSelect={() => {
            onBoxUnwrap(boxId);
            onClose();
          }}
        >
          {tEditor("pageMenu.boxUnwrap")}
        </ContextMenuItem>
      )}
      {boxId && onBoxDelete && (
        <ContextMenuItem
          danger
          icon={<Trash2 size={15} />}
          onSelect={() => {
            onBoxDelete(boxId);
            onClose();
          }}
        >
          {tEditor("pageMenu.boxDelete")}
        </ContextMenuItem>
      )}
      {(selectionBlockIds.length > 1 && onSelectionMaterialSaveRequest) || onMaterialSaveRequest ? (
        <ContextMenuItem
          icon={<PackagePlus size={15} />}
          onSelect={() => {
            if (selectionBlockIds.length > 1 && onSelectionMaterialSaveRequest) {
              onSelectionMaterialSaveRequest(selectionBlockIds);
            } else {
              onMaterialSaveRequest?.(targetBlockId);
            }
            onClose();
          }}
        >
          {tEditor(selectionBlockIds.length > 1 && onSelectionMaterialSaveRequest ? "pageMenu.saveSelectionAsMaterial" : "pageMenu.saveAsMaterial")}
        </ContextMenuItem>
      ) : null}
      {showInsertBreak && (
        <ContextMenuItem icon={<CornerDownRight size={15} />} onSelect={onInsertBreak}>
          {tEditor("pagination.insertBreak", { kind: breakLabel })}
        </ContextMenuItem>
      )}
      {showRemoveBreak && (
        <ContextMenuItem icon={<CornerDownRight size={15} />} onSelect={onRemoveBreak}>
          {tEditor("pagination.removeBreak", { kind: breakLabel })}
        </ContextMenuItem>
      )}
    </>
  );
}
