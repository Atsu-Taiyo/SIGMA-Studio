"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { fillOpacityToPercent, percentToFillOpacity } from "@/lib/fill-opacity";
import { useT } from "@/lib/i18n/react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Segmented } from "@/components/ui/Segmented";
import { Slider, type SliderProps } from "@/components/ui/Slider";
import { SHAPE_MENU_ICONS, useShapeMenuLabels } from "../../overlay-canvas/context-menu";
import { shapeMenuItemAction, type ShapeMenuEntry } from "../../overlay-canvas/shape-action-menu";
import type { OverlayArrowhead, OverlayDash } from "../../overlay-canvas/types";
import { LineDashMenuPreview, LineWidthPreview, OVERLAY_LINE_DASH_VALUES, OVERLAY_LINE_WIDTH_VALUES } from "../../overlay-line-style-menus";
import { dispatchOverlayStylePreview, type OverlaySelectionStylePatch } from "../../page-overlay-types";
import { getSharedOverlayLineDash, getSharedOverlayLineSize } from "../overlay-helpers";
import { LineEndpointMenuButton, LineEndpointPreview } from "../formatting-icons";
import type { SelectionToolbarShapeBinding } from "./binding";
import { ColorPalette, ToolIconButton } from "./controls";
import { fillPreviewPatch, readSharedStrokeColor, readSharedStrokeOpacity, strokeColorPatch, strokePreviewPatch } from "./model";
import { SketchControls } from "./SketchControls";

/**
 * 図形の書式の1行ずつ。ホワイトボードのカード (`WhiteboardStyleCard`) と、iPad の「書式」のパネル
 * (`notebook/FormatPanel`) が同じ行を並べる。値の読み方と書き方は `SelectionToolbarShapeBinding` が持つ。
 */
export function StyleRow({ label, segmented = false, children }: { label: string; segmented?: boolean; children: ReactNode }) {
  return <div className="whiteboard-style-row" role="group" aria-label={label}>
    <span>{label}</span>
    {segmented
      ? <Segmented fill className="whiteboard-segments">{children}</Segmented>
      : <div className="whiteboard-options">{children}</div>}
  </div>;
}

/**
 * 不透明度のスライダー。引いている間は選択に見本を被せ、離したときに 1 回だけ確定する (取り消しも 1 回で戻る)。
 * 選択カードの「透明度」と、下の行が使う。
 */
export function useOpacitySlider({ opacity, disabled = false, apply, axis, selected = true }: {
  /** 選択でそろった値。食い違うときは `null`。 */
  opacity: number | null;
  disabled?: boolean;
  apply: (patch: OverlaySelectionStylePatch) => void;
  axis: "strokeOpacity" | "fillOpacity" | "opacity";
  selected?: boolean;
}): { percent: number; mixed: boolean; slider: SliderProps } {
  const dragging = useRef(false);
  const [draft, setDraft] = useState<number | null>(null);
  const percent = draft ?? fillOpacityToPercent(opacity ?? undefined);
  useEffect(() => () => {
    if (dragging.current && selected) dispatchOverlayStylePreview(null);
  }, [selected]);
  const finish = (commit: boolean) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (selected) dispatchOverlayStylePreview(null);
    if (commit && draft !== null && !disabled && (opacity === null || draft !== fillOpacityToPercent(opacity))) {
      apply({ [axis]: percentToFillOpacity(draft) });
    }
    setDraft(null);
  };
  return {
    percent,
    mixed: opacity === null && draft === null,
    slider: {
      min: 0, max: 100, value: percent, disabled,
      onPointerDown: event => {
        // つまみはブラウザーが掴んでいて、外で離しても pointerup はここに届く。ここでも `setPointerCapture` すると、WebKit ではつまみが動かなくなる。
        if (event.button === 0) dragging.current = true;
      },
      onPointerUp: () => finish(true),
      onPointerCancel: () => finish(false),
      onLostPointerCapture: () => finish(false),
      onBlur: () => finish(true),
      onChange: event => {
        const value = event.currentTarget.valueAsNumber;
        const patch = { [axis]: percentToFillOpacity(value) };
        if (!dragging.current) return apply(patch);
        setDraft(value);
        if (selected) dispatchOverlayStylePreview(patch);
      },
    },
  };
}

export function OpacityRow({ label, ...value }: { label: string } & Parameters<typeof useOpacitySlider>[0]) {
  const { percent, mixed, slider } = useOpacitySlider(value);
  return <StyleRow label={label}>
    <Slider aria-label={label} {...slider} />
    <output>{mixed ? "—" : percent + "%"}</output>
  </StyleRow>;
}

interface PaletteProps {
  shape: SelectionToolbarShapeBinding;
  className?: string;
  /** 色を選び終えた (不透明度のスライダーでは呼ばない)。 */
  done?: () => void;
}

/** 線の色と不透明度のパレット。 */
export function StrokePalette({ shape, className, done }: PaletteProps) {
  const t = useT("chrome");
  const { selectedShapes } = shape.selection;
  const color = readSharedStrokeColor(selectedShapes), opacity = readSharedStrokeOpacity(selectedShapes);
  return <ColorPalette
    className={className}
    value={color}
    opacity={opacity ?? 1}
    // 色か不透明度のどちらかが図形ごとに違うときは、1 つの値を見せない。
    mixed={color === null || opacity === null}
    allowTransparent
    transparentLabel={t("shapeStyle.stroke.transparent")}
    onPreview={preview => dispatchOverlayStylePreview(preview === null ? null : strokePreviewPatch(preview))}
    onOpacityChange={strokeOpacity => shape.applyStyle({ strokeOpacity })}
    onChange={(next, strokeOpacity) => {
      if (next === null) shape.applyStyle({ strokeOpacity: 0 });
      else shape.applyStyle(strokeOpacity === undefined ? strokeColorPatch(next, opacity) : { color: next, strokeOpacity });
      done?.();
    }}
  />;
}

/** 塗りの色と不透明度のパレット。 */
export function FillPalette({ shape, className, done }: PaletteProps) {
  const t = useT("chrome");
  return <ColorPalette
    className={className}
    value={shape.fillColor}
    opacity={shape.fillOpacity}
    mixed={shape.selection.fill.kind === "mixed"}
    allowTransparent
    transparentLabel={t("shapeStyle.fill.transparent")}
    onPreview={preview => dispatchOverlayStylePreview(preview === null ? null : fillPreviewPatch(preview))}
    onOpacityChange={fillOpacity => shape.applyStyle({ fillOpacity })}
    onChange={(fillColor, fillOpacity) => {
      // 「塗りなし」と「完全に透明な色」は別の文書なので、null は不透明度より先に見る。
      if (fillColor === null) shape.applyStyle({ fill: "none" });
      else shape.applyStyle(fillOpacity === undefined ? shape.fillColorPatch(fillColor) : { fill: "solid", fillColor, fillOpacity });
      done?.();
    }}
  />;
}

/** 線の種類。iPad では、これから描く図形の太さの箱 (`notebook/IslandInks`) にも出る。 */
export function LineDashRow({ dash, disabled = false, choose }: { dash: OverlayDash | null; disabled?: boolean; choose: (dash: OverlayDash) => void }) {
  const chrome = useT("chrome");
  return <StyleRow segmented label={chrome("format.lineDash.label")}>
    {OVERLAY_LINE_DASH_VALUES.map(option => (
      <button key={option.value} type="button" disabled={disabled} aria-pressed={dash === option.value}
        title={chrome(`format.lineDash.${option.value}`)} onClick={() => choose(option.value)}>
        <LineDashMenuPreview option={{ ...option, label: chrome(`format.lineDash.${option.value}`) }} />
      </button>
    ))}
  </StyleRow>;
}

/** 線の太さ・種類・手描き風・角。 */
export function LineStyleRows({ shape, disabled }: { shape: SelectionToolbarShapeBinding; disabled: boolean }) {
  const chrome = useT("chrome");
  const { selection, applyStyle } = shape;
  const size = getSharedOverlayLineSize(selection.selectedShapes, selection.solidEdge);
  const dash = getSharedOverlayLineDash(selection.selectedShapes, selection.solidEdge);
  return <>
    <StyleRow label={chrome("format.lineWidth.label")}>
      {OVERLAY_LINE_WIDTH_VALUES.map(({ value }) => (
        <Button key={value} tone="ghost" size="sm" disabled={disabled} aria-pressed={size === value}
          title={chrome(`format.lineWidth.${value}`)} onClick={() => applyStyle({ size: value })}>
          <LineWidthPreview size={value} />
        </Button>
      ))}
    </StyleRow>
    <LineDashRow dash={dash} disabled={disabled} choose={value => applyStyle({ dash: value })} />
    <SketchControls shape={shape} disabled={disabled} />
  </>;
}

/** 線の両端の形。 */
export function LineEndpointRows({ shape, disabled, all = false }: {
  shape: SelectionToolbarShapeBinding;
  disabled: boolean;
  /** よく使う4つに続けて、すべての形のメニューも出す。 */
  all?: boolean;
}) {
  const chrome = useT("chrome");
  const { selection, applyStyle } = shape;
  const [menu, setMenu] = useState<"start" | "end" | null>(null);
  return (["start", "end"] as const).map(endpoint => {
    const current = endpoint === "start" ? selection.arrowheadStart : selection.arrowheadEnd;
    const choose = (value: OverlayArrowhead) => applyStyle(endpoint === "start" ? { arrowheadStart: value } : { arrowheadEnd: value });
    const quick = (["none", "arrow", "triangle", "dot"] as const).map(value =>
      <button key={value} type="button" title={chrome(`format.lineEndpoint.${value}`)} disabled={disabled}
        aria-pressed={current === value} onClick={() => choose(value)}>
        <LineEndpointPreview start={endpoint === "start" ? value : "none"} end={endpoint === "end" ? value : "none"} />
      </button>);
    return <StyleRow key={endpoint} segmented={!all} label={chrome(`format.lineEndpoint.${endpoint}`)}>
      {all ? <>
        <Segmented fill className="whiteboard-segments">{quick}</Segmented>
        <LineEndpointMenuButton endpoint={endpoint} currentValue={current} open={menu === endpoint} disabled={disabled}
          onToggle={() => setMenu(open => open === endpoint ? null : endpoint)}
          onSelect={value => { choose(value); setMenu(null); }} />
      </> : quick}
    </StyleRow>;
  });
}

/** 図形のメニューのうち、`ids` の並び (順序・回転・整列) をアイコンの行にする。 */
export function ArrangeRows({ entries, ids, shape }: {
  entries: readonly ShapeMenuEntry[];
  ids: ReadonlyArray<"order" | "rotate" | "align">;
  shape: SelectionToolbarShapeBinding;
}) {
  const labels = useShapeMenuLabels();
  return entries.map(entry => {
    if ((entry.kind !== "grid" && entry.kind !== "submenu") || !ids.includes(entry.id)) return null;
    return <StyleRow key={entry.id} label={labels[entry.id]}>
      {entry.items.map(({ id, disabled }) => {
        if (id === "changeShapeType") return null;
        const action = shapeMenuItemAction(id);
        if (action.type !== "arrange" && action.type !== "align" && action.type !== "transform") return null;
        return <ToolIconButton key={id} label={labels[id]} disabled={disabled} onClick={() => shape.request(action)}>
          <Icon name={SHAPE_MENU_ICONS[id]} />
        </ToolIconButton>;
      })}
    </StyleRow>;
  });
}
