"use client";
import { useId, useState } from "react";
import { AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, File, Frame, Group } from "lucide-react";
import { IconButton } from "@/components/ui/Button";
import { ChoiceGroup } from "@/components/ui/ChoiceGroup";
import { Inline } from "@/components/ui/layout";
import { Select } from "@/components/ui/Select";
import { SettingsField, Switch } from "@/components/ui/settings";
import { MM_TO_PX, type OverlayShape } from "@/features/document";
import { getShapeDimensionBounds, getShapeRotation, MIN_BOX_SHAPE_SIZE, MIN_TEXT_SHAPE_WIDTH, moveShapes } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { SettingsNumberField } from "../SettingsNumberField";
import { alignPlacement, changeLineEnd, changeSize, edgePosition, lineEnds, selectionBox,
  type PlacementEdges, type placementArea } from "./figure-placement";
import styles from "./FigurePlacement.module.css";

type Target = "page" | "margins" | "selection";
const alignments = [
  ["left", "menu.alignLeft", AlignHorizontalJustifyStart],
  ["center", "placement.center", AlignHorizontalJustifyCenter],
  ["right", "menu.alignRight", AlignHorizontalJustifyEnd],
  ["top", "menu.alignTop", AlignVerticalJustifyStart],
  ["middle", "placement.middle", AlignVerticalJustifyCenter],
  ["bottom", "menu.alignBottom", AlignVerticalJustifyEnd],
] as const;

/**
 * Where figures lie on the sheet, how large they are and how they are turned, in numbers. The dialog changes a draft
 * with them. On a tablet they stand in the panel beside the figures, one to a row, and each changes the figures at once.
 */
export function FigurePlacementFields({ shapes, area, footer = false, tablet = false, onChange }: {
  shapes: OverlayShape[];
  area: ReturnType<typeof placementArea>;
  footer?: boolean;
  tablet?: boolean;
  onChange: (shapes: OverlayShape[]) => void;
}) {
  const t = useT("shape");
  const id = useId();
  // Of a millimeter, or of a degree. A finger presses − and + for large steps, and types the small ones.
  const step = tablet ? 1 : 0.1;
  const one = shapes.length === 1 ? shapes[0] : undefined;
  const [target, setTarget] = useState<Target>(shapes.length > 1 ? "selection" : "page");
  const [ratio, setRatio] = useState(one?.type === "image");
  const [edges, setEdges] = useState<PlacementEdges>({ horizontal: "left", vertical: footer ? "bottom" : "top" });
  const bounds = selectionBox(shapes);
  const page = area.page;
  const reference = edgePosition(page, edges);
  const point = edgePosition(bounds, edges);
  const left = edges.horizontal === "left" ? 1 : -1;
  const top = edges.vertical === "top" ? 1 : -1;
  const x = (point.x - reference.x) * left;
  const y = (point.y - reference.y) * top;
  const overflow = bounds.x < page.x - 0.001 || bounds.y < page.y - 0.001
    || bounds.x + bounds.w > page.x + page.w + 0.001 || bounds.y + bounds.h > page.y + page.h + 0.001;
  const size = one && getShapeDimensionBounds(one);
  const ends = one && lineEnds(one);
  const box = one && one.type !== "line" && one.type !== "arrow" && one.type !== "group" && one.type !== "tableShape";
  const automatic = one?.type === "text";
  function length(key: string, label: string, px: number, change: (value: number) => void, minPx?: number) {
    return <SettingsNumberField key={key} id={id + key} label={label} unit="mm" step={step}
      min={minPx === undefined ? -10000 : Math.ceil(minPx / MM_TO_PX * 10) / 10} max={10000}
      value={px / MM_TO_PX} onChange={(mm) => {
        // Tabbing through a field must not round the untouched source coordinate.
        const rounded = Math.round(mm * 10) / 10;
        if (rounded !== Math.round(px / MM_TO_PX * 10) / 10) change(rounded * MM_TO_PX);
      }} />;
  }
  return <>
    <div className={styles.fields} data-tablet={tablet || undefined}>
      <Select variant="field" aria-label={t("placement.axes") + " X"} value={edges.horizontal}
        options={["left", "right"].map((value) => ({ value, label: t(value === "left" ? "placement.left" : "placement.right") }))}
        onChange={(value) => setEdges({ ...edges, horizontal: value === "left" ? "left" : "right" })} />
      <Select variant="field" aria-label={t("placement.axes") + " Y"} value={edges.vertical}
        options={["top", "bottom"].map((value) => ({ value, label: t(value === "top" ? "placement.top" : "placement.bottom") }))}
        onChange={(value) => setEdges({ ...edges, vertical: value === "top" ? "top" : "bottom" })} />
      {length("x", "X", x, (next) => onChange(moveShapes(shapes, left * (next - x), 0)))}
      {length("y", "Y", y, (next) => onChange(moveShapes(shapes, 0, top * (next - y))))}
      {one && size && box && <>
        {length("width", t("placement.width"), size.w, (w) => onChange([changeSize(one,
          { w, ...(ratio && !automatic ? { h: size.h * w / size.w } : {}) }, edges)]),
          automatic ? MIN_TEXT_SHAPE_WIDTH : MIN_BOX_SHAPE_SIZE)}
        {automatic ? <span>{t("placement.auto")}</span> :
          length("height", t("placement.height"), size.h, (h) => onChange([changeSize(one,
            { h, ...(ratio ? { w: size.w * h / size.h } : {}) }, edges)]), MIN_BOX_SHAPE_SIZE)}
      </>}
      {one && ends?.map((p, i) => [
        length("x" + i, t(i ? "placement.endX" : "placement.startX"), p.x - page.x,
          (v) => onChange([changeLineEnd(one, i, { x: page.x + v })])),
        length("y" + i, t(i ? "placement.endY" : "placement.startY"), p.y - page.y,
          (v) => onChange([changeLineEnd(one, i, { y: page.y + v })])),
      ])}
      {one && one.type !== "group" && one.type !== "tableShape" &&
        <SettingsNumberField id={id + "angle"} label={t("placement.angle")} unit="°"
          min={-360} max={360} step={step} value={getShapeRotation(one) * 180 / Math.PI}
          onChange={(degrees) => {
            const rounded = Math.round(degrees * 10) / 10;
            if (rounded !== Math.round(getShapeRotation(one) * 1800 / Math.PI) / 10) {
              onChange([changeSize(one, { degrees: rounded }, edges)]);
            }
          }} />}
      {box && !automatic && <Inline justify={tablet ? "between" : "end"}>
        <span>{t("placement.ratio")}</span>
        <Switch label={t("placement.ratio")} checked={ratio} onCheckedChange={setRatio} />
      </Inline>}
    </div>
    {!one && <span>{t("placement.single")}</span>}
    <SettingsField label={t("placement.relative")}>
      <ChoiceGroup<Target> columns={one ? 2 : 3} aria-label={t("placement.relative")} value={target} onChange={setTarget}
        options={[
          { value: "page", label: t("placement.paper"), icon: File },
          { value: "margins", label: t("placement.margins"), icon: Frame },
          ...(one ? [] : [{ value: "selection" as const, label: t("placement.selection"), icon: Group }]),
        ]} />
    </SettingsField>
    <Inline justify="between" gap={tablet ? "none" : undefined} wrap>
      {alignments.map(([action, label, Icon]) => (
        <IconButton key={action} size="sm" tone={tablet ? "ghost" : undefined} label={t(label)}
          onClick={() => onChange(alignPlacement(shapes, target === "selection" ? bounds : area[target], action))}>
          <Icon size={16} aria-hidden />
        </IconButton>
      ))}
    </Inline>
    {overflow && <span role="status">{t("placement.overflow")}</span>}
  </>;
}
