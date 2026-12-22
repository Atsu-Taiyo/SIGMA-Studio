import { describe, expect, it } from "vitest";

import { decodeInkData, encodeInkData, type InkPoint } from "./ink-data";

/**
 * 筆跡のデータ (docs/sigma-doc-schema.md「筆跡のデータ」)。点と筆圧などは 1 つの値で、合流で片方だけ
 * 書き換わることがない。欠けたデータは分かる形で断る。
 */
const stroke = (count: number, samples: boolean): InkPoint[] => Array.from({ length: count }, (_, i) => ({
  x: 120 + i * 0.75, y: 340 + Math.sin(i / 5) * 40,
  ...(samples && { pressure: 0.5 + Math.sin(i / 3) / 2, altitude: 1.2, azimuth: 0.7, time: i * 8.333 }),
}));

describe("ink data", () => {
  it("round-trips points and samples within the stored precision", () => {
    const points = stroke(32, true);
    const decoded = decodeInkData(encodeInkData(points));
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.points).toHaveLength(32);
    decoded.points.forEach((point, i) => {
      expect(point.x).toBeCloseTo(points[i].x, 1);
      expect(point.y).toBeCloseTo(points[i].y, 1);
      expect(point.pressure!).toBeCloseTo(points[i].pressure!, 1);
      expect(Math.abs(point.time! - points[i].time!)).toBeLessThanOrEqual(1);
    });
  });

  it("keeps a stroke without samples small", () => {
    expect(encodeInkData(stroke(4, false)).length).toBeLessThan(60);
    expect(encodeInkData(stroke(32, true)).length).toBeLessThan(450);
  });

  it("refuses data that was cut short or altered, instead of drawing part of it", () => {
    const data = encodeInkData(stroke(32, true));
    expect(decodeInkData(data.slice(0, -8))).toMatchObject({ ok: false });
    const altered = data.slice(0, 20) + (data[20] === "A" ? "B" : "A") + data.slice(21);
    expect(decodeInkData(altered)).toMatchObject({ ok: false });
    expect(decodeInkData("")).toMatchObject({ ok: false });
  });

  it("measures time from the first point of the stroke", () => {
    const points = stroke(3, true).map((point, i) => ({ ...point, time: 1_734_000_000_000 + i * 10 }));
    const decoded = decodeInkData(encodeInkData(points));
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.points.map((point) => point.time)).toEqual([0, 10, 20]);
  });
});
