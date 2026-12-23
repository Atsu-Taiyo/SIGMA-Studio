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
  await button(page, "共有アイテム").click();
  await expect(page.getByRole("alert")).toContainText("共有教材を取得できませんでした");
  await expect(page.getByText("読み込み中…")).toHaveCount(0);
  await button(page, "このiPad内").click();
  await expect(page.getByText("最初のノートを作りましょう")).toBeVisible();
  await expect(toast(page)).toHaveCount(0);
});

/** A note of this iPad is open, then the shared material 極限 is opened from the list over it. */
async function material(page: Page, note?: (page: Page) => Promise<void>, account: { user: typeof user | null } = { user }, { content = [text("p_a", "はさみうちの原理を使って、極限を求める。")], live }: { content?: object[]; /** The server tells of changes at once. */ live?: boolean } = {}) {
  const server = new SharedDocument(), material = createBlankDocument("極限");
  material.content = content as typeof material.content;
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
    if (method === "account") return { configured: true, ai: true, user: account.user };
    if (method === "journalList") return [];
    if (method === "journalGet" || method === "draftGet") return files.get(method.slice(0, 5) + message.id) ?? null;
    if (method === "journalPut" || method === "draftPut") { files.set(method.slice(0, 5) + message.id, message.json as string); return null; }
    if (method === "socketOpen" && live) return "socket";
    if (method === "socketOpen") throw new Error("NETWORK_UNAVAILABLE");
    if (method !== "request") return null;
    const route = message.route as string, body = message.body ? JSON.parse(message.body as string) as { vector: string } : undefined;
    if (route.startsWith("/catalog/delta")) return json({ revision: 1, nodes: [node], tombstones: [] });
    if (route.endsWith("/snapshot")) return json({ state: toBase64(server.snapshot()), epoch: 1, role: "editor" });
    if (route.endsWith("/sync")) return json({ update: toBase64(server.difference(fromBase64(body!.vector))), role: "editor", epoch: 1 });
    if (route.endsWith("/members")) return json([]);
    if (route.endsWith("/updates")) {
      const { operations } = JSON.parse(message.body as string) as { operations: { operationId: string; update: string }[] };
      operations.forEach(operation => server.applyUpdate(fromBase64(operation.update)));
      return json({ acks: operations.map((operation, i) => ({ operationId: operation.operationId, seq: i + 1 })) });
    }
    return { status: 403, type: "application/json", body: '{"error":"ROUTE_NOT_PERMITTED"}' };
  });
  // A note of this iPad was open before. What is written on the shared material must not go to its strokes.
  await page.evaluate(json => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { json, session: "note", name: "前のノート" } })),
    JSON.stringify(createBlankDocument("前のノート")));
  await ready(page);
  await note?.(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-workspace", { detail:
    { local: true, chosen: "", cloud: false, root: "root", path: [{ id: "root", name: "このiPad内" }], items: [] } })));
  await button(page, "共有アイテム").click();
  await page.getByRole("button", { name: /^極限/ }).click();
  await ready(page);
  // The bar carries the mark of this app, as over a note of the iPad.
  return { files, called, server };
}

test("共有の教材にペンで書くと、下書きに残したことを1行で知らせる", async ({ page }) => {
  const { files, called } = await material(page);
  // The bar carries the mark of this app, as over a note of the iPad.
  if (shots) await page.screenshot({ path: `${shots}/shared-open.png` });
  await button(page, "書く").click();
  await pencil(page, line(200, 420, 360, 420));
  await expect(toast(page).last()).toContainText("下書き");
  const { lines, texts } = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll<HTMLElement>("[data-toast]:not([data-toast=empty]) [data-toast-message]"));
    return { texts: all.map(el => el.textContent), lines: all.map(el => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))) };
  });
  if (shots) await page.screenshot({ path: `${shots}/shared-draft.png` });
  expect(lines, texts.join(" | ")).toEqual(lines.map(() => 1));
  await expect.poll(() => files.has("draft" + id)).toBe(true);
  // It was with the app until the draft had it, under the name of the material and never under the note of before.
  const kept = await page.evaluate(() => (window as unknown as { sent: Record<string, string>[] }).sent.filter(message => message.action === "ink"));
  expect(kept.map(message => [message.operation, message.session])).toEqual([["add", `shared:${alice}/${id}`], ["drop", `shared:${alice}/${id}`]]);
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
  // The app brings the note in its tab to the front again.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-tabs", { detail: { front: "note", live: ["note"], tabs: [] } })));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-return", { detail: true })));
  await ready(page);
  await expect(page.locator(".tablet-editor:not([hidden])")).toHaveAttribute("data-note-session", "note");
  await expect(page.locator(".tablet-editor:not([hidden]) .editor-canvas [data-ink-brush]")).toHaveCount(1);
});

const M = "shared:" + id;
const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: Record<string, unknown>[] }).sent.filter(message => message.action === "tabs"));
const emit = (page: Page, name: string, detail: unknown) => page.evaluate(([name, detail]) => window.dispatchEvent(new CustomEvent(name as string, { detail })), [name, detail] as const);
/** The app's answer: the note and the material in tabs, and which is in front. */
const both = (page: Page, front: string) => emit(page, "sigma-tabs", { front, live: ["note", M], tabs: [
  { id: "N", name: "前のノート", session: "note" }, { id: "S", name: "極限", session: M, shared: id, actor: alice }] });
const screen = (page: Page) => page.locator(".tablet-editor:not([hidden])");

test("共有の教材はノートと同じタブの列に並び、裏へ回すと書いた分を送り、戻ると相手の変更に追いつく", async ({ page }) => {
  const { called, server } = await material(page);
  // The page asks the app for a tab of the material.
  expect(await sent(page)).toEqual([{ action: "tabs", operation: "shared", shared: id, actor: alice, name: "極限" }]);
  await both(page, M);
  const row = page.locator(".note-tabs");
  await expect(row.getByRole("tab")).toHaveText(["前のノート", "極限"]);
  await expect(row.getByRole("tab", { name: "極限" })).toHaveAttribute("aria-selected", "true");
  await expect(screen(page)).toHaveAttribute("data-shared-screen", id);
  if (shots) await page.screenshot({ path: `${shots}/shared-tabs.png` });

  // Something is written on the material, then the note comes to the front.
  await button(page, "テキスト・数式").click();
  // On its words: beside them the tool makes a text box.
  await screen(page).locator('.editor-canvas [data-sigma-doc-id="p_a"]').click({ position: { x: 20, y: 10 } });
  await page.keyboard.type("書いた");
  await row.getByRole("tab", { name: "前のノート" }).click();
  expect((await sent(page)).at(-1)).toEqual({ action: "tabs", operation: "switch", id: "N" });
  await both(page, "note");
  await emit(page, "sigma-return", true);
  await expect(screen(page)).toHaveAttribute("data-note-session", "note");
  // What was written went out as the material went behind. Its screen stays, hidden.
  await expect.poll(() => JSON.stringify(server.project())).toContain("書いた");
  await expect(page.locator(`.tablet-editor[hidden][data-shared-screen="${id}"]`)).toHaveCount(1);

  // Another person adds a line while it is behind. It is not connected then, and catches up when it is in front.
  const before = server.project();
  const content = (before as { content: object[] }).content;
  server.change(before, { ...before, content: [...content, text("p_b", "相手が足した一文。")] } as typeof before);
  const syncs = called.filter(method => method === "request").length;
  await both(page, M);
  await expect(screen(page)).toHaveAttribute("data-shared-screen", id);
  await expect(screen(page).getByText("相手が足した一文。")).toBeVisible();
  expect(called.filter(method => method === "request").length).toBeGreaterThan(syncs);
  await expect(screen(page).getByText(/書いた.*求める。/)).toBeVisible();
});

test("共有の教材でもページの順番を変えられ、相手が書いていても1回で戻せる。相手が変えた順番も出る", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const content = [1, 2, 3, 4].map(n => ({ ...text("p_" + n, "紙" + n + "の文章"), ...(n > 1 && { pagination: { break: true } }) }));
  const { server } = await material(page, undefined, undefined, { live: true, content });
  const socket = (detail: object) => emit(page, "sigma-shared-socket", { id: "socket", ...detail });
  await socket({ event: "open" });
  type Block = { id: string; pagination?: { break?: boolean } };
  const read = () => server.project() as unknown as { version: string; content: Block[] };
  /** The pages as the others have them. A new one begins with a page break in a material of this version. */
  const order = () => [read().version, ...read().content.map(({ id, pagination }) => (pagination?.break ? "/ " : "") + id)].join(" ");
  /** Another person changes the material. */
  const other = async (change: (content: Block[]) => object[]) => {
    const before = server.project(), vector = server.vector();
    server.change(before, { ...before, content: change(read().content) } as typeof before);
    await socket({ event: "message", data: JSON.stringify({ type: "update", update: toBase64(server.difference(vector)), identity: { actorId: "bob", operationId: crypto.randomUUID() } }) });
  };
  const cell = (n: number) => button(page, n + " ページ"), back = button(page, "ページの順番を戻す");
  await button(page, "ページ一覧").click();
  await expect.poll(() => page.locator(".notebook-side").evaluate(el => el.getAnimations().length)).toBe(0);
  await expect(cell(4)).toContainText("紙4の文章");
  expect(order()).toBe("2.0 p_1 / p_2 / p_3 / p_4");
  const a = (await cell(1).boundingBox())!, b = (await cell(3).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width * .8, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(order).toBe("2.0 p_2 / p_3 / p_1 / p_4");
  await expect(cell(3)).toContainText("紙1の文章");
  await expect(cell(1)).toContainText("紙2の文章");
  // The page seen on the paper is the same one, at its new place.
  await expect(page.locator(".notebook-count")).toHaveText("3 / 4");
  // The other one goes on writing. The order can be restored all the same, and what they wrote stays.
  await other(content => content.map(block => block.id === "p_4" ? { ...block, ...text("p_4", "相手が直した文章") } : block));
  await expect(cell(4)).toContainText("相手が直した文章");
  await page.waitForTimeout(1500);
  await back.click();
  await expect.poll(order).toBe("2.0 p_1 / p_2 / p_3 / p_4");
  await expect(cell(1)).toContainText("紙1の文章");
  expect(JSON.stringify(read())).toContain("相手が直した文章");
  await expect(back).toHaveCount(0);
  // The order they give the pages.
  await other(([first, second, ...rest]) => [{ ...second, pagination: undefined }, ...rest, { ...first, pagination: { break: true } }].map(block => JSON.parse(JSON.stringify(block))));
  await expect(cell(4)).toContainText("紙1の文章");
  await expect(cell(3)).toContainText("相手が直した文章");
  if (shots) await page.screenshot({ path: `${shots}/shared-pages.png` });
});

test("ログアウトやアカウントの切り替えでは、前の人の教材のタブも画面も出さない", async ({ page }) => {
  const account = { user: user as typeof user | null };
  await material(page, undefined, account);
  await both(page, M);
  await expect(page.locator(".note-tabs").getByRole("tab")).toHaveCount(2);
  // The app takes the material's tab away and then says who is signed in. Even if the page heard of the account first,
  // nothing of the material is drawn for the next person.
  const bob = { actorId: "00000000-0000-4000-8000-0000000000b2", email: "bob@example.test", displayName: "bob" };
  account.user = bob;
  await page.evaluate(next => {
    const seen: string[] = [];
    new MutationObserver(() => {
      if (document.querySelector('[data-shared-screen]:not([hidden]), .note-tabs [role=tab]')?.textContent?.includes("極限")) seen.push("shown");
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    (window as unknown as { seen: string[] }).seen = seen;
    window.dispatchEvent(new CustomEvent("sigma-account", { detail: { configured: true, ai: true, user: next } }));
  }, bob);
  await expect(page.locator("[data-shared-screen]")).toHaveCount(0);
  await expect(page.locator(".note-tabs")).toHaveCount(0);
  await emit(page, "sigma-tabs", { front: "note", live: ["note"], tabs: [{ id: "N", name: "前のノート", session: "note" }] });
  await emit(page, "sigma-return", true);
  await expect(screen(page)).toHaveAttribute("data-note-session", "note");
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
  // Signed out: the same.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-account", { detail: { configured: true, ai: true, user: null } })));
  await expect(page.locator("[data-shared-screen]")).toHaveCount(0);
});

test("端末と共有を横断して探し、閲覧権限・表紙・更新順を開く前に確認できる", async ({ page }) => {
  const second = id.slice(0,-1)+"2";
  const can = ["read", "editDocument", "createChildren", "rename", "move", "deleteDescendants", "invite", "manageEditorViewer", "appointAdmin",
    "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare"];
  const nodes = [id,second].map((document,i) => ({
    id:"00000000-0000-4000-8000-0000000000c"+(i+1), kind:"document", parentId:null, isShareRoot:true, ownerId:alice, createdBy:alice,
    name:i ? "演習10" : "演習2", sharedDocumentId:document, state:"active", role:i ? "viewer" : "editor",
    capabilities:Object.fromEntries(can.map(k=>[k,k==="read" || (k==="editDocument" && !i)])),
    updatedAt:"2026-11-"+(14+i)+"T01:00:00.000Z", titleVersion:1, revision:1
  }));
  let opened = "", offline = false;
  let secondAccount = false;
  const bob = "00000000-0000-4000-8000-0000000000b2";
  const cover = "data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="140"><rect width="80" height="140" fill="gray"/></svg>');
  await library(page,(method,message)=>{
    if (method==="account") return {configured:true,user};
    if (method==="journalList") return [];
    if (method==="libraryIndex") return message.search ? [{id:"nested",folder:false,name:"演習3",location:"数学",modified:1}] : [];
    if (method==="libraryOpen") { opened = String(message.id); return null; }
    if (method==="sharedPreviews") return message.actorId===bob ? {} : {[id]:{cover,opened:5}};
    if (method==="request") {
      if (offline) throw new Error("NETWORK_UNAVAILABLE");
      const visible = secondAccount ? [{...nodes[0],name:"別の教材"}] : nodes;
      return { status:200,type:"application/json",body:JSON.stringify({revision:1,nodes:visible,tombstones:[]}) };
    }
  });
  await page.getByRole("searchbox",{name:"すべてを検索"}).fill("演習");
  await expect(page.getByRole("button",{name:/^演習/})).toHaveCount(3);
  await page.getByRole("button",{name:/^演習3/}).click();
  await expect.poll(()=>opened).toBe("nested");
  await button(page,"共有アイテム").click();
  const rows = page.locator(".tablet-notes article");
  await expect(rows.locator("strong")).toHaveText(["演習10","演習2"]);
  await expect(rows.first()).toContainText("閲覧のみ");
  await expect(rows.first()).toContainText("11/15");
  await expect(rows.first().locator("img")).toHaveCount(0);
  await expect(rows.last().locator("img")).toHaveAttribute("src",cover);
  if (shots) await page.screenshot({path:shots+"/shared-library.png"});
  await button(page,"新しい順").click();
  await page.getByRole("menuitemradio",{name:"名前順"}).click();
  await expect(rows.locator("strong")).toHaveText(["演習2","演習10"]);
  offline=true;
  await button(page,"更新").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(rows).toHaveCount(2);
  offline=false;
  secondAccount=true;
  // Check synchronously and again on the first animation frame, before the next catalog resolves.
  const leak = await page.evaluate(async actorId=>{
    const stale = ()=>!!document.querySelector(".tablet-library img") || document.body.innerText.includes("演習2");
    window.dispatchEvent(new CustomEvent("sigma-account",{detail:{configured:true,user:{actorId,displayName:"bob",email:"bob@example.test"}}}));
    const immediate = stale();
    await new Promise(requestAnimationFrame);
    return immediate || stale();
  },bob);
  expect(leak).toBe(false);
  await expect(rows.locator("strong")).toHaveText(["別の教材"]);
  await expect(rows.locator("img")).toHaveCount(0);
  expect(await page.evaluate(()=>{
    window.dispatchEvent(new CustomEvent("sigma-account",{detail:{configured:true,user:null}}));
    return document.body.innerText.includes("別の教材") || !!document.querySelector(".tablet-library img");
  })).toBe(false);
  await expect(button(page,"SIGMAにログイン")).toBeVisible();
  await expect(page.getByText("演習2")).toHaveCount(0);
  await expect(page.locator("img")).toHaveCount(0);
});
