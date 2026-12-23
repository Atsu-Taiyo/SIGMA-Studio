import type { OverlaySnapGuide } from "@/features/drawing";

/** 吸着した相手の線と、線の端をつなぐ図形の輪郭。iPad の画面 (`notebook/DragLines.tsx`) も同じものを出す。 */
export function SnapGuides({ guides }: { guides: readonly OverlaySnapGuide[] }) {
  const lineGuides = guides.filter((guide): guide is Extract<OverlaySnapGuide, { type: "line" }> => guide.type === "line");
  const connection = guides.find((guide) => guide.type === "connection");
  if (lineGuides.length === 0 && !connection) return null;

  return (
    <svg className="overlay-snap-guides" aria-hidden="true">
      {connection && (
        <g className="overlay-connection-guide">
          {connection.paths.map((path, index) => (
            <polyline key={index} points={path.map(({ x, y }) => `${x},${y}`).join(" ")} />
          ))}
          {connection.points.map(({ x, y }, index) => (
            <circle key={index} cx={x} cy={y} r={connection.radius} />
          ))}
          {connection.active && (
            <circle className="active" cx={connection.active.x} cy={connection.active.y} r={connection.radius} />
          )}
        </g>
      )}
      {lineGuides.map((guide, index) => (
        <line
          key={`line-${guide.axis}-${guide.value}-${index}`}
          className="overlay-snap-guide-line"
          x1={guide.axis === "x" ? guide.value : guide.start}
          y1={guide.axis === "x" ? guide.start : guide.value}
          x2={guide.axis === "x" ? guide.value : guide.end}
          y2={guide.axis === "x" ? guide.end : guide.value}
        />
      ))}
    </svg>
  );
}
