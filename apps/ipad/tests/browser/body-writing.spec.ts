import { expect, test, type Page } from "@playwright/test";
import { pull } from "./fingers";
import { bodyOf, button, line, LONG, open, pencil, pick, sample, saved, shapesOf, stylus, text } from "./notebook";

/**
 * A tap on the text of the body writes there, whatever was in hand: a box being written, other text of the body, a figure or
 * the pencil. The caret comes within the tap, and all that is typed from then on arrives where the caret is.
 */
const LINES = [LONG, "second line", "third line"];
const note = () => sample([...LINES.map((line, i) => text("p_" + i, line)), text("p_end", "")], [], "2.1");
const words = (blocks: any[]) => blocks.map(block => (block.children ?? []).map((c: any) => c.text ?? "").join(""));
const body = async (page: Page) => words(bodyOf(await saved(page)));
const boxes = async (page: Page) => shapesOf(await saved(page)).filter(shape => shape.type === "text").map(shape => words(shape.props.blocks).join("\n"));
/** What was written in, and where: the letters which are not in the note as it began. */
const added = async (page: Page) => (await body(page)).slice(0, 3).map((now, i) => {
  let at = 0;
  return Array.from(now).filter(letter => LINES[i][at] === letter ? (at++, false) : true).join("");
});
const lines = (page: Page) => page.locator(".editor-canvas .page-flow .ProseMirror p");
const tapLine = async (page: Page, at: number, by = 40) => {
  const { x, y } = (await lines(page).nth(at).boundingBox())!;
  await page.touchscreen.tap(x + by, y + 10);
};
/** The line of the body which the caret is in. */
const caretLine = (page: Page) => lines(page).evaluateAll(all => all.findIndex(line => line.contains(window.getSelection()?.anchorNode ?? null)));
/** The box which is being written in. */
const box = (page: Page) => page.locator(".page-canvas .overlay-shape-text [contenteditable=true]");
async function writeBox(page: Page, x: number, y: number, typed: string) {
  await page.touchscreen.tap(x, y);
  await expect(box(page)).toBeFocused();
  await page.keyboard.type(typed);
}
/** No frame comes meanwhile, as on a busy iPad: what the app needs for the caret it does within the tap. */
async function hold(page: Page, during: () => Promise<void>) {
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame.bind(window), held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = run => held.push(run);
    window.addEventListener("test-go", () => { window.requestAnimationFrame = frame; held.forEach(run => frame(run)); }, { once: true });
  });
  await during();
  await page.evaluate(() => { window.dispatchEvent(new Event("test-go")); });
}

// The caret came two frames after the tap, and the writing of the body had ended by then, as the box had let the focus go:
// the caret was seen, and what was typed went nowhere.
test("箱と本文を行き来しても、押した所にすぐ打てる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeBox(page, 200, 700, "one");
  await hold(page, async () => { await tapLine(page, 0); await page.keyboard.type("A"); });
  await writeBox(page, 200, 850, "two");
  await hold(page, async () => {
    await tapLine(page, 1); await page.keyboard.type("B");
    // From one line of the body to another.
    await tapLine(page, 2); await page.keyboard.type("C");
  });
  // Back into the first box, and out of it again.
  const first = (await page.locator(".page-canvas [data-overlay-shape-id]").filter({ hasText: "one" }).first().boundingBox())!;
  await page.touchscreen.tap(first.x + first.width - 2, first.y + first.height / 2);
  await expect(box(page)).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  // The box above the keyboard may have moved the page, and the line would lie under the island.
  await page.evaluate(() => document.querySelector(".editor-canvas")!.scrollTo(0, 0));
  await hold(page, async () => { await tapLine(page, 0, 120); await page.keyboard.type("D"); });
  await expect.poll(() => added(page)).toEqual(["AD", "B", "C"]);
  await expect.poll(() => boxes(page)).toEqual(["one!", "two"]);
});

// A third of a second after the tap the iPad sends a mouse press to the same place, which gave the focus to the layer of the
// figures over the body: the keyboard went away. The WebKit of the tests sends none, so it is made here.
test("箱から本文を押した後に遅れて来るマウスの押し下げは、本文からカーソルを奪わない", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeBox(page, 200, 700, "one");
  const { x, y } = (await lines(page).first().boundingBox())!, at = { x: x + 40, y: y + 10 };
  const press = () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.dispatchEvent(new MouseEvent("mousedown", { clientX: x, clientY: y, bubbles: true, cancelable: true })), at);
  await page.touchscreen.tap(at.x, at.y);
  expect(await press(), "the press after the tap does nothing").toBe(false);
  await page.keyboard.type("A");
  await expect.poll(() => added(page)).toEqual(["A", "", ""]);
  // Only the one of that tap: a mouse still selects text.
  await page.mouse.click(at.x + 120, at.y);
  await page.keyboard.type("B");
  await expect.poll(() => added(page)).toEqual(["AB", "", ""]);
});

/** Nothing holds the keyboard any more between the old place and the new one. */
const arrived = (page: Page) => expect(page.locator("body > input")).toHaveCount(0);
// The keyboard of the iPad went on with the conversion as long as the body kept the focus, and wrote it into a new box as well.
for (const [where, go, lines, inBoxes] of [
  ["本文の別の行", (page: Page) => tapLine(page, 1), ["へん", "B", ""], []],
  ["紙の空いた所", (page: Page) => page.touchscreen.tap(200, 700), ["へん", "", ""], ["B"]],
] as const) test(`変換が終わったと伝わらなくても、本文から${where}に移り、変換中の字は元の所にだけ残る`, async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await tapLine(page, 0);
  await convert(page);
  await page.evaluate(() => {
    window.addEventListener("focusin", ({ target }) => { if (target instanceof HTMLInputElement) Object.assign(window, { between: true }); }, true);
  });
  await go(page);
  expect(await page.evaluate(() => (window as any).between)).toBe(true);
  await arrived(page);
  await (inBoxes.length ? expect(box(page)).toBeFocused() : expect.poll(() => caretLine(page)).toBe(1));
  await page.keyboard.type("B");
  await expect.poll(() => added(page)).toEqual(lines);
  await expect.poll(() => boxes(page)).toEqual(inBoxes);
});

const bar = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").getAttribute("aria-label");
/** What is in hand when the text is tapped, and the tool which has to be back afterwards. */
const HANDS: Record<string, { tool: string; take(page: Page): Promise<void> }> = {
  "線を書いたペン": { tool: "書く", take: async page => { await pick(page, "ボールペン"); await pencil(page, line(200, 620, 320, 640)); } },
  "描いたばかりの図形": { tool: "図形", take: async page => { await button(page, "図形").click(); await button(page, "四角形").click(); await stylus(page, line(200, 600, 320, 680)); } },
  "指で選んだ図形": { tool: "書く", take: async page => {
    await button(page, "図形").click(); await button(page, "四角形").click(); await stylus(page, line(200, 600, 320, 680));
    await button(page, "書く").click();
    await page.waitForTimeout(700);
    await page.touchscreen.tap(200, 640);
    await expect(page.locator(".notebook-selection")).toBeVisible();
  } },
  "箱を書いた後のペン": { tool: "書く", take: async page => { await button(page, "テキスト・数式").click(); await writeBox(page, 200, 700, "one"); await button(page, "書く").click(); } },
};
for (const [hand, { tool, take }] of Object.entries(HANDS)) test(`${hand}から本文の文字を指で押すと、押した所にすぐ打てて、終えると元の道具に戻る`, async ({ page }) => {
  await open(page, note());
  await take(page);
  // A finger which lands right after the pencil may be a hand.
  await page.waitForTimeout(700);
  await hold(page, async () => { await tapLine(page, 0); await page.keyboard.type("A"); });
  await hold(page, async () => { await tapLine(page, 1); await page.keyboard.type("B"); });
  await expect.poll(() => added(page)).toEqual(["A", "B", ""]);
  // Free paper ends it.
  await page.touchscreen.tap(400, 1000);
  await expect.poll(() => bar(page)).toBe(tool);
  await page.waitForTimeout(700);
  await hold(page, async () => { await tapLine(page, 2); await page.keyboard.type("C"); });
  await expect.poll(() => added(page)).toEqual(["A", "B", "C"]);
});

// A finger presses and lets go at once. A mouse is held for a moment: the writing in the body had ended before undo gave the
// caret back to it, and what was typed next went nowhere.
test("「取り消す」をトラックパッドで押しても、本文に続けて打てる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await tapLine(page, 1);
  await page.keyboard.type("A");
  const { x, y, width, height } = (await button(page, "取り消す").boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect.poll(() => added(page)).toEqual(["", "", ""]);
  await page.keyboard.type("B");
  await expect.poll(() => added(page)).toEqual(["", "B", ""]);
});

/** The input method begins to convert at the caret. */
const convert = (page: Page) => page.evaluate(() => {
  const field = document.activeElement!, say = (type: string, data: string) => field.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
  say("compositionstart", "");
  document.execCommand("insertText", false, "へん");
  say("compositionupdate", "へん");
  const { startContainer, startOffset } = window.getSelection()!.getRangeAt(0);
  Object.assign(window, { converted: { field, text: startContainer, from: startOffset - 2 } });
});
/** The conversion ends: where it was, at the caret, or as the iPad does it by the source of WebKit (`Editor::setComposition`). */
const end = (page: Page, how: "there" | "at the caret" | "selected again") => page.evaluate(how => {
  const { field, text, from } = (window as any).converted as { field: Element; text: Text; from: number }, selection = window.getSelection()!;
  if (how === "selected again") {
    // The text which was converted is selected and written once more. When it has left the page, nothing is selected.
    if (!text.isConnected) { selection.removeAllRanges(); return; }
    // On the iPad the selection is there when the text gets the focus back.
    (field as HTMLElement).focus();
    selection.setBaseAndExtent(text, from, text, from + 2);
    document.execCommand("insertText", false, "へん");
  }
  (how === "there" ? field : document.activeElement!).dispatchEvent(new CompositionEvent("compositionend", { data: "へん", bubbles: true }));
}, how);
for (const [when, how] of [["押す前に変換が終わる", "there"], ["カーソルが移ってから変換が終わる", "at the caret"], ["変換が終わるときに元の字が選び直される", "selected again"]] as const) {
  test(`日本語の変換の途中で本文を押すと、変換中の字は残り、次の字は押した所に入る（${when}とき）`, async ({ page }) => {
    const leave = async (line: number) => {
      await convert(page);
      if (how === "there") await end(page, how);
      await tapLine(page, line);
      if (how !== "there") await end(page, how);
      await arrived(page);
      await expect.poll(() => caretLine(page)).toBe(line);
    };
    await open(page, note());
    await button(page, "テキスト・数式").click();
    await writeBox(page, 200, 700, "one");
    // Out of a box, and from one line of the body to another.
    await leave(0);
    await page.keyboard.type("A");
    await leave(1);
    await page.keyboard.type("B");
    await expect.poll(() => added(page)).toEqual(["Aへん", "B", ""]);
    await expect.poll(() => boxes(page)).toEqual(["oneへん"]);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await body(page)).length).toBe(LINES.length + 2);
  });
}
// A box takes the focus only some time after the tap. The conversion may end after that as well.
test("日本語の変換の途中で別の箱を押すと、変換中の字は残り、次の字は押した箱に入る", async ({ page }) => {
  const into = async (typed: string) => {
    const at = (await page.locator(".page-canvas [data-overlay-shape-id]").filter({ hasText: typed }).first().boundingBox())!;
    await convert(page);
    await page.touchscreen.tap(at.x + at.width - 2, at.y + at.height / 2);
    await expect(box(page)).toContainText(typed);
    await expect(box(page)).toBeFocused();
    await end(page, "selected again");
    await expect.poll(() => box(page).evaluate(el => el === document.activeElement && el.contains(window.getSelection()?.anchorNode ?? null))).toBe(true);
  };
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeBox(page, 200, 850, "two");
  await tapLine(page, 0);
  await writeBox(page, 200, 700, "one");
  await into("two");
  await page.keyboard.type("X");
  // And out of the body.
  await tapLine(page, 0);
  await into("one");
  await page.keyboard.type("Y");
  await expect.poll(() => boxes(page)).toEqual(["twoX", "oneへんY"]);
  await expect.poll(() => added(page)).toEqual(["へん", "", ""]);
});

// A finger which goes on along the glass moves the page: it is no tap, and ends nothing.
test("日本語の変換の途中で紙を引いても、箱も本文も変わらず、そのまま続けて打てる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await writeBox(page, 200, 700, "one");
  await convert(page);
  const field = await box(page).elementHandle();
  const line = (await page.locator(".page-canvas .ProseMirror p").filter({ hasText: "second line" }).first().boundingBox())!;
  for (const from of [[line.x + 40, line.y + line.height / 2], [600, 900]] as const) {
    await pull(page, [...from], [4, -160]);
    await page.waitForTimeout(600);
    expect(await field!.evaluate(el => el === document.activeElement)).toBe(true);
    expect(await boxes(page)).toHaveLength(1);
  }
  await end(page, "there");
  await page.keyboard.type("A");
  await expect.poll(() => boxes(page)).toEqual(["oneへんA"]);
  expect(await added(page)).toEqual(["", "", ""]);
});

// The caret waits for the end of the conversion in a field which is not seen. A pull took that away, and the keyboard with it.
for (const [when, wait] of [["カーソルが移る前", 0], ["カーソルが移った後", 600]] as const) {
  test(`日本語の変換の途中で別の所を押し、変換が終わる前に紙を引いても、押した所に続けて打てる（${when}）`, async ({ page }) => {
    const pullAndEnd = async () => {
      await page.waitForTimeout(wait);
      const going = pull(page, [600, 900], [4, -60], { rest: 200 });
      await page.waitForTimeout(150);
      await end(page, "selected again");
      await going;
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => !!document.activeElement?.closest(".page-canvas [contenteditable=true]"))).toBe(true);
    };
    await open(page, note());
    await button(page, "テキスト・数式").click();
    await writeBox(page, 200, 700, "one");
    await convert(page);
    await tapLine(page, 1);
    await pullAndEnd();
    expect(await caretLine(page)).toBe(1);
    await page.keyboard.type("A");
    await expect.poll(async () => (await added(page))[1]).toBe("A");
    await convert(page);
    await page.touchscreen.tap(200, 500);
    await pullAndEnd();
    await page.keyboard.type("B");
    await expect.poll(() => boxes(page)).toEqual(["oneへん", "B"]);
    expect((await added(page))[1]).toBe("Aへん");
  });
}

test("日本語の変換の途中で何もない紙を押し、箱が出た後に変換が終わっても、その箱に続けて打てる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await tapLine(page, 1);
  await convert(page);
  await page.touchscreen.tap(200, 500);
  await page.waitForTimeout(700);
  await end(page, "selected again");
  await page.waitForTimeout(700);
  await page.keyboard.type("B");
  await expect.poll(() => boxes(page)).toEqual(["B"]);
});
