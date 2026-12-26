import type { Pen, Ring } from "./structure-tools";

const paths = {
  single: "M2 12H22",
  double: "M2 9H22M2 15H22",
  triple: "M2 7H22M2 12H22M2 17H22",
  hashed: "M3 12v.1M7 11v2M11 10v4M15 9v6M19 8v8M23 7v10",
  wedge: "M2 12L22 7V17Z",
  bold: "M2 10H22V14H2Z",
  five: "M12 2L22 10L18 21H6L2 10Z",
  six: "M12 2L21 7V17L12 22L3 17V7Z",
  benzene: "M12 2L21 7V17L12 22L3 17V7ZM7 8L12 5M18 10V15M7 16L12 19",
  haworth: "M2 12L7 6H17L22 12L17 18H7ZM7 16H17",
  chair: "M2 6L8 14L15 12L22 18L17 8L10 10Z",
};

export function StructureIcon({ tool }: { tool: Pen | Ring | "haworth" | "chair" }) {
  return <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true"
    stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6}
    fill={tool === "wedge" || tool === "bold" ? "currentColor" : "none"}>
    <path d={paths[tool]} />
  </svg>;
}
