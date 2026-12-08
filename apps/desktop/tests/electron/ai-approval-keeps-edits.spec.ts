import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { rm } from "node:fs/promises";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { openMaterial } from "./open-material";
import { hasImage, launchEnv, PLACED_FIGURE, proposeFigure, seedProfile, withSharedMaterial } from "./ai-proposal-fixtures";
/**
 * Edits made right before and right after approving an AI proposal stay.
 *
 * The editor refuses input while an approval writes the document. It kept refusing it until the
 * renderer had also re-read the library and the proposal list, after the approved document was
 * already on the page: keystrokes in that window vanished from the page and never reached the
 * document (local and shared materials). On the owner's Mac, the last step of shared-refused-edits
 * (type about 0.1 s after the approval) failed 3 runs in 4 this way. The window lasts as long as those
 * re-reads; here the library listing answers late, as in a large library, so the window is long
 * enough to type into on every run.
 *
 * A shape moved right before approving reaches the document 250 ms later. The approval committed it
 * only after taking the lock, which refused it, and the move was lost.
 *
 * In a shared material the server's approved change reaches the page before main answers the approval
 * (main still records the proposals). The lock was held until that answer, so text typed with the
 * figure already on the page was lost as well. The lock is let go when the app's own approval update
 * arrives. A connection lost while the server's answer is on its way brings the figure by the
 * reconnect's ordinary sync instead, which does not say it is the approval: the lock stays until the
 * answer, and the editor says that the input it refuses meanwhile was not kept.
 */

const TYPED = "（承認の直後の追記）";
/** What the editor says when it refuses input while an approval holds it. */
const INPUT_REFUSED = "AIの編集を反映中のため、入力は取り込まれませんでした。終わってからもう一度入力してください。";
/** How late the library listing answers once an approval has returned. */
const SLOW_LISTING_MS = 1500;
type ListingState = { approvedAt: number; listedAfterApproval: number };

/**
 * The approval's IPC is watched, and the renderer's library listing answers late once it has returned.
 * The renderer adopts the approved document and then re-reads the library: a listing after the
 * approval means the approved document is in the editor.
 */
async function slowLibraryListingAfterApproval(app: ElectronApplication): Promise<() => Promise<ListingState>> {
  await app.evaluate(({ ipcMain }, delay) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const state: ListingState = { approvedAt: 0, listedAfterApproval: 0 };
    (globalThis as typeof globalThis & { __approvalTyping?: ListingState }).__approvalTyping = state;
    const wrap = (channel: string, around: (original: (...args: unknown[]) => Promise<unknown>, args: unknown[]) => Promise<unknown>) => {
      const original = handlers.get(channel);
      if (!original) throw new Error(`MISSING_HANDLER ${channel}`);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (...args) => around(original, args));
    };
    wrap("storage:approve-mcp-edit-proposals", async (original, args) => {
      const result = await original(...args);
      state.approvedAt = Date.now();
      return result;
    });
    wrap("storage:list-files", async (original, args) => {
      if (state.approvedAt) {
        state.listedAfterApproval ||= Date.now();
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      return original(...args);
    });
  }, SLOW_LISTING_MS);
  return () => app.evaluate(() => ({ ...(globalThis as typeof globalThis & { __approvalTyping: ListingState }).__approvalTyping }));
}

/** Approves the figure, then types at the end of the paragraph as soon as the approved document is in the editor. */
async function approveAndTypeRightAway(page: Page, listing: () => Promise<ListingState>, body: ReturnType<Page["locator"]>) {
  const apply = page.getByRole("button", { name: "適用", exact: true }).first();
  await expect(apply).toBeVisible({ timeout: 30_000 });
  await apply.click();
  await expect.poll(async () => (await listing()).listedAfterApproval, { intervals: [20], timeout: 30_000 }).toBeGreaterThan(0);
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(TYPED);
  const { listedAfterApproval } = await listing();
  // Still inside the window this test is about: the renderer is still re-reading the library.
  expect(Date.now() - listedAfterApproval).toBeLessThan(SLOW_LISTING_MS);
  await expect(body).toContainText(TYPED);
  // The approval finishes, and the text stays on the page.
  await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
  await expect(body).toContainText(TYPED);
  await expect(page.locator("img.overlay-image-shape").first()).toBeVisible();
}

type HeldApproval = { finishedAt: number; answeredAt: number };

/**
 * Main runs the approval to the end (the server's change, the proposals' records), but its answer to the
 * renderer waits until `release`. A shared material shows the approved change before the answer.
 */
async function holdApprovalAnswer(app: ElectronApplication): Promise<{ state: () => Promise<HeldApproval>; release: () => Promise<void> }> {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const channel = "storage:approve-mcp-edit-proposals";
    const original = handlers.get(channel);
    if (!original) throw new Error(`MISSING_HANDLER ${channel}`);
    const state: HeldApproval = { finishedAt: 0, answeredAt: 0 };
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    (globalThis as typeof globalThis & { __heldApproval?: { state: HeldApproval; release: () => void } }).__heldApproval = { state, release };
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (...args) => {
      const result = await original(...args);
      state.finishedAt = Date.now();
      await released;
      state.answeredAt = Date.now();
      return result;
    });
  });
  type Held = typeof globalThis & { __heldApproval: { state: HeldApproval; release: () => void } };
  return {
    state: () => app.evaluate(() => ({ ...(globalThis as Held).__heldApproval.state })),
    release: () => app.evaluate(() => { (globalThis as Held).__heldApproval.release(); }),
  };
}


test("text typed right after approving an AI proposal stays in a local material", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await seedProfile();
  const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
  const client = new Client({ name: "ai-approval-keeps-edits-local", version: "1" });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    });
    const document: SigmaDocument = {
      ...createBlankDocument("承認の直後の入力"),
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "教材の本文" }] }],
      pageLayout: getDefaultPageLayout(),
    };
    const fileId = (await page.evaluate((input) => window.desktopAPI!.storage.createFileFromDocument({ document: input }), document)).file.fileId;
    await openMaterial(page, fileId);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first();
    await expect(body).toBeVisible();
    await proposeFigure(app, page, client, root, profile, fileId);
    const listing = await slowLibraryListingAfterApproval(app);

    await approveAndTypeRightAway(page, listing, body);
    await expect(body).toHaveText(`教材の本文${TYPED}`);
    // Saved with the approved figure, and still there after a reload.
    const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);
    await expect.poll(async () => JSON.stringify(await saved()), { timeout: 30_000 }).toContain(TYPED);
    expect(hasImage(await saved())).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("ai-approval-typing-local.png") });
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="p_body"]').first()).toHaveText(`教材の本文${TYPED}`);
  } finally {
    await client.close().catch(() => {});
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});

test("a shape moved right before approving an AI proposal keeps its move", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await seedProfile();
  const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
  const client = new Client({ name: "ai-approval-keeps-edits-shape", version: "1" });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    });
    const box = {
      id: "box", type: "geo", x: 300, y: 500, anchor: { type: "page" },
      props: { w: 90, h: 55, geo: "rectangle", fill: "solid", color: "black", labelColor: "black", dash: "solid", size: "m" },
    } as OverlayShape;
    const document: SigmaDocument = {
      ...createBlankDocument("承認の直前の図形"),
      content: [{ type: "paragraph", id: "p_body", children: [{ type: "text", text: "教材の本文" }] }],
      pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [box] } } },
    };
    const fileId = (await page.evaluate((input) => window.desktopAPI!.storage.createFileFromDocument({ document: input }), document)).file.fileId;
    await openMaterial(page, fileId);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const shape = page.locator('.page-stack .overlay-shape[data-overlay-shape-id="box"]');
    await expect(shape).toBeVisible();
    await proposeFigure(app, page, client, root, profile, fileId);
    const apply = page.getByRole("button", { name: "適用", exact: true }).first();
    await expect(apply).toBeVisible({ timeout: 30_000 });
    const saved = async () => (await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId))!;
    const savedBox = async () => (await saved()).pageLayout!.overlay!.overlaySnapshot!.shapes.find((item) => item.id === "box")!;

    // Drag the shape 60 px to the right, then press 適用 at once (within the 250 ms the move waits).
    await grabShapeFromBody(page, shape);
    await expect(shape).toHaveClass(/selected/);
    const from = (await shape.boundingBox())!;
    const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 30, start.y, { steps: 3 });
    await page.mouse.move(start.x + 60, start.y, { steps: 3 });
    await page.mouse.up();
    const button = (await apply.boundingBox())!;
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);

    await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => hasImage(await saved()), { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await savedBox()).x, { timeout: 30_000 }).toBeGreaterThan(box.x + 30);
    await expect.poll(async () => (await shape.boundingBox())!.x).toBeGreaterThan(from.x + 30);
    await page.screenshot({ path: testInfo.outputPath("ai-approval-shape-moved.png") });
  } finally {
    await client.close().catch(() => {});
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});


test("text typed right after approving an AI proposal reaches the sharing server", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withSharedMaterial("ai-approval-keeps-edits-shared", async ({ app, page, body, remote }) => {
    const listing = await slowLibraryListingAfterApproval(app);
    await approveAndTypeRightAway(page, listing, body);
    await expect(body).toHaveText(`共有教材の本文${TYPED}`);
    // The sharing server has both the approved figure and the text typed after it.
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(TYPED);
    expect(hasImage(remote.project() as unknown as SigmaDocument)).toBe(true);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("ai-approval-typing-shared.png") });
  });
});

test("text typed while a shared approval has not answered yet stays and reaches the sharing server", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withSharedMaterial("ai-approval-keeps-edits-held", async ({ app, page, body, remote }) => {
    const held = await holdApprovalAnswer(app);
    await page.getByRole("button", { name: "適用", exact: true }).first().click();
    // The server's approved change reaches the page first. Main has finished the approval but its answer is held.
    await expect(page.locator(PLACED_FIGURE).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await held.state()).finishedAt, { timeout: 30_000 }).toBeGreaterThan(0);

    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(TYPED);
    await expect(body).toContainText(TYPED);
    // The text is a shared edit like any other: it reaches the server while the approval still has not answered.
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(TYPED);
    expect((await held.state()).answeredAt).toBe(0);
    await page.screenshot({ path: testInfo.outputPath("ai-approval-held-typed.png") });

    // The answer comes back: adopting it and re-reading the lists keep the text.
    await held.release();
    await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
    await expect(body).toHaveText(`共有教材の本文${TYPED}`);
    await expect(page.locator(PLACED_FIGURE).first()).toBeVisible();
    const project = remote.project() as unknown as SigmaDocument;
    expect(JSON.stringify(project)).toContain(TYPED);
    expect(hasImage(project)).toBe(true);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("ai-approval-held-answered.png") });
  });
});

test("input refused after a reconnect's sync brought the approved figure, before the approval answered, is announced and can be typed again", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withSharedMaterial("ai-approval-keeps-edits-reconnect", async ({ page, body, remote, server }) => {
    const hold = server.holdApprovalAnswers();
    await page.getByRole("button", { name: "適用", exact: true }).first().click();
    // The server has written the approval; its answer is held, and this fixture sends nothing over the socket.
    await hold.written;
    expect(hasImage(remote.project() as unknown as SigmaDocument)).toBe(true);
    const placed = page.locator(PLACED_FIGURE);
    await expect(placed).toHaveCount(0);
    // The connection drops. The app reconnects and syncs: the figure comes as an ordinary remote change.
    server.dropConnections();
    await expect(placed.first()).toBeVisible({ timeout: 30_000 });

    // Nothing in that change says it is the approval, so the editor stays held until the answer (MISS.md
    // R35): the keystrokes are refused, and the editor says they were not kept.
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(TYPED);
    await expect(page.locator(".text-flow-edit-guard-notice")).toHaveText(INPUT_REFUSED);
    await expect(body).toHaveText("共有教材の本文");
    await page.screenshot({ path: testInfo.outputPath("ai-approval-reconnect-refused.png") });

    hold.release();
    await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
    // Typed again once the approval has answered, the text stays and reaches the server.
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(TYPED);
    await expect(body).toHaveText(`共有教材の本文${TYPED}`);
    await expect(placed.first()).toBeVisible();
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(TYPED);
    expect(hasImage(remote.project() as unknown as SigmaDocument)).toBe(true);
    await expect(page.getByRole("status", { name: "クラウド保存済み" })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("ai-approval-reconnect-retyped.png") });
  });
});
