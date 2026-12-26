import { expect, test, type Locator, type Page } from "@playwright/test";
import { action, apart, hold, item, kept, library, note, panel, start, material, touch } from "./material";
import { zoomed } from "./fingers";
import { atRest, bodyOf, button, glyph, LONG, stylus, text, writeAt } from "./notebook";
import { keyboard } from "./writing-aids";

/**
 * The parts of the body: a finger which rests on one opens the menu which the editor of the material has under the
 * second button of a mouse. What is changed here is saved, opened with the code of the desktop app, and looks the same.
 */
const heading = (id: string, value: string) => ({ ...text(id, value), type: "heading", level: 1 });
const box = (id: string, title: string, value: string) => ({ type: "boxBlock", id, styleId: "itembox", title: [{ type: "text", text: title }], blocks: [text(id + "-1", value)] });
const problem = (id: string, value: string, solution?: string) => ({ type: "problem", id, tags: [], lead: [], prompt: [text(id + "-1", value)], hints: [], solution: solution ? [text(id + "-2", solution)] : [] });
const content = () => [heading("h", "数列の復習"), text("p1", "単調に増える数列"), box("b", "定理", "上に有界なら収束する"), problem("q", "次の極限を求めよ。"), text("p2", LONG)];

const menu = (page: Page, name: "本文操作" | "問題操作") => page.getByRole("menu", { name });
const types = async (page: Page) => bodyOf(await note(page)).map(block => block.type);
const press = async (page: Page, value: string) => { const { x, y } = await glyph(page, value); await hold(page, [x, y], "touch"); };
/** The keyboard is put away. While text is written, a finger which rests there has the menu of the iPad. */
const written = async (page: Page) => { await page.evaluate(() => (document.activeElement as HTMLElement).blur()); await page.waitForTimeout(450); };
/** The part just added has the caret, and the words it begins with are chosen. */
const begun = (page: Page, words: string) => expect.poll(() => page.evaluate(() => {
  const chosen = getSelection()!;
  return [chosen.anchorNode?.textContent, String(chosen)];
})).toEqual([words, words]);
const rows = (page: Page) => page.getByRole("menuitem").allTextContents();
/** The things in a dialog which are lower than a finger needs. A switch is pressed around it, too, and so is the × (`dialogs.spec.ts`), which leaves the header as low as on the PC. */
const small = (page: Page) => page.getByRole("dialog").last().locator("button:not([role=switch]), select, input:not([type=checkbox]), [role=combobox]")
  .evaluateAll(all => all.filter(el => el.checkVisibility() && el.getBoundingClientRect().height < 44 && !el.matches("[role=dialog] > header *")).map(el => el.getAttribute("aria-label") ?? el.id ?? el.textContent));

test("本文を指で長押しすると、PC の右クリックと同じメニューが、指で押せる大きさで開く", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  await press(page, "単調に");
  await expect(menu(page, "本文操作")).toBeVisible();
  expect(await rows(page)).toEqual(["書式", "下に追加", "ここを段組にする", "素材に追加", "改ページを挿入", "この段落を削除"]);
  for (const { height } of await page.getByRole("menuitem").evaluateAll(items => items.map(i => i.getBoundingClientRect().toJSON()))) expect(height).toBeGreaterThanOrEqual(44);
  // What it is of stays in sight.
  expect(apart((await menu(page, "本文操作").boundingBox())!, await glyph(page, "単調に"))).toBe(true);
  await item(page, "この段落を削除").tap();
  await expect.poll(() => types(page)).toEqual(["heading", "boxBlock", "problem", "paragraph"]);
  await button(page, "取り消す").tap();
  await expect.poll(() => types(page)).toEqual(["heading", "paragraph", "boxBlock", "problem", "paragraph"]);
  await lib.roundTrip();
});

test("段組にして、段数を変え、解除できる。改ページも入れて外せる", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  const section = async () => bodyOf(await note(page)).find(block => block.type === "layoutSection");
  await press(page, "単調に");
  await item(page, "ここを段組にする").tap(); await item(page, "2段組").tap();
  await expect.poll(async () => (await section())?.layout.columnCount).toBe(2);
  await press(page, "単調に");
  await item(page, "段組を変更").tap(); await page.getByRole("menuitemradio", { name: "3段" }).tap();
  await expect.poll(async () => (await section())?.layout.columnCount).toBe(3);
  await press(page, "単調に");
  await item(page, "段間の線").tap();
  await expect(page.getByRole("dialog", { name: "段間の線" })).toBeVisible();
  await expect.poll(() => small(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await press(page, "単調に");
  await item(page, "段組を解除").tap();
  await expect.poll(section).toBeUndefined();
  await press(page, "単調性");
  await item(page, "改ページを挿入").tap();
  await expect.poll(() => page.locator(".page-canvas").first().getAttribute("data-page-count")).toBe("2");
  await press(page, "単調性");
  await item(page, "改ページを解除").tap();
  await expect.poll(() => page.locator(".page-canvas").first().getAttribute("data-page-count")).toBe("1");
  await lib.roundTrip();
});

test("囲み枠は題と見た目を変えられ、枠だけ外せる。問題は設定・ヒント・コピーができる", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  await press(page, "上に有界");
  await item(page, "タイトルを編集…").tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() => small(page)).toEqual([]);
  await dialog.locator(".ProseMirror").selectText(); await page.keyboard.type("単調収束定理");
  await page.keyboard.press("Escape");
  await expect.poll(async () => JSON.stringify(bodyOf(await note(page)).find(block => block.type === "boxBlock")?.title)).toContain('"単調収束定理"');
  await press(page, "上に有界");
  await item(page, "枠だけ外す").tap();
  await expect.poll(() => types(page)).not.toContain("boxBlock");
  await press(page, "次の極限");
  await expect(menu(page, "問題操作")).toBeVisible();
  await item(page, "問題の設定…").tap();
  await expect(dialog).toBeVisible();
  await expect.poll(() => small(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await press(page, "次の極限");
  await item(page, "解答を追加").tap();
  await expect.poll(async () => bodyOf(await note(page)).find(block => block.type === "problem")?.solution.length).toBe(1);
  await press(page, "次の極限");
  await item(page, "問題をコピー").tap();
  await press(page, "次の極限");
  await item(page, "問題を後に貼り付け").tap();
  await expect.poll(async () => (await types(page)).filter(type => type === "problem").length).toBe(2);
  await lib.roundTrip();
});

/** What a problem shows of itself beside its text: the names of its parts at the left of the paper, and its button while it is written in. */
const nameOf = (page: Page, part: string) => page.locator(".problem-area-side-note > span").filter({ hasText: part }).first();
const dots = (page: Page) => page.locator(".problem-area-flow-unit:focus-within > .problem-action-button");
const tapOn = async (page: Page, at: Locator) => { const { x, y, width, height } = (await at.boundingBox())!; await touch(page, x + width / 2, y + height / 2); };

/** A material with a problem, and the look at its menu: it is open, and the tap beside it closes it, and neither writes nor chooses anything. */
async function withProblem(page: Page) {
  await start(page, material([], {}, content()));
  const paper = (await page.locator(".page-canvas").first().boundingBox())!;
  // After a tap the iPad presses there as a mouse does, before the click. The page would close the menu with that, or write there.
  await page.evaluate(() => window.addEventListener("touchend", e => {
    const { clientX, clientY } = e.changedTouches[0];
    document.body.dataset.pressed = String(e.target!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX, clientY, detail: 1 })));
  }, true));
  return { paper, opens: async (how: string) => {
    await expect(menu(page, "問題操作"), how).toBeVisible();
    await expect(item(page, "問題の設定…"), how).toBeVisible();
    await page.touchscreen.tap(paper.x + 420, paper.y + 1000);
    await expect(menu(page, "問題操作"), how).toHaveCount(0);
    await expect(page.locator("body"), how).toHaveAttribute("data-pressed", "false");
  } };
}

test("問題のメニューは、どの道具でも紙の左の名前から開き、書いている間は「…」からも開く。紙を1回押すと閉じるだけ", async ({ page }) => {
  const { opens } = await withProblem(page);
  for (const tool of ["書く", "消しゴム", "なげなわ", "図形", "赤のポインタ", "テキスト・数式"]) {
    await button(page, tool).tap();
    await tapOn(page, nameOf(page, "問題文"));
    await opens(`${tool}: its name`);
  }
  const { x, y, width, height } = await glyph(page, "次の極限");
  await writeAt(page, x + width, y + height / 2);
  await expect(dots(page)).toHaveCSS("opacity", "1");
  await expect(dots(page)).toHaveCSS("pointer-events", "auto");
  await tapOn(page, dots(page));
  await opens("the dots");
  await writeAt(page, x + width, y + height / 2);
  await tapOn(page, nameOf(page, "問題文"));
  await opens("its name while the text is written in");
  expect(await kept(page)).toEqual([]);
  expect(bodyOf(await note(page))).toEqual(bodyOf(material([], {}, content())));
});

test("文字の箱を書いている間と書いた後も、問題のメニューは長押しと右クリックで開く。紙を1回押すと閉じるだけで、ペンはそのまま書ける", async ({ page }) => {
  const { paper, opens } = await withProblem(page), { x, y, height } = await glyph(page, "次の極限");
  await button(page, "テキスト・数式").tap();
  await writeAt(page, paper.x + 420, paper.y + 700, "memo");
  await press(page, "次の極限");
  await opens("a long press while a box is written in");
  // Once a box was written in, the layer of the figures stays open over the whole page.
  await expect(page.locator(".page-canvas .overlay-canvas-bleed-surface")).toHaveCount(1);
  for (const tool of ["テキスト・数式", "なげなわ", "書く"]) {
    await button(page, tool).tap();
    await press(page, "次の極限");
    await opens(`${tool}: a long press after a box`);
    await page.mouse.click(x + 2, y + height / 2, { button: "right" });
    await opens(`${tool}: the second button after a box`);
  }
  // None of it drew, moved or wrote anything.
  expect((await kept(page)).map(shape => shape.type)).toEqual(["text"]);
  expect(bodyOf(await note(page))).toEqual(bodyOf(material([], {}, content())));
  await press(page, "次の極限");
  await expect(menu(page, "問題操作")).toBeVisible();
  await stylus(page, [[paper.x + 380, paper.y + 960], [paper.x + 440, paper.y + 1000], [paper.x + 500, paper.y + 960]]);
  await expect(menu(page, "問題操作")).toHaveCount(0);
  await expect.poll(async () => (await kept(page)).length, "the pencil has drawn").toBe(2);
});

test("「…」は、紙をどの倍率にしても、画面の上で同じ大きさで出る", async ({ page }) => {
  await start(page, material([], {}, content()));
  await button(page, "テキスト・数式").tap();
  // The tap which stops the paper on its way does nothing else.
  const write = async () => { const { x, y, width, height } = await atRest(page, () => glyph(page, "次の極限")); await writeAt(page, x + width, y + height / 2); };
  const large = async () => (await dots(page).boundingBox())!.width, drawn = await page.locator(".problem-action-button").first().evaluate(el => (el as HTMLElement).offsetWidth);
  await write();
  await expect.poll(large).toBeCloseTo(drawn, 0);
  // It is seen while the zoom changes, and then comes at another one.
  await zoomed(page, 2);
  await expect.poll(large).toBeCloseTo(drawn, 0);
  await written(page);
  await expect(dots(page)).toHaveCount(0);
  await zoomed(page, .25);
  await write();
  await expect.poll(large).toBeCloseTo(drawn, 0);
});

test("問題の設定は PC と同じ高さの見出しで開き、キーボードが出ても打つ欄が見え、×で閉じれば残る", async ({ page }, info) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const lib = await library(page, info, [], undefined, content());
  await tapOn(page, nameOf(page, "問題文"));
  await item(page, "問題の設定…").tap();
  const dialog = page.getByRole("dialog", { name: "問題設定" }), size = dialog.getByRole("spinbutton", { name: "大きさ", exact: true });
  const header = dialog.locator("> header");
  await expect(header).toHaveCSS("height", "54px");
  await size.tap();
  await keyboard(page, 420);
  // Between the header and the keyboard, and not right at the edge of the dialog.
  await expect.poll(async () => {
    const top = (await header.boundingBox())!, own = (await dialog.boundingBox())!, field = (await size.boundingBox())!;
    return Math.min(field.y - top.y - top.height, Math.min(own.y + own.height, 834 - 420) - field.y - field.height);
  }).toBeGreaterThan(16);
  await size.fill("20");
  await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => bodyOf(await note(page)).find(block => block.type === "problem")?.numbering).toMatchObject({ fontSize: 20 });
  await keyboard(page, 0);
  await lib.roundTrip();
});

test("書いた所から離れた問題の設定を閉じても、離れた所の本文を押しても、紙は動かず、書式の島は書いている行のそばにだけ出る", async ({ page }) => {
  await start(page, material([], {}, [...Array.from({ length: 100 }, (_, i) => text(`l${i}`, `${i}行目の文章`)), problem("q", "次の極限を求めよ。")]));
  await button(page, "テキスト・数式").tap();
  const write = async (words: string, typed?: string) => { const { x, y, width, height } = await glyph(page, words); await writeAt(page, x + width, y + height / 2, typed); };
  await write("3行目");
  const paper = page.locator(".editor-canvas").first(), top = () => paper.evaluate(el => el.scrollTop);
  // Neither the caret nor the first line of the page is seen any more.
  await nameOf(page, "問題文").evaluate(el => { el.closest(".editor-canvas")!.scrollTop += el.getBoundingClientRect().top - 900; });
  const seen = await atRest(page, top);
  await tapOn(page, nameOf(page, "問題文"));
  await item(page, "問題の設定…").tap();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest(".ProseMirror") && getSelection()?.anchorNode?.textContent)).toBe("3行目の文章");
  expect(await atRest(page, top)).toBe(seen);
  // The format is beside the line which is written, and nowhere else.
  const format = page.getByRole("toolbar", { name: "文字の書式" });
  await expect(format).toBeHidden();
  await write("90行目", "B");
  expect(await atRest(page, top)).toBe(seen);
  await expect(format).toBeVisible();
  await expect.poll(async () => JSON.stringify(bodyOf(await note(page)))).toContain('"9B0行目の文章"');
});

test("問題の設定は、どの幅でも字と数が切れない", async ({ page }) => {
  await start(page, material([], {}, content()));
  // The mini in portrait, a third of the screen, and the narrowest window.
  for (const width of [834, 744, 375, 320]) {
    await page.setViewportSize({ width, height: 1133 });
    await tapOn(page, nameOf(page, "問題文"));
    await item(page, "問題の設定…").tap();
    const dialog = page.getByRole("dialog", { name: "問題設定" });
    await expect(dialog).toBeVisible();
    for (const name of ["番号の形と位置", "エリアの寸法と余白"]) await dialog.getByRole("button", { name }).tap();
    await dialog.getByTestId("problem-area-padding-enabled").tap();
    await dialog.getByRole("button", { name: /^角付き/ }).tap();
    const cut = await dialog.evaluate(own => {
      const found: string[] = [], draw = document.createElement("canvas").getContext("2d")!, walk = document.createTreeWalker(own, NodeFilter.SHOW_TEXT), range = document.createRange();
      for (const field of own.querySelectorAll<HTMLInputElement>("input[type=number]")) {
        const { fontSize, fontFamily, fontWeight } = getComputedStyle(field), says = field.value || field.placeholder;
        draw.font = `${fontWeight} ${fontSize} ${fontFamily}`;
        if (draw.measureText(says).width > field.clientWidth + 1) found.push(`${field.id}: ${says}`);
      }
      while (walk.nextNode()) {
        range.selectNodeContents(walk.currentNode);
        const { left, right, width } = range.getBoundingClientRect();
        for (let at = walk.currentNode.parentElement; width && at && at !== own; at = at.parentElement) {
          const box = at.getBoundingClientRect();
          if (/hidden|clip/.test(getComputedStyle(at).overflowX) && (right > box.right + 1 || left < box.left - 1)) found.push(walk.currentNode.textContent!);
        }
      }
      return found;
    });
    expect(cut, `${width} wide`).toEqual([]);
    await dialog.getByRole("button", { name: /^なし/ }).tap();
    await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
    await expect(dialog).toHaveCount(0);
  }
});

test("押した所の下に本文・見出し・問題を足して、そのまま打てる", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  await press(page, "単調に");
  await item(page, "下に追加").tap(); await item(page, "見出し").tap();
  // The words it begins with are written over.
  await begun(page, "新しい見出し");
  await page.keyboard.type("収束の条件");
  await expect.poll(async () => bodyOf(await note(page)).slice(0, 3).map(block => [block.type, block.children?.[0]?.text])).toEqual([["heading", "数列の復習"], ["paragraph", "単調に増える数列"], ["heading", "収束の条件"]]);
  await written(page);
  await press(page, "収束の条件");
  await item(page, "下に追加").tap(); await item(page, "問題").tap();
  await begun(page, "問題文を入力");
  await page.keyboard.type("極限を求めよ。");
  const added = async () => bodyOf(await note(page))[3];
  await expect.poll(async () => { const { type, prompt } = await added(); return [type, prompt?.map((b: { children: { text: string }[] }) => b.children[0].text)]; }).toEqual(["problem", ["極限を求めよ。"]]);
  await written(page);
  await press(page, "単調に");
  await item(page, "下に追加").tap(); await item(page, "本文").tap();
  await begun(page, "");
  await page.keyboard.type("上に有界でもある。");
  await expect.poll(async () => bodyOf(await note(page)).slice(1, 4).map(block => [block.type, block.children?.[0]?.text])).toEqual([["paragraph", "単調に増える数列"], ["paragraph", "上に有界でもある。"], ["heading", "収束の条件"]]);
  await lib.roundTrip();
});

test("打っている間は「ほかの書式」から同じメニューが開き、選んだ段落をまとめて扱える", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  const at = await glyph(page, "単調に");
  await touch(page, at.x, at.y); await page.waitForTimeout(400);
  await action(page, "ほかの書式").tap();
  await panel(page).getByRole("button", { name: "段落の操作" }).tap();
  await expect(menu(page, "本文操作")).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await item(page, "書式").tap();
  await expect(panel(page)).toBeVisible();
  await page.waitForTimeout(250);
  expect(apart((await panel(page).boundingBox())!, await glyph(page, "単調に"))).toBe(true);
  // Two paragraphs chosen together are handled together.
  await page.evaluate(() => {
    const [first, last] = [..."hp"].map((_, i) => document.getElementById(["h", "p1"][i])!);
    getSelection()!.setBaseAndExtent(first.firstChild!, 1, last.firstChild!, 3);
  });
  await page.waitForTimeout(300);
  await panel(page).getByRole("button", { name: "段落の操作" }).tap();
  await item(page, "選択範囲を段組にする").tap(); await item(page, "2段組").tap();
  await expect.poll(async () => (await types(page))[0]).toBe("layoutSection");
  await lib.roundTrip();
});

test("図形の上とペンの長押しでは、本文のメニューを開かない", async ({ page }) => {
  await start(page, material([], {}, content()));
  await button(page, "書く").tap();
  const { x, y } = await glyph(page, "単調に");
  await stylus(page, [[x, y]], { hold: 700 });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await hold(page, [x, 900], "touch");
  await expect(page.getByRole("menu")).toHaveCount(0);
});
