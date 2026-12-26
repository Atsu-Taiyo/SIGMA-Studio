import { normalizeOverlaySnapshot, type OverlayLineShape, type OverlayShape } from "@/features/document";
import { pxToPt } from "@/features/document/overlay-text-font";

export type Point = [number, number];
export type Pattern = "diagonalHatch" | "dots";
type Stroke = Partial<Omit<OverlayLineShape["props"], "points">>;
const pen = { color: "#000000", size: "s", dash: "solid" } as const;

/** Coordinates are local while drawing. SigmaDoc stores all group members in page coordinates.
 * IDs here only identify template members. Both paste and material insertion remap the full tree. */
export class Drawing {
  private readonly shapes: OverlayShape[] = [];
  private parentId?: string;
  private x = 0;
  private y = 0;

  constructor(private readonly liquidName: string) {}

  group(name: string, x: number, y: number, draw: () => void) {
    const parentId = this.parentId;
    this.parentId = this.addGroup(name);
    this.x += x;
    this.y += y;
    draw();
    this.x -= x;
    this.y -= y;
    this.parentId = parentId;
  }

  private at(x: number, y: number) {
    return { id: "part_" + this.shapes.length, x: x + this.x, y: y + this.y,
      ...(this.parentId ? { parentId: this.parentId } : {}) };
  }

  private addGroup(name: string) {
    const base = this.at(0, 0);
    this.shapes.push({ ...base, type: "group", props: { name, w: 1, h: 1 } });
    return base.id;
  }

  line(vertices: Point[], options: Stroke = {}) {
    const left = Math.min(...vertices.map(([x]) => x));
    const top = Math.min(...vertices.map(([, y]) => y));
    const points = vertices.map(([x, y]) => ({ x: x - left, y: y - top }));
    this.shapes.push({ ...this.at(left, top), type: "line",
      props: { ...pen, kind: "polyline", points, closed: false, ...options } });
  }

  polygon(points: Point[], fillColor = "#ffffff") {
    this.line(points, { closed: true, fill: "solid", fillColor });
  }

  rect(x: number, y: number, w: number, h: number, fillColor = "#ffffff", radius = 0) {
    this.shapes.push({ ...this.at(x, y), type: "geo",
      props: { ...pen, geo: "rectangle", w, h, radius, fill: "solid", fillColor, labelColor: pen.color } });
  }

  circle(cx: number, cy: number, r: number, fillColor = "#ffffff") {
    this.shapes.push({ ...this.at(cx - r, cy - r), type: "geo",
      props: { ...pen, geo: "ellipse", w: r * 2, h: r * 2, fill: "solid", fillColor, labelColor: pen.color } });
  }

  formula(cx: number, cy: number, source: string, size = 14) {
    this.label(cx, cy, source, size, "\\ce{" + source + "}");
  }

  label(cx: number, cy: number, text: string, size = 14, tex?: string) {
    const w = Math.max(12, text.length * size * .8 + 4);
    const base = this.at(cx - w / 2, cy - size / 2);
    this.shapes.push({ ...base, type: "text", props: {
      w, h: size, fontSize: pxToPt(size), textWrap: "none", size: "s", color: pen.color,
      blocks: [{ id: base.id + "_label", type: "paragraph", align: "center", children: tex
        ? [{ type: "mathInline", id: base.id + "_math", display: "inline", tex }]
        : [{ type: "text", text }] }],
    } });
  }

  curve(points: Point[], options: Stroke = {}) {
    this.line(points, { kind: "curve", ...options });
  }

  arrow(from: Point, to: Point) {
    this.line([from, to], { arrowheadEnd: "openArrow" });
  }

  tube(points: Point[]) {
    this.line(points, { size: "xl" });
    this.line(points, { size: "l", color: "#ffffff" });
  }

  // Closed lines alone have vertex handles. Group the fill with its surface so a
  // vertical resize moves the liquid level with the normal edge handle.
  liquid(points: Point[], pattern: Pattern = "diagonalHatch", ...surfaces: Point[][]) {
    this.group(this.liquidName, 0, 0, () => {
      this.line(points, { closed: true, strokeOpacity: 0, fill: "solid", fillColor: "#ffffff", fillPattern: pattern });
      if (!surfaces.length) surfaces.push([points[0], points.at(-1)!]);
      for (const surface of surfaces) this.line(surface);
    });
  }

  snapshot() {
    return normalizeOverlaySnapshot({ version: 1, shapes: this.shapes, assets: {} });
  }
}
