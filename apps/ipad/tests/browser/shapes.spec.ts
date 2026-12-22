import { expect, test, type Page } from "@playwright/test";
import { button, LONG, open, sample, strokes, stylus, text } from "./notebook";

const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
type Way = [number, number][];
/** Straight sides which bow out a little in their middles, as a hand draws them. */
function sides(corners: Way, close: boolean, bow = 5): Way {
  const all = close ? [...corners, corners[0]] : corners, way: Way = [all[0]];
  for (let k = 1; k < all.length; k++) {
    const [ax, ay] = all[k - 1], [bx, by] = all[k], length = Math.hypot(bx - ax, by - ay);
    for (let i = 1; i <= 16; i++) {
      const t = i / 16, off = bow * Math.sin(t * Math.PI);
      way.push([ax + (bx - ax) * t + (by - ay) / length * off, ay + (by - ay) * t - (bx - ax) / length * off]);
    }
  }
  return way;
}
const ring = (x: number, y: number, rx: number, ry: number, turn = 1.04): Way => Array.from({ length: 49 }, (_, i) => {
  const t = -Math.PI / 2 + i / 48 * turn * 2 * Math.PI, wobble = 1 + .03 * Math.sin(5 * t);
  return [x + rx * Math.cos(t) * wobble, y + ry * Math.sin(t) * wobble];
});
type Stroke = { x: number; y: number; props: { points: { x: number; y: number }[] } };
const corners = (s: Stroke) => s.props.points.map(p => [Math.round(s.x + p.x), Math.round(s.y + p.y)]);
const last = async (page: Page) => (await strokes(page)).at(-1) as Stroke;

test("止めると丸・四角・三角・折れ線・直線が整い、取り消すと手で書いた線に戻る", async ({ page }) => {
  await open(page, note());
  await stylus(page, sides([[160, 470], [330, 470], [330, 600], [160, 600]], true), { hold: 900 });
  // Four corners, each given twice so that it stays sharp.
  expect((await last(page)).props.points).toHaveLength(8);
  const square = corners(await last(page));
  expect(new Set(square.map(([x]) => x)).size).toBe(2);
  expect(new Set(square.map(([, y]) => y)).size).toBe(2);

  await stylus(page, ring(520, 540, 80, 70), { hold: 900 });
  expect((await last(page)).props.points.length).toBeGreaterThan(24);
  await stylus(page, sides([[250, 660], [360, 820], [140, 820]], true), { hold: 900 });
  expect((await last(page)).props.points).toHaveLength(6);
  await stylus(page, sides([[420, 820], [480, 680], [540, 820], [600, 680]], false), { hold: 900 });
  expect((await last(page)).props.points).toHaveLength(6);
  await stylus(page, sides([[160, 880], [560, 884]], false, 3), { hold: 900 });
  const [start, end] = corners(await last(page));
  expect(end[1]).toBe(start[1]);
  expect(await strokes(page)).toHaveLength(5);

  // Once: the line as the hand drew it. Twice: nothing.
  const drawn = sides([[160, 880], [560, 884]], false, 3).length;
  await button(page, "取り消す").click();
  await expect.poll(async () => (await last(page)).props.points.length).toBeGreaterThanOrEqual(drawn);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await strokes(page)).length).toBe(4);
});

test("図形に変わった後もペンを動かすと大きさが変わり、離すとそこで決まる", async ({ page }) => {
  await open(page, note());
  const way = sides([[200, 500], [360, 500], [360, 620], [200, 620]], true);
  const width = (s: Stroke) => { const xs = corners(s).map(([x]) => x); return Math.max(...xs) - Math.min(...xs); };
  await stylus(page, way.map(([x, y]) => [x + 260, y]), { hold: 900 });
  const before = width(await last(page));
  await stylus(page, way, { hold: 900, lift: false });
  // From the corner where it ended, away from the middle: twice as far, twice as large.
  await stylus(page, [[200, 500], [160, 470], [120, 440]], { down: false });
  expect(width(await last(page)) / before).toBeCloseTo(2, 1);

  // A line with corners takes its end to the pencil.
  await stylus(page, sides([[200, 760], [320, 700], [440, 760]], false), { hold: 900, lift: false });
  await stylus(page, [[460, 770], [500, 760]], { down: false });
  const [a, b, , c] = corners(await last(page));
  expect((c[0] - a[0]) / (b[0] - a[0])).toBeCloseTo(2.5, 1);
});

test("文字の大きさの丸や角は、止めても変わらない", async ({ page }) => {
  await open(page, note());
  const o = ring(200, 500, 9, 11);
  await stylus(page, o, { hold: 900 });
  await stylus(page, sides([[260, 490], [280, 490], [262, 515], [284, 515]], false, 1), { hold: 900 });
  const [a, b] = await strokes(page) as Stroke[];
  expect(a.props.points.length).toBeGreaterThan(20);
  expect(b.props.points.length).toBeGreaterThan(20);
});

test("マスキングテープは止めても直線にしかならない", async ({ page }) => {
  await open(page, note());
  await button(page, "マスキングテープ").click();
  await stylus(page, sides([[160, 470], [330, 470], [330, 600], [160, 600]], true), { hold: 900 });
  expect((await last(page)).props.points.length).toBeGreaterThan(20);
});
