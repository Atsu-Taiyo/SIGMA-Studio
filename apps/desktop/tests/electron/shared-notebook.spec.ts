import { expect, test as base, type Page } from "@playwright/test";
import path from "node:path";
import { copyFile, rename } from "node:fs/promises";
import assert from "node:assert/strict";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { notebookSections } from "@/lib/notebook";
import type { SigmaDocument } from "@/features/document";
import { NotebookPeer, NotebookRoom } from "../helpers/ink-electron";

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
  await expect(p.page.getByText("ページを削除しました。取り消すで元に戻せます。")).toBeVisible();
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
  await removePage(a);
  await expect(count(a)).toHaveText(/\/ 2$/);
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
  await exit(a);
  await draw(b, 300);
  await expect.poll(() => ids(room.document()).length).toBe(2);
  const added = allInkStrokes(room.document()).at(-1)!;
  room.offline.delete(0);
  await a.sync();
  await expect.poll(() => room.refused).toContain("INK_CHUNK_CHANGED");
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
  // Electron needs the package directory as its entry for the static renderer.
  // This suite runs alone in a single worker. Always restore the ordinary smoke build.
  const main = path.resolve(__dirname, "../../dist-electron/main.cjs");
  await rename(main, main + ".original");
  try {
    await copyFile(path.join(path.dirname(main), "notebook-test-main.cjs"), main);
    await a.launch();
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
    detects(ids(room.document()), incomplete, ids(target));
    await b.bind();
    await b.launch();
    await converge(pair, ids(target));
  } finally { await rename(main + ".original", main); }
});
