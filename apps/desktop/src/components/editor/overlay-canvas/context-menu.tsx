"use client";
import {
  type OverlayAlignAction,
  type OverlayDistributeAxis,
  type OverlayFlipAxis
} from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import {
  AlignHorizontalDistributeCenter,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignVerticalDistributeCenter,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  BringToFront,
  ChartColumnBig, Copy,
  Crop,
  Crosshair,
  FileDown,
  FlipHorizontal2,
  FlipVertical2,
  Group,
  Layers,
  Maximize2,
  MoveDown,
  MoveUp,
  PackagePlus,
  PaintBucket,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SendToBack,
  Settings2,
  Shapes,
  Trash2,
  Ungroup
} from "lucide-react";
import { useState } from "react";
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/ContextMenu";
import { type OverlayArrangeAction } from "./reorder-shapes";
import { buildShapeTypeChangeSections } from "./shape-gallery";
import {
  isShapeTypeChangeCommand,
  type ShapeTypeChangeCommand
} from "./shape-type-change";

export function OverlayShapeContextMenu({
  x,
  y,
  canGroup,
  canUngroup,
  canAlign,
  canDistribute,
  canChangeShapeType,
  imageHasCrop,
  imageEditable,
  imageOpacity,
  graphEditable,
  graphCanFill,
  graph3dEditable,
  onChartSettings,
  onCreateChartFromTable,
  onGraphSettings,
  onGraph3DSettings,
  onGraphCrop,
  onGraphOriginPick,
  onGraphFillPick,
  onImageCrop,
  onImageReplace,
  onImageResetCrop,
  onImageNaturalSize,
  onSvgConvert,
  onImageOpacityChange,
  onDuplicate,
  onDelete,
  onGroup,
  onUngroup,
  arrangeShortcutLabels,
  onArrange,
  onTransform,
  onAlign,
  onDistribute,
  onChangeShapeType,
  onSaveAsMaterial,
  onExportPdf,
  onPlacement,
  onClose,
}: {
  x: number;
  y: number;
  canGroup: boolean;
  canUngroup: boolean;
  canAlign: boolean;
  canDistribute: boolean;
  canChangeShapeType: boolean;
  imageHasCrop: boolean;
  imageEditable: boolean;
  imageOpacity: number;
  graphEditable: boolean;
  graphCanFill: boolean;
  graph3dEditable: boolean;
  onChartSettings?: () => void;
  onCreateChartFromTable?: () => void;
  onGraphSettings?: () => void;
  onGraph3DSettings?: () => void;
  onGraphCrop?: () => void;
  onGraphOriginPick?: () => void;
  onGraphFillPick?: () => void;
  onImageCrop?: () => void;
  onImageReplace?: () => void;
  onImageResetCrop?: () => void;
  onImageNaturalSize?: () => void;
  onSvgConvert?: () => void;
  onImageOpacityChange?: (opacity: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  arrangeShortcutLabels?: Partial<Record<OverlayArrangeAction, string>>;
  onArrange: (action: OverlayArrangeAction) => void;
  onTransform: (action: "rotateClockwise" | "rotateCounterclockwise" | OverlayFlipAxis) => void;
  onAlign: (action: OverlayAlignAction) => void;
  onDistribute: (axis: OverlayDistributeAxis) => void;
  onChangeShapeType: (command: ShapeTypeChangeCommand) => void;
  onSaveAsMaterial?: () => void;
  onExportPdf?: () => void;
  onPlacement?: () => void;
  onClose: () => void;
}) {
  const tShape = useT("shape");
  // 並び替えの4語だけリボンと共有する (`chrome.shapeStyle.arrange.*` が唯一の出典)。
  const tChrome = useT("chrome");
  const [shapeTypePickerOpen, setShapeTypePickerOpen] = useState(false);
  const separator = <ContextMenuSeparator />;
  return (
    <ContextMenu className="overlay-shape-context-menu" point={{ x, y }} onClose={onClose}>
      {onCreateChartFromTable && (
        <>
          <ContextMenuItem icon={<ChartColumnBig size={14} />} onSelect={onCreateChartFromTable}>
            {tShape("table.createChart")}
          </ContextMenuItem>
          {separator}
        </>
      )}
      {onChartSettings && (
        <>
          <ContextMenuItem icon={<Settings2 size={14} />} onSelect={onChartSettings}>
            {tShape("chartPanel.title")}
          </ContextMenuItem>
          {separator}
        </>
      )}
      {onGraphSettings && onGraphCrop && onGraphOriginPick && onGraphFillPick && (
        <>
          <ContextMenuItem icon={<Settings2 size={14} />} disabled={!graphEditable} onSelect={onGraphSettings}>{tShape("menu.graphSettings")}</ContextMenuItem>
          <ContextMenuItem icon={<Crop size={14} />} disabled={!graphEditable} onSelect={onGraphCrop}>{tShape("graph.trim")}</ContextMenuItem>
          <ContextMenuItem icon={<Crosshair size={14} />} disabled={!graphEditable} onSelect={onGraphOriginPick}>{tShape("graph.pickOrigin")}</ContextMenuItem>
          <ContextMenuItem icon={<PaintBucket size={14} />} disabled={!graphEditable || !graphCanFill} onSelect={onGraphFillPick}>{tShape("graph.fillArea")}</ContextMenuItem>
          {separator}
        </>
      )}
      {onGraph3DSettings && (
        <>
          <ContextMenuItem icon={<Settings2 size={14} />} disabled={!graph3dEditable} onSelect={onGraph3DSettings}>{tShape("graph3d.menuSettings")}</ContextMenuItem>
          {separator}
        </>
      )}
      {onImageCrop && onImageReplace && onImageResetCrop && onImageNaturalSize && onImageOpacityChange && (
        <>
          {onSvgConvert && <ContextMenuItem icon={<Shapes size={14} />} disabled={!imageEditable} onSelect={onSvgConvert}>{tShape("menu.svgConvert")}</ContextMenuItem>}
          <ContextMenuItem icon={<Crop size={14} />} disabled={!imageEditable} onSelect={onImageCrop}>{tShape("menu.imageCrop")}</ContextMenuItem>
          <ContextMenuItem icon={<RefreshCw size={14} />} disabled={!imageEditable} onSelect={onImageReplace}>{tShape("menu.imageReplace")}</ContextMenuItem>
          <ContextMenuItem icon={<RotateCcw size={14} />} disabled={!imageEditable || !imageHasCrop} onSelect={onImageResetCrop}>{tShape("menu.imageResetCrop")}</ContextMenuItem>
          <ContextMenuItem icon={<Maximize2 size={14} />} disabled={!imageEditable} onSelect={onImageNaturalSize}>{tShape("menu.imageNaturalSize")}</ContextMenuItem>
          {/* 不透明度はメニューの項目ではなく、その場で動かすスライダー。矢印キーの移動には入らず、Tab で入って Tab・Shift+Tab で項目へ戻る (ContextMenu が扱う)。 */}
          <label className="overlay-shape-context-menu-opacity">
            <span>{tShape("menu.opacity")}</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={imageOpacity}
              disabled={!imageEditable}
              aria-label={tShape("menu.imageOpacityAria")}
              data-testid="overlay-image-opacity-slider"
              onChange={(event) => onImageOpacityChange(Number(event.target.value))}
            />
            <output>{Math.round(imageOpacity * 100)}%</output>
          </label>
          {separator}
        </>
      )}
      {onPlacement && <ContextMenuItem icon={<Maximize2 size={14} />} onSelect={onPlacement}>{tShape("placement.title")}</ContextMenuItem>}
      {canGroup && <ContextMenuItem icon={<Group size={14} />} onSelect={onGroup}>{tShape("menu.group")}</ContextMenuItem>}
      {canUngroup && <ContextMenuItem icon={<Ungroup size={14} />} onSelect={onUngroup}>{tShape("menu.ungroup")}</ContextMenuItem>}
      {(canGroup || canUngroup) && separator}

      {canChangeShapeType && (
        <>
          <ContextMenuItem
            icon={<Shapes size={14} />}
            onSelect={(event) => {
              // 種類の一覧をこのメニューの中に開く。選んでも閉じない。
              event.preventDefault();
              setShapeTypePickerOpen((open) => !open);
            }}
          >
            {tShape("menu.changeShapeType")}
          </ContextMenuItem>
          {shapeTypePickerOpen && (
            <div className="overlay-shape-type-picker">
              {buildShapeTypeChangeSections(tShape).map((section) => (
                <div key={section.id} className="overlay-shape-type-section">
                  <div className="overlay-shape-type-section-label">{section.label}</div>
                  <div className="overlay-shape-type-grid">
                    {section.items.map((item) => {
                      if (!item.command || !isShapeTypeChangeCommand(item.command)) {
                        return null;
                      }
                      const Icon = item.icon;
                      return (
                        <ContextMenuItem
                          key={item.command}
                          title={item.label}
                          aria-label={item.label}
                          textValue={item.label}
                          onSelect={() => onChangeShapeType(item.command as ShapeTypeChangeCommand)}
                        >
                          <Icon size={16} aria-hidden="true" />
                        </ContextMenuItem>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          {separator}
        </>
      )}

      <ContextMenuSub>
        <ContextMenuSubTrigger icon={<Layers size={14} />}>{tShape("menu.order")}</ContextMenuSubTrigger>
        <ContextMenuSubContent className="overlay-shape-context-submenu-panel">
          <ContextMenuItem icon={<BringToFront size={14} />} shortcut={arrangeShortcutLabels?.front} onSelect={() => onArrange("front")}>{tChrome("shapeStyle.arrange.front")}</ContextMenuItem>
          <ContextMenuItem icon={<MoveUp size={14} />} shortcut={arrangeShortcutLabels?.forward} onSelect={() => onArrange("forward")}>{tChrome("shapeStyle.arrange.forward")}</ContextMenuItem>
          <ContextMenuItem icon={<MoveDown size={14} />} shortcut={arrangeShortcutLabels?.backward} onSelect={() => onArrange("backward")}>{tChrome("shapeStyle.arrange.backward")}</ContextMenuItem>
          <ContextMenuItem icon={<SendToBack size={14} />} shortcut={arrangeShortcutLabels?.back} onSelect={() => onArrange("back")}>{tChrome("shapeStyle.arrange.back")}</ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSub>
        <ContextMenuSubTrigger icon={<RotateCw size={14} />}>{tShape("menu.rotate")}</ContextMenuSubTrigger>
        <ContextMenuSubContent className="overlay-shape-context-submenu-panel">
          <ContextMenuItem icon={<RotateCw size={14} />} onSelect={() => onTransform("rotateClockwise")}>{tShape("menu.rotateRight")}</ContextMenuItem>
          <ContextMenuItem icon={<RotateCcw size={14} />} onSelect={() => onTransform("rotateCounterclockwise")}>{tShape("menu.rotateLeft")}</ContextMenuItem>
          <ContextMenuItem icon={<FlipHorizontal2 size={14} />} onSelect={() => onTransform("horizontal")}>{tShape("menu.flipHorizontal")}</ContextMenuItem>
          <ContextMenuItem icon={<FlipVertical2 size={14} />} onSelect={() => onTransform("vertical")}>{tShape("menu.flipVertical")}</ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>

      {canAlign && (
        <>
          {separator}
          <ContextMenuGroup className="overlay-shape-context-menu-grid" aria-label={tShape("menu.align")}>
            <ContextMenuItem className="compact" icon={<AlignHorizontalJustifyStart size={14} />} onSelect={() => onAlign("left")}>{tShape("menu.alignLeft")}</ContextMenuItem>
            <ContextMenuItem className="compact" icon={<AlignHorizontalJustifyCenter size={14} />} onSelect={() => onAlign("center")}>{tShape("menu.alignCenter")}</ContextMenuItem>
            <ContextMenuItem className="compact" icon={<AlignHorizontalJustifyEnd size={14} />} onSelect={() => onAlign("right")}>{tShape("menu.alignRight")}</ContextMenuItem>
            <ContextMenuItem className="compact" icon={<AlignVerticalJustifyStart size={14} />} onSelect={() => onAlign("top")}>{tShape("menu.alignTop")}</ContextMenuItem>
            <ContextMenuItem className="compact" icon={<AlignVerticalJustifyCenter size={14} />} onSelect={() => onAlign("middle")}>{tShape("menu.alignMiddle")}</ContextMenuItem>
            <ContextMenuItem className="compact" icon={<AlignVerticalJustifyEnd size={14} />} onSelect={() => onAlign("bottom")}>{tShape("menu.alignBottom")}</ContextMenuItem>
          </ContextMenuGroup>
        </>
      )}

      {canDistribute && (
        <>
          {separator}
          <ContextMenuItem icon={<AlignHorizontalDistributeCenter size={14} />} onSelect={() => onDistribute("horizontal")}>{tShape("menu.distributeHorizontal")}</ContextMenuItem>
          <ContextMenuItem icon={<AlignVerticalDistributeCenter size={14} />} onSelect={() => onDistribute("vertical")}>{tShape("menu.distributeVertical")}</ContextMenuItem>
        </>
      )}

      {separator}
      {onSaveAsMaterial && <ContextMenuItem icon={<PackagePlus size={14} />} onSelect={onSaveAsMaterial}>{tShape("menu.saveAsMaterial")}</ContextMenuItem>}
      {onExportPdf && <ContextMenuItem icon={<FileDown size={14} />} onSelect={onExportPdf}>{tShape("menu.exportPdf")}</ContextMenuItem>}
      <ContextMenuItem icon={<Copy size={14} />} onSelect={onDuplicate}>{tShape("menu.duplicate")}</ContextMenuItem>
      <ContextMenuItem icon={<Trash2 size={14} />} onSelect={onDelete} danger>{tShape("menu.delete")}</ContextMenuItem>
    </ContextMenu>
  );
}

export interface OverlayContextMenuState { x: number; y: number; shapeId: string; }
