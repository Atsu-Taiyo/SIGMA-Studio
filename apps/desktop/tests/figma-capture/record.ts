import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { APP_ROOT } from "../docs-shots/harness";

/** `<repo>/tmp/figma-capture`. `tmp/` is ignored by git, so nothing recorded here enters a commit. */
export const CAPTURE_DIR = process.env.SIGMA_FIGMA_CAPTURE_DIR ?? path.resolve(APP_ROOT, "../../tmp/figma-capture");
/** Figma's own page serializer, the script `generate_figma_design` tells an agent to add to the page. */
const CAPTURE_SCRIPT = "https://mcp.figma.com/mcp/html-to-design/capture.js";

export type Recorded = { name: string; title: string; group: string; hash: string; bytes: number };

async function captureScript(): Promise<string> {
  const file = path.join(CAPTURE_DIR, "capture.js");
  if (!existsSync(file)) {
    const response = await fetch(CAPTURE_SCRIPT);
    if (!response.ok) throw new Error(`could not read Figma's capture script: ${response.status}`);
    mkdirSync(CAPTURE_DIR, { recursive: true });
    writeFileSync(file, await response.text());
  }
  return readFileSync(file, "utf8");
}

/**
 * Records the window as Figma layers without sending anything: the serializer runs in the page and
 * the request it would make is kept instead. `submit.mjs` sends the record later, with a capture ID.
 */
export async function recordLayers(page: Page): Promise<string> {
  const script = await captureScript();
  if (!await page.evaluate(() => "figma" in window)) await page.evaluate(script);
  return page.evaluate(async () => {
    const real = window.fetch;
    let payload = "";
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith("https://mcp.figma.com/")) return real(input, init);
      payload = (JSON.parse(String(init?.body)) as { payload: string }).payload;
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      const { figma } = window as unknown as { figma: { captureOnceForDesign(options: { captureId: string; endpoint: string }): Promise<void> } };
      await figma.captureOnceForDesign({ captureId: "local", endpoint: "https://mcp.figma.com/mcp/capture/local/submit" });
    } finally {
      window.fetch = real;
    }
    return payload;
  });
}

/** Where each line of every wrapped run of text is drawn; the serializer keeps only the run's outer box. */
async function measureLines(page: Page): Promise<unknown> {
  return page.evaluate(() => {
    const runs = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const text = node.data;
      if (!text.trim() || text.length > 2000) continue;
      range.selectNodeContents(node);
      const outer = range.getBoundingClientRect();
      const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      if (outer.width === 0 || tops.size < 2) continue;
      const lines: { text: string; rect: { x: number; y: number; width: number; height: number } }[] = [];
      for (let index = 0; index < text.length; index += 1) {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0) continue;
        const line = lines.at(-1);
        if (line && Math.abs(line.rect.y - rect.y) < 2) { line.text += text[index]; line.rect.width = rect.right - line.rect.x; }
        else lines.push({ text: text[index]!, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
      }
      runs.push({ text, rect: { x: outer.x, y: outer.y }, lines });
    }
    return runs;
  });
}

/** The serializer numbers nodes as it goes: the same screen has the same hash whatever the numbers. */
const fingerprint = (payload: string) => createHash("sha256").update(payload.replace(/h2d-node-\d+/g, "")).digest("hex").slice(0, 16);

/** Every screen recorded so far. Screens with the same `hash` look identical. */
export function readRecords(): Recorded[] {
  if (!existsSync(CAPTURE_DIR)) return [];
  return readdirSync(CAPTURE_DIR).filter((file) => file.endsWith(".meta.json"))
    .map((file) => JSON.parse(readFileSync(path.join(CAPTURE_DIR, file), "utf8")) as Recorded)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Writes `<name>.json` (the layers) and `<name>.png` (the real picture to compare with). */
export async function record(page: Page, entry: Pick<Recorded, "name" | "title" | "group">): Promise<void> {
  // A scene can arrive while a material is still opening behind the startup screen.
  if (entry.name !== "startup-splash") await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  // Overlay scrollbars, as on a Mac with a trackpad. Figma's serializer hides scrollbars while it reads
  // the page, so classic ones would shift the layers against the picture.
  await page.addStyleTag({ content: "* { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none !important; }" });
  // Fonts, pictures, transitions and the last layout settle first, so a rerun records the same screen.
  await page.evaluate(() => document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  await page.waitForTimeout(400);
  mkdirSync(CAPTURE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(CAPTURE_DIR, `${entry.name}.png`), scale: "css", animations: "disabled", caret: "hide" });
  const lines = await measureLines(page);
  const payload = await recordLayers(page);
  if (!payload) throw new Error(`${entry.name}: no layers were recorded`);
  writeFileSync(path.join(CAPTURE_DIR, `${entry.name}.json`), payload);
  writeFileSync(path.join(CAPTURE_DIR, `${entry.name}.lines.json`), JSON.stringify(lines));
  // One small file per screen, so groups can be recorded by several processes at once.
  const meta: Recorded = { ...entry, hash: fingerprint(payload), bytes: payload.length };
  writeFileSync(path.join(CAPTURE_DIR, `${entry.name}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`);
}
