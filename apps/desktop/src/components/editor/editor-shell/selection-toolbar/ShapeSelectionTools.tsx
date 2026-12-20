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
import { useRef } from "react";

import { EditorToolbarMenuButton } from "@/components/editor/EditorToolbar";
import { LineEndpointMenuButton } from "@/components/editor/editor-shell/formatting-icons";
import { OverlayLineDashMenuButton, OverlayLineWidthMenuButton } from "@/components/editor/overlay-line-style-menus";
import type { FormatControl } from "../../overlay-canvas/shape-action-menu";
import { dispatchOverlayStylePreview } from "@/components/editor/page-overlay-types";
import { useT } from "@/lib/i18n/react";

import { getSharedOverlayLineDash, getSharedOverlayLineSize } from "../overlay-helpers";
import type { SelectionToolbarShapeBinding, SelectionToolbarTextBinding } from "./binding";
import {
  ColorPalette,
  ToolColorMenu,
  ToolDivider,
  ToolIconButton,
  ToolLabelButton,
  ToolMenu,
  TOOLBAR_ICON_SIZE,
  useToolbarMenus,
} from "./controls";
import {
  fillPreviewPatch,
  planShapeTools,
  readSharedOpacity,
  readSharedStrokeColor,
  readSharedStrokeOpacity,
  strokeColorPatch,
  strokePreviewPatch,
} from "./model";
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

export function ShapeSelectionTools({
  shape,
  text,
  format,
}: {
  format?: readonly FormatControl[];
  shape: SelectionToolbarShapeBinding;
  text: SelectionToolbarTextBinding;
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
  // 「…」を押し始めたときにメニューが開いていたか。開いていたら、続くクリックは開き直さずに閉じる。
  // カードは押し下げを外へ伝えないので、メニューの「外側を押したら閉じる」は届かず、ここで閉じる。
  const shapeMenuWasOpenRef = useRef(false);

  const { selection } = shape;
  const plan = planShapeTools(selection);
  const openId = menus.openId;
  const onToggle = (id: string) => menus.toggle(id as ShapeMenuId);
  const onClose = (id: string) => menus.close(id as ShapeMenuId);
  const canEdit = shape.enabled && !selection.locked;
  const run = shape.request;
  const opacity = readSharedOpacity(selection.selectedShapes);
  const strokeColor = readSharedStrokeColor(selection.selectedShapes);
  const strokeOpacity = readSharedStrokeOpacity(selection.selectedShapes);

  // 図中の文字を編集している最中は、本文と同じ文字書式を出す。
  if (!format && selection.textEditing) {
    return <TextSelectionTools text={text} scope="shape" compact={!format} />;
  }

  // 右クリックと同じメニューを「…」の下に開く。閲覧だけのときも開き、書き換える項目はメニューが灰色にする。
  const shapeMenuOpen = Boolean(selection.shapeMenuOpen);
  const moreButton = (
    <div className="shape-menu-anchor selection-toolbar-more-anchor" data-shape-menu-opener="">
      <EditorToolbarMenuButton
        className="selection-toolbar-button"
        active={shapeMenuOpen}
        title={tEditor("selectionToolbar.more")}
        aria-label={tEditor("selectionToolbar.more")}
        aria-haspopup="menu"
        aria-expanded={shapeMenuOpen}
        onPointerDown={() => {
          shapeMenuWasOpenRef.current = shapeMenuOpen;
        }}
        onClick={(event) => {
          event.stopPropagation();
          const wasOpen = shapeMenuWasOpenRef.current;
          shapeMenuWasOpenRef.current = false;
          if (wasOpen) {
            run({ type: "closeShapeMenu" });
            return;
          }
          menus.close();
          const rect = event.currentTarget.getBoundingClientRect();
          run({ type: "openShapeMenu", point: { x: rect.right - SHAPE_MENU_WIDTH, y: rect.bottom + 4 } });
        }}
      >
        <MoreHorizontal size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
      </EditorToolbarMenuButton>
    </div>
  );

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

      {show("text") && (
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
            <ColorPalette
              value={strokeColor}
              opacity={strokeOpacity ?? 1}
              // 色か不透明度のどちらかが図形ごとに違うときは、1 つの値を見せない。
              mixed={strokeColor === null || strokeOpacity === null}
              allowTransparent
              transparentLabel={t("shapeStyle.stroke.transparent")}
              onPreview={(preview) => dispatchOverlayStylePreview(preview === null ? null : strokePreviewPatch(preview))}
              onOpacityChange={(nextOpacity) => shape.applyStyle({ strokeOpacity: nextOpacity })}
              onChange={(color, nextOpacity) => {
                if (color === null) {
                  shape.applyStyle({ strokeOpacity: 0 });
                } else {
                  shape.applyStyle(nextOpacity === undefined
                    ? strokeColorPatch(color, strokeOpacity)
                    : { color, strokeOpacity: nextOpacity });
                }
                close();
              }}
            />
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
            <ColorPalette
              value={shape.fillColor}
              opacity={shape.fillOpacity}
              mixed={selection.fill.kind === "mixed"}
              allowTransparent
              transparentLabel={t("shapeStyle.fill.transparent")}
              onPreview={(preview) => dispatchOverlayStylePreview(preview === null ? null : fillPreviewPatch(preview))}
              onOpacityChange={(nextOpacity) => shape.applyStyle({ fillOpacity: nextOpacity })}
              onChange={(color, nextOpacity) => {
                // 「塗りなし」と「完全に透明な色」は別の文書なので、null は不透明度より先に見る。
                if (color === null) {
                  shape.applyStyle({ fill: "none" });
                } else {
                  shape.applyStyle(nextOpacity === undefined
                    ? shape.fillColorPatch(color)
                    : { fill: "solid", fillColor: color, fillOpacity: nextOpacity });
                }
                close();
              }}
            />
          )}
        />
      )}

      {show("lineStyle") && (
        <>
          <OverlayLineDashMenuButton
            buttonRef={lineDashRef}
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
          <ToolMenu id="opacity" openId={openId} onClose={onClose} buttonRef={opacityRef} className="shape-menu selection-toolbar-opacity" role="dialog" ariaLabel={tShape("menu.opacity")}>
            <label>
              <span>{tShape("menu.opacity")}</span>
              <Slider
                min={0}
                max={1}
                step={0.01}
                value={opacity ?? 1}
                aria-label={tShape("menu.opacity")}
                onChange={(event) => shape.applyStyle({ opacity: Number(event.target.value) })}
              />
              <output>{opacity === null ? t("format.mixed") : `${Math.round(opacity * 100)}%`}</output>
            </label>
          </ToolMenu>
        </div>
      )}

    </>
  );
}
