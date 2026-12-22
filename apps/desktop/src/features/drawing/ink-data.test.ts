import { describe, expect, it } from "vitest";

import { crc32 } from "node:zlib";

import { recoverSigmaDocument } from "@/lib/sigma-doc-schema";
import { createBlankDocument } from "@/lib/blank-document";
import { decodeInkData, encodeInkData, type InkPoint } from "./ink-data";

/**
 * 筆跡のデータ (docs/sigma-doc-schema.md「筆跡のデータ」)。点と筆圧などは 1 つの値で、合流で片方だけ
 * 書き換わることがない。欠けたデータは分かる形で断る。
 */
const stroke = (count: number, samples: boolean): InkPoint[] => Array.from({ length: count }, (_, i) => ({
  x: 120 + i * 0.75, y: 340 + Math.sin(i / 5) * 40,
  ...(samples && { pressure: 0.5 + Math.sin(i / 3) / 2, altitude: 1.2, azimuth: 0.7, time: i * 8.333 }),
}));

/** docs/sigma-doc-schema.md「筆跡のデータ」の回転ありの固定の例。 */
const ROLL_VECTOR = "AQMD9gHwCA4jqwJkgICA_wDAgP8AAAgAQOAAtSbNJQ";

describe("ink data", () => {
  // docs/sigma-doc-schema.md「筆跡のデータ」の固定の例。別の実装 (iPad・サーバー) でも同じバイト列になる。
  it("writes the fixed bytes of the spec, including missing samples, rounding and the CRC", () => {
    const samples: InkPoint[] = [
      { x: 12.34, y: 56.78, pressure: 0.5, altitude: Math.PI / 4, azimuth: Math.PI, time: 1000 },
      { x: 13, y: 55, pressure: 1, altitude: 0, azimuth: -Math.PI / 2, time: 1008.4 },
      { x: -2.05, y: 60 },
    ];
    const data = encodeInkData(samples);
    expect(data).toBe("AQED9gHwCA4jqwJkgICA_wDAgP8AAAgAWlR43A");
    expect(Buffer.from(data, "base64url").toString("hex")).toBe("010103f601f0080e23ab0264808080ff00c080ff000008005a5478dc");
    expect(encodeInkData([{ x: 0, y: 0 }, { x: 100, y: 0 }])).toBe("AQACAADQDwADV1Hu");
    const decoded = decodeInkData(data);
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.points[2]).toMatchObject({ x: -2, y: 60, pressure: 128 / 255, altitude: Math.PI / 2, azimuth: 0, time: 8 });
  });

  it("adds the roll of Apple Pencil Pro behind the samples, and leaves a stroke without roll byte for byte as it was", () => {
    const rolled: InkPoint[] = [
      { x: 12.34, y: 56.78, pressure: 0.5, altitude: Math.PI / 4, azimuth: Math.PI, time: 1000, roll: Math.PI / 2 },
      { x: 13, y: 55, pressure: 1, altitude: 0, azimuth: -Math.PI / 2, time: 1008.4, roll: -Math.PI / 4 },
      { x: -2.05, y: 60 },
    ];
    const data = encodeInkData(rolled);
    expect(data).toBe(ROLL_VECTOR);
    // The same bytes as without roll, apart from bit 1 of the flags and one byte per point after the times.
    const plain = Buffer.from("AQED9gHwCA4jqwJkgICA_wDAgP8AAAgAWlR43A", "base64url");
    const withRoll = Buffer.from(data, "base64url");
    expect(withRoll[1]).toBe(3);
    expect(withRoll.subarray(2, plain.length - 4)).toEqual(plain.subarray(2, -4));
    expect([...withRoll.subarray(plain.length - 4, -4)]).toEqual([64, 224, 0]);
    const decoded = decodeInkData(data);
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.roll).toBe(true);
    expect(decoded.points.map((point) => point.roll)).toEqual([Math.PI / 2, Math.PI * 7 / 4, 0]);
    // Without roll the stroke has no roll.
    const none = decodeInkData("AQED9gHwCA4jqwJkgICA_wDAgP8AAAgAWlR43A");
    expect(none.ok && none.roll).toBe(false);
    expect(none.ok && none.points.some((point) => "roll" in point)).toBe(false);
  });

  it("refuses roll without samples", () => {
    const body = Buffer.from("AQACAADQDwADV1Hu", "base64url").subarray(0, -4);
    const flagged = Buffer.from([1, 2, ...body.subarray(2), 0, 0]);
    const out = Buffer.alloc(flagged.length + 4);
    flagged.copy(out);
    out.writeUInt32LE(crc32(flagged), flagged.length);
    expect(decodeInkData(out.toString("base64url"))).toMatchObject({ ok: false, reason: "ink roll needs samples" });
  });

  it("refuses unknown flags, an unknown format and trailing bytes", () => {
    const bytes = Buffer.from("AQACAADQDwADV1Hu", "base64url");
    const withCrc = (body: Buffer) => {
      const out = Buffer.alloc(body.length + 4);
      body.copy(out);
      out.writeUInt32LE(crc32(body), body.length);
      return out.toString("base64url");
    };
    const body = bytes.subarray(0, -4);
    expect(decodeInkData(withCrc(Buffer.concat([body])))).toMatchObject({ ok: true });
    expect(decodeInkData(withCrc(Buffer.from([2, ...body.subarray(1)])))).toMatchObject({ ok: false });
    expect(decodeInkData(withCrc(Buffer.from([1, 2, ...body.subarray(2)])))).toMatchObject({ ok: false });
    expect(decodeInkData(withCrc(Buffer.concat([body, Buffer.from([0])])))).toMatchObject({ ok: false });
  });

  it("round-trips points and samples within the stored precision", () => {
    const points = stroke(32, true);
    const decoded = decodeInkData(encodeInkData(points));
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.points).toHaveLength(32);
    decoded.points.forEach((point, i) => {
      // 0.1 px 単位なので、ずれは半単位まで。
      expect(Math.abs(point.x - points[i].x)).toBeLessThanOrEqual(0.05 + 1e-9);
      expect(Math.abs(point.y - points[i].y)).toBeLessThanOrEqual(0.05 + 1e-9);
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

  it("drops a stroke whose data is broken on open, reports it, and keeps the others and the source", () => {
    const good = { id: "good", brush: "pen", color: "#222222", width: 2, pin: { type: "free" }, data: encodeInkData(stroke(4, false)) };
    const broken = { ...good, id: "broken", data: good.data.slice(0, -2) };
    const input = { ...createBlankDocument("欠け"), version: "2.1", ink: { chunks: [{ id: "chunk", strokes: [good, broken] }] } };
    const source = JSON.stringify(input);
    const result = recoverSigmaDocument(input);
    if (!result.ok) throw new Error(result.error);
    expect(result.document.ink?.chunks[0].strokes.map((s) => s.id)).toEqual(["good"]);
    expect(result.issues.some((issue) => JSON.stringify(issue).includes("broken"))).toBe(true);
    expect(JSON.stringify(input)).toBe(source);
  });
});
