import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { canRound, canSketch } from "../../overlay-canvas/style-patch";
import type { SelectionToolbarShapeBinding } from "./binding";

export function SketchControls({ shape, disabled }: { shape: SelectionToolbarShapeBinding; disabled: boolean }) {
  const t = useT("editor");
  const shapes = shape.selection.selectedShapes.filter(canSketch);
  if (!shapes.length) return null;
  const corners = shapes.filter(canRound);
  return <>
    <div className="whiteboard-style-row sketch-options" role="group" aria-label={t("selectionToolbar.sketch")}>
      <span>{t("selectionToolbar.sketch")}</span>
      <div className="whiteboard-options">
        {([0, 1, 2] as const).map(roughness => (
          <Button key={roughness} tone="ghost" size="sm" disabled={disabled}
            aria-pressed={shapes.every(s => "roughness" in s.props ? (s.props.roughness ?? 0) === roughness : !roughness)}
            onClick={() => shape.applyStyle({ roughness })}>
            <svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true">
              <path d={["M1 7H17", "M1 7Q5 5 9 7T17 7", "M1 7Q5 1 9 7T17 7"][roughness]} fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            {t(roughness === 0 ? "selectionToolbar.none" : roughness === 1 ? "selectionToolbar.light" : "selectionToolbar.strong")}
          </Button>
        ))}
      </div>
    </div>
    {corners.length > 0 && <div className="whiteboard-style-row sketch-options" role="group" aria-label={t("selectionToolbar.corners")}>
      <span>{t("selectionToolbar.corners")}</span>
      <div className="whiteboard-options">
        {[false, true].map(rounded => (
          <Button key={String(rounded)} tone="ghost" size="sm" disabled={disabled}
            aria-pressed={corners.every(s => s.type === "geo" && Boolean(s.props.geo === "rectangle" ? s.props.radius : s.props.roundedDiamond) === rounded)}
            onClick={() => shape.applyStyle({ rounded })}>
            <svg width="16" height="14" aria-hidden="true">
              <rect x="1" y="1" width="14" height="12" rx={rounded ? 4 : 0} stroke="currentColor" fill="none" />
            </svg>
            {t(rounded ? "selectionToolbar.rounded" : "selectionToolbar.sharp")}
          </Button>
        ))}
      </div>
    </div>}
  </>;
}
