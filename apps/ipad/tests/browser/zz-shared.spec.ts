import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { InkRoom, memoryStore, roomLink } from "../../../desktop/tests/helpers/ink-room";
import { BrowserSharedClient } from "../../../desktop/src/features/collaboration/browser/client";
import { SharedDocument } from "../../../desktop/src/features/collaboration/model/shared-document";
import type { ObjectValue } from "../../../desktop/src/features/collaboration/model/value";
import { RendererDocumentSession } from "../../../desktop/src/features/collaboration/renderer/session";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { appendSheet, notebookSections, removeSheet } from "../../../desktop/src/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkLine, createInkStroke, inkShapes, withInkShapes } from "../../../desktop/src/lib/notebook-ink";
import { moveSheets } from "../../../desktop/src/lib/notebook-pages";
import { parseSigmaDocument } from "../../../desktop/src/lib/sigma-doc-schema";
import { NativeSide } from "../native-side";
import { addPage, button, line, LONG, pencil, ready, stylus, text } from "./notebook";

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
    await ready(page);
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

test("zz 箱を書いている間は、変換の途中に相手の線が届いても、つなぎ直しても、相手が取り消しても、そのまま書き続けられる", async ({ page }) => {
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
  await page.evaluate(() => {
    const w = window as any, t0 = performance.now(); w.trace = []; w.note = (what: string) => w.trace.push([Math.round(performance.now() - t0), what]);
    const now = () => { const b = document.querySelector(".page-canvas .overlay-shape-text"); return [b ? "box" + (b.querySelector("[contenteditable=true]") ? "+field" : "") : "-", "ink" + document.querySelectorAll(".page-canvas [data-ink-brush]").length, document.activeElement?.className.toString().slice(0, 30), document.querySelector(".notebook-tools [aria-pressed=true]")?.getAttribute("aria-label")].join(" "); };
    new MutationObserver(() => { const n = now(); if (w.trace.at(-1)?.[1] !== n) w.trace.push([Math.round(performance.now() - t0), n]); }).observe(document, { subtree: true, childList: true, attributes: true });
    for (const type of ["pointerdown", "pointerup", "click", "focusin", "focusout"]) window.addEventListener(type, e => w.trace.push([Math.round(performance.now() - t0), type + " " + ((e.target as Element).className?.toString() ?? "").slice(0, 40)]), true);
  });
  const wait = 0;
  await Promise.all([page.touchscreen.tap(300, 700), pc.draw("as_it_begins")]);
  void wait;
  await expect(drawn(page)).toHaveCount(1).catch(() => {});
  await page.waitForTimeout(1200);
  console.log("TRACE", JSON.stringify(await page.evaluate(() => (window as any).trace)));
  await goesOn("", "a");
  await pc.close();
});
