import { expect, test, type Page } from "@playwright/test";
import { button, ERASED, eraserSettings, line, LONG, open, openEraser, pick as choose, reopen, sample, setEraser, strokes, stylus, stylusTap, text } from "./notebook";

const note = () => sample([text("p_a", LONG), text("p_b", LONG), text("p_c", LONG)], [], "2.1");
const wave = (x: number, y: number, width = 200, height = 9) => Array.from({ length: 40 }, (_, i): [number, number] =>
  [x + width * i / 39, y + height * Math.sin(i / 4)]);
const partial = "部分", whole = "線ごと";

/**
 * The biggest difference of a color channel, and how many pixels differ by more than a trace. WebKit draws only the new part
 * of a stroke while it grows, which leaves a seam of up to 21 of 255 on a pixel here and there. And it draws the same grains
 * of the pencil in one of two ways, from one time to the next: up to 35 on a few pixels.
 */
async function difference(page: Page, before: Buffer, after: Buffer) {
  return page.evaluate(async ([a, b]) => {
    const pixels = async (png: string) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const [p, q] = [await pixels(a), await pixels(b)];
    let most = 0, many = 0;
    for (let i = 0; i < p.length; i++) {
      const d = Math.abs(p[i] - q[i]);
      most = Math.max(most, d);
      if (d > 40) many++;
    }
    return { most, many };
  }, [before.toString("base64"), after.toString("base64")] as const);
}

test("消し方をペンシルで選ぶと、その消し方がすぐ効く", async ({ page }) => {
  await open(page, note());
  for (const y of [500, 560]) await stylus(page, line(200, y, 420, y));
  const settings = eraserSettings(page), tap = (control: Parameters<typeof stylusTap>[1]) => stylusTap(page, control);
  await tap("消しゴム");
  await openEraser(page, tap);
  await tap(settings.getByText(partial, { exact: true }));
  await expect(settings.getByRole("radio", { name: partial })).toBeChecked();
  await stylus(page, line(310, 470, 310, 530));
  await expect.poll(async () => (await strokes(page)).length).toBe(3);
  await openEraser(page, tap);
  await tap(settings.getByText(whole, { exact: true }));
  await expect(settings.getByRole("radio", { name: whole })).toBeChecked();
  await stylus(page, line(310, 540, 310, 590));
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
});

test("ペンの種類と色も、ペンシルで選べる", async ({ page }) => {
  await open(page, note());
  await stylusTap(page, "書く");
  await stylusTap(page, "万年筆");
  await stylusTap(page, "色 4");
  await stylus(page, line(200, 600, 300, 620));
  expect((await strokes(page))[0].props).toMatchObject({ color: "#22836c", ink: { brush: "fountain" } });
});

test("どの消し方が選ばれているかは、設定に出る", async ({ page }) => {
  await open(page, note());
  const settings = await openEraser(page), mode = (name: string) => settings.getByRole("radio", { name });
  await expect(mode(whole)).toBeChecked();
  await settings.getByText(partial, { exact: true }).click();
  await expect(mode(partial)).toBeChecked();
  await expect(mode(whole)).not.toBeChecked();
  await stylus(page, line(310, 470, 310, 530));
  await expect(settings).toBeHidden();
  await openEraser(page);
  await expect(mode(partial)).toBeChecked();
});

test("「なぞった所だけ」は、道具を替えても、開き直しても、ダブルタップで替えても続く", async ({ page }) => {
  await open(page, note());
  for (const y of [500, 540, 580, 620]) await stylus(page, line(200, y, 420, y));
  await setEraser(page, { mode: partial });
  const cut = async (y: number, total: number) => {
    await stylus(page, line(310, y - 14, 310, y + 14));
    await expect.poll(async () => (await strokes(page)).length).toBe(total);
  };
  await cut(500, 5);
  await button(page, "書く").click();
  await button(page, "消しゴム").click();
  await cut(540, 6);
  await reopen(page);
  await expect(button(page, "消しゴム")).toHaveAttribute("aria-pressed", "true");
  await cut(580, 7);
  const action = (system: string) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pencil-action", { detail })); }, { gesture: "tap", system });
  await action("eraser");
  await expect(button(page, "書く")).toHaveAttribute("aria-pressed", "true");
  await action("eraser");
  await expect(button(page, "消しゴム")).toHaveAttribute("aria-pressed", "true");
  await cut(620, 8);
});

for (const [tool, width, size] of [["ボールペン", 3.5, 4], ["ボールペン", 3.5, 16], ["蛍光ペン", 21, 8], ["マスキングテープ", 21, 8]] as const) {
  test(`「なぞった所だけ」で消えるのは、${tool}でも消しゴムの円の幅だけ（大きさ ${size}）`, async ({ page }) => {
    await open(page, note());
    await choose(page, tool);
    // A line which has been straightened has two points only.
    await stylus(page, line(200, 560, 440, 560), { hold: 600 });
    await stylus(page, wave(200, 640, 240));
    expect((await strokes(page))[0].props.points).toHaveLength(2);
    expect((await strokes(page))[0].props.ink.width).toBe(width);
    await setEraser(page, { mode: partial, size });
    await stylus(page, line(320, 530, 320, 670));
    const all = await strokes(page);
    expect(all).toHaveLength(4);
    const scale = await page.evaluate(() => { const el = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!; return el.getBoundingClientRect().width / el.offsetWidth; });
    const [left, right] = all.slice(0, 2).map((s: { x: number; props: { points: { x: number }[] } }) => s.props.points.map(p => s.x + p.x));
    const gap = Math.min(...right) - Math.max(...left) - (tool === "ボールペン" ? width : 0);
    // The circle is twice the size wide on the paper. The way through it is not longer because the line is wide.
    expect(gap).toBeGreaterThan(size * 2 - 1.5);
    expect(gap).toBeLessThan((size * 2 + 2.5) * Math.max(1, scale));
  });
}

for (const mode of [whole, partial] as const) {
  test(`${mode}でも、消しゴムの大きさと「何を消すか」が効き、当てている間は選んだ大きさの丸が出る`, async ({ page }) => {
    await open(page, note());
    await choose(page, "ボールペン");
    await stylus(page, line(200, 560, 440, 560));
    await choose(page, "蛍光ペン");
    await stylus(page, line(200, 620, 440, 620));
    await setEraser(page, { mode, size: 16, takes: ERASED.slice(1) });
    // Close by, but not on the lines: only a broad eraser reaches them.
    await stylus(page, line(320, 540, 320, 545), { lift: false });
    const ring = page.locator(".notebook-ring");
    await expect(ring).toBeVisible();
    const scale = await page.evaluate(() => { const el = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!; return el.getBoundingClientRect().width / el.offsetWidth; });
    expect((await ring.boundingBox())!.width).toBeCloseTo(32 * scale, 0);
    await stylus(page, line(320, 545, 320, 575), { down: false });
    await expect(ring).toBeHidden();
    // The pen is left alone, and the highlighter lies beyond the reach of the eraser.
    expect((await strokes(page)).map((s: { props: { ink: { brush: string } } }) => s.props.ink.brush)).toEqual(["pen", "highlighter"]);
    await stylus(page, line(320, 600, 320, 640));
    const brushes = (await strokes(page)).map((s: { props: { ink: { brush: string } } }) => s.props.ink.brush);
    expect(brushes).toEqual(mode === whole ? ["pen"] : ["pen", "highlighter", "highlighter"]);
    // With the pen on again, the eraser takes it.
    await setEraser(page, { takes: ERASED });
    await stylus(page, line(320, 545, 320, 575));
    expect((await strokes(page)).filter((s: { props: { ink: { brush: string } } }) => s.props.ink.brush === "pen")).toHaveLength(mode === whole ? 0 : 2);
  });
}

test("字の大きさの短い線も、なぞった所だけが消える", async ({ page }) => {
  await open(page, note());
  for (let i = 0; i < 4; i++) await stylus(page, line(220 + i * 40, 600, 220 + i * 40, 632));
  await setEraser(page, { mode: partial });
  await stylus(page, line(200, 616, 380, 616));
  const all = await strokes(page);
  expect(all).toHaveLength(8);
});

for (const [name, kind] of [["ボールペン", "ボールペン"], ["鉛筆", "鉛筆"], ["万年筆", "万年筆"],
  ["蛍光ペン", "蛍光ペン"], ["テープ", "マスキングテープ"]] as const) {
  test(`${name}は、引いている間と離した後の見た目が同じ`, { tag: "@picture" }, async ({ page }) => {
    await open(page, note());
    await choose(page, "ボールペン");
    // Colored writing which the marker crosses.
    await button(page, "色 2").click();
    await stylus(page, line(330, 480, 330, 560));
    await choose(page, kind);
    const first = (await page.locator('.editor-canvas .page-flow').first().boundingBox())!;
    // Below the islands, which fade while the pen writes.
    const body = { x: 60, y: first.y + 64, width: 500, height: 456 };
    // Over the letters and over the free paper, upright and lying.
    for (const [points, tip] of [[wave(120, 195, 300), { altitude: 1.2 }], [wave(150, 520, 320, 16), { altitude: .5, azimuth: 1.2 }]] as const) {
      // A slow picture leaves the pen at rest long enough to become a straight line. No time passes for it here.
      await page.evaluate(() => { const now = performance.now(); performance.now = () => now; });
      await stylus(page, points, { ...tip, lift: false });
      expect(await page.locator(".notebook-live path").count()).toBeGreaterThan(0);
      const during = await page.screenshot({ clip: body });
      await stylus(page, points.slice(-1), { ...tip, down: false });
      await page.evaluate(() => { delete (performance as { now?: unknown }).now; });
      await page.waitForTimeout(500);
      const after = await page.screenshot({ clip: body });
      await test.info().attach(`${name}-during`, { body: during, contentType: "image/png" });
      await test.info().attach(`${name}-after`, { body: after, contentType: "image/png" });
      expect(await difference(page, during, after)).toEqual({ most: expect.any(Number), many: 0 });
    }
    expect(await strokes(page)).toHaveLength(3);
  });
}

test("マーカーとテープは、触れただけでは何も残さず、ペンは点を打てる", async ({ page }) => {
  await open(page, note());
  const shapes = () => page.locator(".page-canvas [data-ink-brush]").count();
  for (const tool of ["蛍光ペン", "マスキングテープ"]) {
    await choose(page, tool);
    await stylus(page, [[300, 700]]);
    await stylus(page, [[300, 760], [300.6, 761], [299.5, 760.4]]);
  }
  await page.waitForTimeout(200);
  expect(await shapes()).toBe(0);
  await choose(page, "ボールペン");
  await stylus(page, [[300, 820]]);
  await expect.poll(shapes).toBe(1);
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
});

test("離した瞬間に、線が消えたり二重に重なったりしない", async ({ page }) => {
  await open(page, note());
  await choose(page, "蛍光ペン");
  await stylus(page, line(200, 600, 420, 600), { lift: false });
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    const look = () => {
      const visible = (selector: string) => Array.from(document.querySelectorAll<SVGPathElement>(selector)).filter(p => p.getAttribute("d") && p.getBoundingClientRect().width > 100).length;
      seen.push(`${visible(".notebook-live path, .notebook-preview path")}+${visible("[data-overlay-shape-id] path")}`);
      if (seen.length < 60) requestAnimationFrame(look);
    };
    look();
  });
  await stylus(page, [[420, 600]], { down: false });
  await page.waitForTimeout(1200);
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(new Set(seen)).toEqual(new Set(["1+0", "0+1"]));
});

test("傾きと方位は保存され、鉛筆は寝かせると太く薄くなる", async ({ page }) => {
  await open(page, note());
  await choose(page, "鉛筆");
  await stylus(page, line(200, 560, 420, 560), { altitude: 1.3, azimuth: 1.5 });
  await stylus(page, line(200, 640, 420, 640), { altitude: .45, azimuth: 1.5 });
  const [upright, lying] = await strokes(page);
  expect(upright.props.ink.samples[1]).toBeCloseTo(1.3, 2);
  expect(lying.props.ink.samples.slice(1, 3)).toEqual([expect.closeTo(.45, 2), expect.closeTo(1.5, 2)]);
  const picture = (await page.screenshot({ scale: "css" })).toString("base64");
  const [thin, wide] = await page.evaluate(async png => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    // The mean darkness of each row across the middle of the line.
    return [560, 640].map(y => {
      const rows = Array.from({ length: 70 }, (_, i) => {
        const { data } = context.getImageData(260, y - 35 + i, 100, 1);
        let sum = 0;
        for (let k = 0; k < data.length; k += 4) sum += 255 - (data[k] + data[k + 1] + data[k + 2]) / 3;
        return sum / 100;
      });
      return { height: rows.filter(v => v > 12).length, darkest: Math.max(...rows) };
    });
  }, picture);
  expect(wide.height).toBeGreaterThan(thin.height * 3);
  expect(wide.darkest).toBeLessThan(thin.darkest * .7);
});

test("着いた瞬間にまだ測れていない筆圧は、測れた最初の値になる", async ({ page }) => {
  await open(page, note());
  await stylus(page, [[200, 560]], { pressure: 0, lift: false });
  await stylus(page, line(200, 560, 300, 560), { pressure: .22, down: false });
  await stylus(page, line(200, 620, 300, 620), { pressure: 0 });
  const [late, never] = (await strokes(page)).map((s: { props: { ink: { samples: number[] } } }) => s.props.ink.samples.filter((_, i) => i % 4 === 0));
  expect(new Set(late.map((p: number) => p.toFixed(2)))).toEqual(new Set(["0.22"]));
  // Kept to one part in 255.
  for (const pressure of never) expect(pressure).toBeCloseTo(.5, 2);
});

test("PDFにする紙面でも、すべての道具の線が編集画面と同じ形で描かれる", async ({ page }) => {
  await open(page, note());
  await stylus(page, wave(120, 440));
  for (const [kind, y] of [["万年筆", 500], ["鉛筆", 560]] as const) {
    await choose(page, kind);
    await stylus(page, wave(120, y), { altitude: .45, azimuth: 1.4 });
  }
  for (const [tool, y] of [["蛍光ペン", 195], ["マスキングテープ", 640]] as const) {
    await choose(page, tool);
    await stylus(page, wave(120, y));
  }
  await button(page, "その他").click();
  await page.getByRole("button", { name: "PDFにする" }).click();
  // The two are measured on their own: the place of a line on the text may differ by a rounding of the browser.
  const drawn = (place: string) => page.evaluate(selector => Array.from(document.querySelectorAll(selector + " [data-ink]"),
    el => el.innerHTML.replace(/translate\(([^)]*)\)/g, (_, at: string) => "translate(" + at.split(" ").map(v => Math.round(Number(v))).join(" ") + ")")), place);
  const written = await drawn(".editor-canvas");
  expect(written).toHaveLength(5);
  await expect.poll(async () => await drawn(".preview-drawer .paged-surface-page")).toEqual(expect.arrayContaining(written));
});

test("ペンシルを近づけても、書く道具のままなら本文の編集用の線や取っ手は出ない", async ({ page }) => {
  await open(page, note());
  await choose(page, "蛍光ペン");
  await page.mouse.move(300, 200);
  await page.mouse.move(320, 206);
  await page.waitForTimeout(500);
  await expect(page.locator(".page-block-insert-button:visible, .page-block-space-handle:visible, [data-block-handle]:visible")).toHaveCount(0);
});

test("書く道具では本文を編集できる場所と見なさせず、手書き文字認識にペンシルを渡さない", async ({ page }) => {
  await open(page, note());
  const editable = () => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".editor-canvas .page-canvas [contenteditable=true]"),
    el => getComputedStyle(el).getPropertyValue("-webkit-user-modify")).filter(v => v !== "read-only").length);
  for (const tool of ["ボールペン", "蛍光ペン", "マスキングテープ", "消しゴム", "なげなわ"]) {
    await choose(page, tool);
    expect(await editable(), tool).toBe(0);
  }
  // With the text tool the text goes into boxes: the body is edited only where its text is tapped.
  await choose(page, "テキスト・数式");
  expect(await editable()).toBe(0);
  const line = (await page.locator(".editor-canvas .page-canvas .ProseMirror p").first().boundingBox())!;
  await page.touchscreen.tap(line.x + 40, line.y + 8);
  await expect.poll(editable).toBeGreaterThan(0);
});
