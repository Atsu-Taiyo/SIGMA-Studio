import type { Page } from "@playwright/test";
import { ready, sample, text } from "./notebook";

/** A4 at 96 dpi, and the gap between pages of the editor. */
const PAGE = { width: 794, height: 1123, gap: 24 };

/** One stroke of a letter, the way the app keeps it: 20 points with pressure, tilt and time. */
function stroke(id: string, x: number, y: number, sectionId: string) {
  const points = Array.from({ length: 20 }, (_, i) => ({ x: i * 1.4, y: Math.sin(i / 3) * 4 }));
  const samples = points.flatMap((_, i) => [.5, 1.1, .8, i * 8]);
  return {
    type: "line", id, x, y, stackLayer: "foreground",
    props: { kind: "freehand", closed: false, color: "#1e263b", dash: "solid", size: "xl", strokeScale: .4, strokeOpacity: 1, points,
      ink: { brush: "pen", width: 2, samples, pin: { type: "sheet", sectionId, leaf: 0, dx: x, dy: y } } },
  };
}

/** A note with `pages` pages of `perPage` strokes each. Without strokes it is a blank note. */
export function filledNote(pages: number, perPage: number) {
  const content = Array.from({ length: pages }, (_, i) => ({ ...text("p_" + i, ""), ...(i ? { pagination: { break: true } } : {}) }));
  const doc = sample(content, [], "2.1") as ReturnType<typeof sample> & { pageLayout?: Record<string, unknown> };
  const sections = content.map((block, i) => ({ id: "section_" + i, startBlockId: block.id }));
  const shapes = Array.from({ length: pages * perPage }, (_, n) => {
    const page = Math.floor(n / perPage), i = n % perPage, columns = Math.max(1, Math.round(Math.sqrt(perPage / 1.4)));
    const dx = 40 + (i % columns) * ((PAGE.width - 80) / columns), dy = 60 + Math.floor(i / columns) * ((PAGE.height - 120) / Math.ceil(perPage / columns));
    return stroke("stroke_fixture_" + n, dx, page * (PAGE.height + PAGE.gap) + dy, "section_" + page);
  });
  return { ...doc, pageLayout: {
    preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 }, background: "none", sections,
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } },
  } };
}

export type InkMessage = { operation: "add" | "taken" | "drop"; session: string; id?: string; json?: string; ids?: string[] };
declare global { interface Window { tablet: { session: string; saved?: string; saves: number; sent: Record<string, unknown>[]; ink: InkMessage[] } } }
/**
 * Opens the note the way the app does: through the message handler of WKWebView, which takes the saves.
 * A large note does not fit into the storage of a browser.
 */
export async function openInApp(page: Page, doc: object, ink: string[] = []) {
  await page.addInitScript(([json, ink]) => {
    window.tablet = { session: "app", saves: 0, sent: [], ink: [] };
    const notebook = { postMessage(message: { action: string; json?: string; session?: string }) {
      // Like the app, it takes a save only from the screen of the note as it was opened last.
      if (message.action === "save") { if (message.session === window.tablet.session) { window.tablet.saved = message.json; window.tablet.saves++; } }
      else if (message.action === "ink") window.tablet.ink.push(message as unknown as InkMessage);
      else window.tablet.sent.push({ ...message, json: undefined });
      if (message.action === "ready") setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { json, session: "app", name: "速さ", ink } })));
    } };
    Object.defineProperty(window, "webkit", { value: { messageHandlers: { notebook } } });
  }, [JSON.stringify(doc), ink] as const);
  await page.goto("/");
  await ready(page);
}
/**
 * The app shows the note again under a new session, as when its file changed elsewhere or another note is opened.
 * `ink` are the strokes it kept for that note; `then` runs at once after, before the new screen is there. `again`: it is the
 * note which was open, read again.
 */
export async function openAgain(page: Page, doc: object, session: string, ink: string[] = [], then?: { event: string; detail: unknown }, again = false) {
  await page.evaluate(([json, session, ink, then, again]) => {
    window.tablet.session = session;
    window.tablet.saved = undefined;
    window.dispatchEvent(new CustomEvent("sigma-open", { detail: { json, session, name: "速さ", ink, again } }));
    if (then) window.dispatchEvent(new CustomEvent(then.event, { detail: then.detail }));
  }, [JSON.stringify(doc), session, ink, then, again] as const);
  await ready(page);
}
export const savedInApp = (page: Page) => page.evaluate(() => window.tablet.saved && JSON.parse(window.tablet.saved));
export async function inkInApp(page: Page): Promise<{ id: string }[]> {
  return (await savedInApp(page))?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
}
