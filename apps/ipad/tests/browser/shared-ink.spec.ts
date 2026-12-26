import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { InkRoom, memoryStore, roomLink } from "../../../desktop/tests/helpers/ink-room";
import { BrowserSharedClient } from "../../../desktop/src/features/collaboration/browser/client";
import { SharedDocument } from "../../../desktop/src/features/collaboration/model/shared-document";
import type { ObjectValue } from "../../../desktop/src/features/collaboration/model/value";
import { RendererDocumentSession } from "../../../desktop/src/features/collaboration/renderer/session";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { appendSheet, notebookSections, removeSheet, settleNotebookEdit } from "../../../desktop/src/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkLine, createInkStroke, inkShapes, withInkShapes } from "../../../desktop/src/lib/notebook-ink";
import { moveSheets } from "../../../desktop/src/lib/notebook-pages";
import { parseSigmaDocument } from "../../../desktop/src/lib/sigma-doc-schema";
import { NativeSide } from "../native-side";
import { pull } from "./fingers";
import { addPage, atRest, button, line, LONG, nothingComes, openEraser, pencil, ready, stylus, text, writeAt } from "./notebook";
import { asked, ORIGIN, take } from "./placing";

/** What the hand writes on a shared material of the iPad, all the way to the shared service of the desktop app's tests. */
const id = "00000000-0000-4000-8000-000000000021";
const alice = "00000000-0000-4000-8000-0000000000a1", bob = "00000000-0000-4000-8000-0000000000b2";
const user = { actorId: alice, email: "alice@example.test", displayName: "alice" };
const shots = process.env.SIGMA_SHARED_SHOTS;
const S = (section: string) => ({ type: "pageSection", id: section });
const material = (version: "2.0" | "2.1", content: object[] = version === "2.1" ? [S("s0"), text("p_a", LONG), S("s1"), text("p_b", "2枚目の本文。")] : [text("p_a", LONG)]) =>
  parseSigmaDocument({ ...createBlankDocument("極限"), docId: "doc_shared_ink", version, content });
const names = (document?: SigmaDocument) => document && allInkStrokes(document).map(stroke => stroke.id).sort();
const room = (document: SigmaDocument) => new InkRoom(document, id, [alice, bob]);

type Host = Window & { nativeSide(message: object): Promise<{ value?: unknown; refused?: string }>; notebookSide(message: object): Promise<void>; sent: { action: string }[] };
/** The app of this iPad around the page. `launch` starts the page again, as after the app was ended, with the material in its tab. */
async function app(page: Page, server: InkRoom) {
  const side = new NativeSide(server, (name, detail) => {
    void page.evaluate(([name, detail]) => window.dispatchEvent(new CustomEvent(name as string, { detail })), [name, detail] as const).catch(() => {});
  }, alice);
  await page.exposeFunction("notebookSide", (message: Parameters<NativeSide["hear"]>[0]) => side.hear(message));
  await page.exposeFunction("nativeSide", async (message: Record<string, unknown>) => {
    try {
      const method = message.method as string;
      if (method === "account") return { value: { configured: true, ai: true, user } };
      if (["sharedVisit", "sharedPreviews", "journalList"].includes(method)) return { value: method === "journalList" ? [] : null };
      return { value: side.answer(method, message) ?? null };
    } catch (error) { return { refused: (error as Error).message }; }
  });
  await page.addInitScript(() => {
    const host = window as unknown as Host;
    host.sent = [];
    Object.assign(window, { webkit: { messageHandlers: {
      notebook: { postMessage: (message: { action: string }) => { host.sent.push(message); void host.notebookSide(message); } },
      sigmaShared: { postMessage: async (message: object) => {
        const { value, refused } = await host.nativeSide(message);
        if (refused) throw new Error(refused);
        return value;
      } },
    } } });
  });
  const emit = (name: string, detail: object) => page.evaluate(([name, detail]) => window.dispatchEvent(new CustomEvent(name as string, { detail })), [name, detail] as const);
  const open = async () => {
    await emit("sigma-shared-open", { shared: id, actor: alice, name: "極限" });
    await page.locator("[data-shared-screen]").waitFor();
    if (server.viewers.has(0)) await expect(page.locator("[data-shared-screen] .page-canvas")).toBeVisible();
    else await ready(page);
  };
  const launch = async () => {
    side.restart();
    await page.goto("/");
    await page.waitForFunction(() => (window as unknown as Host).sent.some(message => message.action === "ready"));
    await open();
  };
  /** Its tab is closed. */
  const close = () => emit("sigma-tabs", { front: "", live: [], tabs: [] });
  return { side, launch, open, close };
}
const drawn = (page: Page) => page.locator("[data-shared-screen] .editor-canvas [data-ink-brush]");
const toast = (page: Page) => page.locator("[data-toast]:not([data-toast=empty])");
const dialog = (page: Page) => page.getByRole("dialog", { name: "この教材に手書きを入れますか？" });
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" }); };
const write = async (page: Page) => { await button(page, "書く").click(); };

/** The other person, on a device of their own. */
async function other(server: InkRoom) {
  const { request, links } = roomLink(server, 1), client = new BrowserSharedClient({ actorId: bob }, memoryStore().store, request, links);
  const info = await client.open(id), file = info.binding.localFileId, session = new RendererDocumentSession(info, client.bridge);
  client.bridge.onEvent(event => session.receive(event));
  client.visible(file);
  await expect.poll(() => session.writable).toBe(true);
  const edit = async (change: (document: SigmaDocument) => SigmaDocument) => {
    const before = session.project();
    session.change(before, change(before));
    await session.writesSaved(); await client.flush(file, true);
  };
  const stroke = (name: string, section: string, dy = 300) => ({ ...createInkStroke(Array.from({ length: 12 }, (_, k) => ({ x: k * 12, y: k % 3, pressure: 0.6, time: k * 8 })), "pen", "#222222", 3,
    { type: "sheet", sectionId: section, leaf: 0, dx: 120, dy }), id: name });
  return { session, edit, draw: (name: string, section = "s0", dy?: number) => edit(document => addInkStrokes(document, [stroke(name, section, dy)])), close: () => client.close() };
}
/** The material on the service is an earlier version of it now, as after someone put one back. */
function restore(server: InkRoom, document: SigmaDocument) {
  const body = new SharedDocument(), kept = room({ ...document, ink: undefined }).remote.body.project();
  body.initialize(JSON.parse(JSON.stringify(kept)) as ObjectValue, { sharedDocumentId: id, epoch: server.remote.epoch + 1 });
  server.replace(body);
}

test("共有の教材にペンで書いた線は、下書きではなくサーバーに入り、相手の線も画面に出る", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server), pc = await other(server);
  await launch();
  await write(page);
  await pencil(page, line(200, 420, 360, 420));
  await expect(drawn(page)).toHaveCount(1);
  await expect.poll(() => names(server.document())).toHaveLength(1);
  await expect.poll(() => side.strokes.size).toBe(0);
  await expect.poll(() => names(pc.session.project())).toEqual(names(server.document()));
  await pc.draw("from_pc");
  await expect(drawn(page)).toHaveCount(2);
  await shot(page, "shared-ink");
  expect(side.draft).toBeUndefined();
  await expect(toast(page)).toHaveCount(0);
  // Undone here: only the own stroke goes, also for the others.
  await button(page, "取り消す").click();
  await expect.poll(() => names(server.document())).toEqual(["from_pc"]);
  await expect(drawn(page)).toHaveCount(1);
  // The way back after the page was cleared stays while somebody else writes, for it takes back only what was done here.
  await openEraser(page);
  await button(page, "このページの書き込みを消す").click();
  await expect.poll(() => names(server.document())).toEqual([]);
  await page.waitForTimeout(700);
  await pc.draw("later");
  await expect.poll(() => drawn(page).count()).toBe(1);
  await button(page, "消した書き込みを戻す").click();
  await expect.poll(() => names(server.document())?.length).toBe(2);
  expect(names(server.document())).toContain("later");
  await pc.close();
});

test("共有の教材の名前は、打っている間はサーバーへ送らず、閉じたときに1回だけ送り、前の名前に戻せる", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 834 });
  const server = room(material("2.1")), { launch } = await app(page, server), pc = await other(server);
  await launch();
  const field = page.getByRole("dialog", { name: "名前を変更" }).getByRole("textbox", { name: "名前" });
  const title = () => server.document()?.metadata.title, sent = () => server.asked.filter(([from, what]) => from === 0 && what === "updates").length, before = sent();
  const rename = async () => { await button(page, "その他").click(); await button(page, "名前を変更").click(); await expect(field).toBeFocused(); };
  await rename();
  // Slower than the pause after which a change of the paper is sent.
  for (const name of ["数", "数列", "数列と", "数列と極限"]) { await field.fill(name); await page.waitForTimeout(700); }
  expect(sent()).toBe(before);
  expect(title()).toBe("極限");
  // The app is ended in the middle of the name: it is typed on, and still not sent.
  await launch();
  await expect(field).toHaveValue("数列と極限");
  expect(sent()).toBe(before);
  await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
  await expect.poll(title).toBe("数列と極限");
  await expect.poll(() => pc.session.project().metadata.title).toBe("数列と極限");
  await page.waitForTimeout(700);
  expect(sent()).toBe(before + 1);
  // Its tab has the new name as well.
  const tabbed = () => page.evaluate(() => (window as unknown as Host).sent.findLast(message => message.action === "tabs"));
  expect(await tabbed()).toMatchObject({ operation: "shared", shared: id, actor: alice, name: "数列と極限" });
  await shot(page, "shared-name");
  await button(page, "前の名前に戻す").click();
  await expect.poll(title).toBe("極限");
  await expect(toast(page)).toHaveCount(0);
  await pc.close();
});
test("書いた直後にアプリが落ちても、電波が無くても、線は失われず、つながると送る", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server);
  await launch();
  await write(page);
  await expect.poll(() => server.sockets.size).toBe(1);
  server.disconnect(0);
  await pencil(page, line(200, 420, 360, 420));
  await expect.poll(() => side.strokes.size).toBe(0);
  // This one is ended with the page before the tools have taken it in.
  await pencil(page, line(200, 480, 360, 480), { step: 1 });
  expect(side.strokes.size).toBe(1);
  await launch();
  await expect(drawn(page)).toHaveCount(2);
  await expect.poll(() => side.strokes.size).toBe(0);
  expect(names(server.document())).toEqual([]);
  server.offline.clear();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => names(server.document())).toHaveLength(2);
  expect(side.notes).toEqual([]); expect(side.draft).toBeUndefined();
});

test("書いてすぐにタブを閉じ、すぐ開き直しても、線は1本ずつ残る", async ({ page }) => {
  const server = room(material("2.1")), { side, launch, open, close } = await app(page, server);
  await launch();
  await write(page);
  await expect.poll(() => server.sockets.size).toBe(1);
  for (let k = 0; k < 3; k++) {
    await pencil(page, line(200, 420 + k * 40, 360, 420 + k * 40), { step: 1 });
    await close();
    await open();
    await expect(drawn(page)).toHaveCount(k + 1);
  }
  await expect(toast(page)).toHaveCount(0);
  await expect.poll(() => names(server.document())).toHaveLength(3);
  await expect.poll(() => side.strokes.size).toBe(0);
  expect(server.sockets.size).toBe(1);
  expect(side.notes).toEqual([]); expect(side.draft).toBeUndefined();
});

test("2.0 の教材に書くと、形式が変わることを知らせて選べ、入れると全員の教材に線が入る", async ({ page }) => {
  const server = room(material("2.0")), { side, launch } = await app(page, server);
  await launch();
  await write(page);
  await pencil(page, line(200, 420, 360, 420));
  await expect(dialog(page)).toBeVisible();
  await shot(page, "shared-move");
  expect(server.remote.epoch).toBe(1);
  await dialog(page).getByRole("button", { name: "手書きを入れる" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(drawn(page)).toHaveCount(1);
  await expect.poll(() => names(server.document())).toHaveLength(1);
  expect(server.document().version).toBe("2.1");
  await expect.poll(() => side.strokes.size).toBe(0);
  // The next one goes in without a question.
  await pencil(page, line(200, 480, 360, 480));
  await expect(drawn(page)).toHaveCount(2);
  await expect.poll(() => names(server.document())).toHaveLength(2);
  await expect(toast(page)).toHaveCount(0);
  await shot(page, "shared-moved");
  expect(side.draft).toBeUndefined(); expect(side.notes).toEqual([]);
});

test("2.0 の教材をそのままにすると、線は iPad の下書きに残り、あとで教材に入れられる", async ({ page }) => {
  const server = room(material("2.0")), { side, launch } = await app(page, server);
  await launch();
  await write(page);
  await pencil(page, line(200, 420, 360, 420));
  await dialog(page).getByRole("button", { name: "このiPadに残す" }).click();
  await expect(toast(page)).toContainText("下書き");
  await expect.poll(() => names(side.draft)).toHaveLength(1);
  await pencil(page, line(200, 480, 360, 480));
  await expect.poll(() => names(side.draft)).toHaveLength(2);
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => side.strokes.size).toBe(0);
  expect(server.document().version).toBe("2.0");

  await launch();
  await expect(toast(page)).toContainText("共有していない手書き");
  await shot(page, "shared-draft-waits");
  await toast(page).getByRole("button", { name: "教材に入れる" }).click();
  await dialog(page).getByRole("button", { name: "手書きを入れる" }).click();
  await expect(drawn(page)).toHaveCount(2);
  await expect.poll(() => names(server.document())).toHaveLength(2);
  await expect.poll(() => side.draft).toBeUndefined();
  await expect(toast(page)).toHaveCount(0);
});

test("前の版が残した下書きは、教材に無いページの線も新しいページに入れられる", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server);
  const paged = appendSheet(material("2.1")), added = notebookSections(paged).at(-1)!.id;
  const stroke = (name: string, sectionId: string) => ({ ...createInkLine(Array.from({ length: 12 }, (_, k) => ({ x: 120 + k * 12, y: 300 + k % 3, pressure: 0.6, time: k * 8 })), "pen", "#222222", 3,
    { type: "sheet", sectionId, leaf: 0, dx: 120, dy: 300 }), id: name });
  side.files.set(`draft/${alice}/${id}`, JSON.stringify({ ...withInkShapes(paged, [...inkShapes(paged), stroke("d1", "s0"), stroke("d2", added)]), docId: "doc_draft" }));
  await launch();
  await toast(page).getByRole("button", { name: "教材に入れる" }).click();
  await expect.poll(() => names(server.document())).toEqual(["d1", "d2"]);
  expect(notebookSections(server.document())).toHaveLength(3);
  await expect(drawn(page)).toHaveCount(2);
  await shot(page, "shared-draft-in");
  await expect.poll(() => side.draft).toBeUndefined();
});

test("書いている途中に相手が過去の版へ戻しても、道具はそのままで、書いた線は新しい版に入る", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server);
  await launch();
  await write(page);
  await expect.poll(() => server.sockets.size).toBe(1);
  await pencil(page, line(200, 420, 360, 420));
  await expect.poll(() => names(server.document())).toHaveLength(1);
  await expect.poll(() => side.strokes.size).toBe(0);
  await page.evaluate(() => {
    const seen: string[] = [];
    new MutationObserver(() => {
      if (!document.querySelector('[data-shared-screen] button[aria-label="書く"]')) seen.push("no tools");
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
    (window as unknown as { seen: string[] }).seen = seen;
  });
  // The second part of a letter is being written. The first one is not taken in yet.
  await pencil(page, line(200, 450, 360, 450));
  await stylus(page, line(200, 480, 360, 480), { lift: false });
  restore(server, material("2.1", [S("s0"), text("p_a", "戻した版の本文。")]));
  await expect(page.locator("[data-shared-screen]").getByText("戻した版の本文。")).toBeVisible();
  await stylus(page, line(360, 480, 420, 480), { down: false });
  await expect(drawn(page)).toHaveCount(2);
  await expect.poll(() => names(server.document())).toHaveLength(2);
  expect(server.remote.epoch).toBe(2);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
  expect(side.notes).toEqual([]);
});

test("サーバーが受け取らない線は、知らせて、この iPad のノートに残せる", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server);
  await launch();
  await write(page);
  await expect.poll(() => server.sockets.size).toBe(1);
  server.remote.refuseCommits = "SHARED_DOCUMENT_INVALID";
  await pencil(page, line(200, 420, 360, 420));
  await expect(toast(page)).toContainText("入れられませんでした");
  await expect(drawn(page)).toHaveCount(1);
  await shot(page, "shared-refused");
  server.remote.refuseCommits = undefined;
  await toast(page).getByRole("button", { name: "ノートに残す" }).click();
  await expect(toast(page)).toContainText("に残しました");
  await shot(page, "shared-kept");
  expect(side.notes.map(({ note }) => names(note)?.length)).toEqual([1]);
  await expect(drawn(page)).toHaveCount(0);
  await toast(page).getByRole("button", { name: "ノートを開く" }).click();
  expect(await page.evaluate(() => (window as unknown as Host).sent.filter(message => message.action === "reference")))
    .toEqual([{ action: "reference", operation: "note", id: side.notes[0].note.docId }]);
  // The next one goes in.
  await pencil(page, line(200, 480, 360, 480));
  await expect.poll(() => names(server.document())).toHaveLength(1);
});

test("オフラインで書いたページを相手が消していたら、知らせて、新しいページに入れられる", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server), pc = await other(server);
  await launch();
  await write(page);
  await expect.poll(() => server.sockets.size).toBe(2);
  server.disconnect(0);
  await pencil(page, line(200, 420, 360, 420));
  await expect.poll(() => side.strokes.size).toBe(0);
  await pc.edit(document => removeSheet(document, "s0"));
  await expect.poll(() => notebookSections(server.document())).toHaveLength(1);
  server.offline.clear();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(toast(page)).toContainText("入れられなかった線が 1 本");
  await shot(page, "shared-stash");
  await toast(page).getByRole("button", { name: "新しいページに入れる" }).click();
  await expect(toast(page)).toHaveCount(0);
  await expect.poll(() => names(server.document())).toHaveLength(1);
  await expect.poll(() => names(pc.session.project())).toHaveLength(1);
  expect(notebookSections(server.document())).toHaveLength(2);
  await pc.close();
});

test("足したばかりの何も無いページの文字の箱と線は、相手にもそのページの物として届く。相手が前のページを消しても残り、相手が直した文字も届く", async ({ page }) => {
  const server = room(material("2.1")), { launch } = await app(page, server), pc = await other(server);
  await launch();
  await write(page);
  await expect.poll(() => server.sockets.size).toBe(2);
  await addPage(page);
  const count = page.locator(".notebook-count"), sections = () => notebookSections(pc.session.project());
  await expect.poll(() => sections().length).toBe(3);
  const added = sections().find(section => !["s0", "s1"].includes(section.id))!;
  await expect(count).toHaveText("2 / 3");
  await page.waitForTimeout(800);
  await button(page, "テキスト・数式").click();
  await writeAt(page, 300, 600, "memo");
  const boxes = () => inkShapes(pc.session.project()).flatMap(shape => shape.type === "text" ? [shape] : []);
  const words = () => boxes().map(({ props }) => props.blocks.flatMap(block => "children" in block ? block.children.map(node => "text" in node ? node.text : "") : []).join(""));
  await expect.poll(words).toEqual(["memo"]);
  // A tap beside the box ends the writing in it.
  await page.touchscreen.tap(600, 900);
  await write(page);
  await pencil(page, line(300, 700, 460, 700));
  await expect.poll(() => allInkStrokes(pc.session.project()).map(stroke => stroke.pin)).toEqual([expect.objectContaining({ type: "sheet", sectionId: added.id })]);
  // It hangs on the empty line of its page, not on the text of the page before.
  expect(added.firstBlockId).toBeTruthy();
  expect(boxes().map(({ anchor }) => anchor)).toEqual([expect.objectContaining({ type: "block", blockId: added.firstBlockId })]);
  await pc.edit(document => removeSheet(document, "s0"));
  await expect(count).toHaveText(/ \/ 2$/);
  const box = page.locator(".page-canvas .overlay-shape-text");
  await expect(box).toHaveText("memo");
  expect(words()).toEqual(["memo"]);
  await pc.edit(document => withInkShapes(document, inkShapes(document).map(shape => shape.type === "text" ? { ...shape, props: { ...shape.props, blocks: [text("words", "直した")] } } as typeof shape : shape)));
  await expect(box).toHaveText("直した");
  await shot(page, "shared-added-page");
  await pc.close();
});

test("箱を書いている間は、変換の途中に相手の線が届いても、つなぎ直しても、相手が取り消しても、そのまま書き続けられる", async ({ page }) => {
  const server = room(material("2.1")), { launch } = await app(page, server), pc = await other(server);
  await launch();
  await expect.poll(() => server.sockets.size).toBe(2);
  const box = page.locator(".page-canvas .overlay-shape-text"), field = box.locator("[contenteditable=true]");
  const words = (document?: SigmaDocument) => document && inkShapes(document).flatMap(shape => shape.type === "text" ? [shape.props.blocks.flatMap(block => "children" in block ? block.children.map(node => "text" in node ? node.text : "") : []).join("")] : []);
  const goesOn = async (typed: string, next: string) => {
    await expect(field).toBeFocused();
    await expect(field).toHaveText(typed);
    await page.keyboard.type(next);
    await expect(field).toHaveText(typed + next);
  };
  await button(page, "テキスト・数式").click();
  await Promise.all([page.touchscreen.tap(300, 700), pc.draw("as_it_begins")]);
  await expect(drawn(page)).toHaveCount(1);
  await goesOn("", "a");
  // The text is still being chosen in the input method when a stroke comes.
  const compose = (type: string, data: string) => field.evaluate((el, [type, data]) => {
    if (data) document.execCommand("insertText", false, data);
    el.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
  }, [type, data]);
  await compose("compositionstart", "");
  await compose("compositionupdate", "へん");
  await pc.draw("while_composing");
  await expect.poll(() => names(server.document())).toHaveLength(2);
  await page.waitForTimeout(700);
  await expect(field).toBeFocused();
  await expect(field).toHaveText("aへん");
  await compose("compositionend", "");
  await expect(drawn(page)).toHaveCount(2);
  await goesOn("aへん", "b");
  // Without a connection for a while, in which the other person went on.
  server.disconnect(0);
  await pc.draw("while_away");
  await goesOn("aへんb", "c");
  server.offline.clear();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(drawn(page)).toHaveCount(3);
  await goesOn("aへんbc", "d");
  pc.session.restore("undo");
  await expect(drawn(page)).toHaveCount(2);
  await goesOn("aへんbcd", "e");
  await expect.poll(() => words(server.document())).toEqual(["aへんbcde"]);
  await expect(box).toHaveCount(1);
  await pc.close();
});

// A page of a material of version 2.0 begins with a page break, one of version 2.1 with a section, and has strokes.
for (const version of ["2.0", "2.1"] as const) test(`共有の教材 (${version}) のページを並べ替えると相手側でも並び、手書きは送り直さない。相手が書いていても1回で戻せ、相手の並べ替えも届く`, async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const inked = version === "2.1", body = (n: number) => text("p" + n, `紙${n}の文章`);
  const server = room(material(version, [1, 2, 3, 4].flatMap(n => inked ? [S("s" + n), body(n)] : [{ ...body(n), ...(n > 1 && { pagination: { break: true } }) }])));
  const { launch } = await app(page, server), pc = await other(server);
  if (inked) for (const n of [1, 2, 3, 4]) await pc.draw("ink" + n, "s" + n);
  await launch();
  /** What the other one has on each page. */
  const seen = () => {
    const { version, content } = pc.session.project(), strokes = allInkStrokes(pc.session.project());
    const on = (section?: string) => strokes.filter(({ pin }) => pin.type === "sheet" && pin.sectionId === section).map(({ id }) => id + " ").sort().join("");
    return version + ": " + content.flatMap((block, i) => block.type === "pageSection" ? [] : (block.pagination?.break ? "/" : "") + on(content[i - 1]?.id) + block.id).join(", ");
  };
  const order = (...pages: number[]) => version + ": " + pages.map((n, i) => (inked ? `ink${n} ` : i ? "/" : "") + "p" + n).join(", ");
  const cell = (n: number) => button(page, n + " ページ"), back = button(page, "ページの順番を戻す");
  await button(page, "ページ一覧").click();
  await expect.poll(() => page.locator(".notebook-side").evaluate(el => el.getAnimations().length)).toBe(0);
  for (const n of [1, 2, 3, 4]) {
    await expect(cell(n)).toContainText(`紙${n}の文章`);
    await expect(cell(n).locator("[data-ink-brush]")).toHaveCount(Number(inked));
  }
  expect(seen()).toBe(order(1, 2, 3, 4));
  await expect.poll(() => server.sockets.size).toBe(2);
  const before = server.asked.length, a = (await cell(1).boundingBox())!, b = (await cell(3).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width * .8, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(seen).toBe(order(2, 3, 1, 4));
  await expect(cell(3)).toContainText("紙1の文章");
  await expect(cell(3).locator("[data-ink-brush]")).toHaveCount(Number(inked));
  // The page seen on the paper is the same one, at its new place.
  await expect(page.locator(".notebook-count")).toHaveText("3 / 4");
  // The other one goes on writing. The order can be restored all the same, and what they wrote stays.
  await pc.edit(document => ({ ...document, content: document.content.map(block => block.id === "p4" ? { ...block, ...text("p4", "相手が直した文章") } as typeof block : block) }));
  if (inked) await pc.draw("later", "s2");
  await expect(cell(4)).toContainText("相手が直した文章");
  await expect(cell(1).locator("[data-ink-brush]")).toHaveCount(inked ? 2 : 0);
  await back.click();
  await expect.poll(seen).toBe(order(1, 2, 3, 4).replace("ink2", "ink2 later"));
  await expect(cell(1)).toContainText("紙1の文章");
  await expect(cell(4)).toContainText("相手が直した文章");
  await expect(back).toHaveCount(0);
  // Two changes of the body went out from here, and no handwriting.
  expect(server.asked.slice(before).filter(([from, what]) => from === 0 && /^(updates|ink\/commit)/.test(what))).toEqual([[0, "updates"], [0, "updates"]]);
  await pc.edit(document => {
    if (inked) return moveSheets(document, new Set(["s1"]));
    const [first, second, ...rest] = document.content;
    return { ...document, content: [{ ...second, pagination: undefined }, ...rest, { ...first, pagination: { break: true } }] as typeof document.content };
  });
  await expect(cell(4)).toContainText("紙1の文章");
  await expect(cell(3)).toContainText("相手が直した文章");
  await shot(page, "shared-pages-" + version);
  await pc.close();
});

/** The paper of the material, and those of its pages. */
const papers = (server: InkRoom) => { const { content, pageLayout } = server.document(); return [pageLayout?.background, ...content.flatMap(block => block.type === "pageSection" ? [block.background] : [])]; };
const paper = (page: Page) => page.getByRole("dialog", { name: "この用紙を使いますか？" });
const choose = async (page: Page, name: string) => {
  if (!await page.getByRole("radio", { name }).isVisible()) await button(page, "その他").click();
  await page.getByRole("radio", { name }).click();
};

test("1枚に合わせて描く用紙は、全員の教材の形式が変わることを知らせて選べ、両方の書いた線を残したまま入る", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server), pc = await other(server);
  await launch();
  await write(page);
  await pencil(page, line(200, 420, 360, 420));
  await pc.draw("from_pc");
  await expect.poll(() => names(server.document())).toHaveLength(2);
  await choose(page, "コーネル");
  await expect(paper(page)).toBeVisible();
  await shot(page, "shared-paper-asks");
  await paper(page).getByRole("button", { name: "キャンセル" }).click();
  await expect(paper(page)).toHaveCount(0);
  // The other papers go in without a question.
  await choose(page, "横罫");
  await expect.poll(() => papers(server)).toContain("lines");
  expect(papers(server)).not.toContain("cornell");
  expect(server.document().version).toBe("2.1"); expect(server.remote.epoch).toBe(1);

  await choose(page, "コーネル");
  await paper(page).getByRole("button", { name: "この用紙を使う" }).click();
  await expect(paper(page)).toHaveCount(0);
  await expect.poll(() => papers(server)).toContain("cornell");
  expect(server.document().version).toBe("2.2"); expect(server.remote.epoch).toBe(2);
  await expect(drawn(page)).toHaveCount(2);
  expect(names(server.document())).toContain("from_pc");
  await shot(page, "shared-paper-in");
  // The next one is chosen like any other.
  await pencil(page, line(200, 480, 360, 480));
  await expect.poll(() => names(server.document())).toHaveLength(3);
  await choose(page, "五線譜");
  await expect.poll(() => papers(server)).toContain("staff");
  await expect(paper(page)).toHaveCount(0);
  await expect(toast(page)).toHaveCount(0);
  expect(server.remote.epoch).toBe(2);
  expect(side.draft).toBeUndefined(); expect(side.notes).toEqual([]);
  await pc.close();
});

test("サーバーがまだ受け取らない用紙は、選んでも変わらず、理由を1行で知らせる", async ({ page }) => {
  const server = room(material("2.1")), { side, launch } = await app(page, server);
  server.versions = ["2.0", "2.1"];
  await launch();
  await choose(page, "コーネル");
  await expect(toast(page)).toContainText("共有の教材ではまだ使えません");
  await shot(page, "shared-paper");
  await toast(page).getByRole("button", { name: "閉じる" }).click();
  // The ones which every version of 2.1 knows go to everyone.
  await choose(page, "横罫");
  await expect.poll(() => papers(server)).toContain("lines");
  expect(papers(server)).not.toContain("cornell");
  await expect(paper(page)).toHaveCount(0);
  await expect(toast(page)).toHaveCount(0);
  expect(side.draft).toBeUndefined();
});

/** How many pages there are on the paper, and whether a next one can come up below the last. */
const pagesNow = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLElement>("[data-shared-screen] .page-canvas")!;
  return { pages: Number(canvas.dataset.pageCount), next: !!canvas.querySelector(".notebook-next") };
});
/** A finger pulls the end of the last page up. Then there are so many pages. */
async function pastTheEnd(page: Page, pages: number, next = true) {
  // While the paper is not at rest after a tap, its end is that of the sheet which can still come up: going there would pull it up as well.
  await nothingComes(page);
  await page.locator("[data-shared-screen] .editor-canvas").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await atRest(page, () => pagesNow(page));
  await pull(page, [400, 1000], [0, -500]);
  await nothingComes(page);
  await expect.poll(() => pagesNow(page)).toEqual({ pages, next });
  expect(await atRest(page, () => pagesNow(page))).toEqual({ pages, next });
}
const starts = (document: SigmaDocument) => document.content.flatMap(block => block.type === "pageSection" ? [block.id] : []);
/** Says that strokes have lost their page. */
const lost = (page: Page) => toast(page).filter({ hasText: "入れられなかった線" });

test("共有の教材でも最後のページの先に次の紙が出る。書くまで何も送らず、書くと紙ごと相手に届き、取り消しても相手が書いた紙は残る", async ({ page }) => {
  const server = room(material("2.1")), { launch } = await app(page, server), pc = await other(server);
  await launch();
  await write(page);
  await atRest(page, () => pagesNow(page));
  const writes = () => server.asked.filter(([, what]) => /updates|commit|upgrade/.test(what)).length, before = writes();
  await pastTheEnd(page, 3);
  await page.waitForTimeout(1500);
  expect(writes()).toBe(before);
  expect(starts(server.document())).toEqual(["s0", "s1"]);

  await pencil(page, line(200, 900, 360, 910));
  await expect.poll(() => names(server.document())).toHaveLength(1);
  const sections = starts(server.document()), [stroke] = allInkStrokes(server.document());
  expect(sections).toHaveLength(3);
  expect(stroke.pin).toMatchObject({ type: "sheet", sectionId: sections[2] });
  await expect.poll(() => names(pc.session.project())).toEqual([stroke.id]);
  expect(starts(pc.session.project())).toEqual(sections);
  // The other one writes there as well.
  await pc.draw("from_pc", sections[2], 500);
  await expect(drawn(page)).toHaveCount(2);

  await button(page, "取り消す").click();
  await expect.poll(() => names(server.document())).toEqual(["from_pc"]);
  await expect(drawn(page)).toHaveCount(1);
  await expect.poll(() => names(pc.session.project())).toEqual(["from_pc"]);
  expect(starts(server.document())).toEqual(sections);
  await button(page, "やり直す").click();
  await expect.poll(() => names(server.document())).toHaveLength(2);
  expect(starts(server.document())).toEqual(sections);
  await expect(lost(page)).toHaveCount(0);
  await pc.close();
});

test("共有の教材の次の紙に、範囲と原点の順でグラフを置いて取り消すと、グラフだけが消え、相手が書いた紙は残る", async ({ page }) => {
  const server = room(material("2.1")), { launch } = await app(page, server), pc = await other(server);
  await launch();
  await write(page);
  await pastTheEnd(page, 3);
  const sheet = (await page.locator("[data-shared-screen] .page-backdrop .a4-page-sheet").nth(2).boundingBox())!;
  await take(page, "グラフ");
  await pull(page, [250, sheet.y + 60], [300, 200], { rest: 0 });
  await expect(asked(page, ORIGIN)).toBeVisible();
  await page.touchscreen.tap(320, sheet.y + 210);
  await expect(asked(page, ORIGIN)).toHaveCount(0);
  const graphs = (document: SigmaDocument) => inkShapes(document).flatMap(shape => shape.type === "graph2dShape" ? [shape.props.spec.viewBox] : []);
  await expect.poll(() => graphs(pc.session.project()).map(({ xMin, xMax }) => Number(xMax) > -Number(xMin))).toEqual([true]);
  const sections = starts(server.document()), [view] = graphs(server.document());
  expect(sections).toHaveLength(3);
  await pc.draw("from_pc", sections[2], 500);
  await expect(drawn(page)).toHaveCount(1);

  await button(page, "取り消す").click();
  await expect.poll(() => graphs(pc.session.project())).toEqual([]);
  expect(starts(pc.session.project())).toEqual(sections);
  await expect(drawn(page)).toHaveCount(1);
  await button(page, "やり直す").click();
  await expect.poll(() => graphs(pc.session.project())).toEqual([view]);
  expect(starts(server.document())).toEqual(sections);
  expect(names(server.document())).toEqual(["from_pc"]);
  await expect(lost(page)).toHaveCount(0);
  await pc.close();
});

test("次の紙から出来たページを相手が消すと、こちらでも消える。その後に出した紙に書いた線も、失われない", async ({ page }) => {
  const server = room(material("2.1")), { launch } = await app(page, server), pc = await other(server);
  await launch();
  await write(page);
  await pastTheEnd(page, 3);
  await pencil(page, line(200, 900, 360, 910));
  // A page reaches the others before the stroke on it. The PC takes it out when it has both.
  await expect.poll(() => names(pc.session.project())).toHaveLength(1);
  const added = starts(server.document())[2];
  expect(starts(pc.session.project())).toEqual(["s0", "s1", added]);
  await pc.edit(document => settleNotebookEdit(removeSheet(document, added), document));
  await expect.poll(() => names(server.document())).toEqual([]);
  await expect.poll(() => pagesNow(page)).toEqual({ pages: 2, next: true });

  await pastTheEnd(page, 3);
  await pencil(page, line(200, 900, 360, 910));
  await expect.poll(() => names(server.document())).toHaveLength(1);
  const sections = starts(server.document());
  expect(sections).toEqual(["s0", "s1", expect.not.stringMatching(added)]);
  expect(allInkStrokes(server.document())[0].pin).toMatchObject({ type: "sheet", sectionId: sections[2] });
  await expect(drawn(page)).toHaveCount(1);
  await expect(lost(page)).toHaveCount(0);
  await pc.close();
});

test("2.0 の共有の教材でも、次の紙に打つと改ページになって相手に届き、ペンで書くと形式を聞いてから紙ごと入る", async ({ page }) => {
  const server = room(material("2.0")), { launch } = await app(page, server);
  await launch();
  await button(page, "テキスト・数式").click();
  await pastTheEnd(page, 2);
  await page.waitForTimeout(700);
  expect(server.document().content).toHaveLength(1);
  await writeAt(page, 300, 900, "memo");
  await expect.poll(() => JSON.stringify(server.document().pageLayout?.overlay ?? "")).toContain("memo");
  expect(server.document().version).toBe("2.0");
  expect(server.document().content.map(block => !!("pagination" in block && block.pagination?.break))).toEqual([false, true]);
  // The paper is as it was, with the box on its second page.
  expect(await atRest(page, () => pagesNow(page))).toEqual({ pages: 2, next: true });
  await writeAt(page, 312, 900);

  await write(page);
  await pastTheEnd(page, 3);
  await pencil(page, line(200, 900, 360, 910));
  await dialog(page).getByRole("button", { name: "手書きを入れる" }).click();
  await expect.poll(() => names(server.document())).toHaveLength(1);
  const sections = starts(server.document());
  expect([server.document().version, sections.length]).toEqual(["2.1", 3]);
  expect(allInkStrokes(server.document())[0].pin).toMatchObject({ type: "sheet", sectionId: sections[2] });
  await expect(drawn(page)).toHaveCount(1);
  expect(await atRest(page, () => pagesNow(page))).toEqual({ pages: 3, next: true });
  await expect(lost(page)).toHaveCount(0);
});

test("見るだけの共有の教材では、最後のページの先に何も出ない", async ({ page }) => {
  const server = room(material("2.1"));
  server.viewers.add(0);
  const { launch } = await app(page, server);
  await launch();
  await pastTheEnd(page, 2, false);
});

for (const version of ["2.0", "2.1"] as const) test(`PC の本文と化学式が開いたままの紙と復帰後の紙に届く (${version})`, async ({ page }) => {
  const server = room(material(version)), { launch } = await app(page, server), pc = await other(server);
  const paper = page.locator("[data-shared-screen] .page-canvas .ProseMirror");
  const change = (words: string, tex: string) => pc.edit(document => ({
    ...document, content: document.content.map(block => block.id === "p_a" && block.type === "paragraph"
      ? { ...block, children: [{ type: "text", text: words }, { type: "mathInline", id: "formula", display: "inline", tex }] } : block),
  }));
  try {
    await launch();
    await expect(paper.getByText(LONG)).toBeVisible();
    await change("水の分子式", "\\ce{H2O}");
    await expect(paper.getByText("水の分子式")).toBeVisible();
    await expect(paper.locator("[data-tex]").first()).toHaveAttribute("data-tex", "\\ce{H2O}");
    await change("水の分子式", "\\ce{2H2 + O2 -> 2H2O}");
    await expect(paper.locator("[data-tex]").first()).toHaveAttribute("data-tex", "\\ce{2H2 + O2 -> 2H2O}");
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-background")));
    await expect.poll(() => server.sockets.size).toBe(1);
    await change("二酸化炭素の分子式", "\\ce{CO2}");
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-front")));
    await expect.poll(() => server.sockets.size).toBe(2);
    await expect(paper.getByText("二酸化炭素の分子式")).toBeVisible();
    await expect(paper.locator("[data-tex]").first()).toHaveAttribute("data-tex", "\\ce{CO2}");
  } finally { await pc.close(); }
});
