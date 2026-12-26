import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import "../electron/launch-defaults";
import type { SigmaDocument } from "@/features/document";
import { handleSessionPrompts } from "../electron/session-prompts";
import { openMaterial } from "../electron/open-material";

export const APP_ROOT = path.resolve(__dirname, "../..");
/** `<repo>/tmp/docs-shots`. `tmp/` is ignored by git, so the pictures never enter a commit. */
export const OUTPUT_DIR = process.env.SIGMA_DOCS_SHOTS_DIR ?? path.resolve(APP_ROOT, "../../tmp/docs-shots");

/** The guide's pictures are 1600×968 CSS pixels, taken at a scale of 1. */
export const WINDOW = { width: 1600, height: 968 } as const;
/** Every clock the pictures can show (list dates, version times) starts from this instant. */
export const FIXED_TIME = new Date("2026-11-03T20:28:00+09:00");

export type Session = { app: ElectronApplication; page: Page; profile: string; shot: (file: string, options?: ShotOptions) => Promise<void> };

/**
 * Starts the prepared static build (the same as the released app) with a throwaway profile, in
 * Japanese. The window is sized so a screenshot at CSS scale is exactly the guide's picture size.
 * `bypassCSP` lets `tests/figma-capture/` read the window's pictures from a script; `args` go to Electron
 * (the layout audit passes the PDF parity flags, 96 DPI and sRGB).
 */
export async function launch(onShot: (file: string) => void, options: { bypassCSP?: boolean; args?: string[] } = {}): Promise<Session> {
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-docs-shots-"));
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  // No sharing service: nothing leaves this PC. The account is stubbed below instead.
  Object.assign(env, { SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "" });
  // No AI: the CLIs are files that are not there, and SIGMA AI has no gateway. Only these variables keep this
  // PC's own CLIs out: the app ignores a missing file in settings.json and looks for the installed CLI.
  const noCli = path.join(profile, "no-cli");
  Object.assign(env, {
    SIGMA_STUDIO_CODEX_BIN: path.join(noCli, "codex"), SIGMA_STUDIO_CLAUDE_BIN: path.join(noCli, "claude"),
    SIGMA_STUDIO_ANTIGRAVITY_BIN: path.join(noCli, "antigravity"), SIGMA_AI_GATEWAY_URL: "", SIGMA_AI_GATEWAY_TOKEN: "",
  });
  const app = await electron.launch({ args: [APP_ROOT, ...(options.args ?? [])], cwd: APP_ROOT, env, bypassCSP: options.bypassCSP });
  const page = await app.firstWindow({ timeout: 60_000 });
  await handleSessionPrompts(page);
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  const own = await usesOwnCli(page, noCli);
  if (own) {
    await close({ app, profile });
    throw new Error(`the app did not take the missing file as the CLI of ${own}: it would start this PC's own`);
  }
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size.width, size.height), WINDOW);
  await page.setViewportSize(WINDOW);
  await page.evaluate(() => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
  });
  // The released app has sharing and login. Show them signed out, the way a new user sees the app.
  await stubAccount(app, null);
  await stubAgents(app, false);
  await page.reload();
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  // Reloads start the renderer clock again from FIXED_TIME.
  await page.addInitScript(shiftDate, FIXED_TIME.getTime());
  const session: Session = {
    app, page, profile,
    shot: async (file, options) => { await shoot(page, file, options); onShot(file); },
  };
  await resetClock(session);
  return session;
}

/**
 * The first AI whose CLI the app does not look for in `folder`. One is asked after the other, because an app
 * which did not take the files looks for the real CLI to answer. Ask before {@link stubAgents}.
 */
async function usesOwnCli(page: Page, folder: string): Promise<string | null> {
  return page.evaluate(async (folder) => {
    const { codex, claude, gemini } = window.desktopAPI!;
    if (!(await claude!.getStatus()).configuredClaudeBin?.startsWith(folder)) return "Claude";
    if (!(await codex.getStatus()).configuredCodexBin?.startsWith(folder)) return "ChatGPT";
    if (!(await gemini!.getStatus()).configuredGeminiBin?.startsWith(folder)) return "Antigravity";
    return null;
  }, folder);
}

export type Account = { actorId: string; displayName: string; email?: string };

/**
 * Answers the account questions at the main-process IPC boundary, as the account specs do
 * (`tests/electron/pro-account-badge.spec.ts`): the renderer, preload and UI are the real ones, and no
 * request reaches a sharing server. `null` is a signed-out user of an app that has sharing.
 */
export async function stubAccount(app: ElectronApplication, user: Account | null): Promise<void> {
  await app.evaluate(({ ipcMain }, user) => {
    const capabilities = {
      hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement",
      canStartHierarchyShare: true, hierarchyShareSource: "entitlement", participantLimit: 15,
    };
    const status = user ? { state: "ready", actorId: user.actorId, revision: 1, capabilities } : { state: "signed-out", actorId: null, revision: 1 };
    const answers: [string, unknown][] = [
      ["collaboration:info", { configured: true, user, sessions: [], restrictedFileIds: [] }],
      ["shared-catalog:status", status], ["shared-catalog:refresh", status],
      ["shared-catalog:locked-document-count", 0], ["shared-catalog:visible", undefined],
    ];
    for (const [route, value] of answers) {
      ipcMain.removeHandler(route);
      ipcMain.handle(route, () => value);
    }
    // Signing in would open the system browser: it stays "waiting for Google" instead.
    ipcMain.removeHandler("collaboration:sign-in-google");
    ipcMain.handle("collaboration:sign-in-google", () => new Promise(() => undefined));
    ipcMain.removeHandler("collaboration:cancel-sign-in");
    ipcMain.handle("collaboration:cancel-sign-in", () => undefined);
    // A workspace overview carries the catalog status when the app has sharing; the list shows the
    // sharing entries (招待に参加・コメント) from it. Add it to every overview the local store returns.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const state = globalThis as unknown as { __docsShotsCatalog?: unknown; __docsShotsWrapped?: boolean; __docsShotsDecoration?: OverviewDecoration };
    state.__docsShotsCatalog = status;
    if (state.__docsShotsWrapped) return;
    state.__docsShotsWrapped = true;
    for (const [route, original] of [...handlers]) {
      if (!route.startsWith("storage:")) continue;
      ipcMain.removeHandler(route);
      ipcMain.handle(route, async (...args) => {
        const result = await original(...args) as { state?: string; overview?: { catalog?: unknown } } | undefined;
        if (result?.state === "ready" && result.overview && !result.overview.catalog) result.overview.catalog = state.__docsShotsCatalog;
        const overview = result?.state === "ready" ? result.overview as unknown as DecoratedOverview : undefined;
        const decoration = state.__docsShotsDecoration;
        if (overview && decoration) {
          for (const workspace of overview.workspaces) if (decoration.sharing[workspace.name]) workspace.sharing = decoration.sharing[workspace.name];
          for (const folder of overview.folders) if (decoration.sharing[folder.name]) folder.sharing = decoration.sharing[folder.name];
          for (const file of overview.files) if (decoration.sharing[file.title]) file.sharing = decoration.sharing[file.title];
          for (const workspace of decoration.workspaces) if (!overview.workspaces.some((known) => known.id === workspace.id)) overview.workspaces.push(workspace);
          for (const file of decoration.files) if (!overview.files.some((known) => known.fileId === file.fileId)) overview.files.push(file);
          if (decoration.active) {
            // The store lists the contents of its own active workspace: a listed-only one shows only its entries.
            overview.activeWorkspaceId = decoration.active;
            overview.folders = [];
            overview.files = decoration.files.filter((file) => file.workspaceId === decoration.active);
          }
        }
        return result;
      });
    }
  }, user);
}

type Named = { name: string; sharing?: unknown };
type DecoratedOverview = { activeWorkspaceId: string; workspaces: (Named & { id: string })[]; folders: Named[]; files: { fileId: string; title: string; sharing?: unknown }[] };
/**
 * What the sharing pictures add to the library the local store lists: `sharing` metadata by the name
 * of a workspace, folder or material, and listed-only entries (the 共有アイテム place and its items).
 */
export type OverviewDecoration = {
  sharing: Record<string, unknown>;
  workspaces: DecoratedOverview["workspaces"];
  files: (DecoratedOverview["files"][number] & Record<string, unknown>)[];
  /** The workspace the screen shows (a listed-only one cannot be switched to through the store). */
  active?: string;
};

/** Lists the library with `decoration` from now on (requires {@link stubAccount}, which lists through it). */
export async function decorateOverview(app: ElectronApplication, decoration: OverviewDecoration | null): Promise<void> {
  await app.evaluate((_electron, decoration) => {
    (globalThis as unknown as { __docsShotsDecoration?: unknown }).__docsShotsDecoration = decoration ?? undefined;
  }, decoration);
}

/**
 * The AI agents (ChatGPT・Claude・Antigravity) as installed, signed out or signed in; the answers are
 * fixed here instead of asking the CLIs. Signed in shows the chat composer and its model picker.
 */
export async function stubAgents(app: ElectronApplication, loggedIn: boolean): Promise<void> {
  await app.evaluate(({ ipcMain }, loggedIn) => {
    const efforts = [{ id: "low" }, { id: "medium" }, { id: "high" }];
    const answers: [string, unknown][] = [
      ["codex:get-status", { available: true, running: false, loggedIn, codexHome: "", codexBin: "codex", configuredCodexBin: null, account: null, error: null }],
      ["claude:get-status", { available: true, running: false, loggedIn, claudeBin: "claude", configuredClaudeBin: null, account: null, error: null }],
      ["gemini:get-status", { available: true, loggedIn, geminiBin: "antigravity", configuredGeminiBin: null, error: null }],
      ["codex:list-models", { models: [{ id: "gpt-5.5", label: "GPT-5.5", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: efforts }] }],
      ["claude:list-models", { models: [{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: efforts }] }],
      ["gemini:list-models", { models: [{ id: "gemini-3-pro", label: "Gemini 3 Pro", isDefault: true }] }],
      ["codex:get-version", null], ["claude:get-version", null], ["gemini:get-version", null],
    ];
    for (const [route, value] of answers) {
      ipcMain.removeHandler(route);
      ipcMain.handle(route, () => value);
    }
  }, loggedIn);
}

export async function close(session: Pick<Session, "app" | "profile"> | undefined): Promise<void> {
  if (!session) return;
  await session.app.close().catch(() => undefined);
  rmSync(session.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/**
 * Makes `Date` read from `fixed` onwards (time keeps flowing). Self-contained: it runs inside the
 * Electron main process and the renderer. Playwright's fake clock is not used because its timers
 * stop the editor's lazily loaded parts (the figure layer) from mounting.
 */
function shiftDate(fixed: number): void {
  const state = globalThis as unknown as { __docsShotsDate?: { real: DateConstructor; offset: number } };
  if (!state.__docsShotsDate) {
    const Real = Date;
    const clock = { real: Real, offset: 0 };
    state.__docsShotsDate = clock;
    class Shifted extends Real {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(Real.now() + clock.offset);
        else super(...(args as [number]));
      }
      static override now() { return Real.now() + clock.offset; }
    }
    globalThis.Date = Shifted as DateConstructor;
  }
  state.__docsShotsDate.offset = fixed - state.__docsShotsDate.real.now();
}

/**
 * Sets both clocks back to {@link FIXED_TIME}. The main process stamps saved files and the renderer
 * formats dates: both agree.
 */
export async function resetClock({ app, page }: Pick<Session, "app" | "page">): Promise<void> {
  await page.evaluate(shiftDate, FIXED_TIME.getTime());
  await app.evaluate((_electron, [source, fixed]) => {
    new Function("fixed", `(${source})(fixed)`)(fixed);
  }, [shiftDate.toString(), FIXED_TIME.getTime()] as const);
}

/** Adds `document` to the library (optionally into a folder) and shows it as the only open tab. */
export async function openDocument(session: Session, document: SigmaDocument, place: { workspaceId?: string; folderId?: string } = {}): Promise<string> {
  await resetClock(session);
  const fileId = await addDocument(session.page, document, place);
  await openMaterial(session.page, fileId);
  await expect(session.page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(body(session.page)).toBeVisible({ timeout: 60_000 });
  return fileId;
}

/** Adds `document` to the library without opening it. */
export async function addDocument(page: Page, document: SigmaDocument, place: { workspaceId?: string; folderId?: string } = {}): Promise<string> {
  const stamped = { ...document, updatedAt: FIXED_TIME.toISOString() };
  return page.evaluate(async ({ document, place }) => {
    const storage = window.desktopAPI!.storage;
    const { fileId } = (await storage.createFileFromDocument({ document, ...place })).file;
    if (place.workspaceId && place.folderId) await storage.moveFileToFolder(place.workspaceId, fileId, place.folderId);
    return fileId;
  }, { document: stamped, place });
}

export const body = (page: Page) => page.locator(".page-flow .ProseMirror").first();

type TextBox = { x1: number; y1: number; x2: number; y2: number; top: number; bottom: number };

/** Where the first run of `text` is drawn inside `root`. */
export async function textBox(root: Locator, text: string): Promise<TextBox> {
  const box = await root.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let joined = "";
    const nodes: { node: Text; start: number }[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodes.push({ node: node as Text, start: joined.length });
      joined += node.textContent ?? "";
    }
    const at = joined.indexOf(text);
    if (at < 0) return null;
    const locate = (offset: number) => {
      const hit = [...nodes].reverse().find((entry) => entry.start <= offset)!;
      return { node: hit.node, offset: offset - hit.start };
    };
    const range = document.createRange();
    const start = locate(at);
    const end = locate(at + text.length - 1);
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
    const first = rects[0]!;
    const last = rects.at(-1)!;
    return {
      x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2,
      top: Math.min(...rects.map((rect) => rect.top)), bottom: Math.max(...rects.map((rect) => rect.bottom)),
    };
  }, text);
  if (!box) throw new Error(`text not found: ${text}`);
  return box;
}

/** Selects the first run of `text` by dragging over it. */
export async function selectText(page: Page, text: string, root: Locator = body(page)): Promise<void> {
  const box = await textBox(root, text);
  await page.mouse.move(box.x1, box.y1);
  await page.mouse.down();
  await page.mouse.move((box.x1 + box.x2) / 2, box.y2, { steps: 4 });
  await page.mouse.move(box.x2, box.y2, { steps: 4 });
  await page.mouse.up();
}

/** Clicks just after the first run of `text`, which puts the caret there. */
export async function clickAfterText(page: Page, text: string, root: Locator = body(page), options: { button?: "left" | "right" } = {}): Promise<void> {
  const box = await textBox(root, text);
  await page.mouse.click(box.x2, box.y2, options);
}

/** Moves the pointer onto `target` in small steps, as a hand does (hover menus open on real movement). */
export async function hoverSlowly(page: Page, target: Locator): Promise<void> {
  const box = await boxOf(target);
  await page.mouse.move(box.x + 2, box.y + 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
}

/** Scrolls the paper back to its first page. */
export async function scrollToTop(page: Page): Promise<void> {
  await page.locator(".page-flow").first().evaluate((element) => {
    for (let node: Element | null = element; node; node = node.parentElement) if (node.scrollTop > 0) node.scrollTop = 0;
  });
}

/** A box in CSS pixels of the window. */
export type Box = { x: number; y: number; width: number; height: number };

export async function boxOf(target: Locator): Promise<Box> {
  const box = await target.boundingBox();
  if (!box) throw new Error(`not on screen: ${String(target)}`);
  return box;
}

/** The smallest box around all `boxes`. */
export function around(...boxes: Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

// ---------------------------------------------------------------------------------------------
// Annotations: the guide marks the place to press with a red frame and says what to do there in a
// red label. They are drawn into the page just for the picture and removed right after it.

export type Mark = {
  /** What to mark. */
  target: Locator | Box;
  /** Text of the red label. Leave out for a frame without a label. */
  label?: string;
  /** Where the label sits against the frame. */
  side?: "left" | "right" | "top" | "bottom" | "inside" | "bottom-start";
  /** Extra space between the target and the frame. */
  pad?: number;
  /** A small numbered badge over the target instead of a frame (toolbar and part numbers). */
  badge?: boolean;
};

export async function annotate(page: Page, marks: readonly Mark[]): Promise<void> {
  const resolved = [];
  for (const mark of marks) {
    const box = "x" in mark.target ? mark.target : await boxOf(mark.target);
    resolved.push({ box, label: mark.label ?? "", side: mark.side ?? (mark.badge ? "top" : "right"), pad: mark.pad ?? 3, badge: Boolean(mark.badge) });
  }
  await page.evaluate((marks) => {
    const layer = document.createElement("div");
    layer.dataset.docsShotsAnnotations = "";
    layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    document.body.append(layer);
    const red = "#e0322b";
    const font = '"Hiragino Sans","Noto Sans JP",sans-serif';
    for (const { box, label, side, pad, badge } of marks) {
      const x = box.x - pad;
      const y = box.y - pad;
      const width = box.width + pad * 2;
      const height = box.height + pad * 2;
      if (!badge) {
        const frame = document.createElement("div");
        frame.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${width}px;height:${height}px;border:3px solid ${red};border-radius:6px;box-sizing:border-box;`;
        layer.append(frame);
      }
      if (!label) continue;
      const tag = document.createElement("div");
      tag.textContent = label;
      tag.style.cssText = badge
        ? `position:absolute;min-width:20px;height:20px;box-sizing:border-box;text-align:center;background:${red};color:#fff;font:700 12px/20px ${font};padding:0 5px;border-radius:999px;box-shadow:0 0 0 2px #fff;`
        : `position:absolute;white-space:nowrap;background:${red};color:#fff;font:700 14px/1 ${font};padding:6px 10px;border-radius:999px;box-shadow:0 1px 3px rgba(0,0,0,.25);`;
      layer.append(tag);
      const tagBox = tag.getBoundingClientRect();
      const gap = badge ? 2 : 6;
      let left = x + width + gap;
      let top = y + height / 2 - tagBox.height / 2;
      if (side === "left") left = x - gap - tagBox.width;
      if (side === "top" || side === "bottom" || side === "inside") left = x + width / 2 - tagBox.width / 2;
      if (side === "top") top = y - gap - tagBox.height;
      if (side === "bottom" || side === "bottom-start") top = y + height + gap;
      if (side === "bottom-start") left = x + 8;
      if (side === "inside") top = y + gap;
      left = Math.max(2, Math.min(innerWidth - tagBox.width - 2, left));
      top = Math.max(2, Math.min(innerHeight - tagBox.height - 2, top));
      tag.style.left = `${left}px`;
      tag.style.top = `${top}px`;
    }
  }, resolved);
}

export async function clearAnnotations(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelectorAll("[data-docs-shots-annotations]").forEach((layer) => layer.remove()));
}

export type ShotOptions = {
  /** Marks drawn for this picture only. */
  marks?: readonly Mark[];
  /** Only this part of the window. The guide crops toolbars and panels this way. */
  clip?: Box;
  /** Crop to this element instead, with `pad` around it. */
  within?: Locator;
  pad?: number;
};

/** Writes `<OUTPUT_DIR>/<file>` as a JPEG at CSS scale, then takes the marks down again. */
export async function shoot(page: Page, file: string, options: ShotOptions = {}): Promise<void> {
  // Let fonts, pictures and the last layout settle so a rerun gives the same picture.
  await page.evaluate(() => document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  await page.waitForTimeout(250);
  if (options.marks?.length) await annotate(page, options.marks);
  let clip = options.clip;
  if (options.within) {
    const box = await boxOf(options.within);
    const pad = options.pad ?? 8;
    const x = Math.max(0, box.x - pad);
    const y = Math.max(0, box.y - pad);
    clip = { x, y, width: Math.min(WINDOW.width - x, box.width + pad * 2), height: Math.min(WINDOW.height - y, box.height + pad * 2) };
  }
  mkdirSync(OUTPUT_DIR, { recursive: true });
  try {
    await page.screenshot({ path: path.join(OUTPUT_DIR, file), type: "jpeg", quality: 88, scale: "css", animations: "disabled", caret: "hide", clip });
  } finally {
    await clearAnnotations(page);
  }
}
