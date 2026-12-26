import { memo, useMemo } from "react";
import { TEX_BODY_FONT_FAMILY, type ChemicalStructureSpec } from "@/features/document";
import { chemicalStructureLayout } from "../chemical-structure-layout";

interface Props {
  spec: ChemicalStructureSpec;
  width: number;
  height: number;
}

/** One drawing for live shapes and serialized page overlays. Inline dimensions
 * keep the page's full-size SVG stylesheet from stretching a nested viewport. */
export const ChemicalStructureView = memo(function ChemicalStructureView({ spec, width, height }: Props) {
  const layout = useMemo(() => chemicalStructureLayout(spec), [spec]);
  return (
    <svg
      className="chemical-structure-svg"
      width={width}
      height={height}
      style={{ width, height, display: "block" }}
      viewBox={layout.viewBox}
      preserveAspectRatio="xMidYMid meet"
      fontFamily={TEX_BODY_FONT_FAMILY}
      fontWeight="normal"
      fill="black"
    >
      <g stroke="black" strokeWidth={1.6} strokeLinecap="round">
        {layout.lines.map((line, i) => <line key={i} {...line} />)}
      </g>
      {layout.wedges.map((points, i) => <polygon key={i} points={points} />)}
      {layout.dots.map((dot, i) => <circle key={i} cx={dot.x} cy={dot.y} r={dot.r} />)}
      {layout.labels.map(({ x, y, text, size, width: advance, italic }, i) => (
        <text
          key={i} x={x} y={y} fontSize={size} fontStyle={italic ? "italic" : "normal"}
          textLength={advance} lengthAdjust="spacingAndGlyphs"
        >{text}</text>
      ))}
    </svg>
  );
});
