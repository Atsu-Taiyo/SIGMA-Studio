import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke } from "../../../desktop/src/lib/notebook-ink";
import { parseSigmaDocument } from "../../../desktop/src/lib/sigma-doc-schema";
import { button, line, LONG, marked, pencil, ready, text } from "./notebook";
import { TabletApp, type Account } from "./tablet-app";

/** A note of the iPad becomes a shared material and a note again, over the shared service of the desktop app's tests. */
const alice: Account = { actorId: "00000000-0000-4000-8000-0000000000a1", email: "alice@example.test", displayName: "alice" };
const bob = "00000000-0000-4000-8000-0000000000b2";
const shots = process.env.SIGMA_SHARED_SHOTS;
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" }); };
const names = (document?: SigmaDocument) => document && allInkStrokes(document).map(stroke => stroke.id).sort();

function note(title: string, strokes: string[] = []) {
  const blank = parseSigmaDocument({ ...createBlankDocument(title), docId: "doc_" + title, version: "2.1", content: [{ type: "pageSection", id: "s0" }, text("p_a", LONG)] });
  return addInkStrokes(blank, strokes.map((id, i) => ({ ...createInkStroke(Array.from({ length: 12 }, (_, k) => ({ x: k * 12, y: k % 3, pressure: .6, time: k * 8 })), "pen", "#222222", 3,
    { type: "sheet", sectionId: "s0", leaf: 0, dx: 120, dy: 300 + i * 40 }), id })));
}
async function app(page: Page, notes: SigmaDocument[], { user = alice as Account | null, service = new ShareService([alice.actorId, bob]) } = {}) {
  const tablet = new TabletApp(page, service, user, alice);
  notes.forEach(note => tablet.put(note));
  await tablet.start();
  return { tablet, service };
}
const sharing = (page: Page, title: string) => page.getByRole("dialog", { name: `「${title}」を共有` });
const shared = (page: Page) => page.locator("[data-shared-screen]:not([hidden])");
const drawn = (page: Page) => page.locator(".tablet-editor:not([hidden]) .editor-canvas [data-ink-brush]");
/** The menu of a card in the library, or the one of the open note. */
async function share(page: Page, title?: string) {
  await button(page, title ? title + " の操作" : "その他").click();
  if (title) await page.getByRole("menuitem", { name: "共有する" }).click(); else await button(page, "共有する").click();
}
/** Something of the service which another person made. */
function theirs(service: ShareService, title: string, member: string, content?: object[]) {
  service.answer(1, "/documents", { operationId: "theirs" });
  const material = service.materials.at(-1)!, { body } = material.room.remote, blank = body.project();
  body.change(blank, { ...blank, metadata: { ...blank.metadata, title }, ...(content && { content: content as SigmaDocument["content"] }) });
  material.state = "active";
  service.members.set(material.id, [{ userId: alice.actorId, role: member }]);
  return material;
}

test("一覧のノートを共有すると、PC と同じ画面で招待でき、ノートは共有アイテムに移る", async ({ page }) => {
  const { tablet, service } = await app(page, [note("極限", ["a", "b"]), note("メモ")]);
  await share(page, "極限");
  const dialog = sharing(page, "極限");
  await expect(dialog.getByText("まだ共有されていません")).toBeVisible();
  await shot(page, "sharing-start");
  await dialog.getByRole("button", { name: "共有を開始" }).click();
  await expect(dialog.getByRole("listitem")).toContainText("自分");
  // The service has all of it, and the note is in the trash of this iPad.
  expect(service.active).toHaveLength(1);
  const [{ room }] = service.active;
  expect(names(room.document())).toEqual(["a", "b"]);
  expect([...tablet.notes.keys()]).toEqual(["メモ"]);
  expect(tablet.trash).toEqual(["極限"]);

  await dialog.getByRole("button", { name: "招待リンクを作成" }).click();
  await dialog.getByRole("button", { name: "招待リンクをコピー" }).click();
  await expect(dialog.getByRole("button", { name: "コピーしました" })).toBeVisible();
  expect(tablet.clipboard).toEqual([await dialog.getByRole("textbox").inputValue()]);
  expect(tablet.clipboard[0]).toMatch(new RegExp(`^sigma-studio://share/document/${service.active[0].node}#invitation=token_1$`));
  expect(service.invitations.get("token_1")).toMatchObject({ node: service.active[0].id, role: "editor" });
  await shot(page, "sharing-invite");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  // It is where the library shows it now.
  await expect(page.getByRole("heading", { name: "共有アイテム" })).toBeVisible();
  await expect(page.locator(".tablet-notes article")).toHaveCount(1);
  await expect(page.locator(".tablet-notes article")).toContainText("極限");
  await shot(page, "sharing-moved");
  await button(page, "このiPad内").click();
  await expect(page.locator(".tablet-notes article")).toHaveCount(1);
  await expect(page.locator(".tablet-notes article")).toContainText("メモ");
});

test("開いているノートを共有すると、書いたものごとその場で共有の教材になり、止めると同じ所で自分のノートに戻る", async ({ page }) => {
  const { tablet, service } = await app(page, [note("極限", ["a"])]);
  await page.getByRole("button", { name: /^極限(?! の操作)/ }).click();
  await ready(page);
  // Written a moment before, and not in the file yet.
  await button(page, "書く").click();
  await pencil(page, line(200, 520, 360, 520));
  await share(page);
  await sharing(page, "極限").getByRole("button", { name: "共有を開始" }).click();
  await expect(sharing(page, "極限").getByRole("listitem")).toContainText("自分");
  const [{ room }] = service.active;
  expect(names(room.document())).toHaveLength(2);
  expect(tablet.notes.size).toBe(0);
  // Its place has the material now, behind the dialog.
  await expect(shared(page)).toHaveCount(1);
  await expect(drawn(page)).toHaveCount(2);
  expect(tablet.tabs.map(({ name, shared }) => [name, Boolean(shared)])).toEqual([["極限", true]]);
  await shot(page, "sharing-open");
  await sharing(page, "極限").getByRole("button", { name: "閉じる" }).click();
  await ready(page);
  await button(page, "書く").click();
  await pencil(page, line(200, 620, 360, 620));
  await expect.poll(() => names(room.document())).toHaveLength(3);

  // The sharing ends, from the same place.
  await share(page);
  const dialog = sharing(page, "極限");
  await dialog.getByRole("button", { name: "共有を停止" }).click();
  await expect(dialog.getByText("共同編集を終了しますか？")).toBeVisible();
  await shot(page, "sharing-end");
  await dialog.getByRole("button", { name: "共有を停止" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-note-session]:not([hidden])")).toHaveCount(1);
  await expect(shared(page)).toHaveCount(0);
  await expect(drawn(page)).toHaveCount(3);
  expect(names(tablet.note("極限"))).toEqual(names(room.document()));
  await expect.poll(() => tablet.tabs.map(({ name, shared }) => [name, Boolean(shared)])).toEqual([["極限", false]]);
  expect(service.active).toHaveLength(0);
  // It is a note as before: what is written goes into its file, and nothing is sent.
  await ready(page);
  await button(page, "書く").click();
  await pencil(page, line(200, 700, 360, 700));
  await expect.poll(() => names(tablet.note("極限"))).toHaveLength(4);
  expect(names(room.document())).toHaveLength(3);
});

test("無料の人の上限では、PC と同じ理由を伝えて始めず、購入の画面や値段を出さない", async ({ page }) => {
  const service = new ShareService([alice.actorId, bob]);
  service.limit = 1;
  const { tablet } = await app(page, [note("極限", ["a"]), note("数列", ["b"])], { service });
  await share(page, "極限");
  await sharing(page, "極限").getByRole("button", { name: "共有を開始" }).click();
  await sharing(page, "極限").getByRole("button", { name: "招待リンクを作成" }).click();
  await expect(sharing(page, "極限").getByRole("textbox")).toBeVisible();
  await sharing(page, "極限").getByRole("combobox", { name: "招待する人の権限" }).click();
  await expect(page.getByRole("option")).toHaveText(["編集者", "閲覧者"]);
  await page.keyboard.press("Escape");
  // One more than the free plan has room for.
  service.members.set(service.active[0].id, [{ userId: bob, role: "editor" }]);
  await sharing(page, "極限").getByRole("button", { name: "閉じる" }).click();
  await share(page, "極限");
  await expect(sharing(page, "極限").getByRole("listitem")).toHaveCount(2);
  await sharing(page, "極限").getByRole("button", { name: "招待リンクを作成" }).click();
  await expect(sharing(page, "極限").getByRole("status")).toHaveText("無料プランで招待できるのは、所有者以外に閲覧者を含め1人までです");
  await shot(page, "sharing-people");
  await sharing(page, "極限").getByRole("button", { name: "閉じる" }).click();

  await button(page, "このiPad内").click();
  await share(page, "数列");
  const dialog = sharing(page, "数列");
  await expect(dialog.getByRole("status")).toHaveText("無料プランで同時に共有できる教材は1件です。共有中の教材を停止すると、この教材を共有できます。");
  await expect(dialog.getByRole("button")).toHaveText([""]);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText(/Pro|円|アップグレード|購入|トライアル/);
  await shot(page, "sharing-limit");
  expect([...tablet.notes.keys()]).toEqual(["数列"]);
  // The other one was not known here, as when it was shared on the PC a moment ago: the same words.
  await dialog.getByRole("button", { name: "閉じる" }).click();
  service.limit = 2;
  await share(page, "数列");
  await expect(dialog.getByRole("button", { name: "共有を開始" })).toBeEnabled();
  service.limit = 1;
  await dialog.getByRole("button", { name: "共有を開始" }).click();
  await expect(dialog.getByRole("status")).toContainText("無料プランで同時に共有できる教材は1件です。");
  expect([...tablet.notes.keys()]).toEqual(["数列"]);
});

test("ログインしていなければ、PC と同じくその場でログインし、続けて共有を始められる", async ({ page }) => {
  const { tablet, service } = await app(page, [note("極限", ["a"])], { user: null });
  let cancel = true, asked = 0;
  tablet.before = method => { if (method === "signIn" && ++asked && cancel) throw new Error("AUTH_CANCELLED"); };
  await share(page, "極限");
  const dialog = sharing(page, "極限");
  // It asks by itself first, as on the PC. The person turned that away.
  await expect.poll(() => asked).toBe(1);
  await expect(dialog.getByRole("button", { name: "Googleでログイン" })).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await shot(page, "sharing-sign-in");
  cancel = false;
  await dialog.getByRole("button", { name: "Googleでログイン" }).click();
  await dialog.getByRole("button", { name: "共有を開始" }).click();
  await expect(dialog.getByRole("listitem")).toContainText("自分");
  expect(names(service.active[0].room.document())).toEqual(["a"]);
  expect(tablet.notes.size).toBe(0);
});

test("途中で電波が切れても、ノートはそのまま残り、もう一度押せば続きから共有できる", async ({ page }) => {
  const { tablet, service } = await app(page, [note("極限", ["a", "b"])]);
  await share(page, "極限");
  const dialog = sharing(page, "極限");
  let cut = true;
  tablet.before = (_method, { route }) => { if (cut && /\/ink\/commit$/.test(String(route))) service.offline.add(0); };
  await dialog.getByRole("button", { name: "共有を開始" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect([...tablet.notes.keys()]).toEqual(["極限"]);
  await shot(page, "sharing-cut");
  cut = false;
  service.offline.clear();
  await dialog.getByRole("button", { name: "共有を開始" }).click();
  await expect(dialog.getByRole("listitem")).toContainText("自分");
  expect(service.materials).toHaveLength(1);
  expect(names(service.active[0].room.document())).toEqual(["a", "b"]);
  expect(tablet.notes.size).toBe(0);
});

test("共有をやめて閉じると、サーバーに途中のものは残らず、ノートは手元のまま", async ({ page }) => {
  const { tablet, service } = await app(page, [note("極限", ["a"])]);
  await share(page, "極限");
  const dialog = sharing(page, "極限");
  tablet.before = (method, { route }) => { if (method === "request" && /\/ink\/commit$/.test(String(route))) throw new Error("NETWORK_UNAVAILABLE"); };
  await dialog.getByRole("button", { name: "共有を開始" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect.poll(() => service.materials.map(({ state }) => state)).toEqual(["deleted"]);
  expect(names(tablet.note("極限"))).toEqual(["a"]);
  await button(page, "共有アイテム").click();
  await expect(page.locator(".tablet-notes article")).toHaveCount(0);
});

test("サーバーに入り終わった所でアプリが終わっても、開き直すとノートは共有アイテムだけにある", async ({ page }) => {
  const { tablet, service } = await app(page, [note("極限", ["a"])]);
  await share(page, "極限");
  // The page is gone before the app hears that the note can go.
  const over = new Promise<void>(resolve => { tablet.before = method => { if (method === "noteShared") { resolve(); return new Promise(() => {}); } }; });
  await sharing(page, "極限").getByRole("button", { name: "共有を開始" }).click();
  await over;
  expect([...tablet.notes.keys()]).toEqual(["極限"]);
  tablet.before = () => {};
  await tablet.launch();
  await expect.poll(() => tablet.notes.size).toBe(0);
  await button(page, "共有アイテム").click();
  await expect(page.locator(".tablet-notes article")).toContainText("極限");
  expect(service.active).toHaveLength(1);
  expect(names(service.active[0].room.document())).toEqual(["a"]);
});

test("招待された教材からは、同じ画面で退出できる。ほかの人のものは、停止も招待もできない", async ({ page }) => {
  const service = new ShareService([alice.actorId, bob]);
  theirs(service, "線形代数", "viewer");
  const { tablet } = await app(page, [], { service });
  await button(page, "共有アイテム").click();
  await page.getByRole("button", { name: /^線形代数(?! の操作)/ }).click();
  await expect(shared(page)).toHaveCount(1);
  await ready(page);
  await share(page);
  const dialog = sharing(page, "線形代数");
  await expect(dialog.getByRole("listitem")).toHaveCount(2);
  for (const name of ["招待リンクを作成", "共有を停止", "サーバーから削除"]) await expect(dialog.getByRole("button", { name })).toHaveCount(0);
  await dialog.getByRole("button", { name: "共有から退出" }).click();
  await dialog.getByRole("button", { name: "共有から退出" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(shared(page)).toHaveCount(0);
  await expect.poll(() => tablet.tabs).toEqual([]);
  await expect(page.locator(".tablet-notes article")).toHaveCount(0);
  expect(service.members.get(service.materials[0].id)).toEqual([]);
  expect(tablet.notes.size).toBe(0);
});

test("共有アイテムの中も、開かずに探す。押すと、見つかった所を開く", async ({ page }) => {
  const service = new ShareService([alice.actorId, bob]);
  const { room } = theirs(service, "線形代数", "viewer", [...Array.from({ length: 60 }, (_, i) => text("p_" + i, LONG)), text("found", "次の行列の固有値を求めよ。")]);
  const { tablet } = await app(page, [note("メモ")], { service });
  await page.getByRole("searchbox", { name: "すべてを検索" }).fill("固有値");
  const result = page.locator(".tablet-notes article");
  await expect(result.locator("mark")).toHaveText("固有値");
  await expect(result).toContainText("線形代数");
  // Nobody sees this device in the material, and nothing of it is kept here.
  expect(room.sockets.size).toBe(0);
  expect([...tablet.side.files.keys()].filter(name => name.includes(room.id))).toEqual([]);
  await shot(page, "sharing-search");
  await button(page, "線形代数、閲覧のみ").click();
  await expect(shared(page)).toHaveCount(1);
  await expect.poll(async () => (await marked(page, true)).map(({ words }) => words)).toEqual(["固有値"]);
  await expect(page.locator(".notebook-found[data-now]")).toBeInViewport({ ratio: 1 });
});
