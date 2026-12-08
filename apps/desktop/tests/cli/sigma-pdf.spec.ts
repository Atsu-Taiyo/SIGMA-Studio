import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, test } from "@playwright/test";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import type { InlineNode, ParagraphNode, SigmaDocument } from "@/features/document";
import { a4MixedMaterial, b4TwoColumnMaterial } from "../electron/pdf-output-regression.fixture";
import { BUNDLED_FONT, PT_PER_MM, readPdf } from "../helpers/pdf-file";

/**
 * Prints shared materials to PDF with the built CLI (`dist-cli/sigma.cjs pdf`), as a bot on a Linux
 * VM does, and checks the files against what the desktop app saves for the same materials: page
 * count, paper size, readable text, bundled fonts only, and each page image against the app's own
 * baseline (`tests/electron/pdf-output-regression.spec.ts-snapshots`, see playwright.cli.config.ts).
 *
 * Needs `NEXT_PUBLIC_TARGET=desktop next build`, then `pnpm run sigma:build -- --require-pdf`, and a
 * Chromium the CLI can find (`npx playwright install --only-shell chromium`).
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const CLI = path.join(APP_ROOT, "dist-cli/sigma.cjs");
const TOKEN = "sga_" + "p".repeat(43);
const REVISION = "cli-pdf-fixture";
/**
 * How far a CLI page may differ from the app's baseline page. Pixels Playwright judges to be
 * antialiased edges never count, and up to 10 other pixels may differ. The smallest breakage worth
 * catching, one superscript digit changed in a formula (`(x-2)^2` → `(x-2)^3` on page 1 of a4-mixed),
 * differs in 20 pixels at `threshold: 0`, 16 at 0.15 and 13 at 0.2.
 *
 * On macOS the CLI's pages match the app's exactly, so the CLI gets the app's own tolerance
 * (`IMAGE_TOLERANCE` in pdf-output-regression.spec.ts). Chromium on Linux rounds glyph advances to
 * whole pixels at screen scale 1 (ui/gfx/font_render_params_linux.cc, Blink's
 * web_font_render_style.cc), so its glyphs sit a fraction of a pixel off the app's: up to 1057 pixels
 * differ at `threshold: 0`, faintly (37/255 at most), with the same lines and pages; none differ at
 * 0.15. Asking Blink for fractional advances (`text-rendering: geometricPrecision`) instead moves
 * every baseline a pixel (font_metrics.cc lends a pixel of ascent to the descent), which is worse.
 * So Linux compares at `threshold: 0.15`: its rounding passes, and the changed digit still fails.
 */
const IMAGE_TOLERANCE = process.platform === "linux" ? { threshold: 0.15, maxDiffPixels: 10 } : { threshold: 0, maxDiffPixels: 10 };

/** What a viewer of a shared material may do: read it, nothing else. */
const VIEWER_CAPABILITIES = Object.fromEntries([
  "read", "editDocument", "createChildren", "rename", "move", "deleteDescendants",
  "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare",
].map(key => [key, key === "read"]));

const outputProfiles: SigmaDocument["outputProfiles"] = {
  student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true },
};

type SharedMaterial = { fileId: string; title: string; document: SharedDocument; assets: Map<string, Buffer> };
type CliOutput = { ok: boolean; message?: string; data?: Record<string, unknown>; error?: Record<string, unknown> };

/** A fake sharing server with the requests `sigma pdf` sends: whoami, catalog, snapshot and images. */
class SharingServer {
  readonly materials = new Map<string, SharedMaterial>();
  refuseSnapshot: { status: number; error: string } | undefined;
  private readonly server = createServer((request, response) => {
    void this.handle(request, response).catch(() => this.json(response, { error: "TEST_FIXTURE_FAILED" }, 500));
  });

  async start(): Promise<string> {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    for (const material of this.materials.values()) material.document.destroy();
    this.server.close();
    this.server.closeAllConnections();
  }

  /** Shares `material` the way the app does: its images go to the server, the material keeps their hashes. */
  share(material: SigmaDocument): string {
    const fileId = crypto.randomUUID();
    const assets = new Map<string, Buffer>();
    const stored = JSON.parse(JSON.stringify(material)) as SigmaDocument;
    for (const asset of Object.values(stored.pageLayout?.overlay?.overlaySnapshot?.assets ?? {}) as Array<{ props: { src?: string } }>) {
      const match = /^data:[^;]+;base64,(.*)$/u.exec(asset.props.src ?? "");
      if (!match) continue;
      const bytes = Buffer.from(match[1], "base64");
      const hash = createHash("sha256").update(bytes).digest("hex");
      assets.set(hash, bytes);
      asset.props.src = `sigma-doc-storage://${hash}`;
    }
    const document = new SharedDocument();
    document.initialize(JSON.parse(JSON.stringify(stored)) as ObjectValue, { sharedDocumentId: fileId, epoch: 1 });
    this.materials.set(fileId, { fileId, title: material.metadata.title ?? fileId, document, assets });
    return fileId;
  }

  private json(response: ServerResponse, value: unknown, status = 200) {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return this.json(response, { error: "AGENT_TOKEN_INVALID" }, 401);
    const nodes = [...this.materials.values()];
    const nodeId = (material: SharedMaterial) => `node-${material.fileId}`;
    if (request.url === "/agent/whoami") {
      return this.json(response, {
        userId: "fixture-user", tokenId: "fixture-token", label: "PDF fixture", access: "read",
        nodeIds: nodes.map(nodeId), expiresAt: "2099-01-01T00:00:00Z", serverRevision: REVISION,
      });
    }
    if (request.url === "/catalog/delta") {
      return this.json(response, { revision: 1, tombstones: [], nodes: nodes.map(material => ({
        id: nodeId(material), kind: "document", parentId: null, isShareRoot: true, ownerId: "fixture-user", createdBy: "fixture-user",
        name: material.title, sharedDocumentId: material.fileId, state: "active", role: "viewer",
        capabilities: VIEWER_CAPABILITIES, titleVersion: 1, revision: 1,
      })) });
    }
    const [, fileId, rest] = /^\/documents\/([^/]+)\/(.*)$/u.exec(request.url ?? "") ?? [];
    const material = this.materials.get(fileId ?? "");
    if (material && rest === "snapshot") {
      if (this.refuseSnapshot) return this.json(response, { error: this.refuseSnapshot.error }, this.refuseSnapshot.status);
      return this.json(response, { state: toBase64(material.document.snapshot()), role: "viewer", epoch: 1, protocol: 1 });
    }
    const bytes = material && rest?.startsWith("assets/") ? material.assets.get(rest.slice("assets/".length)) : undefined;
    if (bytes) return response.writeHead(200, { "Content-Type": "application/octet-stream" }).end(bytes);
    return this.json(response, { error: "AGENT_TOKEN_FORBIDDEN" }, 403);
  }
}

/** Runs the built CLI, as a bot runs `node sigma.cjs pdf <fileId> <output.pdf>`. */
async function runCli(args: string[], env: Record<string, string>): Promise<{ output: CliOutput; exitCode: number; seconds: number }> {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI, ...args], { env: env as NodeJS.ProcessEnv, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const seconds = (performance.now() - started) / 1000;
      try {
        resolve({ output: JSON.parse(stdout) as CliOutput, exitCode: typeof error?.code === "number" ? error.code : 0, seconds });
      } catch {
        reject(new Error(`sigma ${args.join(" ")} printed no JSON (${error?.message ?? "exit 0"})\n${stdout}\n${stderr}`));
      }
    });
  });
}

let server: SharingServer;
let directory: string;
let env: Record<string, string>;

test.beforeAll(() => {
  test.skip(!existsSync(CLI), "Build the CLI first: pnpm run sigma:build -- --require-pdf");
});

test.beforeEach(async () => {
  server = new SharingServer();
  directory = mkdtempSync(path.join(tmpdir(), "sigma-cli-pdf-"));
  const url = await server.start();
  env = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_COLLABORATION_URL: url,
    SIGMA_COLLABORATION_REVISION: REVISION,
    SIGMA_AGENT_TOKEN: TOKEN,
    XDG_CONFIG_HOME: path.join(directory, "config"),
    XDG_STATE_HOME: path.join(directory, "state"),
  };
});

test.afterEach(() => {
  server.stop();
  rmSync(directory, { recursive: true, force: true });
});

const pdf = (fileId: string, output: string, overrides: Record<string, string> = {}) =>
  runCli(["--profile", path.join(directory, "profile"), "pdf", fileId, output], { ...env, ...overrides });

/** Pixels that differ at all, and the largest difference in any channel, to report beside the pass/fail check. */
async function difference(actual: Buffer, expected: Buffer): Promise<{ pixels: number; ratio: number; maxChannel: number; sameSize: boolean }> {
  const [left, right] = await Promise.all([loadImage(actual), loadImage(expected)]);
  if (left.width !== right.width || left.height !== right.height) return { pixels: -1, ratio: 1, maxChannel: 255, sameSize: false };
  const read = (image: typeof left) => {
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  };
  const [a, b] = [read(left), read(right)];
  let pixels = 0;
  let maxChannel = 0;
  for (let index = 0; index < a.length; index += 4) {
    const delta = Math.max(Math.abs(a[index] - b[index]), Math.abs(a[index + 1] - b[index + 1]), Math.abs(a[index + 2] - b[index + 2]));
    if (delta > 0) pixels += 1;
    maxChannel = Math.max(maxChannel, delta);
  }
  return { pixels, ratio: pixels / (left.width * left.height), maxChannel, sameSize: true };
}

const MATERIALS = [
  {
    material: a4MixedMaterial, name: "a4-mixed", pages: 2, paperMm: { width: 210, height: 297 },
    text: [["二次関数の確認テスト", "平方完成すると", "太字", "明朝体の本文", "ポイント", "軸の方程式を求める。", "答え"], ["次の関数の最小値を求めよ。", "最後のページはここで終わる。"]],
    fonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
  },
  {
    material: b4TwoColumnMaterial, name: "b4-two-column", pages: 2, paperMm: { width: 364, height: 257 },
    text: [["第1問", "第3問", "第4問", "解の公式より"], ["第6問"]],
    fonts: [/^MPLUS1p-Regular$/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
  },
];

for (const expected of MATERIALS) {
  test(`${expected.name}: the CLI's PDF has the app's pages, paper, fonts, text and look`, async ({}, testInfo) => {
    test.setTimeout(240_000);
    const fileId = server.share(expected.material());
    const output = testInfo.outputPath(`${expected.name}.pdf`);
    const result = await pdf(fileId, output);
    expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: {
      fileId, file: output, pageCount: expected.pages, pageWidthMm: expected.paperMm.width, pageHeightMm: expected.paperMm.height,
    } });
    expect(result.exitCode).toBe(0);

    const bytes = readFileSync(output);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const { pages, images } = await readPdf(bytes);
    expect(pages.length, "pages in the PDF").toBe(expected.pages);
    pages.forEach((page, index) => {
      expect.soft(page.widthPt, `page ${index + 1} width`).toBeCloseTo(expected.paperMm.width * PT_PER_MM, 0);
      expect.soft(page.heightPt, `page ${index + 1} height`).toBeCloseTo(expected.paperMm.height * PT_PER_MM, 0);
      for (const word of expected.text[index] ?? []) expect.soft(page.text, `page ${index + 1} text`).toContain(word);
    });
    const fonts = pages.flatMap(page => page.fonts);
    expect.soft(fonts.filter(font => !font.embedded), "fonts that are not embedded").toEqual([]);
    for (const pattern of expected.fonts) expect.soft(fonts.map(font => font.name), `a font named ${pattern}`).toContainEqual(expect.stringMatching(pattern));
    expect.soft(fonts.filter(font => font.type3 || !BUNDLED_FONT.test(font.name)), "faces the app does not bundle").toEqual([]);

    const report = [];
    for (const [index, image] of images.entries()) {
      const name = `${expected.name}-page-${index + 1}.png`;
      writeFileSync(testInfo.outputPath(name), image);
      report.push({ page: index + 1, ...await difference(image, readFileSync(testInfo.snapshotPath(name))) });
      expect.soft(image, `page ${index + 1} looks like the app's page`).toMatchSnapshot(name, IMAGE_TOLERANCE);
    }
    const comparison = { material: expected.name, platform: `${process.platform}-${process.arch}`, seconds: result.seconds, pages: report };
    console.log(JSON.stringify(comparison));
    writeFileSync(testInfo.outputPath("comparison.json"), JSON.stringify(comparison, null, 2));
  });
}

const text = (value: string): InlineNode => ({ type: "text", text: value });
const math = (id: string, tex: string): InlineNode => ({ type: "mathInline", id, tex, display: "inline" });
const paragraph = (id: string, children: InlineNode[], extra: Partial<ParagraphNode> = {}): ParagraphNode => ({ type: "paragraph", id, children, ...extra });

/** A worksheet of `pages` A4 pages: each starts a new page with one problem, a formula per line and its solution. */
function worksheet(pages: number): SigmaDocument {
  return {
    version: "2.0", docId: `cli_pdf_speed_${pages}`, metadata: { title: `速度見本 ${pages}ページ` },
    content: Array.from({ length: pages }, (_, index) => ({
      type: "problem" as const, id: `speed_problem_${index}`, tags: [], lead: [], hints: [],
      prompt: [
        paragraph(`speed_prompt_${index}`, [text(`第${index + 1}問　次の関数の最小値を求めよ。`)]),
        ...Array.from({ length: 6 }, (_, line) => paragraph(`speed_line_${index}_${line}`, [
          text(`(${line + 1}) `), math(`speed_math_${index}_${line}`, String.raw`f(x)=${line + 2}x^2-${index + line + 3}x+\frac{${line + 1}}{${index + 2}}`),
        ])),
      ],
      solution: [paragraph(`speed_solution_${index}`, [text("平方完成すると "), math(`speed_root_${index}`, String.raw`f(x)=a\left(x-\frac{b}{2a}\right)^2-\frac{b^2-4ac}{4a}`)])],
      ...(index > 0 ? { pagination: { break: true } } : {}),
    })),
    outputProfiles,
    pageLayout: {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 18, right: 18, bottom: 18, left: 18 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

for (const pages of [10, 40]) {
  test(`speed: a ${pages}-page material prints in one command`, async ({}, testInfo) => {
    test.setTimeout(300_000);
    const fileId = server.share(worksheet(pages));
    const output = testInfo.outputPath(`speed-${pages}.pdf`);
    const result = await pdf(fileId, output);
    expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: { pageCount: pages } });
    const { pages: read } = await readPdf(readFileSync(output));
    expect(read.length).toBe(pages);
    expect(read.at(-1)?.text).toContain(`第${pages}問`);
    const timing = { pages, platform: `${process.platform}-${process.arch}`, seconds: Number(result.seconds.toFixed(2)) };
    console.log(JSON.stringify(timing));
    writeFileSync(testInfo.outputPath("timing.json"), JSON.stringify(timing));
  });
}

test("without Chromium, the CLI names the command that installs it and exits 1", async () => {
  // A Mac also finds Chrome in /Applications, which this check cannot hide.
  test.skip(process.platform === "darwin", "Linux only");
  const fileId = server.share(b4TwoColumnMaterial());
  const empty = path.join(directory, "empty");
  const output = path.join(directory, "missing.pdf");
  const result = await pdf(fileId, output, {
    PATH: empty, HOME: empty, XDG_CACHE_HOME: empty, PLAYWRIGHT_BROWSERS_PATH: empty, SIGMA_CHROMIUM: "",
  });
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "CHROMIUM_NOT_FOUND", retryable: false, nextAction: expect.stringMatching(/npx -y playwright@\d+\.\d+\.\d+ install --with-deps --only-shell chromium/u),
  } } });
  expect(existsSync(output)).toBe(false);
});

test("a material outside the token's scope and a refused snapshot keep their reasons", async () => {
  const fileId = server.share(b4TwoColumnMaterial());
  const output = path.join(directory, "refused.pdf");
  expect(await pdf("4c1b8f8e-0000-4000-8000-000000000000", output)).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "NOT_FOUND" } } });
  server.refuseSnapshot = { status: 403, error: "AGENT_TOKEN_FORBIDDEN" };
  expect(await pdf(fileId, output)).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "AGENT_TOKEN_FORBIDDEN", retryable: false, details: { status: 403, request: "snapshot" },
  } } });
  expect(existsSync(output)).toBe(false);
});
