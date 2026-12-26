import { expect, test, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import type { InkRoom, RoomSocketEnd } from "../../../desktop/tests/helpers/ink-room";
import { ShareService } from "../../../desktop/tests/helpers/share-service";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { parseSigmaDocument } from "../../../desktop/src/lib/sigma-doc-schema";
import { openInApp } from "./fixtures";
import { button, glyph, LONG, ready, shape, stylus, text, writeAt } from "./notebook";
import { action, item, material as figures, make, note, tap } from "./material";
import { TabletApp, type Account } from "./tablet-app";
import { island, select } from "./writing-aids";

/** The names and the pictures of the people who share: of the person signed in, and of whoever else has the material open. */
const actor = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, "0")}`;
const me: Account = { actorId: actor(0xa1), email: "hanako.sato@example.test", displayName: "山田 花子" };
const others = [["佐藤 健", 0xb2], ["Emma Brown", 0xb3], ["高橋 直子", 0xb4], ["Noah", 0xb5]] as const;
const shots = process.env.SIGMA_SHARED_SHOTS;
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" }); };

/** The app answers the address of a picture itself (`PeopleBridge`), and WebKit alone cannot. Here it is a face, and none for `v=404`. */
const pictures = (page: Page) => page.addInitScript(() => {
  const set = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name: string, value: string) {
    if (!(this instanceof HTMLImageElement) || name !== "src" || !value.startsWith("sigma-collaboration-profile:")) { set.call(this, name, value); return; }
    this.dataset.picture = value;
    const hue = Array.from(value).reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 0);
    set.call(this, name, value.endsWith("v=404") ? "data:image/png,none" : "data:image/svg+xml," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path fill="hsl(${hue} 30% 78%)" d="M0 0h40v40H0z"/><circle cx="20" cy="16" r="7" fill="hsl(${hue} 25% 40%)"/><ellipse cx="20" cy="38" rx="13" ry="13" fill="hsl(${hue} 25% 40%)"/></svg>`));
  };
  // React gives an image its address in both ways.
  const { get } = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
  Object.defineProperty(HTMLImageElement.prototype, "src", { configurable: true, get, set(this: HTMLImageElement, value: string) { this.setAttribute("src", value); } });
});
const pictureOf = (id: string, version: number) => `sigma-collaboration-profile://avatar?user=${id}&v=${version}`;
const account = (page: Page) => page.locator(".tablet-profile");
const tab = (page: Page) => page.locator(".note-tab[data-front]");
/** Another device which has the material open. */
function visitor(room: InkRoom, index: number) {
  const end: RoomSocketEnd = { readyState: 1, send() {}, end() {} };
  room.join(end, index);
  return { chooses: (state: object | null) => room.hear(end, JSON.stringify({ type: "awareness", state })), leaves: () => room.leave(end) };
}

test("左の欄に、ログインした人の画像を出す。届くまでと無いときは名前の頭文字で、ほかの人の画像は残らない", async ({ page }) => {
  await pictures(page);
  const service = new ShareService([me.actorId]), tablet = new TabletApp(page, service, me);
  await tablet.start();
  await expect(account(page).locator("[data-initials]")).toHaveText("山");
  await expect(account(page)).toHaveAccessibleName(/山田 花子/);
  await shot(page, "people-letters");
  service.people.set(me.actorId, { avatarVersion: 2 });
  await tablet.tellAccount();
  await expect(account(page).locator("img")).toBeVisible();
  await expect(account(page).locator("img")).toHaveAttribute("data-picture", pictureOf(me.actorId, 2));
  await expect(account(page).locator("[data-initials]")).toHaveCount(0);
  await shot(page, "people-picture");
  // It could not be read.
  service.people.set(me.actorId, { avatarVersion: 404 });
  await tablet.tellAccount();
  await expect(account(page).locator("[data-initials]")).toHaveText("山");
  await expect(account(page).locator("img")).toHaveCount(0);
  service.people.set(me.actorId, { avatarVersion: 3 });
  await tablet.tellAccount();
  await expect(account(page).locator("img")).toBeVisible();
  // Another person signs in on this iPad, who has no picture.
  tablet.user = { actorId: actor(0xc3), email: "taro@example.test", displayName: "" };
  await tablet.tellAccount();
  await expect(account(page).locator("[data-initials]")).toHaveText("T");
  await expect(account(page).locator("img")).toHaveCount(0);
  await account(page).click();
  await shot(page, "people-menu");
  await page.getByRole("menuitem", { name: "ログアウト" }).click();
  await expect(account(page)).toHaveText("SIGMAにログイン");
  await expect(account(page).locator("img, [data-initials]")).toHaveCount(0);
});

test("名前とアイコンを PC と同じ画面で変えられる。切り抜いた画像が共有サーバーに入り、左の欄に出る", async ({ page }) => {
  await pictures(page);
  const service = new ShareService([me.actorId]), tablet = new TabletApp(page, service, me);
  service.people.set(me.actorId, { providerDisplayName: "山田 花子", providerAvatarUrl: "photo-" + "0".repeat(64) });
  await tablet.start();
  await account(page).click();
  await page.getByRole("menuitem", { name: "名前とアイコンを変更" }).click();
  const dialog = page.getByRole("dialog", { name: "名前とアイコン" });
  await expect(dialog.locator("img")).toBeVisible();
  await shot(page, "people-dialog");
  await dialog.getByRole("textbox").fill("花子先生");
  // A tall photo of 600 × 900.
  const photo = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 900 }), g = canvas.getContext("2d")!;
    g.fillStyle = "#8aa"; g.fillRect(0, 0, 600, 900);
    g.fillStyle = "#355"; g.beginPath(); g.arc(300, 380, 150, 0, 7); g.fill(); g.fillRect(120, 560, 360, 340);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  await dialog.locator("input[type=file]").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(photo, "base64") });
  const crop = page.getByRole("dialog", { name: "アイコンの範囲" });
  await expect(crop).toBeVisible();
  await shot(page, "people-crop");
  await crop.getByRole("button", { name: "適用" }).click();
  await expect(crop).toHaveCount(0);
  await shot(page, "people-changed");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toHaveCount(0);
  expect(service.people.get(me.actorId)).toMatchObject({ displayName: "花子先生", avatarVersion: 1 });
  await expect(account(page)).toContainText("花子先生");
  await expect(account(page).locator("img")).toHaveAttribute("data-picture", pictureOf(me.actorId, 1));
  // The service takes 256 × 256 px, of less than 512 KiB.
  const [{ type, data }] = tablet.pictures;
  expect(["image/png", "image/webp"]).toContain(type);
  expect(data.length * .75).toBeLessThan(512 * 1024);
  expect(await page.evaluate(async source => { const image = new Image(); image.src = source; await image.decode(); return [image.width, image.height]; }, `data:${type};base64,${data}`)).toEqual([256, 256]);
  // Back to the photo of Google.
  await account(page).click();
  await page.getByRole("menuitem", { name: "名前とアイコンを変更" }).click();
  await dialog.getByRole("button", { name: "Google のアイコンに戻す" }).click();
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(account(page).locator("img")).toHaveAttribute("data-picture", /avatar\?url=photo-/);
  expect(service.people.get(me.actorId)).toMatchObject({ displayName: "花子先生", avatarVersion: 0 });
});

/** A material of someone else, open on this iPad. */
async function together(page: Page, content: object = { content: [text("p_a", LONG)] }) {
  await pictures(page);
  const service = new ShareService([me.actorId, ...others.map(([, n]) => actor(n))]);
  others.forEach(([displayName, n], i) => service.people.set(actor(n), { displayName, ...(i === 1 ? { avatarVersion: 5 } : {}) }));
  service.answer(1, "/documents", { operationId: "theirs" });
  const material = service.materials[0], { body } = material.room.remote;
  body.change(body.project(), JSON.parse(JSON.stringify(parseSigmaDocument({ ...createBlankDocument("線形代数"), ...content, docId: String(body.project().docId), metadata: { title: "線形代数" } }))));
  material.state = "active";
  service.members.set(material.id, [{ userId: me.actorId, role: "editor" }]);
  const tablet = new TabletApp(page, service, me);
  await tablet.start();
  await button(page, "共有アイテム").click();
  await page.getByRole("button", { name: /^線形代数(?! の操作)/ }).click();
  await ready(page);
  return { service, tablet, room: material.room };
}

test("共有教材を一緒に開いている人を、タブの印の所に出す。誰もいないときと、つながっていないときは元の印", async ({ page }) => {
  const { service, tablet, room } = await together(page);
  const there = tab(page).getByRole("group"), mark = tab(page).locator("[role=tab] > svg");
  await expect(mark).toBeVisible();
  await expect(there).toHaveCount(0);
  await shot(page, "people-tab-alone");
  const [ken, emma] = [visitor(room, 1), visitor(room, 2)];
  await expect(there).toHaveAccessibleName(/2/);
  await expect(mark).toHaveCount(0);
  await expect(there.locator("[data-initials]")).toHaveText(["佐"]);
  await expect(there.locator("img")).toHaveAttribute("data-picture", pictureOf(actor(0xb3), 5));
  await expect(there.locator("img")).toBeVisible();
  await expect(tab(page)).toContainText("線形代数");
  await shot(page, "people-tab-two");
  visitor(room, 3); visitor(room, 4);
  await expect(there).toContainText("+1");
  await expect(there.locator("> *")).toHaveCount(4);
  await shot(page, "people-tab-four");
  // In a narrow window with many tabs, the name can still be read.
  const wide = page.viewportSize()!;
  for (const title of ["数列", "極限", "微分", "積分"]) { tablet.put(createBlankDocument(title)); await tablet.open(title); }
  await page.setViewportSize({ width: 507, height: wide.height });
  await page.locator(".note-tab", { hasText: "線形代数" }).getByRole("tab").tap();
  await expect(tab(page)).toContainText("線形代数");
  await expect(there.locator("> *")).toHaveCount(4);
  await page.waitForTimeout(300);
  await shot(page, "people-tab-narrow");
  expect(await tab(page).locator("[role=tab] > span:last-child").evaluate(name => name.scrollWidth <= name.clientWidth)).toBe(true);
  await expect(tab(page)).toBeInViewport({ ratio: 1 });
  await page.setViewportSize(wide);
  ken.leaves();
  await expect(there.locator("> *")).toHaveCount(3);
  await expect(there).not.toContainText("佐");
  // The connection is gone: who is there is not known.
  room.disconnect(0); service.offline.add(0);
  await expect(there).toHaveCount(0);
  await expect(mark).toBeVisible();
  service.offline.clear(); room.offline.clear();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(there.locator("> *")).toHaveCount(3);
  emma.leaves();
  await expect(there.locator("img")).toHaveCount(0);
});

test("ほかの人が選んでいる図形に、PC と同じ枠と名前を出す。ペンと指の邪魔はしない", async ({ page }) => {
  const box = make("rectangle", "box", 120, 420, 220, 120);
  const { room } = await together(page, { ...figures([box]), content: [text("p_a", LONG)] });
  const emma = visitor(room, 2), label = page.locator(".overlay-remote-presence-label");
  emma.chooses({ overlay: { selectedShapeIds: ["box"] } });
  await expect(label).toContainText("Emma Brown");
  await expect(label.locator("img")).toHaveAttribute("data-picture", pictureOf(actor(0xb3), 5));
  await shot(page, "people-chosen");
  const [frame, figure] = [await page.locator(".overlay-remote-selection-box").boundingBox(), await shape(page, "box")];
  expect(Math.abs(frame!.x - figure.x)).toBeLessThan(4);
  expect(Math.abs(frame!.width - figure.width)).toBeLessThan(8);
  const at = (await label.boundingBox())!;
  expect(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest(".overlay-remote-presence-layer")), [at.x + 10, at.y + 10])).toBe(false);
  emma.chooses(null);
  await expect(label).toHaveCount(0);
});

test("コメントには、書いた人の今の名前と画像を出す。宛先も名前と画像で選べる", async ({ page }) => {
  const at = "2026-12-20T00:00:00.000Z", says = (id: string, who: number, authorName: string, value: string) =>
    ({ id, anchor: { type: "document" }, createdAt: at, messages: [{ id: id + "-1", authorId: actor(who), authorName, body: [{ type: "text", text: value }], createdAt: at }] });
  await together(page, { content: [text("p_a", LONG)], comments: [says("c1", 0xb3, "Emma B.", "式の番号を付けてください"), says("c2", 0xb2, "ken", "図を足しました")] });
  await button(page, "コメント").click();
  const dock = page.locator(".notebook-comments"), one = (value: string) => dock.locator(".comment-thread-card", { hasText: value });
  await expect(one("式の番号")).toContainText("Emma Brown");
  await expect(one("式の番号").locator("img")).toHaveAttribute("data-picture", pictureOf(actor(0xb3), 5));
  await expect(one("図を足しました")).toContainText("佐藤 健");
  await expect(dock).not.toContainText("Emma B.");
  await shot(page, "people-comments");
  await dock.getByRole("button", { name: "コメントを追加" }).click();
  await dock.locator("[contenteditable=true]").first().click();
  await page.keyboard.type("@");
  const options = page.locator(".comment-mention-option");
  await expect(options.filter({ hasText: "Emma Brown" }).locator("img")).toHaveAttribute("data-picture", pictureOf(actor(0xb3), 5));
  await expect(options.filter({ hasText: "山田 花子" })).toHaveCount(0);
  await shot(page, "people-mentions");
});

test("コメントは、選んだ図形・書いている段落・選んだ文字・囲んだ手書きに付き、何も選ばなければ全体に付く。どのボタンも指で押せる", async ({ page }) => {
  await openInApp(page, figures([make("rectangle", "box", 480, 420, 160, 90)], {}, [text("p_a", LONG), text("p_b", "二つ目の段落")]));
  const dock = page.locator(".notebook-comments"), add = dock.locator("header").getByRole("button", { name: "コメントを追加" });
  /** Writes the comment which was begun, and says where it went in the file. */
  const says = async (words: string) => {
    await dock.locator(".comment-compose-card [contenteditable=true]").click();
    await page.keyboard.type(words);
    await dock.locator(".comment-compose-card .comment-composer-send").tap();
    await expect(dock.locator(".comment-thread-card", { hasText: words })).toHaveCount(1);
    const { comments } = await note(page);
    await dock.getByRole("button", { name: "コメントを閉じる" }).tap();
    return comments!.find(({ messages }) => JSON.stringify(messages).includes(words))!.anchor;
  };
  // Nobody has touched the text. The editor has its first paragraph at hand all the same.
  await button(page, "その他").tap(); await button(page, "コメント").tap(); await add.tap();
  const rooms = await dock.locator("button:visible").evaluateAll(all => all.map(b => {
    const { left, top, width, height } = b.getBoundingClientRect(), x = left + width / 2, y = top + height / 2;
    const reach = (dx: number, dy: number) => { let n = 0; while (n < 30 && document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1))?.closest("button") === b) n++; return n; };
    return { name: b.getAttribute("aria-label") ?? b.textContent, least: Math.min(reach(-1, 0) + reach(1, 0), reach(0, -1) + reach(0, 1)) + 1 };
  }));
  expect(rooms.map(({ name }) => name)).toEqual(expect.arrayContaining(["コメントを追加", "コメントを閉じる", "キャンセル", "追加"]));
  for (const { name, least } of rooms) expect(least, name!).toBeGreaterThanOrEqual(43);
  expect(await says("全体について")).toEqual({ type: "document" });

  const { x, y } = (await page.locator('.page-canvas [data-sigma-doc-id="p_b"]').first().boundingBox())!;
  await page.touchscreen.tap(x + 20, y + 10);
  await expect(page.locator(".page-canvas .ProseMirror").first()).toBeFocused();
  // The editor hears a moment later which paragraph is written in (`use-page-canvas-selection.ts`), and nothing shows when.
  await page.waitForTimeout(500);
  await button(page, "コメント").tap(); await add.tap();
  expect(await says("ここを直す")).toMatchObject({ type: "block", blockId: "p_b" });

  // The letters which are selected have it in the card beside them.
  await button(page, "テキスト・数式").tap();
  const last = await glyph(page, "二つ目の段落", 5);
  await writeAt(page, last.x + last.width, last.y + last.height / 2);
  await select(page, 2);
  await island(page).getByRole("button", { name: "コメントを追加" }).tap();
  expect(await says("この言葉を直す")).toMatchObject({ type: "textRange", quote: "段落" });
  await button(page, "書く").tap();

  await tap(page, "box"); await action(page, "コメントを追加").tap();
  expect(await says("辺の長さを足す")).toMatchObject({ type: "overlayShape", shapeIds: ["box"] });

  const paper = (await page.locator(".page-canvas").first().boundingBox())!, [left, top] = [paper.x + 200, paper.y + 600];
  await button(page, "書く").tap();
  await stylus(page, [[left, top], [left + 60, top + 20], [left + 120, top]]);
  await button(page, "なげなわ").tap();
  await stylus(page, [[left - 20, top - 30], [left + 150, top - 30], [left + 150, top + 50], [left - 20, top + 50], [left - 20, top - 28]]);
  await action(page, "その他").tap(); await item(page, "コメントを追加").tap();
  expect(await says("この印は何ですか")).toMatchObject({ type: "canvasRegion", quote: "選択した領域" });
});

test("コメントを書き足す・返す・直す欄は、どれも1つの箱で、書いている間も枠を足さない。「…」から直し、消せる", async ({ page }) => {
  const createdAt = "2026-12-20T00:00:00.000Z";
  await openInApp(page, { ...figures([], {}, [text("p_a", LONG)]), comments: [
    { id: "c1", anchor: { type: "document" }, createdAt, messages: [{ id: "c1-1", authorName: "佐藤 健", body: [{ type: "text", text: "式の番号" }], createdAt }] },
  ] });
  await button(page, "コメント").tap();
  const dock = page.locator(".notebook-comments"), card = dock.locator(".comment-thread-card"), field = dock.locator("[contenteditable=true]");
  /** What draws a line or a ring around the field with the caret, from the inside out, up to the panel. */
  const frames = async () => {
    await expect(field).toBeFocused();
    return field.evaluate(el => {
      const strong = Object.assign(document.createElement("i"), { style: "color:var(--border-strong)" }), seen: string[] = [];
      document.body.append(strong);
      for (let at: HTMLElement | null = el as HTMLElement; at && !at.matches(".notebook-comments"); at = at.parentElement) {
        const { borderTopWidth, borderTopColor, outlineStyle, boxShadow } = getComputedStyle(at);
        const line = parseFloat(borderTopWidth) > 0, ring = outlineStyle !== "none" || /0px 0px 0px [1-9]/.test(boxShadow);
        if (line || ring) seen.push([at.classList[0], line && (borderTopColor === getComputedStyle(strong).color ? "strong" : borderTopColor), ring && "ring"].filter(Boolean).join(" "));
      }
      strong.remove();
      return seen;
    });
  };
  await dock.getByRole("button", { name: "コメントを追加" }).tap();
  await field.tap();
  await expect.poll(frames).toEqual(["comment-composer strong"]);
  await dock.getByRole("button", { name: "キャンセル" }).tap();

  await card.getByRole("button", { name: "返信する" }).tap();
  await field.tap();
  await expect.poll(frames).toEqual(["comment-composer strong", "comment-thread-card strong"]);
  await dock.getByRole("button", { name: "閉じる", exact: true }).tap();

  /** The tools of a message show under a pointer. A finger is one until the next tap, but not that of the test. */
  const choose = async (name: string) => {
    await card.hover();
    await card.getByRole("button", { name: "コメント操作" }).click();
    await item(page, name).tap();
  };
  await choose("編集");
  await field.tap();
  await expect.poll(frames).toEqual(["comment-composer strong", "comment-thread-card strong"]);
  await page.keyboard.press("End");
  await page.keyboard.type("を付ける");
  await dock.getByRole("button", { name: "保存" }).tap();
  await expect(card).toContainText("式の番号を付ける");
  expect(JSON.stringify((await note(page)).comments)).toContain("式の番号を付ける");

  await choose("削除");
  await expect(card).toHaveCount(0);
  expect((await note(page)).comments ?? []).toEqual([]);
});
