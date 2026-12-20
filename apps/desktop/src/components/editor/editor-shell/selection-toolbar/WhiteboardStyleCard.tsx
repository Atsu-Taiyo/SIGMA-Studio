"use client";

import { useEffect, useState } from "react";
import { mergeStyleDefaults, pickStyleDefaultsForInsert, type OverlayTool } from "@/features/drawing";
import { DEFAULT_FILL_OPACITY } from "@/lib/fill-opacity";
import { useT } from "@/lib/i18n/react";
import { SHAPE_MENU_ICONS, useShapeMenuLabels } from "../../overlay-canvas/context-menu";
import { readRememberedShapeStyle, rememberShapeStyle, subscribeRememberedShapeStyle } from "../../overlay-canvas/remembered-shape-style";
import { buildShapeActionMenu, shapeMenuItemAction, type FormatControl } from "../../overlay-canvas/shape-action-menu";
import { buildInsertShape } from "../../overlay-canvas/shapes/create-shape";
import { sharedArrowhead, sharedFill } from "../../overlay-canvas/style-patch";
import type { SelectionToolbarBinding, SelectionToolbarShapeBinding } from "./binding";
import { ToolIconButton } from "./controls";
import { ShapeSelectionTools } from "./ShapeSelectionTools";

// Resolve built-in styles with the insertion code. These samples never enter the document.
function nextShapeBinding(shape: SelectionToolbarShapeBinding, tool: OverlayTool, defaults: ReturnType<typeof readRememberedShapeStyle>): SelectionToolbarShapeBinding {
  const samples = (["rectangle", tool.kind === "insert" && tool.command === "arrow" ? "arrow" : "line"] as const).flatMap(command => {
    const sample = buildInsertShape({ kind: "insert", command }, { x: 0, y: 0 }, { x: 80, y: 60 }, command,
      undefined, false, pickStyleDefaultsForInsert(command, defaults));
    return sample ? [sample] : [];
  });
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

export function WhiteboardStyleCard({ binding, tool }: { binding: SelectionToolbarBinding; tool: OverlayTool }) {
  const t = useT("editor");
  const labels = useShapeMenuLabels();
  const [defaults, setDefaults] = useState(readRememberedShapeStyle);
  useEffect(() => subscribeRememberedShapeStyle(setDefaults), []);
  const selected = binding.shape.selection.selectedCount > 0;
  const shape = selected ? binding.shape : nextShapeBinding(binding.shape, tool, defaults);
  const { selection } = shape;
  const title = t(selected ? "selectionToolbar.selectedShapes" : "selectionToolbar.nextShape");
  const entries = buildShapeActionMenu({
    shapes: selection.selectedShapes, locked: selection.locked, writable: shape.enabled,
    policyLocked: !shape.enabled, svgConvertible: false, canSaveAsMaterial: false, canExportPdf: false,
  });
  const format: FormatControl[] = entries.flatMap(entry => entry.kind === "format"
    ? entry.controls.filter(control => control !== "text") : entry.kind === "opacity" ? ["opacity" as const] : []);
  return (
    <section className="whiteboard-style-card" aria-label={title} data-preserve-canvas-selection
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.preventDefault()}>
      <strong>{title}</strong>
      <div className="whiteboard-style-row">
        <ShapeSelectionTools key={selected ? JSON.stringify(selection.selectedShapeIds) : "defaults"}
          format={format} shape={shape} text={binding.text} />
      </div>
      {selected && entries.map(entry => {
        if (entry.kind !== "grid" && !(entry.kind === "submenu" && entry.id === "order")) return null;
        return (
          <div key={entry.id} className="whiteboard-style-row" role="group" aria-label={labels[entry.id]}>
            <span>{labels[entry.id]}</span>
            {entry.items.map(({ id, disabled }) => {
              if (id === "changeShapeType") return null;
              const action = shapeMenuItemAction(id);
              if (action.type !== "arrange" && action.type !== "align") return null;
              const Icon = SHAPE_MENU_ICONS[id];
              return <ToolIconButton key={id} label={labels[id]} disabled={disabled} onClick={() => shape.request(action)}>
                <Icon size={16} aria-hidden="true" />
              </ToolIconButton>;
            })}
          </div>
        );
      })}
    </section>
  );
}
