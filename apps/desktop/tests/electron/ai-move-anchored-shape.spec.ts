import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createCanvas } from "@napi-rs/canvas";
import { _electron as electron, expect, test } from "@playwright/test";
import { getDefaultPageLayout, inlineNodesToPlainText, type OverlayShape, type SigmaDocument } from "@/features/document";
import { openMaterial } from "./open-material";
import { handleSessionPrompts } from "./session-prompts";

const APP_ROOT = path.resolve(__dirname, "../..");
const PX_PER_PT = 96 / 72;

/** The text of a saved PDF's first page, and the top left of what is drawn in magenta on it, in CSS px. */
async function readPdf(file: string) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ data: Uint8Array.from(readFileSync(file)), verbosity: 0 });
  try {
    const page = await (await loading.promise).getPage(1);
    const text = (await page.getTextContent()).items.map((item) => "str" in item ? item.str : "").join("");
    const viewport = page.getViewport({ scale: PX_PER_PT });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");
    await page.render({ canvas: null, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise;
    const { data, width } = context.getImageData(0, 0, canvas.width, canvas.height);
    let x = Infinity;
    let y = Infinity;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index]! < 250 || data[index + 1]! > 5 || data[index + 2]! < 250) continue;
      x = Math.min(x, (index / 4) % width);
      y = Math.min(y, Math.floor(index / 4 / width));
    }
    return { text, x, y };
  } finally {
    await loading.destroy();
  }
}

test("a shape the AI hung from a paragraph goes where update_shape says, and escaped dollars stay dollars", async ({}, testInfo) => {
  const document: SigmaDocument = {
    version: "2.0", docId: "ai_move_shape", metadata: { title: "図形の移動" }, pageLayout: getDefaultPageLayout(),
    content: ["p_1", "p_2"].map((id) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text: "二次関数の最大値と最小値を求める。".repeat(8) }] })),
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
  const profile = mkdtempSync(path.join(os.tmpdir(), "sigma-ai-move-shape-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  const client = new Client({ name: "ai-move-shape", version: "1" });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await handleSessionPrompts(page);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    const fileId = await page.evaluate(async (doc) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      return (await window.desktopAPI!.storage.createFileFromDocument({ document: doc })).file.fileId;
    }, document);
    await openMaterial(page, fileId);
    await client.connect(new StdioClientTransport({
      command: await app.evaluate(() => process.execPath),
      args: [path.join(APP_ROOT, "dist-electron/sigma-doc-mcp-server.cjs")],
      env: { PATH: process.env.PATH ?? "", HOME: os.homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: profile },
      stderr: "pipe",
    }));
    const saved = async () => (await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId))!;
    const pendingProposals = () => page.evaluate(() => window.desktopAPI!.storage.listMcpEditProposals({ status: "pending" }));
    /** The AI proposes it and the user approves it. */
    const apply = async (name: string, args: Record<string, unknown>) => {
      const { revision } = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === fileId)!;
      const result = await client.callTool({ name, arguments: { fileId, expectedRevision: revision, ...args } });
      expect(result.structuredContent, JSON.stringify(result)).toMatchObject({ ok: true });
      await page.reload();
      await expect(page.locator(".startup-splash")).toBeHidden();
      await page.getByRole("button", { name: "適用", exact: true }).first().click();
      await expect.poll(pendingProposals).toEqual([]);
    };
    const savedShape = async () => (await saved()).pageLayout!.overlay!.overlaySnapshot!.shapes[0] as OverlayShape;
    const drawn = page.locator(".page-stack .overlay-shape-geo").first();
    /** Where the shape is drawn on the paper, in page px. */
    const drawnAt = async () => {
      const shape = (await drawn.boundingBox())!;
      const canvas = (await page.locator(".page-canvas").first().boundingBox())!;
      const zoom = shape.width / 120;
      return { x: Math.round((shape.x - canvas.x) / zoom), y: Math.round((shape.y - canvas.y) / zoom) };
    };
    const expectDrawnAt = (x: number, y: number) => expect.poll(async () => {
      const at = await drawnAt();
      return Math.max(Math.abs(at.x - x), Math.abs(at.y - y));
    }, { message: `drawn near ${x},${y}` }).toBeLessThanOrEqual(2);

    await apply("insert_content", { targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown: String.raw`りんごは \$5 と \$3 です。$x+1$ と $\$7$` } });
    await apply("insert_shape", { kind: "rectangle", targetId: "p_1", start: { x: 200, y: 500 }, end: { x: 320, y: 560 }, color: "#ff00ff", fill: "solid", fillColor: "#ff00ff" });
    await expect(drawn).toBeVisible();
    await expectDrawnAt(200, 500);

    await apply("update_shape", { shapeId: (await savedShape()).id, x: 260, y: 600 });
    await expectDrawnAt(260, 600);

    // Moved by hand, it hangs from a line of the paragraph, and is drawn from the offset to that line.
    const box = (await drawn.boundingBox())!;
    await page.mouse.move(box.x + 60, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 70, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await savedShape()).anchor).toMatchObject({ type: "block", line: {} });
    await apply("update_shape", { shapeId: (await savedShape()).id, x: 320, y: 760 });
    await expectDrawnAt(320, 760);
    await page.screenshot({ path: testInfo.outputPath("moved.png") });

    const output = testInfo.outputPath("moved.pdf");
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "エクスポート" }).hover();
    await page.getByRole("menuitem", { name: "PDFを書き出し", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toBeVisible({ timeout: 60_000 });
    const pdf = await readPdf(output);
    expect(Math.max(Math.abs(pdf.x - 320), Math.abs(pdf.y - 760)), JSON.stringify(pdf)).toBeLessThanOrEqual(2);
    expect(pdf.text.replace(/\s/g, "")).toContain("りんごは$5と$3です。");
    const prices = (await saved()).content.find((block) => block.type === "paragraph" && !["p_1", "p_2"].includes(block.id)) as Extract<SigmaDocument["content"][number], { type: "paragraph" }>;
    expect(inlineNodesToPlainText(prices.children.filter((node) => node.type === "text"))).toContain("りんごは $5 と $3 です。");
    expect(prices.children.flatMap((node) => node.type === "mathInline" ? [node.tex] : [])).toEqual(["x+1", String.raw`\$7`]);
  } finally {
    await client.close();
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
