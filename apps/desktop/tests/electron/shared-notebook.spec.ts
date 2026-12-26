import { expect, test as base, type Page } from "@playwright/test";
import assert from "node:assert/strict";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { notebookSections } from "@/lib/notebook";
import type { SigmaDocument } from "@/features/document";
import { NotebookPeer, NotebookRoom } from "../helpers/ink-electron";
import { turnToPage } from "./notebook-page-list";

const empty = (): SigmaDocument => ({
  ...createBlankDocument("共有ノート"), version: "2.1",
  content: [
    { type: "pageSection", id: "first" }, { type: "paragraph", id: "p_body", children: [{ type: "text", text: "AB" }] },
    { type: "pageSection", id: "second" }, { type: "paragraph", id: "p_next", children: [{ type: "text", text: "次" }] },
  ],
});
function drawSeed(document: SigmaDocument, i = 0) {
  const stroke = createInkStroke([{ x: 0, y: 0, pressure: .5, time: 0 }, { x: 15, y: 5, pressure: .5, time: 12 }],
    "pen", "#222222", 2, { type: "sheet", sectionId: "first", leaf: 0, dx: 110 + (i % 10) * 24, dy: 120 + Math.floor(i / 10) * 12 });
  return addInkStrokes(document, [stroke], { layer: {} });
}
const ids = (d: SigmaDocument) => allInkStrokes(d).map(s => s.id).sort();
const body = (page: Page) => page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
const lines = (page: Page) => page.locator(".page-canvas [data-ink-brush]:not(.overlay-shape-hit-target)");
const observed = (page: Page) => lines(page).evaluateAll(nodes => nodes.map(n => n.getAttribute("data-overlay-shape-id")).sort());
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();
const count = (p: NotebookPeer) => p.page.locator(".notebook-count");
const tools = async (p: NotebookPeer) => {
  if (!(await count(p).isVisible())) await button(p.page, "手書きツール").click();
  await expect(count(p)).toBeVisible();
};
const exit = async (p: NotebookPeer) => {
  if (await count(p).isVisible()) await button(p.page, "通常の編集画面に戻る").click();
};
async function begin(p: NotebookPeer, y: number, erase = false) {
  await tools(p);
  const tool = button(p.page, erase ? "消しゴム" : "ペン");
  if (await tool.getAttribute("aria-pressed") !== "true") await tool.click();
  const surface = p.page.locator("[data-notebook-tool]").first();
  const canvas = surface.locator(".page-canvas").first();
  await expect(surface).toHaveAttribute("data-notebook-tool", erase ? "eraser" : "pen");
  const { left, top, scale } = await canvas.evaluate(element => {
    const box = element.getBoundingClientRect();
    return { left: box.left, top: box.top, scale: box.width / parseFloat(getComputedStyle(element).width) };
  });
  const x = left + 280 * scale;
  const start = top + y * scale;
  await p.page.mouse.move(x, start);
  await p.page.mouse.down();
  await p.page.mouse.move(x + 42 * scale, start + 10 * scale, { steps: 6 });
  if (!erase) await expect(p.page.locator(".notebook-preview path[d]").first()).toBeAttached();
  return async () => {
    await p.page.mouse.move(x + 86 * scale, start + 24 * scale, { steps: 6 });
    await p.page.mouse.up();
  };
}
async function draw(p: NotebookPeer, y: number, erase = false) {
  const end = await begin(p, y, erase);
  await end();
}
async function removePage(p: NotebookPeer) {
  await tools(p);
  await count(p).click();
  await p.page.locator('.notebook-pop[data-menu="pages"]').getByRole("button", { name: "削除", exact: true }).click();
  await expect(p.page.getByText("ページを削除しました。「取り消す」で、削除したページが戻ります。")).toBeVisible();
}

type Pair = { room: NotebookRoom; a: NotebookPeer; b: NotebookPeer };
const test = base.extend<{ pair: Pair; editing: Pair }>({
  pair: async ({}, run, info) => {
    const room = new NotebookRoom(empty());
    await room.listen();
    const a = new NotebookPeer(room, 0), b = new NotebookPeer(room, 1);
    try { await run({ room, a, b }); }
    finally {
      if (info.status !== info.expectedStatus) {
        for (const p of [a, b]) if (p.app) await p.page.screenshot({ path: info.outputPath("peer-" + p.index + ".png"), timeout: 5000 }).catch(() => {});
        console.log("notebook fixture", { accepted: room.accepted.length, refused: room.refused, error: room.error });
      }
      await Promise.all([a.dispose(), b.dispose()]);
      await room.close();
    }
  },
  editing: async ({ pair }, run) => {
    const { room, a, b } = pair;
    const target = drawSeed(room.document());
    room.seed(target);
    await Promise.all([a.seed(target), b.seed(target)]);
    await Promise.all([a.bind(), b.bind()]);
    await Promise.all([a.launch(), b.launch()]);
    for (const p of [a, b]) {
      await expect(body(p.page)).toHaveText("AB", { timeout: 30_000 });
      await expect.poll(() => observed(p.page)).toEqual(ids(target));
      await expect.poll(() => [...room.sockets.values()].includes(p.index)).toBe(true);
    }
    await run(pair);
  },
});
test.describe.configure({ timeout: 240_000 });

// A negative control for each scenario: first prove the same check rejects a real missing,
// stale or doubled observation, then require the expected data from both profiles.
function detects<T>(actual: T, wrong: T, expected: T) {
  const check = (value: T) => assert.deepStrictEqual(value, expected);
  assert.throws(() => check(wrong), assert.AssertionError);
  check(actual);
}

async function visible(p: NotebookPeer, expected: SigmaDocument) {
  await expect.poll(() => observed(p.page), { timeout: 30_000 }).toEqual(ids(expected));
  for (const block of expected.content) {
    if (block.type !== "paragraph") continue;
    const text = block.children.map(child => child.type === "text" ? child.text : "").join("");
    if (text) await expect(p.page.locator('.text-flow-editor [data-sigma-doc-id="' + block.id + '"]').first()).toHaveText(text);
  }
  await expect.poll(() => p.saved()).toEqual(expected);
}
async function converge({ a, b, room }: Pair, expectedIds: string[]) {
  await Promise.all([exit(a), exit(b)]);
  for (const p of [a, b, a]) await p.sync();
  const expected = room.document();
  expect(ids(expected)).toEqual(expectedIds.toSorted());
  for (const p of [a, b]) {
    await visible(p, expected);
    await expect.poll(() => p.pending()).toBe(0);
    await p.page.keyboard.press("Control+s");
    await expect(p.page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible();
  }
  await Promise.all([a.stop(), b.stop()]);
  for (const p of [a, b]) expect(await p.recorded()).toEqual(expected);
  await Promise.all([a.launch(), b.launch()]);
  for (const p of [a, b]) await visible(p, expected);
  expect(room.document()).toEqual(expected);
  // Exercise the same screen comparison on a deliberately damaged, reopened view.
  // Detach one of the actual strokes and restore it without touching either document.
  const damaged = await lines(b.page).evaluateAll(nodes => {
    const line = nodes.at(-1)!;
    const marker = document.createComment("removed stroke");
    line.replaceWith(marker);
    const remaining = nodes.filter(n => n.isConnected).map(n => n.getAttribute("data-overlay-shape-id")).sort();
    marker.replaceWith(line);
    return remaining;
  });
  detects(await observed(b.page), damaged, ids(expected));
}

test("same layer: retain a live stroke and the caret between keystrokes", async ({ editing }) => {
  const { a, b, room } = editing;
  const initial = ids(room.document());
  const endA = await begin(a, 265);
  const preview = a.page.locator(".notebook-preview path[d]").first();
  await expect(preview).toBeVisible();
  const before = (await preview.boundingBox())!;
  const endB = await begin(b, 325);
  await endB();
  await expect.poll(() => ids(room.document()).length).toBe(2);
  // Main has received the other stroke but the drawing surface is still tracking our pointer.
  await expect.poll(async () => ids((await a.saved())!).length).toBe(2);
  await expect(preview).toBeVisible();
  const after = (await preview.boundingBox())!;
  for (const key of ["x", "y", "width", "height"] as const) {
    expect(Math.abs(after[key] - before[key])).toBeLessThan(3);
  }
  await endA();
  await expect.poll(() => ids(room.document()).length).toBe(3);
  expect(room.document().ink!.chunks).toHaveLength(1);
  await expect.poll(() => observed(a.page)).toEqual(ids(room.document()));
  const both = ids(room.document());
  detects(both.length, initial.length + 1, 3);
  await exit(a);
  await body(a.page).click();
  await a.page.keyboard.press("End");
  await a.page.keyboard.press("ArrowLeft");
  await a.page.keyboard.type("x");
  await expect(body(a.page)).toHaveText("AxB");
  const caret = () => body(a.page).evaluate(node => {
    const selection = window.getSelection();
    if (!selection?.isCollapsed || !selection.anchorNode || !node.contains(selection.anchorNode)) return -1;
    const range = document.createRange();
    range.selectNodeContents(node);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    return range.toString().length;
  });
  await expect.poll(caret).toBe(2);
  await draw(b, 385);
  await expect.poll(() => observed(a.page)).toHaveLength(4);
  detects(await caret(), 0, 2);
  await a.page.keyboard.type("y");
  await expect(body(a.page)).toHaveText("AxyB");
  await expect(body(b.page)).toHaveText("AxyB");
  const written = await observed(a.page);
  expect(written).toEqual(expect.arrayContaining(both));
  await converge(editing, written as string[]);
});

type BoxWatch = typeof globalThis & { __box?: () => { open: boolean; left: number; ended: number } };
/** The text of every text box, in the order of the figures. */
const boxes = (d: SigmaDocument) => (d.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).flatMap(shape => shape.type === "text"
  ? [(shape.props.blocks ?? []).map(block => block.type === "paragraph" ? block.children.map(child => child.type === "text" ? child.text : "").join("") : "").join("\n")] : []);
/**
 * A text box drawn under the text of the second page and still being written in. The answer tells whether that same
 * box is still open, and how often the keyboard left it or a conversion in it ended.
 */
async function writeBox(p: NotebookPeer, text: string) {
  await exit(p);
  const next = p.page.locator('.text-flow-editor [data-sigma-doc-id="p_next"]').first();
  await next.evaluate(element => element.scrollIntoView({ block: "center" }));
  await button(p.page, "テキスト").click();
  await expect(p.page.locator(".overlay-canvas-editor.inserting").first()).toBeVisible();
  const { x, y } = (await next.boundingBox())!;
  await p.page.mouse.move(x + 40, y + 80);
  await p.page.mouse.down();
  await p.page.mouse.move(x + 260, y + 140, { steps: 6 });
  await p.page.mouse.up();
  const box = p.page.locator(".overlay-text-shape-content:focus");
  await expect(box).toHaveCount(1);
  await box.evaluate(element => {
    let left = 0, ended = 0;
    element.addEventListener("blur", () => { left += 1; });
    element.addEventListener("compositionend", () => { ended += 1; });
    (globalThis as BoxWatch).__box = () => ({ open: element.isConnected && element === document.activeElement, left, ended });
  });
  await p.page.keyboard.type(text);
  return () => p.page.evaluate(() => (globalThis as BoxWatch).__box!());
}

test("a box being written in: only the removal of its page closes it", async ({ editing }) => {
  const { room, a, b } = editing;
  const box = await writeBox(a, "はこ");
  await expect.poll(() => boxes(room.document())).toEqual(["はこ"]);
  const ime = await a.page.context().newCDPSession(a.page);
  const convert = (text: string) => ime.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const settle = (text: string) => ime.send("Input.insertText", { text });
  const saved = async () => ids((await a.saved())!).length;

  // The other person draws while a word is being converted.
  await convert("にほんご");
  await draw(b, 300);
  await expect.poll(saved).toBe(2);
  expect(await box()).toEqual({ open: true, left: 0, ended: 0 });
  await settle("日本語");
  await expect.poll(() => boxes(room.document())).toEqual(["はこ日本語"]);
  await expect.poll(() => observed(a.page)).toEqual(ids(room.document()));

  // The connection drops and comes back while a word is being converted.
  await convert("せつ");
  room.disconnect(0);
  await draw(b, 340);
  await expect.poll(() => ids(room.document()).length).toBe(3);
  await convert("せつぞく");
  room.offline.delete(0);
  await a.sync();
  await expect.poll(saved).toBe(3);
  expect(await box()).toEqual({ open: true, left: 0, ended: 1 });
  await settle("接続");
  await expect.poll(() => boxes(room.document())).toEqual(["はこ日本語接続"]);
  await expect.poll(() => observed(a.page)).toEqual(ids(room.document()));

  // The whole material is replaced by the server's version while a word is being converted.
  await convert("さしかえ");
  await a.page.evaluate(file => window.desktopAPI!.collaboration!.keepCopyAndFollowServer!(file, "手元の版"), a.file);
  await draw(b, 380);
  await expect.poll(saved).toBe(4);
  expect(await box()).toEqual({ open: true, left: 0, ended: 2 });
  await settle("差し替え");
  await expect.poll(() => boxes(room.document())).toEqual(["はこ日本語接続差し替え"]);
  await expect.poll(() => observed(a.page)).toEqual(ids(room.document()));

  // The other person removes the page the box is on: a word being converted is finished first, then the box closes.
  await convert("けす");
  await turnToPage(b.page, 2);
  await removePage(b);
  await expect.poll(() => notebookSections(room.document()).map(({ id }) => id)).toEqual(["first"]);
  await expect.poll(async () => boxes((await a.saved())!)).toEqual([]);
  expect(await box()).toEqual({ open: true, left: 0, ended: 3 });
  await settle("消す");
  await expect(a.page.locator(".overlay-shape-text, .overlay-text-shape-content")).toHaveCount(0);
  await expect(a.page.locator('.page-canvas [data-page-section-id="second"]')).toHaveCount(0);
  await expect.poll(() => observed(a.page)).toEqual(ids(room.document()));
  await button(b.page, "取り消す").click();
  for (const p of [a, b]) await expect(p.page.locator(".overlay-shape-text")).toHaveText(/^はこ日本語接続差し替え/);
  expect(boxes(room.document())).toEqual(boxes((await a.saved())!));
});

test("offline: draw, erase, add and remove a page before reconnecting", async ({ editing }) => {
  const { room, a } = editing;
  const original = ids(room.document());
  room.disconnect(0);
  await draw(a, 265);
  await expect.poll(() => observed(a.page)).toHaveLength(2);
  const kept = await observed(a.page);
  await draw(a, 350);
  await expect.poll(() => observed(a.page)).toHaveLength(3);
  const stale = await observed(a.page);
  await draw(a, 350, true);
  await expect.poll(() => observed(a.page)).toEqual(kept);
  await button(a.page, "ページを追加").click();
  await expect(count(a)).toHaveText("2 / 3");
  // Deleting the inserted sheet must preserve the first sheet and its ink.
  await removePage(a);
  await expect(count(a)).toHaveText(/\/ 2$/);
  await expect(a.page.locator('.page-canvas [data-page-section-id="first"]')).toHaveCount(1);
  await expect.poll(() => a.pending()).toBe(3);
  expect(ids(room.document())).toEqual(original);
  room.offline.delete(0);
  await a.sync();
  detects(ids(room.document()), stale, kept);
  expect(notebookSections(room.document()).map(section => section.id)).toEqual(["first", "second"]);
  await converge(editing, kept as string[]);
});

test("crash: kill the sender after acceptance and replay the identical request once", async ({ editing }) => {
  const { room, a } = editing;
  room.holdReply = 0;
  await draw(a, 270);
  await expect.poll(() => room.held).toBeTruthy();
  const accepted = ids(room.document());
  expect(accepted).toHaveLength(2);
  await a.kill();
  room.holdReply = undefined;
  await a.launch();
  await expect.poll(() => room.replayed, { timeout: 45_000 }).toContain(room.held);
  detects(ids(room.document()), [...accepted, accepted[1]], accepted);
  await converge(editing, accepted);
});

test("conflict: keep the concurrent stroke through layer removal, restart and recovery", async ({ editing }) => {
  const { room, a, b } = editing;
  room.disconnect(0);
  await removePage(a);
  await expect.poll(() => a.pending()).toBe(1);
  await draw(b, 300);
  await expect.poll(() => ids(room.document()).length).toBe(2);
  const added = allInkStrokes(room.document()).at(-1)!;
  room.offline.delete(0);
  await a.sync();
  await expect.poll(() => room.refused).toContain("INK_CHUNK_CHANGED");
  // Asked while the handwriting screen is still open, and in the other one after the restart.
  await expect(count(a)).toBeVisible();
  await expect(a.page.locator("[data-ink-stash]")).toBeVisible();
  await a.stop();
  await a.launch();
  await button(a.page, "新しいページに入れる").click();
  await expect.poll(() => ids(room.document()).length).toBe(1);
  const recovered = allInkStrokes(room.document())[0];
  detects(recovered.data, undefined, added.data);
  expect(recovered.id).not.toBe(added.id);
  await converge(editing, [recovered.id]);
});

test("role change: show the refused edit and retain it until write permission returns", async ({ editing }) => {
  const { room, a } = editing;
  const finish = await begin(a, 270);
  room.viewers.add(0);
  await finish();
  await expect.poll(() => a.pending()).toBe(1);
  await expect(a.page.getByRole("status", { name: "端末保存済み・サーバーが受け付けません" })).toBeVisible();
  const local = await observed(a.page);
  expect(local).toHaveLength(2);
  detects(await a.pending(), 0, 1);
  expect(ids(room.document())).toHaveLength(1);
  room.viewers.delete(0);
  await a.sync();
  await converge(editing, local as string[]);
});

test("start: restart after the first 64 chunks and finish the remaining one", async ({ pair }) => {
  const { room, a, b } = pair;
  const source = Array.from({ length: 65 }, (_, i) => i).reduce(drawSeed, empty());
  const target = await a.seed(source);
  await b.seed(target);
  await a.launch();
  room.versions = ["2.0"];
  await expect(a.page.evaluate(({ file, document }) => window.desktopAPI!.collaboration!.start(file, document),
    { file: a.file, document: target })).rejects.toThrow("NEWER_FORMAT_NOT_SHAREABLE");
  expect(room.creations).toBe(0);
  room.versions = ["2.0", "2.1"];
  room.holdReply = 0;
  await a.page.evaluate(({ file, document }) => {
    void window.desktopAPI!.collaboration!.start(file, document).catch(() => {});
  }, { file: a.file, document: target });
  await expect.poll(() => room.held, { timeout: 30_000 }).toBeTruthy();
  expect(room.accepted.map(batch => batch.length)).toEqual([64]);
  const incomplete = ids(room.document());
  await a.kill();
  room.holdReply = undefined;
  await a.bind(false);
  await a.launch();
  await a.sync();
  await expect.poll(() => room.accepted.map(batch => batch.length)).toEqual([64, 1]);
  expect(room.creations).toBe(1);
  detects(ids(room.document()), incomplete, ids(target));
  await b.bind();
  await b.launch();
  await converge(pair, ids(target));
});
