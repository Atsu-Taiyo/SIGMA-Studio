import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import { Resvg } from "@resvg/resvg-js";
import type { InkPoint } from "@/features/drawing";
import { recognizeShape, shapePoints, type HeldShape, type ShapeKind } from "./held-shape";
import { judge, letters, random, shapes, type Drawn } from "./held-shape-strokes";

/**
 * Measures the recognition of shapes and writes a table and pictures. It runs only when asked:
 *   HELD_SHAPE_DATA=<folder> HELD_SHAPE_OUT=<folder> vitest run held-shape.measure
 * The folder may hold strokes drawn by people: Quick, Draw! (CC BY 4.0) as `<word>.part`, the first lines of
 * `full/raw/<word>.ndjson`, and the UJI Pen Characters 2 (CC BY 4.0) as `ujipenchars2.txt`. Neither is kept here.
 */
const data = process.env.HELD_SHAPE_DATA, out = process.env.HELD_SHAPE_OUT;
const MM = 96 / 25.4;
type Point = { x: number; y: number };

function rest(r: () => number, points: Point[]): InkPoint[] {
  const last = points[points.length - 1], tail = Array.from({ length: 10 + Math.floor(r() * 50) }, () => ({ x: last.x + (r() - .5) * 2.4, y: last.y + (r() - .5) * 2.4 }));
  return [...points, ...tail].map(p => ({ ...p, pressure: .5 }));
}
function fit(points: Point[], size: number, r: () => number): Point[] {
  const xs = points.map(p => p.x), ys = points.map(p => p.y), x0 = Math.min(...xs), y0 = Math.min(...ys);
  const k = size / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 1e-9), ox = 100 + r() * 400, oy = 100 + r() * 600;
  return points.map(p => ({ x: ox + (p.x - x0) * k, y: oy + (p.y - y0) * k }));
}

const WORDS: Record<string, ShapeKind> = { circle: "ellipse", square: "quadrilateral", triangle: "triangle", line: "line", zigzag: "polyline" };
function quickDraw(r: () => number): Drawn[] {
  const all: Drawn[] = [];
  for (const [word, expected] of Object.entries(WORDS)) {
    const file = join(data!, word + ".part");
    if (!existsSync(file)) continue;
    const lines = readFileSync(file, "utf8").split("\n").slice(0, -1);
    for (const line of lines) {
      let drawing: { recognized: boolean; drawing: number[][][] };
      try { drawing = JSON.parse(line); } catch { continue; }
      if (!drawing.recognized || drawing.drawing.length !== 1) continue;
      const [xs, ys] = drawing.drawing[0], size = 90 + r() * 260;
      if (xs.length < 3) continue;
      all.push({ name: "qd-" + word, expected, points: rest(r, fit(xs.map((x, i) => ({ x, y: ys[i] })), size, r)), size });
      if (all.filter(d => d.name === "qd-" + word).length >= 400) break;
    }
  }
  return all;
}

function uji(r: () => number, millimetres: [number, number]): Drawn[] {
  const file = join(data!, "ujipenchars2.txt");
  if (!existsSync(file)) return [];
  const all: Drawn[] = [];
  let name = "", strokes: Point[][] = [];
  const finish = () => {
    if (!strokes.length) return;
    const every = strokes.flat(), xs = every.map(p => p.x), ys = every.map(p => p.y);
    const size = (millimetres[0] + r() * (millimetres[1] - millimetres[0])) * MM;
    const k = size / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1), ox = 100 + r() * 400, oy = 100 + r() * 600;
    for (const stroke of strokes) {
      const placed = stroke.map(p => ({ x: ox + (p.x - Math.min(...xs)) * k, y: oy + (p.y - Math.min(...ys)) * k }));
      all.push({ name, expected: "letter", points: rest(r, placed), size });
    }
    strokes = [];
  };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const word = /^WORD (\S+)/.exec(line);
    if (word) { finish(); name = word[1]; continue; }
    const points = /POINTS \d+ # (.*)/.exec(line);
    if (!points) continue;
    const values = points[1].trim().split(/\s+/).map(Number);
    strokes.push(Array.from({ length: values.length / 2 }, (_, i) => ({ x: values[2 * i], y: values[2 * i + 1] })));
  }
  finish();
  return all;
}

interface Row { group: string; name: string; right: number; all: number; lines: number; ms: number[] }
function measure(group: string, all: Drawn[], rows: Row[], keyOf = (d: Drawn) => d.name, brush: "pen" | "highlighter" = "pen") {
  const found: { drawn: Drawn; shape?: HeldShape }[] = [];
  for (const drawn of all) {
    const start = performance.now(), shape = recognizeShape(drawn.points, brush), ms = performance.now() - start;
    let row = rows.find(r => r.group === group && r.name === keyOf(drawn));
    if (!row) rows.push(row = { group, name: keyOf(drawn), right: 0, all: 0, lines: 0, ms: [] });
    row.all++;
    row.ms.push(ms);
    if (drawn.expected === "letter" && shape?.kind === "line") row.lines++;
    else if (judge(drawn, shape)) row.right++;
    found.push({ drawn, shape });
  }
  return found;
}

function picture(file: string, items: { drawn: Drawn; shape?: HeldShape }[], columns = 8) {
  const cell = 170, rows = Math.ceil(items.length / columns);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${columns * cell}" height="${rows * cell}"><rect width="100%" height="100%" fill="#fff"/>`;
  items.forEach(({ drawn, shape }, i) => {
    const ox = (i % columns) * cell, oy = Math.floor(i / columns) * cell;
    const xs = drawn.points.map(p => p.x), ys = drawn.points.map(p => p.y), x0 = Math.min(...xs), y0 = Math.min(...ys);
    const k = (cell - 34) / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 1);
    const at = (p: Point) => `${(ox + 17 + (p.x - x0) * k).toFixed(1)},${(oy + 26 + (p.y - y0) * k).toFixed(1)}`;
    svg += `<rect x="${ox + 2}" y="${oy + 2}" width="${cell - 4}" height="${cell - 4}" fill="none" stroke="#eee"/>`;
    svg += `<polyline fill="none" stroke="#9aa3ad" stroke-width="2.4" stroke-linejoin="round" points="${drawn.points.map(at).join(" ")}"/>`;
    if (shape) svg += `<polyline fill="none" stroke="#d1453b" stroke-width="2" stroke-linejoin="miter" points="${shapePoints(shape).map(at).join(" ")}"/>`;
    const good = judge(drawn, shape) || (drawn.expected === "letter" && shape?.kind === "line");
    svg += `<text x="${ox + 8}" y="${oy + 17}" font-family="Helvetica" font-size="12" fill="${good ? "#333" : "#d1453b"}">${drawn.name.replace(/[<&]/g, "")} → ${shape?.kind ?? "そのまま"}</text>`;
  });
  writeFileSync(file, new Resvg(svg + "</svg>", { font: { loadSystemFonts: true } }).render().asPng());
}

const percent = (a: number, b: number) => (b ? (a / b * 100).toFixed(1) : "-") + "%";
describe.skipIf(!data || !out)("measured recognition of held shapes", () => {
  it("writes the table and pictures", () => {
    const r = random(2026), rows: Row[] = [];
    const drawn = measure("合成の図形", shapes(11, 200), rows, d => d.expected);
    measure("合成の図形（マーカー）", shapes(12, 100), rows, d => d.expected, "highlighter");
    const people = measure("Quick, Draw! の図形", quickDraw(r), rows);
    const small = measure("合成の文字 4〜12mm", letters(5, 30, [4, 12]), rows, () => "21種");
    const written = measure("UJI の文字 4〜12mm", uji(r, [4, 12]), rows, () => "全文字");
    measure("合成の文字 15〜30mm", letters(6, 30, [15, 30]), rows, () => "21種");
    const large = measure("UJI の文字 15〜30mm", uji(r, [15, 30]), rows, () => "全文字");
    const ms = rows.flatMap(row => row.ms).sort((a, b) => a - b);
    // How the shapes were made even: what was nearly level, round or square became exactly so, and nothing else did.
    const square = (c: Point[]) => c.every((p, i) => {
      const a = c[(i + c.length - 1) % c.length], b = c[(i + 1) % c.length];
      return Math.abs((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) < 1e-6 * Math.hypot(a.x - p.x, a.y - p.y) * Math.hypot(b.x - p.x, b.y - p.y);
    });
    const level = (c: Point[]) => new Set(c.map(p => p.x.toFixed(6))).size === 2 && new Set(c.map(p => p.y.toFixed(6))).size === 2;
    const even = (name: string, test: (shape: HeldShape) => boolean, of: (d: Drawn) => boolean) => {
      const chosen = drawn.filter(({ drawn: d, shape }) => of(d) && shape && judge(d, shape));
      return `| ${name} | ${chosen.length} | ${percent(chosen.filter(({ shape }) => test(shape!)).length, chosen.length)} |`;
    };
    const tidy = [
      "| そろえ方（合成の図形のうち正しく変わったもの） | 数 | 割合 |",
      "|---|---:|---:|",
      even("±3°でかいた長方形が、水平・垂直の長方形になった", s => level(s.corners), d => d.name === "axis-rectangle"),
      even("ほぼ正円（縦横比0.93〜1）が正円になった", s => s.ellipse!.rx === s.ellipse!.ry, d => d.name === "circle"),
      even("縦横比1.3〜3の楕円が楕円のまま残った", s => s.ellipse!.rx !== s.ellipse!.ry, d => d.name === "ellipse"),
      even("ひし形・平行四辺形・台形・一般の四角形が長方形にされなかった", s => !square(s.corners), d => /rhombus|parallelogram|trapezoid|^any/.test(d.name)),
      even("直線のうち±4°でかいたものが水平・垂直になった", s => s.corners[0].x === s.corners[1].x || s.corners[0].y === s.corners[1].y,
        d => d.name === "line" && Math.min(...[0, 90, 180].map(a => Math.abs(Math.abs(Math.atan2(d.corners![1].y - d.corners![0].y, d.corners![1].x - d.corners![0].x) * 180 / Math.PI) - a))) < 3.9 && Math.min(...[0, 90, 180].map(a => Math.abs(Math.abs(Math.atan2(d.corners![1].y - d.corners![0].y, d.corners![1].x - d.corners![0].x) * 180 / Math.PI) - a))) > .01),
    ];
    const lines = [
      "| 組 | 種類 | 数 | 正しく変わった（図形）／変わらなかった（文字） | 文字が直線になった | 文字が図形になった |",
      "|---|---|---:|---:|---:|---:|",
      ...rows.map(row => {
        const letter = row.group.includes("文字");
        return `| ${row.group} | ${row.name} | ${row.all} | ${percent(row.right, row.all)} | ${letter ? percent(row.lines, row.all) : ""} | ${letter ? percent(row.all - row.right - row.lines, row.all) : ""} |`;
      }),
      "",
      ...tidy,
      "",
      `判定の時間: 平均 ${(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(3)} ms、99% ${ms[Math.floor(ms.length * .99)].toFixed(3)} ms、最大 ${ms[ms.length - 1].toFixed(3)} ms（${ms.length} 本、Node で計測）`,
    ];
    writeFileSync(join(out!, "table.md"), lines.join("\n") + "\n");
    const sample = (items: typeof drawn, count: number, wrong = false) => {
      const chosen = items.filter(({ drawn: d, shape }) => wrong ? !(judge(d, shape) || (d.expected === "letter" && shape?.kind === "line")) : true);
      return chosen.filter((_, i) => i % Math.max(1, Math.floor(chosen.length / count)) === 0).slice(0, count);
    };
    picture(join(out!, "shapes.png"), sample(drawn, 48));
    picture(join(out!, "quickdraw.png"), sample(people, 40));
    picture(join(out!, "misses.png"), [...sample(drawn, 16, true), ...sample(people, 24, true)]);
    picture(join(out!, "letters.png"), [...sample(small, 16), ...sample(written, 24, true), ...sample(written, 8)]);
    picture(join(out!, "large-letters.png"), sample(large, 40, true));
  }, 600_000);
});
