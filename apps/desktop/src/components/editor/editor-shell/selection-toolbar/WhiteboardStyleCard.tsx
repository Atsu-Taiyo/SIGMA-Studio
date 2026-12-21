"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getShapesSelectionBounds, mergeStyleDefaults, pickStyleDefaultsForInsert, type OverlayTool } from "@/features/drawing";
import { DEFAULT_FILL_OPACITY, fillOpacityToPercent, percentToFillOpacity } from "@/lib/fill-opacity";
import { useT } from "@/lib/i18n/react";
import { SHAPE_MENU_ICONS, useShapeMenuLabels } from "../../overlay-canvas/context-menu";
import { readRememberedShapeStyle, rememberShapeStyle, subscribeRememberedShapeStyle } from "../../overlay-canvas/remembered-shape-style";
import { buildShapeActionMenu, shapeMenuItemAction, type FormatControl } from "../../overlay-canvas/shape-action-menu";
import { buildInsertShape } from "../../overlay-canvas/shapes/create-shape";
import { sharedArrowhead, sharedFill } from "../../overlay-canvas/style-patch";
import type { SelectionToolbarBinding, SelectionToolbarShapeBinding } from "./binding";
import { ToolIconButton } from "./controls";
import { Ban, ChevronLeft, SlidersHorizontal } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { Slider } from "@/components/ui/Slider";
import { DEFAULT_SIMPLE_COLORS } from "../../ColorPalette";
import { LineDashMenuPreview, LineWidthPreview, OVERLAY_LINE_DASH_VALUES, OVERLAY_LINE_WIDTH_VALUES } from "../../overlay-line-style-menus";
import { getSharedOverlayLineDash, getSharedOverlayLineSize } from "../overlay-helpers";
import { LineEndpointPreview } from "../formatting-icons";
import { readSharedOpacity, readSharedStrokeColor, readSharedStrokeOpacity, strokeColorPatch } from "./model";
import { dispatchOverlayStylePreview, type OverlaySelectionStylePatch } from "../../page-overlay-types";
import { SketchControls } from "./SketchControls";
import { ShapeSelectionTools } from "./ShapeSelectionTools";

// Resolve built-in styles with the insertion code. These samples never enter the document.
function nextShapeBinding(shape: SelectionToolbarShapeBinding, tool: OverlayTool, defaults: ReturnType<typeof readRememberedShapeStyle>): SelectionToolbarShapeBinding {
  const command = tool.kind === "insert" ? tool.command : "rectangle";
  const sample = buildInsertShape({ kind: "insert", command }, { x: 0, y: 0 }, { x: 80, y: 60 }, command,
    undefined, false, pickStyleDefaultsForInsert(command, defaults));
  const samples = sample ? [sample] : [];
  const fill = sharedFill(samples);
  return {
    ...shape,
    selection: {
      ...shape.selection, selectedShapes: samples, fill,
      arrowheadStart: sharedArrowhead(samples, "start"),
      arrowheadEnd: sharedArrowhead(samples, "end"),
    },
    fillColor: fill.kind === "solid" ? fill.fillColor : null,
    fillOpacity: fill.kind === "solid" ? fill.fillOpacity : DEFAULT_FILL_OPACITY,
    fillColorPatch: fillColor => ({ fill: "solid", fillColor, ...(defaults.fillOpacity === 0 ? { fillOpacity: DEFAULT_FILL_OPACITY } : {}) }),
    applyStyle: patch => rememberShapeStyle(mergeStyleDefaults(readRememberedShapeStyle(), patch)),
  };
}

function Row({ label, segmented = false, children }: { label: string; segmented?: boolean; children: ReactNode }) {
  return <div className="whiteboard-style-row" role="group" aria-label={label}>
    <span>{label}</span>
    {segmented
      ? <Segmented fill className="whiteboard-segments">{children}</Segmented>
      : <div className="whiteboard-options">{children}</div>}
  </div>;
}

// A drag previews the selection. Commit once on release, so undo reverses one gesture.
function Opacity({ label, opacity, disabled, apply, axis, selected }: {
  label: string;
  opacity: number | null;
  disabled: boolean;
  apply: (patch: OverlaySelectionStylePatch) => void;
  axis: "strokeOpacity" | "fillOpacity" | "opacity";
  selected: boolean;
}) {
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
  return <Row label={label}>
    <Slider aria-label={label} min={0} max={100} value={percent} disabled={disabled}
      onPointerDown={event => {
        if (event.button !== 0) return;
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={() => finish(true)} onPointerCancel={() => finish(false)}
      onLostPointerCapture={() => finish(false)} onBlur={() => finish(true)}
      onChange={event => {
        const value = event.currentTarget.valueAsNumber;
        const patch = { [axis]: percentToFillOpacity(value) };
        if (!dragging.current) return apply(patch);
        setDraft(value);
        if (selected) dispatchOverlayStylePreview(patch);
      }} />
    <output>{opacity === null && draft === null ? "—" : percent + "%"}</output>
  </Row>;
}

const [black, white, gray, , , blue, orange, green] = DEFAULT_SIMPLE_COLORS;

export function WhiteboardStyleCard({ binding, tool, collapsed, toggle, zoom, pan }: {
  binding: SelectionToolbarBinding; tool: OverlayTool; collapsed: boolean; toggle: () => void;
  zoom: number; pan: { panX: number; panY: number };
}) {
  const t = useT("editor");
  const chrome = useT("chrome");
  const labels = useShapeMenuLabels();
  const [defaults, setDefaults] = useState(readRememberedShapeStyle);
  useEffect(() => subscribeRememberedShapeStyle(setDefaults), []);
  const selected = binding.shape.selection.selectedCount > 0;
  const shape = selected ? binding.shape : nextShapeBinding(binding.shape, tool, defaults);
  const { selection, applyStyle } = shape;
  const title = t(selected ? "selectionToolbar.selectedShapes" : "selectionToolbar.nextShape");
  const disabled = !shape.enabled || selection.locked;
  const entries = buildShapeActionMenu({
    shapes: selection.selectedShapes, locked: selection.locked, writable: shape.enabled,
    policyLocked: !shape.enabled, svgConvertible: false, canSaveAsMaterial: false, canExportPdf: false,
  });
  const format: FormatControl[] = entries.flatMap(entry => entry.kind === "format"
    ? entry.controls : entry.kind === "opacity" ? ["opacity" as const] : []);
  const stroke = readSharedStrokeColor(selection.selectedShapes);
  const strokeAlpha = readSharedStrokeOpacity(selection.selectedShapes);
  const size = getSharedOverlayLineSize(selection.selectedShapes, selection.solidEdge);
  const dash = getSharedOverlayLineDash(selection.selectedShapes, selection.solidEdge);
  const card = useRef<HTMLElement>(null);

  // Pan and zoom are independent of the panel. Move the panel, never the camera.
  useLayoutEffect(() => {
    const panel = card.current;
    const board = panel?.parentElement;
    if (!panel || !board) return;
    const bounds = selected ? getShapesSelectionBounds(selection.selectedShapes) : null;
    const place = () => {
      const x = bounds ? pan.panX + bounds.x * zoom / 100 : Infinity;
      const y = bounds ? pan.panY + bounds.y * zoom / 100 : Infinity;
      const right = bounds ? x + bounds.w * zoom / 100 : Infinity;
      const bottom = bounds ? y + bounds.h * zoom / 100 : Infinity;
      const compact = panel.offsetWidth > board.clientWidth / 2;
      const safeHeight = Math.min(board.clientHeight, window.innerHeight - board.getBoundingClientRect().top);
      panel.style.setProperty("--wb-visible-height", safeHeight + "px");
      const near = x < panel.offsetWidth + 72 && right > 0 && y < panel.offsetHeight + (compact ? 24 : 72) && bottom > 0;
      panel.dataset.side = near && right < board.clientWidth - panel.offsetWidth - 32 ? "right"
        : near && bottom + 40 < safeHeight - panel.offsetHeight - 64 ? "bottom" : "left";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(board);
    observer.observe(panel);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [selected, selection.selectedShapes, pan.panX, pan.panY, zoom]);

  const palette = (control: FormatControl) =>
    <ShapeSelectionTools format={[control]} shape={shape} text={binding.text} />;
  const colors = (fill: boolean) => {
    const current = fill ? shape.fillColor : stroke;
    const transparent = chrome(fill ? "shapeStyle.fill.transparent" : "shapeStyle.stroke.transparent");
    return <Row label={t(fill ? "selectionToolbar.fill" : "selectionToolbar.stroke")}>
      <IconButton tone="ghost" size="xs" label={transparent} disabled={disabled}
        aria-pressed={fill ? selection.fill.kind === "none" : strokeAlpha === 0}
        onClick={() => applyStyle(fill ? { fill: "none" } : { strokeOpacity: 0 })}><Ban size={16} /></IconButton>
      {[fill ? white : black, gray, blue, green, orange].map(color =>
        <IconButton key={color} label={color} tone="ghost" size="xs" disabled={disabled}
          aria-pressed={current === color || (current === "black" && color === black)}
          onClick={() => applyStyle(fill ? shape.fillColorPatch(color) : strokeColorPatch(color, strokeAlpha))}>
          <span className="color-palette-swatch" style={{ backgroundColor: color }} />
        </IconButton>)}
      {palette(fill ? "fill" : "stroke")}
    </Row>;
  };
  return (
    <section ref={card} className="whiteboard-style-card" aria-label={title} data-preserve-canvas-selection
      data-collapsed={collapsed} onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
      <div className="whiteboard-style-heading">
        {!collapsed && <strong>{title}</strong>}
        <IconButton tone="ghost" size="xs" label={t(collapsed ? "selectionToolbar.openStyle" : "selectionToolbar.closeStyle")}
          aria-expanded={!collapsed} onClick={toggle}>{collapsed ? <SlidersHorizontal size={16} /> : <ChevronLeft size={16} />}</IconButton>
      </div>
      {!collapsed && <Fragment key={JSON.stringify(selection.selectedShapeIds)}>
        {format.includes("stroke") && colors(false)}
        {format.includes("fill") && colors(true)}
        {format.includes("lineStyle") && <>
          <Row label={chrome("format.lineWidth.label")}>
            {OVERLAY_LINE_WIDTH_VALUES.map(({ value }) => (
              <Button key={value} tone="ghost" size="sm" disabled={disabled} aria-pressed={size === value}
                title={chrome(`format.lineWidth.${value}`)} onClick={() => applyStyle({ size: value })}>
                <LineWidthPreview size={value} />
              </Button>
            ))}
          </Row>
          <Row segmented label={chrome("format.lineDash.label")}>
            {OVERLAY_LINE_DASH_VALUES.map(option => (
              <button key={option.value} type="button" disabled={disabled} aria-pressed={dash === option.value}
                title={chrome(`format.lineDash.${option.value}`)} onClick={() => applyStyle({ dash: option.value })}>
                <LineDashMenuPreview option={{ ...option, label: chrome(`format.lineDash.${option.value}`) }} />
              </button>
            ))}
          </Row>
        </>}
        {format.includes("lineStyle") && <SketchControls shape={shape} disabled={disabled} />}
        {format.includes("lineEndpoints") && (["start", "end"] as const).map(endpoint => (
          <Row key={endpoint} segmented label={chrome(`format.lineEndpoint.${endpoint}`)}>
            {(["none", "arrow", "triangle", "dot"] as const).map(value =>
              <button key={value} type="button" title={chrome(`format.lineEndpoint.${value}`)} disabled={disabled}
                aria-pressed={(endpoint === "start" ? selection.arrowheadStart : selection.arrowheadEnd) === value}
                onClick={() => applyStyle(endpoint === "start" ? { arrowheadStart: value } : { arrowheadEnd: value })}>
                <LineEndpointPreview start={endpoint === "start" ? value : "none"} end={endpoint === "end" ? value : "none"} />
              </button>)}
          </Row>
        ))}
        {format.includes("stroke") && <Opacity label={t("selectionToolbar.strokeAlpha")} opacity={strokeAlpha}
          disabled={disabled} selected={selected} apply={applyStyle} axis="strokeOpacity" />}
        {format.includes("fill") && <Opacity label={t("selectionToolbar.fillAlpha")} opacity={selection.fill.kind === "mixed" ? null : shape.fillOpacity}
          disabled={disabled || selection.fill.kind === "none"} selected={selected} apply={applyStyle} axis="fillOpacity" />}
        {format.includes("opacity") && <Opacity label={labels.opacity} opacity={readSharedOpacity(selection.selectedShapes)}
          disabled={disabled} selected={selected} apply={applyStyle} axis="opacity" />}
        {selected && entries.map(entry => {
          if (entry.kind !== "grid" && !(entry.kind === "submenu" && entry.id === "order")) return null;
          return <Row key={entry.id} label={labels[entry.id]}>
            {entry.items.map(({ id, disabled }) => {
              if (id === "changeShapeType") return null;
              const action = shapeMenuItemAction(id);
              if (action.type !== "arrange" && action.type !== "align") return null;
              const Icon = SHAPE_MENU_ICONS[id];
              return <ToolIconButton key={id} label={labels[id]} disabled={disabled} onClick={() => shape.request(action)}>
                <Icon size={16} aria-hidden="true" />
              </ToolIconButton>;
            })}
          </Row>;
        })}
      </Fragment>}
    </section>
  );
}
