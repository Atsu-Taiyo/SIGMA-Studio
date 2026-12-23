"use client";

import { SketchControls } from "./SketchControls";

import {
  ChartColumnBig,
  Crop,
  Droplets,
  Group,
  LockOpen,
  MoreHorizontal,
  PaintBucket,
  PenLine,
  RefreshCw,
  Settings2,
  Ungroup,
} from "lucide-react";
import { useContext, useRef } from "react";

import { EditorToolbarMenuButton } from "@/components/editor/EditorToolbar";
import { LineEndpointMenuButton } from "@/components/editor/editor-shell/formatting-icons";
import { OverlayLineDashMenuButton, OverlayLineWidthMenuButton } from "@/components/editor/overlay-line-style-menus";
import type { FormatControl } from "../../overlay-canvas/shape-action-menu";
import type { OverlayActionRequestInput } from "@/components/editor/page-overlay-types";
import { useT } from "@/lib/i18n/react";

import { getSharedOverlayLineDash, getSharedOverlayLineSize } from "../overlay-helpers";
import type { SelectionToolbarShapeBinding, SelectionToolbarTextBinding } from "./binding";
import {
  ToolColorMenu,
  ToolDivider,
  ToolIconButton,
  ToolLabelButton,
  ToolPopover,
  TOOLBAR_ICON_SIZE,
  TouchTools,
  useToolbarMenus,
} from "./controls";
import { planShapeTools, readSharedOpacity, readSharedStrokeColor } from "./model";
import { FillPalette, StrokePalette, useOpacitySlider } from "./StyleRows";
import { TextSelectionTools } from "./TextSelectionTools";
import { Slider } from "@/components/ui/Slider";

type ShapeMenuId =
  | "stroke"
  | "fill"
  | "lineWidth"
  | "lineDash"
  | "lineStart"
  | "lineEnd"
  | "opacity";

/** 図形のメニューの最小幅 (`.overlay-shape-context-menu`)。「…」の右端にメニューの右端をそろえる。 */
const SHAPE_MENU_WIDTH = 224;

/** 右クリックと同じメニューを開く「…」。閲覧だけのときも開き、書き換える項目はメニューが灰色にする。 */
export function ShapeMenuButton({ open, request, onOpen }: {
  open: boolean;
  request: (request: Extract<OverlayActionRequestInput, { type: "openShapeMenu" | "closeShapeMenu" }>) => void;
  /** 開く前。同じカードのほかの面を閉じる。 */
  onOpen?: () => void;
}) {
  const t = useT("editor");
  // 押し始めたときにメニューが開いていたか。開いていたら、続くクリックは開き直さずに閉じる。
  // カードは押し下げを外へ伝えないので、メニューの「外側を押したら閉じる」は届かず、ここで閉じる。
  const wasOpenRef = useRef(false);
  return (
    <div className="shape-menu-anchor selection-toolbar-more-anchor" data-shape-menu-opener="">
      <EditorToolbarMenuButton
        className="selection-toolbar-button"
        active={open}
        title={t("selectionToolbar.more")}
        aria-label={t("selectionToolbar.more")}
        aria-haspopup="menu"
        aria-expanded={open}
        onPointerDown={() => {
          wasOpenRef.current = open;
        }}
        onClick={(event) => {
          event.stopPropagation();
          const wasOpen = wasOpenRef.current;
          wasOpenRef.current = false;
          if (wasOpen) {
            request({ type: "closeShapeMenu" });
            return;
          }
          onOpen?.();
          const rect = event.currentTarget.getBoundingClientRect();
          request({ type: "openShapeMenu", point: { x: rect.right - SHAPE_MENU_WIDTH, y: rect.bottom + 4 } });
        }}
      >
        <MoreHorizontal size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
      </EditorToolbarMenuButton>
    </div>
  );
}

/** 図形まるごとの透明度の面。 */
function OpacitySlider({ shape }: { shape: SelectionToolbarShapeBinding }) {
  const t = useT("chrome");
  const label = useT("shape")("menu.opacity");
  const { percent, mixed, slider } = useOpacitySlider({ opacity: readSharedOpacity(shape.selection.selectedShapes), apply: shape.applyStyle, axis: "opacity" });
  return (
    <label>
      <span>{label}</span>
      <Slider aria-label={label} {...slider} />
      <output>{mixed ? t("format.mixed") : `${percent}%`}</output>
    </label>
  );
}

export function ShapeSelectionTools({
  shape,
  text,
  format,
  more = true,
}: {
  format?: readonly FormatControl[];
  shape: SelectionToolbarShapeBinding;
  /** 文字の書式を持たない所では省く。文字図形にも文字の道具を出さない。 */
  text?: SelectionToolbarTextBinding;
  /** 「…」を置く。iPad の帯 (`notebook/SelectionActions`) は、自分の並びの最後に置く。 */
  more?: boolean;
}) {
  const t = useT("chrome");
  const tShape = useT("shape");
  const tEditor = useT("editor");
  const menus = useToolbarMenus<ShapeMenuId>();
  const strokeRef = useRef<HTMLButtonElement>(null);
  const fillRef = useRef<HTMLButtonElement>(null);
  const lineWidthRef = useRef<HTMLButtonElement>(null);
  const lineDashRef = useRef<HTMLButtonElement>(null);
  const opacityRef = useRef<HTMLButtonElement>(null);
  const touch = useContext(TouchTools);

  const { selection } = shape;
  const plan = planShapeTools(selection);
  const openId = menus.openId;
  const onToggle = (id: string) => menus.toggle(id as ShapeMenuId);
  const onClose = (id: string) => menus.close(id as ShapeMenuId);
  const canEdit = shape.enabled && !selection.locked;
  const run = shape.request;
  const strokeColor = readSharedStrokeColor(selection.selectedShapes);

  // 図中の文字を編集している最中は、本文と同じ文字書式を出す。
  if (!format && text && selection.textEditing) {
    return <TextSelectionTools text={text} scope="shape" compact={!format} />;
  }

  const moreButton = more && <ShapeMenuButton open={Boolean(selection.shapeMenuOpen)} request={run} onOpen={() => menus.close()} />;

  if (!format && plan.quick.has("unlock")) {
    return (
      <>
        {moreButton}
        <ToolLabelButton label={tEditor("selectionToolbar.unlock")} disabled={!shape.enabled} onClick={() => run({ type: "toggleLock" })}>
          <LockOpen size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </ToolLabelButton>
      </>
    );
  }

  const show = (id: FormatControl) =>
    format ? format.includes(id) : plan.quick.has(id) && (id === "text" || !shape.whiteboardStylesVisible);

  return (
    <>
      {/* 「…」はカードの右上に置く (CSS で右に寄せ、残りの操作はその左から自然に折り返す)。右上に置くため、
          DOM では先頭に置く。 */}
      {!format && moreButton}

      {text && show("text") && (
        <>
          <TextSelectionTools text={text} scope="shape" compact={!format} />
          <ToolDivider />
        </>
      )}

      {show("stroke") && (
        <ToolColorMenu
          id="stroke"
          openId={openId}
          onToggle={onToggle}
          onClose={onClose}
          buttonRef={strokeRef}
          label={t("shapeStyle.stroke.label")}
          icon={<PenLine size={TOOLBAR_ICON_SIZE} aria-hidden="true" />}
          swatch={strokeColor}
          disabled={!canEdit}
          palette={({ close }) => (
            <StrokePalette shape={shape} done={close} />
          )}
        />
      )}

      {show("fill") && (
        <ToolColorMenu
          id="fill"
          openId={openId}
          onToggle={onToggle}
          onClose={onClose}
          buttonRef={fillRef}
          label={t("shapeStyle.fill.label")}
          icon={<PaintBucket size={TOOLBAR_ICON_SIZE} aria-hidden="true" />}
          swatch={shape.fillColor}
          disabled={!canEdit}
          palette={({ close }) => (
            <FillPalette shape={shape} done={close} />
          )}
        />
      )}

      {show("lineStyle") && (
        <>
          <OverlayLineDashMenuButton
            buttonRef={lineDashRef}
            touch={touch}
            currentValue={getSharedOverlayLineDash(selection.selectedShapes, selection.solidEdge)}
            open={openId === "lineDash"}
            disabled={!canEdit}
            onToggle={() => menus.toggle("lineDash")}
            onSelect={(value) => {
              shape.applyStyle({ dash: value });
              menus.close("lineDash");
            }}
          />
          <OverlayLineWidthMenuButton
            buttonRef={lineWidthRef}
            touch={touch}
            currentValue={getSharedOverlayLineSize(selection.selectedShapes, selection.solidEdge)}
            open={openId === "lineWidth"}
            disabled={!canEdit}
            onToggle={() => menus.toggle("lineWidth")}
            onSelect={(value) => {
              shape.applyStyle({ size: value });
              menus.close("lineWidth");
            }}
          />
        </>
      )}

      {format?.includes("lineStyle") && <SketchControls shape={shape} disabled={!canEdit} />}
      {show("lineEndpoints") && (
        <>
          <LineEndpointMenuButton
            endpoint="start"
            currentValue={selection.arrowheadStart}
            open={openId === "lineStart"}
            disabled={!canEdit}
            onToggle={() => menus.toggle("lineStart")}
            onSelect={(value) => {
              shape.applyStyle({ arrowheadStart: value });
              menus.close("lineStart");
            }}
          />
          <LineEndpointMenuButton
            endpoint="end"
            currentValue={selection.arrowheadEnd}
            open={openId === "lineEnd"}
            disabled={!canEdit}
            onToggle={() => menus.toggle("lineEnd")}
            onSelect={(value) => {
              shape.applyStyle({ arrowheadEnd: value });
              menus.close("lineEnd");
            }}
          />
        </>
      )}

      {!format && plan.quick.has("imageCrop") && (
          <ToolLabelButton label={tEditor("selectionToolbar.crop")} disabled={!canEdit} onClick={() => run({ type: "shapeCommand", command: "imageCrop" })}>
            <Crop size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
          </ToolLabelButton>
      )}
      {!format && plan.quick.has("imageReplace") && (
          <ToolLabelButton label={tEditor("selectionToolbar.replaceImage")} disabled={!canEdit} onClick={() => run({ type: "shapeCommand", command: "imageReplace" })}>
            <RefreshCw size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
          </ToolLabelButton>
      )}

      {!format && plan.quick.has("graphSettings") && (
        <ToolLabelButton label={tShape("menu.graphSettings").replace(/…$/, "")} disabled={!canEdit} onClick={() => run({ type: "shapeCommand", command: "graphSettings" })}>
          <Settings2 size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </ToolLabelButton>
      )}
      {!format && plan.quick.has("graphCrop") && (
          <ToolIconButton label={tShape("graph.trim")} disabled={!canEdit} onClick={() => run({ type: "shapeCommand", command: "graphCrop" })}>
            <Crop size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
          </ToolIconButton>
      )}

      {!format && plan.quick.has("graph3dSettings") && (
        <>
          <ToolLabelButton label={tShape("graph3d.menuSettings")} disabled={!canEdit} onClick={() => run({ type: "shapeCommand", command: "graph3dSettings" })}>
            <Settings2 size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
          </ToolLabelButton>
          <ToolDivider />
        </>
      )}

      {!format && plan.quick.has("chartSettings") && (
        <>
          <ToolLabelButton label={tShape("chartPanel.title")} disabled={!canEdit} onClick={() => run({ type: "shapeCommand", command: "chartSettings" })}>
            <Settings2 size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
          </ToolLabelButton>
          <ToolDivider />
        </>
      )}

      {!format && plan.quick.has("chartFromTable") && (
        <>
          <ToolLabelButton label={tShape("table.createChart")} disabled={!canEdit} onClick={() => run({ type: "shapeCommand", command: "chartFromTable" })}>
            <ChartColumnBig size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
          </ToolLabelButton>
          <ToolDivider />
        </>
      )}

      {!format && plan.quick.has("group") && (
        <ToolIconButton label={tShape("menu.group")} disabled={!canEdit} onClick={() => run({ type: "group" })}>
          <Group size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </ToolIconButton>
      )}
      {!format && plan.quick.has("ungroup") && (
        <ToolIconButton label={tShape("menu.ungroup")} disabled={!canEdit} onClick={() => run({ type: "ungroup" })}>
          <Ungroup size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </ToolIconButton>
      )}

      {/* 図形まるごとの透明度。色パレットに不透明度がある図形には出さない (show("opacity"))。
          開いている間は、つまみを 1 まで動かしても (= 出す理由が消えても) 閉じない。 */}
      {(show("opacity") || openId === "opacity") && (
        <div className="shape-menu-anchor">
          <EditorToolbarMenuButton
            buttonRef={opacityRef}
            className="selection-toolbar-button"
            active={openId === "opacity"}
            title={tShape("menu.opacity")}
            aria-label={tShape("menu.opacity")}
            aria-haspopup="dialog"
            aria-expanded={openId === "opacity"}
            disabled={!canEdit}
            onClick={(event) => {
              event.stopPropagation();
              menus.toggle("opacity");
            }}
          >
            <Droplets size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
          </EditorToolbarMenuButton>
          <ToolPopover id="opacity" openId={openId} onClose={onClose} buttonRef={opacityRef} className="shape-menu selection-toolbar-opacity" ariaLabel={tShape("menu.opacity")}>
            <OpacitySlider shape={shape} />
          </ToolPopover>
        </div>
      )}

    </>
  );
}
