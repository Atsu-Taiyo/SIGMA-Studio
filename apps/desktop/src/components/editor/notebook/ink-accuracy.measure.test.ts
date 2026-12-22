import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import type { InkPoint } from "@/features/drawing";
import { scratchOut } from "@/features/drawing/scratch-out";
import { heldShapes, ring, scratches, writing, page, type PenCase } from "../../../../tests/fixtures/pen-cases";
import { between, frames, hands, penStream, stops, type Spot } from "../../../../tests/fixtures/pen-motion";
import { chance } from "../../../../tests/fixtures/scribbles";
import { recordedCases } from "./ink-record";
import { holdFor, HOLD_MS, recognizeShape, Stillness, STILL_MM, type HeldShape } from "./held-shape";

/**
 * How often "hold to make a shape" and "scribble to erase" do what the hand meant, on strokes made like those of a
 * pencil on an iPad (`pen-motion.ts`) and on strokes drawn by people. It runs only when asked:
 *   INK_MEASURE=1 [INK_DATA=<folder>] [INK_OUT=<folder>] [INK_SET=tune|check] vitest run ink-accuracy.measure
 * INK_DATA may hold Quick, Draw! (CC BY 4.0) as `<word>.part`, the first 3 MB of `full/raw/<word>.ndjson`, and the
 * UJI Pen Characters 2 (CC BY 4.0) as `ujipenchars2.txt`. Neither is kept here. `tune` takes the first half of the
 * drawings and the UJI "trn" writers, `check` the rest and the "tst" writers, and other seeds for the made strokes.
 */
const data = process.env.INK_DATA, out = process.env.INK_OUT, set = process.env.INK_SET === "check" ? "check" : "tune";
const SEED = set === "tune" ? 1 : 2;

type Kind = HeldShape["kind"] | "none";
/** When the page, as it listens to the events of WebKit, turns the stroke into a shape, and which. */
function hold(points: InkPoint[], scale: number, rule: "old" | "new"): { kind: Kind; at?: number } {
  const events = frames(points), kept: InkPoint[] = [events[0][0]];
  const still = new Stillness(STILL_MM, scale);
  still.add([events[0][0]]);
  let since = events[0][0].time!, due = since + HOLD_MS;
  const look = (now: number): HeldShape | undefined | "wait" => {
    const shape = recognizeShape(kept, "pen", scale);
    if (!shape) { due = Infinity; return; }
    const left = holdFor(shape) - (now - since);
    if (left > 1) { due = now + left; return "wait"; }
    return shape;
  };
  for (const [i, frame] of events.entries()) {
    const now = frame[frame.length - 1].time!;
    while (due <= now) {
      const found = look(due);
      if (found && found !== "wait") return { kind: found.kind, at: due };
    }
    if (i === 0) continue;
    const before = kept[kept.length - 1], added: InkPoint[] = [];
    for (const p of frame) {
      if (Math.hypot(kept[kept.length - 1].x - p.x, kept[kept.length - 1].y - p.y) < .4) continue;
      kept.push(p); added.push(p);
    }
    if (!added.length) continue;
    const last = added[added.length - 1];
    if (rule === "old" ? Math.hypot(before.x - last.x, before.y - last.y) > .75 : still.add(added)) {
      since = rule === "old" ? now : still.since;
      due = since + HOLD_MS;
    }
  }
  return { kind: "none" };
}

interface Row { set: string; group: string; name: string; right: number; all: number; wrong: number; late: number[]; ms: number[] }
const rows: Row[] = [];
function row(group: string, name: string) {
  let r = rows.find(r => r.group === group && r.name === name);
  if (!r) rows.push(r = { set, group, name, right: 0, all: 0, wrong: 0, late: [], ms: [] });
  return r;
}

function measureHold(cases: PenCase[], group: string, rule: "old" | "new") {
  for (const c of cases) {
    const r = row(group, c.name), start = performance.now(), got = hold(c.points, c.hand.zoom, rule);
    r.ms.push(performance.now() - start);
    r.all++;
    const end = c.points[c.points.length - 1].time! - 1200;
    if (c.shape === "none") { if (got.kind !== "none") r.wrong++; else r.right++; continue; }
    if (got.kind === c.shape) { r.right++; r.late.push(got.at! - end); } else if (got.kind !== "none") r.wrong++;
  }
}

let ids = 0;
function measureScratch(cases: PenCase[], group: string) {
  for (const c of cases) {
    const r = row(group, c.name), start = performance.now();
    const rest = scratchOut(c.points, c.under!, () => "rest-" + ids++, { scale: c.hand.zoom });
    r.ms.push(performance.now() - start);
    r.all++;
    const touched = rest ? [...rest.keys()] : [];
    if (!c.target) { if (touched.length) r.wrong++; else r.right++; continue; }
    const extra = touched.some(id => !c.target!.has(id));
    const all = [...c.target].every(id => rest?.has(id) && rest.get(id)!.length === 0);
    if (extra) r.wrong++;
    else if (all) r.right++;
  }
}

const MMW = (k: number) => k;
/** Quick, Draw! drawings of one stroke, as spots in mm, `size` mm large. */
function quickDraw(word: string, from: number, count: number, size: [number, number], seed: number) {
  const file = join(data ?? "", word + ".part");
  if (!data || !existsSync(file)) return [];
  const found: Spot[][] = [], next = chance(seed);
  for (const line of readFileSync(file, "utf8").split("\n").slice(0, -1)) {
    let d: { recognized: boolean; drawing: number[][][] };
    try { d = JSON.parse(line); } catch { continue; }
    if (!d.recognized || d.drawing.length !== 1 || d.drawing[0][0].length < 3) continue;
    const [xs, ys] = d.drawing[0], x0 = Math.min(...xs), y0 = Math.min(...ys);
    const k = between(next, ...size) / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 1);
    found.push(xs.map((x, i): Spot => [MMW((x - x0) * k), (ys[i] - y0) * k]));
    if (found.length >= from + count) break;
  }
  return found.slice(from);
}
/** The characters of the UJI Pen Characters 2, by writer set, each as its strokes. */
function uji(writers: "trn" | "tst") {
  const file = join(data ?? "", "ujipenchars2.txt");
  if (!data || !existsSync(file)) return [];
  const all: { name: string; strokes: Spot[][] }[] = [];
  let take = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const word = /^WORD (\S+) ([a-z]+)_/.exec(line);
    if (word) { take = word[2] === writers; if (take) all.push({ name: word[1], strokes: [] }); continue; }
    const points = /POINTS \d+ # (.*)/.exec(line);
    if (!points || !take) continue;
    const v = points[1].trim().split(/\s+/).map(Number);
    all[all.length - 1].strokes.push(Array.from({ length: v.length / 2 }, (_, i): Spot => [v[2 * i], v[2 * i + 1]]));
  }
  return all;
}

const percent = (a: number, b: number) => (b ? (a / b * 100).toFixed(1) : "-") + "%";
const quantile = (v: number[], q: number) => v.length ? [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))] : NaN;

describe.skipIf(!process.env.INK_MEASURE)("measured accuracy of ink gestures", () => {
  const rule = (process.env.INK_RULE === "old" ? "old" : "new") as "old" | "new";
  it.skipIf(process.env.INK_ONLY === "scratch")("holds", () => {
    measureHold(heldShapes(SEED, 60), "止めて図形（合成）", rule);
    const words = { circle: "ellipse", square: "quadrilateral", triangle: "triangle", line: "line", zigzag: "polyline" } as const;
    for (const [word, shape] of Object.entries(words)) {
      const drawings = quickDraw(word, set === "tune" ? 0 : 200, 200, [15, 60], SEED);
      measureHold(drawings.map((spots, i) => {
        const next = chance(SEED * 7000 + i), hand = hands(next);
        return { group: "", name: "Quick, Draw! " + word, shape, hand, points: penStream(next, spots, hand, stops(next)) };
      }), "止めて図形（人の線）", rule);
    }
    // Letters whose writer rested at the end of a stroke before lifting the pencil.
    const letters = uji(set === "tune" ? "trn" : "tst");
    const lettersAt = (mm: [number, number], name: string) => measureHold(letters.flatMap(({ strokes }, i) => {
      const next = chance(SEED * 9000 + i), hand = hands(next), every = strokes.flat(), ys = every.map(p => p[1]), xs = every.map(p => p[0]);
      const k = between(next, ...mm) / Math.max(Math.max(...ys) - Math.min(...ys), 1);
      return strokes.filter(s => s.length > 1).map(s => ({ group: "", name, shape: "none" as const, hand,
        points: penStream(next, s.map(([x, y]): Spot => [(x - Math.min(...xs)) * k, (y - Math.min(...ys)) * k]), hand, stops(next)) }));
    }), "止めた文字（UJI）", rule);
    lettersAt([4, 8], "4〜8mm の文字を止めた");
    lettersAt([10, 20], "10〜20mm の文字を止めた");
  }, 600_000);

  it("scratches", () => {
    measureScratch(scratches(SEED, 60), "ぐちゃぐちゃで消す（合成）");
    measureScratch(writing(SEED, 60), "残すもの（合成）");
    const letters = uji(set === "tune" ? "trn" : "tst");
    for (const over of [false, true]) measureScratch(letters.flatMap(({ strokes }, i) => {
      const next = chance(SEED * 11000 + i + (over ? 1 : 0)), hand = hands(next), h = between(next, 4, 8);
      const { under, box } = page(next, "23", hand, h), every = strokes.flat(), ys = every.map(p => p[1]), xs = every.map(p => p[0]);
      const k = h / Math.max(Math.max(...ys) - Math.min(...ys), 1), x = over ? box[0] : box[0] + box[2] + 3 * h;
      return strokes.filter(s => s.length > 1).map(s => ({ group: "", name: over ? "UJI の字を字の上に" : "UJI の字を字の横に", hand, under,
        points: penStream(next, s.map(([px, py]): Spot => [x + (px - Math.min(...xs)) * k, box[1] + (py - Math.min(...ys)) * k]), hand) }));
    }), "残すもの（人の字）");
  }, 600_000);

  it("writes the table", () => {
    const lines = ["| 組 | 種類 | 数 | 正しい | 誤って効いた | 遅れ中央値 ms | 判定 99% ms |", "|---|---|---:|---:|---:|---:|---:|"];
    for (const r of rows) lines.push(`| ${r.group} | ${r.name} | ${r.all} | ${percent(r.right, r.all)} | ${percent(r.wrong, r.all)} | ${r.late.length ? quantile(r.late, .5).toFixed(0) : ""} | ${quantile(r.ms, .99).toFixed(2)} |`);
    const text = `規則: ${rule}、組: ${set}\n\n` + lines.join("\n") + "\n";
    console.log(text);
    if (out) { mkdirSync(out, { recursive: true }); writeFileSync(join(out, `table-${rule}-${set}.md`), text); }
  });
});

/**
 * Strokes recorded on an iPad (「書いた線の記録」, `ink-record.ts`) judged again by the rules of this checkout:
 *   INK_RECORD=<ink-record.json> [INK_OUT=<folder>] vitest run ink-accuracy.measure
 * A stroke counts as right when the rules make what it was meant to make: what happened on the iPad, unless it was
 * undone at once, or what `expect` says when it was filled in by hand. The file is not kept in the repository.
 */
describe.skipIf(!process.env.INK_RECORD)("recorded strokes", () => {
  it("are judged again", () => {
    const cases = recordedCases(readFileSync(process.env.INK_RECORD!, "utf8"));
    const lines = ["| # | 画 | iPad で | 取り消し | 期待 | いま | 止めた所の揺れ mm |", "|---:|---|---|---|---|---|---:|"];
    let right = 0;
    const jitter: number[] = [];
    for (const { index, record, points, under, expected } of cases) {
      const shape = hold(points, record.scale, "new");
      const rest = shape.kind === "none" && under.length ? scratchOut(points, under, () => "rest-" + ids++, { scale: record.scale, brush: record.brush }) : undefined;
      const now = shape.kind !== "none" ? "shape" : rest?.size ? "scratch" : "none";
      if (now === expected) right++;
      // How far the tip wanders on the glass in the last 300 ms, while it is held still.
      const last = points[points.length - 1], tail = points.filter(p => last.time! - p.time! <= 300);
      const spread = Math.max(...tail.map(p => Math.hypot(p.x - last.x, p.y - last.y))) * record.scale * 25.4 / 132;
      if (record.made === "shape") jitter.push(spread);
      lines.push(`| ${index} | ${record.brush} | ${record.made}${record.shape ? " " + record.shape : ""} | ${record.undone ? "○" : ""} | ${expected} | ${now === "shape" ? "shape " + shape.kind : now} | ${spread.toFixed(2)} |`);
    }
    const text = `記録 ${cases.length} 画、期待どおり ${percent(right, cases.length)}、図形になった画の止めた所の揺れ 中央値 ${quantile(jitter, .5)?.toFixed(2)} mm・90% ${quantile(jitter, .9)?.toFixed(2)} mm\n\n` + lines.join("\n") + "\n";
    console.log(text);
    if (out) { mkdirSync(out, { recursive: true }); writeFileSync(join(out, "recorded.md"), text); }
  });
});

/**
 * Writing which stops on the way, as a hand which thinks: the pencil rests at the end of a stroke before it is lifted,
 * or in the middle of one and goes on. Counted for each length of rest: how often a stroke of a letter became a shape.
 *   INK_MEASURE=1 INK_ONLY=pause [INK_OUT=<folder>] vitest run ink-accuracy.measure
 */
const LETTERS: Record<string, Spot[][]> = {
  "一": [[[0, .5], [1, .48]]],
  "二": [[[.15, .25], [.85, .23]], [[0, .8], [1, .78]]],
  "十": [[[0, .45], [1, .43]], [[.5, 0], [.5, 1]]],
  "口": [[[.1, .1], [.1, .9]], [[.1, .1], [.9, .1], [.9, .9]], [[.1, .9], [.9, .9]]],
  "日": [[[.15, 0], [.15, 1]], [[.15, 0], [.85, 0], [.85, 1]], [[.15, .5], [.85, .5]], [[.15, 1], [.85, 1]]],
  "く": [[[.7, 0], [.2, .5], [.7, 1]]],
  "し": [[[.3, 0], [.3, .75], [.45, 1], [.9, .8]]],
  "つ": [[[0, .35], [.5, .15], [.95, .35], [.8, .75], [.4, .95]]],
  "2": [[[.1, .25], [.3, 0], [.7, .05], [.75, .35], [.1, 1], [.85, 1]]],
  "7": [[[.05, .05], [.85, .05], [.35, 1]]],
  "L": [[[.1, 0], [.1, 1], [.9, 1]]],
  "V": [[[0, 0], [.5, 1], [1, 0]]],
};
describe.skipIf(!process.env.INK_MEASURE || process.env.INK_ONLY !== "pause")("writing which stops on the way", () => {
  it("rarely becomes a shape", () => {
    const RESTS = [300, 450, 650, 1000, 1500, 3000];
    const next = chance(SEED + 40);
    type Count = { all: number; shape: number; kinds: Record<string, number> };
    const table = new Map<string, Count[]>();
    const count = (key: string, i: number, kind: Kind) => {
      const row = table.get(key) ?? RESTS.map((): Count => ({ all: 0, shape: 0, kinds: {} }));
      table.set(key, row);
      row[i].all++;
      if (kind !== "none") { row[i].shape++; row[i].kinds[kind] = (row[i].kinds[kind] ?? 0) + 1; }
    };
    const strokesOf = (letter: string, size: number) => letter === "○"
      ? [ring(next, size, size * between(next, .85, 1.1), between(next, 0, 3), between(next, .92, 1.08))]
      : LETTERS[letter].map(spots => spots.map(([x, y]): Spot => [x * size * .9 + between(next, -.03, .03) * size, y * size + between(next, -.03, .03) * size]));
    for (const rule of ["old", "new"] as const) for (const [ri, rest] of RESTS.entries()) for (let k = 0; k < 40; k++) {
      for (const size of [5, 12]) for (const letter of [...Object.keys(LETTERS), "○"]) {
        const hand = hands(next, k % 4 === 0 ? "calm" : "usual"), stop = stops(next, ["firm", "usual", "loose"][k % 3] as "firm", rest);
        const strokes = strokesOf(letter, size);
        const s = strokes[k % strokes.length];
        // At the end: it rests, then is lifted. In the middle: it rests, then goes on to the end.
        const ended = hold(penStream(next, s, hand, stop), hand.zoom, rule).kind;
        count(`${rule}|${size}|${letter}|終わりで止まる`, ri, ended);
        {
          const line = s.length > 2 ? s : [s[0], [(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2] as Spot, s[1]];
          const cut = Math.floor((line.length - 1) / 2) || 1;
          const head = penStream(next, line.slice(0, cut + 1), hand, stop);
          const t0 = head[head.length - 1].time!, tail = penStream(next, line.slice(cut), hand).slice(1).map(p => ({ ...p, time: p.time! + t0 }));
          const middle = hold([...head, ...tail], hand.zoom, rule).kind;
          count(`${rule}|${size}|${letter}|途中で止まって続ける`, ri, middle);
        }
      }
    }
    const lines = [`| 規則 | 大きさ mm | 字 | 止め方 | ${RESTS.map(r => r + "ms").join(" | ")} |`, `|---|---:|---|---|${RESTS.map(() => "---:").join("|")}|`];
    const sums = new Map<string, Count[]>();
    for (const [key, row] of table) {
      const [rule, size, letter, how] = key.split("|");
      lines.push(`| ${rule} | ${size} | ${letter} | ${how} | ${row.map(c => percent(c.shape, c.all) + (c.shape ? " " + Object.entries(c.kinds).map(([k, n]) => k[0] + n).join("") : "")).join(" | ")} |`);
      const group = `${rule}|${size}|${letter === "一" || letter === "二" || letter === "十" ? "一二十（直線の字）" : letter === "○" ? "○" : "その他の字"}|${how}`;
      const sum = sums.get(group) ?? RESTS.map((): Count => ({ all: 0, shape: 0, kinds: {} }));
      sums.set(group, sum);
      row.forEach((c, i) => { sum[i].all += c.all; sum[i].shape += c.shape; });
    }
    const head = [`| 規則 | 大きさ mm | 字 | 止め方 | ${RESTS.map(r => r + "ms").join(" | ")} |`, `|---|---:|---|---|${RESTS.map(() => "---:").join("|")}|`];
    for (const [key, row] of [...sums].sort(([a], [b]) => a.split("|").slice(1).join().localeCompare(b.split("|").slice(1).join()))) { const [rule, size, group, how] = key.split("|"); head.push(`| ${rule} | ${size} | ${group} | ${how} | ${row.map(c => percent(c.shape, c.all)).join(" | ")} |`); }
    const text = "止めた時間ごとに、字の画が図形になった割合（l=直線 e=丸 r=四角 t=三角 p=折れ線）\n\n" + head.join("\n") + "\n\n" + lines.join("\n") + "\n";
    console.log(text);
    if (out) { mkdirSync(out, { recursive: true }); writeFileSync(join(out, "pause.md"), text); }
  }, 600_000);
});
