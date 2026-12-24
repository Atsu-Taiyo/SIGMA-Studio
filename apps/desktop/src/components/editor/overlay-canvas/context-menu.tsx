"use client";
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
  ChartColumnBig,
  Copy,
  Crop,
  Crosshair,
  FileDown,
  FileImage,
  FileCode,
  ClipboardCopy,
  FlipHorizontal2,
  FlipVertical2,
  Group,
  Layers,
  Lock,
  LockOpen,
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
  Ungroup,
  type LucideIcon,
} from "lucide-react";
import { OverlayFormatControls, OverlayMenuExtras } from "./menu-slots";
import { Fragment, useContext, useState, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/ContextMenu";
import { Slider, type SliderProps } from "@/components/ui/Slider";
import { type OverlayArrangeAction } from "./reorder-shapes";
import type { ShapeMenuEntry, ShapeMenuItem, ShapeMenuItemId } from "./shape-action-menu";
import { buildShapeTypeChangeSections } from "./shape-gallery";
import {
  isShapeTypeChangeCommand,
  type ShapeTypeChangeCommand
} from "./shape-type-change";

/** 項目ごとのアイコン。id が増えたら、ここと文言 (`useShapeMenuLabels`) に足さないと型で止まる。 */
export const SHAPE_MENU_ICONS: Record<ShapeMenuItemId, LucideIcon> = {
  chartFromTable: ChartColumnBig,
  chartSettings: Settings2,
  editChemistry: Settings2,
  graphSettings: Settings2,
  graphCrop: Crop,
  graphOriginPick: Crosshair,
  graphFillPick: PaintBucket,
  graph3dSettings: Settings2,
  svgConvert: Shapes,
  imageCrop: Crop,
  imageReplace: RefreshCw,
  imageResetCrop: RotateCcw,
  imageNaturalSize: Maximize2,
  placement: Maximize2,
  group: Group,
  ungroup: Ungroup,
  changeShapeType: Shapes,
  "arrange.front": BringToFront,
  "arrange.forward": MoveUp,
  "arrange.backward": MoveDown,
  "arrange.back": SendToBack,
  "transform.rotateClockwise": RotateCw,
  "transform.rotateCounterclockwise": RotateCcw,
  "transform.horizontal": FlipHorizontal2,
  "transform.vertical": FlipVertical2,
  "align.left": AlignHorizontalJustifyStart,
  "align.center": AlignHorizontalJustifyCenter,
  "align.right": AlignHorizontalJustifyEnd,
  "align.top": AlignVerticalJustifyStart,
  "align.middle": AlignVerticalJustifyCenter,
  "align.bottom": AlignVerticalJustifyEnd,
  "distribute.horizontal": AlignHorizontalDistributeCenter,
  "distribute.vertical": AlignVerticalDistributeCenter,
  lock: Lock,
  unlock: LockOpen,
  saveAsMaterial: PackagePlus,
  exportPdf: FileDown,
  exportPng: FileImage,
  exportSvg: FileCode,
  copyImage: ClipboardCopy,
  duplicate: Copy,
  delete: Trash2,
};

/** 項目の文言。並び替えの 4 語はリボン (`chrome.shapeStyle.arrange.*`)、ロックは選択カードと同じ語を引く。 */
export function useShapeMenuLabels(): Record<ShapeMenuItemId, string> & { order: string; rotate: string; align: string; opacity: string; opacityAria: string } {
  const tShape = useT("shape");
  const tChrome = useT("chrome");
  const tEditor = useT("editor");
  return {
    chartFromTable: tShape("table.createChart"),
    chartSettings: tShape("chartPanel.title"),
    editChemistry: tChrome("chemistryEditor.edit"),
    graphSettings: tShape("menu.graphSettings"),
    graphCrop: tShape("graph.trim"),
    graphOriginPick: tShape("graph.pickOrigin"),
    graphFillPick: tShape("graph.fillArea"),
    graph3dSettings: tShape("graph3d.menuSettings"),
    svgConvert: tShape("menu.svgConvert"),
    imageCrop: tShape("menu.imageCrop"),
    imageReplace: tShape("menu.imageReplace"),
    imageResetCrop: tShape("menu.imageResetCrop"),
    imageNaturalSize: tShape("menu.imageNaturalSize"),
    placement: tShape("placement.title"),
    group: tShape("menu.group"),
    ungroup: tShape("menu.ungroup"),
    changeShapeType: tShape("menu.changeShapeType"),
    "arrange.front": tChrome("shapeStyle.arrange.front"),
    "arrange.forward": tChrome("shapeStyle.arrange.forward"),
    "arrange.backward": tChrome("shapeStyle.arrange.backward"),
    "arrange.back": tChrome("shapeStyle.arrange.back"),
    "transform.rotateClockwise": tShape("menu.rotateRight"),
    "transform.rotateCounterclockwise": tShape("menu.rotateLeft"),
    "transform.horizontal": tShape("menu.flipHorizontal"),
    "transform.vertical": tShape("menu.flipVertical"),
    "align.left": tShape("menu.alignLeft"),
    "align.center": tShape("menu.alignCenter"),
    "align.right": tShape("menu.alignRight"),
    "align.top": tShape("menu.alignTop"),
    "align.middle": tShape("menu.alignMiddle"),
    "align.bottom": tShape("menu.alignBottom"),
    "distribute.horizontal": tShape("menu.distributeHorizontal"),
    "distribute.vertical": tShape("menu.distributeVertical"),
    lock: tEditor("selectionToolbar.lock"),
    unlock: tEditor("selectionToolbar.unlock"),
    saveAsMaterial: tShape("menu.saveAsMaterial"),
    exportPdf: tShape("menu.exportPdf"),
    exportPng: tShape("menu.exportPng"),
    exportSvg: tShape("menu.exportSvg"),
    copyImage: tShape("menu.copyImage"),
    duplicate: tShape("menu.duplicate"),
    delete: tShape("menu.delete"),
    order: tShape("menu.order"),
    rotate: tShape("menu.rotate"),
    align: tShape("menu.align"),
    opacity: tShape("menu.opacity"),
    opacityAria: tShape("menu.imageOpacityAria"),
  };
}

/** 並べるもの。`rows` は呼び出し側だけが持つ項目で、そのまま描く (iPad のメニュー `notebook/FigureMenu`)。 */
export type ShapeMenuPart = ShapeMenuEntry | { kind: "rows"; rows: ReactNode };

/**
 * 図形のメニュー。右クリックでも、選択カードの「…」ボタンでも、これを開く。何を並べるかは
 * `buildShapeActionMenu` (`shape-action-menu.ts`) が決め、ここは並びのとおりに描くだけ。
 */
export function OverlayShapeContextMenu({
  x,
  y,
  targetKey,
  entries,
  arrangeShortcutLabels,
  onSelect,
  onChangeShapeType,
  onImageOpacityChange,
  onClose,
}: {
  x: number;
  y: number;
  /** 何に対して開いたか。開いたまま別の入口から開き直したとき、同じ座標でも新しいメニューにする。 */
  targetKey?: string;
  entries: readonly ShapeMenuPart[];
  arrangeShortcutLabels?: Partial<Record<OverlayArrangeAction, string>>;
  onSelect: (id: Exclude<ShapeMenuItemId, "changeShapeType">) => void;
  onChangeShapeType: (command: ShapeTypeChangeCommand) => void;
  onImageOpacityChange: (opacity: number) => void;
  onClose: () => void;
}) {
  const renderFormat = useContext(OverlayFormatControls);
  const extras = useContext(OverlayMenuExtras);
  const labels = useShapeMenuLabels();
  const [shapeTypePickerOpen, setShapeTypePickerOpen] = useState(false);

  const shortcutFor = (id: ShapeMenuItemId): string | undefined => (
    id.startsWith("arrange.") ? arrangeShortcutLabels?.[id.slice("arrange.".length) as OverlayArrangeAction] : undefined
  );
  const renderItem = (item: ShapeMenuItem, className?: string) => {
    const Icon = SHAPE_MENU_ICONS[item.id];
    if (item.id === "changeShapeType") {
      return (
        <ContextMenuItem
          key={item.id}
          icon={<Icon size={16} />}
          disabled={item.disabled}
          onSelect={(event) => {
            // 種類の一覧をこのメニューの中に開く。選んでも閉じない。
            event.preventDefault();
            setShapeTypePickerOpen((open) => !open);
          }}
        >
          {labels.changeShapeType}
        </ContextMenuItem>
      );
    }
    const id = item.id;
    return (
      <ContextMenuItem
        key={id}
        className={className}
        icon={<Icon size={16} />}
        shortcut={shortcutFor(id)}
        disabled={item.disabled}
        danger={id === "delete"}
        onSelect={() => onSelect(id)}
      >
        {labels[id]}
      </ContextMenuItem>
    );
  };

  return (
    <ContextMenu className="overlay-shape-context-menu" point={{ x, y }} targetKey={targetKey} onClose={onClose}>
      {entries.map((entry, index) => {
        switch (entry.kind) {
          case "format":
            return renderFormat && (
              <ContextMenuGroup key="format" className="overlay-menu-format">
                {renderFormat(entry)}
              </ContextMenuGroup>
            );
          case "separator":
            if (!renderFormat && entries[index - 1]?.kind === "format") return null;
            return <ContextMenuSeparator key={`separator-${index}`} />;
          case "rows":
            return <Fragment key={`rows-${index}`}>{entry.rows}</Fragment>;
          case "item":
            return entry.id === "changeShapeType" && shapeTypePickerOpen && !entry.disabled
              ? [renderItem(entry), <ShapeTypePicker key="shape-type-picker" onChangeShapeType={onChangeShapeType} />]
              : renderItem(entry);
          case "submenu":
            return (
              <ContextMenuSub key={entry.id}>
                <ContextMenuSubTrigger icon={entry.id === "order" ? <Layers size={16} /> : <RotateCw size={16} />}>
                  {labels[entry.id]}
                </ContextMenuSubTrigger>
                <ContextMenuSubContent className="overlay-shape-context-submenu-panel">
                  {entry.items.map((item) => renderItem(item))}
                </ContextMenuSubContent>
              </ContextMenuSub>
            );
          case "grid":
            return (
              <ContextMenuGroup key={entry.id} className="overlay-shape-context-menu-grid" aria-label={labels.align}>
                {entry.items.map((item) => renderItem(item, "compact"))}
              </ContextMenuGroup>
            );
          case "opacity":
            return (
              <MenuOpacityRow
                key="opacity"
                percent={Math.round(entry.value * 100)}
                slider={{
                  min: 0,
                  max: 1,
                  step: 0.01,
                  value: entry.value,
                  disabled: entry.disabled,
                  onChange: (event) => onImageOpacityChange(Number(event.target.value)),
                }}
              />
            );
        }
      })}
      {extras}
    </ContextMenu>
  );
}

/**
 * 不透明度の行。メニューの項目ではなく、その場で動かすスライダー。矢印キーの移動には入らず、Tab で入って
 * Tab・Shift+Tab で項目へ戻る (ContextMenu が扱う)。
 */
export function MenuOpacityRow({ percent, slider }: { percent: number; slider: SliderProps }) {
  const labels = useShapeMenuLabels();
  return (
    <label className="overlay-shape-context-menu-opacity">
      <span>{labels.opacity}</span>
      <Slider {...slider} aria-label={labels.opacityAria} data-testid="overlay-image-opacity-slider" />
      <output>{percent}%</output>
    </label>
  );
}

function ShapeTypePicker({ onChangeShapeType }: { onChangeShapeType: (command: ShapeTypeChangeCommand) => void }) {
  const tShape = useT("shape");
  return (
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
  );
}

export interface OverlayContextMenuState {
  x: number;
  y: number;
  shapeId: string;
  /** 選択カードの「…」ボタンから開いた (ボタンを押された状態で見せ、もう一度押すと閉じる)。 */
  fromButton?: boolean;
}
