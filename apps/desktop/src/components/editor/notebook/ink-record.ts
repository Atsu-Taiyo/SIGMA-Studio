import type { InkStyle } from "@/features/document";
import { inkPoint, readScratchOut, strokeBounds, type InkPoint, type InkStroke } from "@/features/drawing";
import type { HeldShape } from "./held-shape";

/**
 * The record of strokes written with the pen, kept on this device only when it is turned on in the settings: the
 * last `RECORD_SIZE` strokes, what the page made of them and why, and whether that was undone at once. It holds the
 * points of the strokes and nothing else of the note: no name, no text, no picture. It is never sent; "export" hands
 * the file to the share sheet of the iPad, where the user chooses where it goes.
 *
 * A record is a test case as it is (`recordedCases`): the points as the page heard them, and the strokes under a
 * scribble, so that the judgments can be measured again on real pencils.
 */
export const RECORD_SIZE = 200;
/** An undo this soon after a stroke takes back what the page made of it. */
const UNDO_MS = 8000;
/** At most this many strokes under a scribble are kept with it. */
const UNDER = 40;

export interface InkRecord {
  brush: InkStyle["brush"];
  /** Points of the screen in one of the page, when it was written. */
  scale: number;
  /** x, y, ms from the first point, pressure, for each point; to a tenth. */
  points: number[];
  /** What the page made of it: a shape, a scribble which took strokes away, or nothing. */
  made: "shape" | "scratch" | "none";
  shape?: HeldShape["kind"];
  /** When the shape appeared, ms from the first point. */
  heldAt?: number;
  /** The measures of a scribble, and why it was none when it was not. */
  scratch?: { no?: string; passes: number; pass: number; gap: number; straight: number; rate: number; crossed: number; ends: number; taken: number };
  /** Strokes under it which the scribble may have meant, in the same form as `points` without time. */
  under?: { id: string; taken: boolean; points: number[] }[];
  /** It was undone soon after. What it made was not meant. */
  undone?: boolean;
  /** Filled in by hand when a stroke is used as a test: what it should have made. */
  expect?: "shape" | "scratch" | "none";
}

const round = (value: number) => Math.round(value * 10) / 10;
const flat = (points: readonly InkPoint[]) => {
  const t0 = points[0]?.time ?? 0;
  return points.flatMap(p => [round(p.x), round(p.y), Math.round((p.time ?? t0) - t0), round((p.pressure ?? 0) * 100) / 100]);
};

let memory: InkRecord[] = [];
let loaded: Promise<void> | undefined;
const DB = "sigma-ink-record", STORE = "strokes";
function open(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  return new Promise(resolve => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
  });
}
async function load() {
  const db = await open();
  if (!db) return;
  const all = await new Promise<InkRecord[]>(resolve => {
    const request = db.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as InkRecord[]);
    request.onerror = () => resolve([]);
  });
  db.close();
  memory = [...all, ...memory].slice(-RECORD_SIZE);
}
const ready = () => (loaded ??= load());
async function persist() {
  const db = await open();
  if (!db) return;
  const store = db.transaction(STORE, "readwrite").objectStore(STORE);
  store.clear();
  for (const record of memory) store.add(record);
  store.transaction.oncomplete = () => db.close();
}
let pending = 0;
/** Writing waits for a pause in the writing, so that it never holds up the pencil. */
function later() {
  if (typeof window === "undefined") return;
  window.clearTimeout(pending);
  pending = window.setTimeout(() => void ready().then(persist), 1500);
}

/** What a stroke made, kept when the record is on. The work is done after the stroke has been drawn. */
export function recordStroke(stroke: { points: readonly InkPoint[]; brush: InkStyle["brush"]; scale: number; held?: HeldShape; heldAt?: number },
  strokes: () => readonly InkStroke[], erased?: ReadonlyMap<string, readonly InkStroke[]>) {
  const { points, brush, scale, held } = stroke;
  if (points.length < 2) return;
  const scratching = !held && brush !== "highlighter" && brush !== "tape";
  // The strokes under it are taken now, before the scribble takes them away.
  const below = scratching && readScratchOut(points, [], { scale, brush }).no === "blank" ? nearby(points, strokes()) : [];
  const run = () => {
    const record: InkRecord = { brush, scale: round(scale * 100) / 100, points: flat(points), made: "none" };
    if (held) { record.made = "shape"; record.shape = held.kind; record.heldAt = stroke.heldAt; }
    else if (scratching) {
      const shape = readScratchOut(points, [], { scale, brush });
      if (shape.no !== "short") {
        const near = below;
        const reading = near.length ? readScratchOut(points, near, { scale, brush }) : shape;
        record.scratch = { no: reading.no, passes: reading.passes, pass: round(reading.pass), gap: round(reading.gap), straight: round(reading.straight * 100) / 100,
          rate: round(Math.min(reading.rate, 99)), crossed: round(reading.crossed * 100) / 100, ends: round(reading.ends * 100) / 100, taken: erased?.size ?? 0 };
        if (near.length) record.under = near.map(s => ({ id: s.id, taken: !!erased?.has(s.id), points: s.props.points.flatMap(p => { const at = inkPoint(s, p); return [round(at.x), round(at.y)]; }) }));
        if (erased?.size) record.made = "scratch";
      }
    }
    memory.push(record);
    if (memory.length > RECORD_SIZE) memory = memory.slice(-RECORD_SIZE);
    last = { at: performance.now(), record };
    later();
  };
  if (typeof window === "undefined") run(); else window.setTimeout(run, 0);
}
let last: { at: number; record: InkRecord } | undefined;
/** An undo right after a stroke which made a shape or took strokes away says that it was not meant. */
export function recordUndo() {
  if (!last || performance.now() - last.at > UNDO_MS || last.record.made === "none") return;
  last.record.undone = true;
  last = undefined;
  later();
}

function nearby(points: readonly InkPoint[], strokes: readonly InkStroke[]) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y), pad = 20;
  const box = { left: Math.min(...xs) - pad, right: Math.max(...xs) + pad, top: Math.min(...ys) - pad, bottom: Math.max(...ys) + pad };
  return strokes.filter(s => {
    const b = strokeBounds([s]);
    return b.left <= box.right && b.left + b.width >= box.left && b.top <= box.bottom && b.top + b.height >= box.top;
  }).slice(0, UNDER);
}

/** The records as one file. */
export async function exportRecords(): Promise<string> {
  await ready();
  return JSON.stringify({ format: "sigma-ink-record", version: 1, strokes: memory });
}
export async function recordCount() {
  await ready();
  return memory.length;
}
export async function clearRecords() {
  memory = [];
  last = undefined;
  await ready();
  memory = [];
  await persist();
}

/** The records of a file as test cases: the points of the stroke and of what lay under it, and what it should make. */
export function recordedCases(json: string) {
  const file = JSON.parse(json) as { format?: string; strokes?: InkRecord[] };
  if (file.format !== "sigma-ink-record" || !Array.isArray(file.strokes)) throw new Error("Not a record of strokes");
  return file.strokes.map((record, index) => {
    const points: InkPoint[] = [];
    for (let i = 0; i + 3 < record.points.length; i += 4) {
      const [x, y, time, pressure] = record.points.slice(i, i + 4);
      points.push({ x, y, time, pressure });
    }
    const under = (record.under ?? []).map((s): InkStroke => {
      const [x, y] = s.points;
      return { type: "line", id: s.id, x, y, stackLayer: "foreground", props: { kind: "freehand", closed: false, color: "#000", dash: "solid", size: "xl",
        points: Array.from({ length: s.points.length / 2 }, (_, k) => ({ x: s.points[2 * k] - x, y: s.points[2 * k + 1] - y })), ink: { brush: "pen", width: 2 } } } as InkStroke;
    });
    // Without a label, what happened stands, unless it was undone at once.
    const expected = record.expect ?? (record.undone ? "none" : record.made);
    return { index, record, points, under, expected };
  });
}
