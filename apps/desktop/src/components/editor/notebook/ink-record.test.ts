import { describe, expect, it } from "vitest";
import { scratchOut } from "@/features/drawing/scratch-out";
import { inkPoint, type InkPoint, type InkStroke } from "@/features/drawing";
import { scratches } from "../../../../tests/fixtures/pen-cases";
import { clearRecords, exportRecords, recordCount, recordedCases, recordStroke, recordUndo, RECORD_SIZE } from "./ink-record";

const line = (n: number): InkPoint[] => Array.from({ length: n }, (_, i) => ({ x: i * 3, y: 10, time: i * 8, pressure: .5 }));

describe("the record of strokes", () => {
  it("keeps the last strokes, and nothing of the note but their points", async () => {
    await clearRecords();
    for (let i = 0; i < RECORD_SIZE + 5; i++) recordStroke({ points: line(10), brush: "pen", scale: 1 }, () => []);
    expect(await recordCount()).toBe(RECORD_SIZE);
    const file = JSON.parse(await exportRecords());
    expect(file.format).toBe("sigma-ink-record");
    expect(Object.keys(file.strokes[0]).sort()).toEqual(["brush", "made", "points", "scale"]);
    expect(file.strokes[0].points.slice(0, 8)).toEqual([0, 10, 0, .5, 3, 10, 8, .5]);
  });

  it("keeps what lay under a scribble, and an undo right after says that it was not meant", async () => {
    await clearRecords();
    const c = scratches(7, 4).find(c => c.target?.size && scratchOut(c.points, c.under!, () => "x", { scale: c.hand.zoom }))!;
    const taken = new Map<string, InkStroke[]>([...c.target!].map(id => [id, []]));
    recordStroke({ points: c.points, brush: "pen", scale: c.hand.zoom }, () => c.under!, taken);
    recordUndo();
    const [back] = recordedCases(await exportRecords());
    expect(back.record.made).toBe("scratch");
    expect(back.record.undone).toBe(true);
    expect(back.expected).toBe("none");
    expect(back.points).toHaveLength(c.points.length);
    // The strokes under it come back where they were.
    const kept = back.under.find(s => c.target!.has(s.id))!, original = c.under!.find(s => s.id === kept.id)!;
    const at = (s: InkStroke, k: number) => inkPoint(s, s.props.points[k]);
    expect(at(kept, 1).x).toBeCloseTo(at(original, 1).x, 0);
    expect(at(kept, 1).y).toBeCloseTo(at(original, 1).y, 0);
    await clearRecords();
    expect(await recordCount()).toBe(0);
  });

  it("refuses a file which is not a record", () => {
    expect(() => recordedCases(JSON.stringify({ type: "doc" }))).toThrow();
  });
});
