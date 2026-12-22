import { expect, test, type Page } from "@playwright/test";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { fromBase64, toBase64 } from "../../../desktop/src/features/collaboration/model/protocol";
import { SharedDocument } from "../../../desktop/src/features/collaboration/model/shared-document";
import type { ObjectValue } from "../../../desktop/src/features/collaboration/model/value";
import { button, line, pencil, ready, text } from "./notebook";

const alice = "00000000-0000-4000-8000-0000000000a1", id = "00000000-0000-4000-8000-000000000001";
const user = { actorId: alice, email: "alice@example.test", displayName: "alice" };
const shots = process.env.SIGMA_SHARED_SHOTS;

/** The library with the native side of the shared service played here: `native` answers, or throws a machine code. */
async function library(page: Page, native: (method: string, message: Record<string, unknown>) => unknown) {
  await page.exposeFunction("nativeSide", async (message: Record<string, unknown>) => {
    try { return { value: await native(message.method as string, message) ?? null }; }
    catch (error) { return { refused: (error as Error).message }; }
  });
  await page.addInitScript(() => {
    const side = window as unknown as { nativeSide(message: object): Promise<{ value?: unknown; refused?: string }>; sent: object[] };
    side.sent = [];
    Object.assign(window, { webkit: { messageHandlers: {
      notebook: { postMessage: (message: object) => { side.sent.push(message); } },
      sigmaShared: { postMessage: async (message: object) => {
        const { value, refused } = await side.nativeSide(message);
        if (refused) throw new Error(refused);
        return value;
      } },
    } } });
  });
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(message => message.action === "ready"));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-workspace", { detail:
    { local: true, chosen: "", cloud: false, root: "root", path: [{ id: "root", name: "このiPad内" }], items: [] } })));
}
const toast = (page: Page) => page.locator("[data-toast]:not([data-toast=empty])");

/** How many dark pixels are on a part of the screen. */
const dark = async (page: Page, clip: { x: number; y: number; width: number; height: number }) => {
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async source => {
    const image = new Image(); image.src = "data:image/png;base64," + source; await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), g = canvas.getContext("2d")!;
    g.drawImage(image, 0, 0);
    const { data } = g.getImageData(0, 0, image.width, image.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 120) count++;
    return count;
  }, png);
};

test("ログインできなかったことを、一覧のどこにいても知らせる", async ({ page }) => {
  let refusal = "AUTH_CANCELLED";
  await library(page, method => {
    if (method === "account") return { configured: true, ai: true, user: null };
    if (method === "signIn") throw new Error(refusal);
  });
  await button(page, "SIGMAにログイン").click();
  await page.waitForTimeout(300);
  await expect(toast(page)).toHaveCount(0);
  refusal = "NETWORK_UNAVAILABLE";
  await button(page, "SIGMAにログイン").click();
  await expect(toast(page)).toContainText("ログインできませんでした");
  await toast(page).getByRole("button", { name: "閉じる" }).click();
  await expect(toast(page)).toHaveCount(0);
});

test("共有の一覧を読めなかったことは一覧に出し、ほかの画面には持ち越さない", async ({ page }) => {
  await library(page, method => {
    if (method === "account") return { configured: true, ai: true, user };
    if (method === "journalList") return [];
    if (method === "request") throw new Error("NETWORK_UNAVAILABLE");
  });
  await button(page, "共有の教材").click();
  await expect(page.getByRole("alert")).toContainText("共有教材を取得できませんでした");
  await expect(page.getByText("読み込み中…")).toHaveCount(0);
  await button(page, "このiPad内").click();
  await expect(page.getByText("最初のノートを作りましょう")).toBeVisible();
  await expect(toast(page)).toHaveCount(0);
});

/** A note of this iPad is open, then the shared material 極限 is opened from the list over it. */
async function material(page: Page, note?: (page: Page) => Promise<void>) {
  const server = new SharedDocument(), material = createBlankDocument("極限");
  material.content = [text("p_a", "はさみうちの原理を使って、極限を求める。")] as typeof material.content;
  server.initialize(JSON.parse(JSON.stringify(material)) as ObjectValue, { sharedDocumentId: id, epoch: 1 });
  const files = new Map<string, string>(), called: string[] = [];
  const json = (value: unknown) => ({ status: 200, type: "application/json", body: JSON.stringify(value) });
  const can = ["read", "editDocument", "createChildren", "rename", "move", "deleteDescendants", "invite", "manageEditorViewer", "appointAdmin",
    "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare"];
  const node = { id: "00000000-0000-4000-8000-0000000000c1", kind: "document", parentId: null, isShareRoot: true, ownerId: alice, createdBy: alice, name: "極限",
    sharedDocumentId: id, state: "active", role: "editor", capabilities: Object.fromEntries(can.map(name => [name, name === "read" || name === "editDocument"])),
    titleVersion: 1, revision: 1 };
  await library(page, (method, message) => {
    called.push(method);
    if (method === "account") return { configured: true, ai: true, user };
    if (method === "journalList") return [];
    if (method === "journalGet" || method === "draftGet") return files.get(method.slice(0, 5) + message.id) ?? null;
    if (method === "journalPut" || method === "draftPut") { files.set(method.slice(0, 5) + message.id, message.json as string); return null; }
    if (method === "socketOpen") throw new Error("NETWORK_UNAVAILABLE");
    if (method !== "request") return null;
    const route = message.route as string, body = message.body ? JSON.parse(message.body as string) as { vector: string } : undefined;
    if (route.startsWith("/catalog/delta")) return json({ revision: 1, nodes: [node], tombstones: [] });
    if (route.endsWith("/snapshot")) return json({ state: toBase64(server.snapshot()), epoch: 1, role: "editor" });
    if (route.endsWith("/sync")) return json({ update: toBase64(server.difference(fromBase64(body!.vector))), role: "editor", epoch: 1 });
    if (route.endsWith("/members")) return json([]);
    return { status: 403, type: "application/json", body: '{"error":"ROUTE_NOT_PERMITTED"}' };
  });
  // A note of this iPad was open before. What is written on the shared material must not go to its strokes.
  await page.evaluate(json => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { json, session: "note", name: "前のノート" } })),
    JSON.stringify(createBlankDocument("前のノート")));
  await ready(page);
  await note?.(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-workspace", { detail:
    { local: true, chosen: "", cloud: false, root: "root", path: [{ id: "root", name: "このiPad内" }], items: [] } })));
  await button(page, "共有の教材").click();
  await page.getByRole("button", { name: /^極限/ }).click();
  await ready(page);
  // The bar carries the mark of this app, as over a note of the iPad.
  return { files, called };
}

test("共有の教材にペンで書くと、下書きに残したことを1行で知らせる", async ({ page }) => {
  const { files, called } = await material(page);
  // The bar carries the mark of this app, as over a note of the iPad.
  if (shots) await page.screenshot({ path: `${shots}/shared-open.png` });
  await button(page, "ペン").click();
  await pencil(page, line(200, 420, 360, 420));
  await expect(toast(page).last()).toContainText("下書き");
  const { lines, texts } = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll<HTMLElement>("[data-toast]:not([data-toast=empty]) [data-toast-message]"));
    return { texts: all.map(el => el.textContent), lines: all.map(el => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))) };
  });
  if (shots) await page.screenshot({ path: `${shots}/shared-draft.png` });
  expect(lines, texts.join(" | ")).toEqual(lines.map(() => 1));
  await expect.poll(() => files.has("draft" + id)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { sent: { action: string }[] }).sent.filter(message => message.action === "ink"))).toEqual([]);
  // The page shows what the material holds: the stroke is in the draft, not here.
  await expect.poll(() => page.evaluate(() => document.querySelectorAll(".editor-canvas [data-ink-brush]").length)).toBe(0);
  await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: `${shots}/shared-settled.png` });
  expect(await dark(page, { x: 190, y: 405, width: 190, height: 30 })).toBe(0);
  await toast(page).last().getByRole("button", { name: "下書きを開く" }).click();
  await expect.poll(() => called.includes("draftOpen")).toBe(true);
  // Nothing about it stays behind.
  await expect(toast(page)).toHaveCount(0);
});

test("共有の教材から戻ると、前のノートは書いたところまでそのまま出る", async ({ page }) => {
  await material(page, async page => {
    await pencil(page, line(200, 420, 360, 420));
    await expect.poll(() => page.evaluate(() => document.querySelectorAll(".tablet-editor:not([hidden]) .editor-canvas [data-ink-brush]").length)).toBe(1);
  });
  // The note asked for is the one under the material.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-return", { detail: true })));
  await ready(page);
  await expect(page.locator(".tablet-editor:not([hidden])")).toHaveAttribute("data-note-session", "note");
  await expect(page.locator(".tablet-editor:not([hidden]) .editor-canvas [data-ink-brush]")).toHaveCount(1);
});
