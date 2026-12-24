import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
// @ts-expect-error -- opentype.js ships no types.
import * as opentype from "opentype.js";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createGraph2DSpecPreset } from "@/lib/graph2d";
import type { InlineNode, ListNode, OverlayShape, ParagraphNode, SigmaDocument } from "@/features/document";
import type { PrintInspection } from "../../cli/print-inspection";
import { editingGuidesMaterial, EMPTY_TITLES_SPAN_PX, emptyTitlesSpan, FIGURE_LABELS, GUIDE_WORDS } from "../electron/pdf-editing-guides.fixture";
import { BRACKET_PAIRS, bracketParagraphs, mathLineBreakMaterial, readPdfLines } from "../electron/math-line-break.fixture";
import { b4TwoColumnMaterial } from "../electron/pdf-output-regression.fixture";
import { denseGraph3DSpec, graph3DMaterial } from "../electron/pdf-dense-graph3d.fixture";
import { comparePageImages, comparePageTextPositions, evaluatePageParity, inspectPdf, PDF_TO_CSS_SCALE } from "../electron/pdf-parity-metrics";
import { BUNDLED_FONT, PT_PER_MM } from "../helpers/pdf-file";
import { CLI_PARITY_MATERIALS, licensedSvg, parityProbeMaterial, readReference, type CliParityMaterial, type ProbeDefect } from "./pdf-parity-reference";

/**
 * Prints shared materials to PDF with the built CLI (`dist-cli/sigma.cjs pdf`), as a bot on a Linux
 * VM does, and holds each PDF to the app's editor screen for the same material with #594's parity
 * comparison (`tests/electron/pdf-parity-metrics.ts`): every character's position, the characters
 * on each page, and the pixels of each line, formula, formula part and figure. The reference is
 * the app's (`tests/cli/pdf-reference`, see `pdf-parity-reference.ts`), and the app's own PDF is
 * held to it with the same bar (`tests/electron/cli-pdf-reference.spec.ts`).
 *
 * Needs `NEXT_PUBLIC_TARGET=desktop next build`, then `pnpm run sigma:build -- --require-pdf`, and a
 * Chromium the CLI can find (`npx playwright install --only-shell chromium`).
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const CLI = path.join(APP_ROOT, "dist-cli/sigma.cjs");
const TOKEN = "sga_" + "p".repeat(43);
const REVISION = "cli-pdf-fixture";

/** What a viewer of a shared material may do: read it, nothing else. */
const VIEWER_CAPABILITIES = Object.fromEntries([
  "read", "editDocument", "createChildren", "rename", "move", "deleteDescendants",
  "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare",
].map(key => [key, key === "read"]));
const EDITOR_CAPABILITIES = Object.fromEntries([
  "read", "editDocument", "createChildren", "rename", "move", "deleteDescendants",
  "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare",
].map(key => [key, ["read", "editDocument"].includes(key)]));

const outputProfiles: SigmaDocument["outputProfiles"] = {
  student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true },
};

/** An image as the server keeps it: its bytes, and the Content-Type it was uploaded with (if any). */
type StoredAsset = { bytes: Buffer; type?: string };
type SharedMaterial = { fileId: string; title: string; document: SharedDocument; assets: Map<string, StoredAsset> };
type CliOutput = { ok: boolean; message?: string; data?: Record<string, unknown>; error?: Record<string, unknown>; [key: string]: unknown };

/** A fake sharing server with the requests `sigma pdf` sends: whoami, catalog, snapshot and images. */
class SharingServer {
  readonly materials = new Map<string, SharedMaterial>();
  access: "read" | "write" = "read";
  approveRequests = 0;
  pdfRevision: { actorId: string; lastOtherSeq: number | null } | undefined = { actorId: "fixture-user", lastOtherSeq: null };
  beforeSnapshot?: () => void;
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

  /**
   * Shares `material` the way the app does: its images go to the server with their type, and the
   * material keeps their hashes (`prepareSharedAssets`).
   * - `addedWhileShared`: the images were added in the app after sharing began, so the material
   *   names them by the random UUID the shared session gives them (`renderer/session.ts`).
   * - `untyped`: the server keeps them without a type, which the app refuses to read.
   * - `tampered`: the server returns other bytes than the ones the hash names.
   */
  share(material: SigmaDocument, options: { addedWhileShared?: boolean; untyped?: boolean; tampered?: boolean } = {}): string {
    const fileId = crypto.randomUUID();
    const assets = new Map<string, StoredAsset>();
    const stored = JSON.parse(JSON.stringify(material)) as SigmaDocument;
    for (const asset of Object.values(stored.pageLayout?.overlay?.overlaySnapshot?.assets ?? {}) as Array<{ props: { src?: string } }>) {
      const match = /^data:([^;]+);base64,(.*)$/u.exec(asset.props.src ?? "");
      if (!match) continue;
      const bytes = Buffer.from(match[2], "base64");
      const id = options.addedWhileShared ? crypto.randomUUID() : createHash("sha256").update(bytes).digest("hex");
      assets.set(id, { bytes: options.tampered ? Buffer.concat([bytes, Buffer.from("\n")]) : bytes, type: options.untyped ? undefined : match[1] });
      asset.props.src = `sigma-doc-storage://${id}`;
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
        userId: "fixture-user", tokenId: "fixture-token", label: "PDF fixture", access: this.access,
        nodeIds: nodes.map(nodeId), expiresAt: "2099-01-01T00:00:00Z", serverRevision: REVISION,
      });
    }
    if (request.url === "/catalog/delta") {
      const capabilities = this.access === "write" ? EDITOR_CAPABILITIES : VIEWER_CAPABILITIES;
      const role = this.access === "write" ? "editor" : "viewer";
      return this.json(response, { revision: 1, tombstones: [], nodes: nodes.map(material => ({
        id: nodeId(material), kind: "document", parentId: null, isShareRoot: true, ownerId: "fixture-user", createdBy: "fixture-user",
        name: material.title, sharedDocumentId: material.fileId, state: "active", role,
        capabilities, titleVersion: 1, revision: 1,
      })) });
    }
    const [, fileId, rest] = /^\/documents\/([^/]+)\/(.*)$/u.exec(request.url ?? "") ?? [];
    const material = this.materials.get(fileId ?? "");
    if (material && rest === "snapshot") {
      this.beforeSnapshot?.();
      if (this.refuseSnapshot) return this.json(response, { error: this.refuseSnapshot.error }, this.refuseSnapshot.status);
      return this.json(response, {
        state: toBase64(material.document.snapshot()), role: this.access === "write" ? "editor" : "viewer",
        epoch: 1, protocol: 1, pdfRevision: this.pdfRevision,
      });
    }
    if (material && rest === "approve" && request.method === "POST") {
      this.approveRequests += 1;
      return this.json(response, { error: "AGENT_TOKEN_FORBIDDEN" }, 403);
    }
    const asset = material && rest?.startsWith("assets/") ? material.assets.get(rest.slice("assets/".length)) : undefined;
    if (asset) return response.writeHead(200, asset.type ? { "Content-Type": asset.type } : {}).end(asset.bytes);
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

/**
 * #594's comparison of each page of `bytes` with the app's editor screen for `item` (`pdf-parity-reference.ts`),
 * held to the bar the app's own PDF meets (`item.thresholds`) on every OS. Linux has no bar of its own: its
 * Chromium rounds advances to whole pixels at scale 1, but on the materials here that moves characters at most
 * 0.69px (p95 0.08px) against the 2px / 1.5px limits, and the pixels it changes are anti-aliasing edges.
 */
async function compareWithApp(item: CliParityMaterial, bytes: Uint8Array, save?: (name: string, data: Buffer) => void) {
  const reference = await readReference(item.name);
  const inspection = await inspectPdf(bytes);
  const pages = [];
  for (const [index, image] of reference.images) {
    const page = inspection.pages[index];
    if (!page?.image) {
      pages.push({ page: index + 1, failures: [`page ${index + 1} is missing`] });
      continue;
    }
    const imageDiff = comparePageImages(image, page.image);
    const textDiff = comparePageTextPositions(index, reference.textRuns.get(index) ?? [], page.textItems);
    save?.(`page-${index + 1}.png`, page.image.png);
    save?.(`page-${index + 1}-diff.png`, imageDiff.diffPng);
    pages.push({
      page: index + 1,
      nonAaDiffRatio: Number(imageDiff.nonAaDiffRatio.toFixed(6)),
      maxRegionNonAaDiffRatioByKind: imageDiff.maxRegionNonAaDiffRatioByKind,
      worstRegions: imageDiff.worstRegions.slice(0, 3).map(region => ({ kind: region.kind, label: region.label, nonAaDiffRatio: region.nonAaDiffRatio, nonAaInkDiffRatio: region.nonAaInkDiffRatio })),
      text: {
        maxDxPx: textDiff.maxDxPx, p95DxPx: textDiff.p95DxPx, maxDyPx: textDiff.maxDyPx, p95DyPx: textDiff.p95DyPx,
        unmatched: textDiff.unmatchedSamples, charCountMismatches: textDiff.charCountMismatches,
      },
      failures: evaluatePageParity(imageDiff, textDiff, item.thresholds).failures,
    });
  }
  return { inspection, pages, failures: pages.flatMap(page => page.failures) };
}

for (const item of CLI_PARITY_MATERIALS) {
  test(`${item.name}: the CLI's PDF has the app's pages, paper, fonts, characters and their places`, async ({}, testInfo) => {
    test.setTimeout(240_000);
    const fileId = server.share(item.material());
    const output = testInfo.outputPath(`${item.name}.pdf`);
    const result = await pdf(fileId, output);
    expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: {
      fileId, file: output, pageCount: item.pages, pageWidthMm: item.paperMm.width, pageHeightMm: item.paperMm.height,
    } });
    expect(result.exitCode).toBe(0);

    const bytes = readFileSync(output);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const { inspection, pages, failures } = await compareWithApp(item, bytes, (name, data) => writeFileSync(testInfo.outputPath(`${item.name}-${name}`), data));
    expect(inspection.pageCount, "pages in the PDF").toBe(item.pages);
    inspection.pages.forEach((page, index) => {
      expect.soft(page.widthPt, `page ${index + 1} width`).toBeCloseTo(item.paperMm.width * PT_PER_MM, 0);
      expect.soft(page.heightPt, `page ${index + 1} height`).toBeCloseTo(item.paperMm.height * PT_PER_MM, 0);
    });
    const fonts = inspection.pages.flatMap(page => page.fonts);
    expect.soft(fonts.filter(font => !font.embedded), "fonts that are not embedded").toEqual([]);
    for (const pattern of item.fonts) expect.soft(fonts.map(font => font.name), `a font named ${pattern}`).toContainEqual(expect.stringMatching(pattern));
    expect.soft(fonts.filter(font => font.type3 || !BUNDLED_FONT.test(font.name)), "faces the app does not bundle").toEqual([]);

    const parity = { material: item.name, platform: `${process.platform}-${process.arch}`, seconds: result.seconds, pages };
    console.log(JSON.stringify(parity));
    writeFileSync(testInfo.outputPath("parity.json"), JSON.stringify(parity, null, 2));
    expect.soft(failures, "differences from the app's page beyond #594's bar").toEqual([]);
  });
}

test("a shared SVG whose <svg> starts after 4 KiB is typed by its Content-Type, as the app reads it", () => {
  // The probe above prints it; here only that it is the shape the review found refused.
  expect(licensedSvg().indexOf("<svg")).toBeGreaterThan(4096);
});

const PROBE = CLI_PARITY_MATERIALS.find(item => item.name === "probe")!;
/** Each breakage and the check of #594's comparison that stops it. */
const DEFECTS: Array<{ defect: ProbeDefect; caughtBy: RegExp }> = [
  { defect: "decimal-point", caughtBy: /character count mismatch .*'\.'\(editor=1,pdf=0\)/u },
  { defect: "sentence-tail", caughtBy: /max char dy \d/u },
  { defect: "fraction-bar", caughtBy: /region \[math-part\]/u },
];

for (const { defect, caughtBy } of DEFECTS) {
  test(`a PDF with ${defect} broken does not pass for the app's page`, async ({}, testInfo) => {
    test.setTimeout(240_000);
    const output = testInfo.outputPath(`probe-${defect}.pdf`);
    const result = await pdf(server.share(parityProbeMaterial(defect)), output);
    expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: { pageCount: 1 } });
    const { pages, failures } = await compareWithApp(PROBE, readFileSync(output), (name, data) => writeFileSync(testInfo.outputPath(`probe-${defect}-${name}`), data));
    writeFileSync(testInfo.outputPath("parity.json"), JSON.stringify({ defect, platform: `${process.platform}-${process.arch}`, pages }, null, 2));
    expect(failures.join("\n")).toMatch(caughtBy);
  });
}

test("problem layout updates reserve student writing space while keeping teacher reading order", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const file = path.join(directory, "writing.sigma");
  const doc = worksheet(1);
  doc.content = [
    { type: "problem", id: "q1", tags: [], lead: [], hints: [],
      prompt: [paragraph("prompt1", [text("First")])], solution: [paragraph("sol1", [text("Proof")])] },
    { type: "problem", id: "q2", tags: [], lead: [], hints: [],
      prompt: [paragraph("prompt2", [text("Next")])], solution: [] },
  ];
  writeFileSync(file, JSON.stringify(doc));
  const render = async (name: string, profile: string) => {
    const output = testInfo.outputPath(name + ".pdf");
    const result = await runCli(["local", "pdf", file, output, "--output-profile", profile], env);
    expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: { pageCount: 1 } });
    const { pages } = await inspectPdf(readFileSync(output), { renderPageIndices: [] });
    const baseline = (word: string) => pages[0]!.textItems.find(item => item.str === word)!.baselineY;
    return { text: pdfText(pages), gap: baseline("Next") - baseline("First") };
  };
  const before = await render("original", "student");
  const read = await runCli(["local", "read", file], env);
  const update = await runCli(["local", "call", file, "edit_problem", "--input", JSON.stringify({
    expectedRevision: (read.output.data as { file: { revision: number } }).file.revision,
    edit: { action: "update", targetId: "q1", areaLayout: { prompt: { minHeightMm: 35,
      paddingPx: { top: 8, right: 12, bottom: 8, left: 12 } } }, frame: { enabled: true }, numbering: { value: 3, format: "decimal" } },
  })], env);
  expect(update.output, JSON.stringify(update.output)).toMatchObject({ ok: true });
  const student = await render("student", "student");
  const teacher = await render("teacher", "teacher");
  expect(student.text).toBe("3First4Next");
  expect(teacher.text).toBe("3FirstProof4Next");
  // The 35 mm minimum includes the prompt and padding; it is not 35 mm of extra whitespace.
  expect(student.gap - before.gap).toBeGreaterThan(20 * 96 / 25.4);
  expect(teacher.gap).toBeGreaterThan(student.gap);
});

/**
 * CLI の PDF (と同じ紙面から撮る画像) でも、始めの括弧が数式と分かれて行末に残らない。CLI はアプリの `/print` の
 * 紙面をそのまま使うので、決まりは同じ 1 か所 (`inlineMathJoinsPrecedingText`)。編集画面との突き合わせは
 * `tests/electron/math-punctuation-pdf.spec.ts`。
 */
test("an opening bracket right before inline math does not end a line in the CLI's PDF", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const file = path.join(directory, "brackets.sigma");
  writeFileSync(file, JSON.stringify(mathLineBreakMaterial(bracketParagraphs())));
  const output = testInfo.outputPath("brackets.pdf");
  const result = await runCli(["local", "pdf", file, output], env);
  expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true });
  const lines = readPdfLines((await inspectPdf(readFileSync(output), { renderPageIndices: [] })).pages);
  expect(lines.length).toBeGreaterThan(bracketParagraphs().length);
  expect(lines.filter((line) => /[（「[]\u2060?$/.test(line))).toEqual([]);
  // 括弧ごと次の行へ移った段落が、括弧の組ごとにある。
  for (const [open] of BRACKET_PAIRS.filter(([open]) => open)) {
    expect(lines.filter((line) => line.startsWith(open)).length).toBeGreaterThan(0);
  }
});

test("empty titles, formulas and figures print without the editor's guides", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const output = testInfo.outputPath("guides.pdf");
  const result = await pdf(server.share(editingGuidesMaterial()), output);
  expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: { pageCount: 3 } });
  const { pages } = await inspectPdf(readFileSync(output));
  pages.forEach((page, index) => writeFileSync(testInfo.outputPath(`guides-${index + 1}.png`), page.image!.png));
  const printed = pages.map(page => page.fullText).join("\n");
  expect(GUIDE_WORDS.filter(word => printed.includes(word))).toEqual([]);
  for (const label of Object.values(FIGURE_LABELS)) expect(printed).toContain(label);
  expect(printed.split("□").length - 1, "only the □ the author wrote").toBe(1);
  expect(Math.abs(emptyTitlesSpan(pages[0]!.textItems) - EMPTY_TITLES_SPAN_PX), "height of the empty titles, as in the app").toBeLessThan(2);
});

test("a 3D figure too dense to draw is named in the command's result, and one that can be drawn is not", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const drawn = await pdf(server.share(graph3DMaterial("描ける図", denseGraph3DSpec(8), "older")), testInfo.outputPath("drawn.pdf"));
  expect(drawn.output, JSON.stringify(drawn.output)).toMatchObject({ ok: true, data: { pageCount: 1 } });
  expect(drawn.output.data).not.toHaveProperty("warnings");

  const doc = graph3DMaterial("描けない図", denseGraph3DSpec(60), "older");
  doc.content.push(paragraph("unprintable", [text("\u{10FFFF}")]));
  const tooDense = server.share(doc);
  const japanese = { LC_ALL: "ja_JP.UTF-8" };
  const data = {
    pageCount: 1, warnings: [expect.stringMatching(/^1ページの3D図: 細かすぎて描けない.*前に保存した絵/u)],
    missingGlyphs: [{ character: "\u{10FFFF}", codePoint: "U+10FFFF", page: 1, id: "unprintable", count: 1 }],
  };
  const refused = await pdf(tooDense, testInfo.outputPath("too-dense.pdf"), japanese);
  expect(refused.output, JSON.stringify(refused.output)).toMatchObject({ ok: true, data });
  // All output profiles pass through the same shared export path.
  const student = await runCli(["--profile", path.join(directory, "profile"), "pdf", tooDense, testInfo.outputPath("student.pdf"), "--output-profile", "student"], { ...env, ...japanese });
  expect(student.output, JSON.stringify(student.output)).toMatchObject({ ok: true, data });
});

test("no-clobber protects the student PDF and reports a hash for each profile", async () => {
  const file = path.join(directory, "lesson.sigma");
  const student = path.join(directory, "approved-student.pdf");
  const teacher = path.join(directory, "teacher.pdf");
  const doc = worksheet(1);
  doc.content = [{
    type: "problem", id: "drill", tags: [], lead: [], hints: [],
    prompt: [paragraph("prompt", [text("Question")])], solution: [paragraph("key", [text("PrivateAnswer")])],
  }];
  writeFileSync(file, JSON.stringify(doc));
  const print = (output: string, profile: string, mode = "--no-clobber") =>
    runCli(["local", "pdf", file, output, "--output-profile", profile, mode], env);
  const check = async (output: string, profile: string) => {
    const result = await print(output, profile);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true, data: {
      pdf: output, outputProfile: profile, file: { revision: expect.any(Number) },
    } } });
    const bytes = readFileSync(output);
    expect(result.output.data!.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    const { pages } = await inspectPdf(bytes, { renderPageIndices: [] });
    expect(pdfText(pages)).toContain("Question");
    expect(pdfText(pages).includes("PrivateAnswer")).toBe(profile === "teacher");
    return { bytes, file: result.output.data!.file };
  };
  const first = await check(student, "student");
  expect(await print(student, "teacher")).toMatchObject({ exitCode: 1, output: { error: { code: "ALREADY_EXISTS" } } });
  expect(readFileSync(student).equals(first.bytes)).toBe(true);
  expect((await check(teacher, "teacher")).file).toEqual(first.file);
  expect(readFileSync(student).equals(first.bytes)).toBe(true);

  const id = server.share(doc);
  for (const profile of ["teacher", "student"]) {
    const result = await runCli(["pdf", id, student, "--output-profile", profile, "--no-clobber"], env);
    expect(result).toMatchObject({ exitCode: 1, output: { error: { code: "ALREADY_EXISTS" } } });
  }
  expect(readFileSync(student).equals(first.bytes)).toBe(true);
  expect(await print(teacher, "student", "--overwrite")).toMatchObject({ exitCode: 0, output: { ok: true } });
  expect(pdfText((await inspectPdf(readFileSync(teacher), { renderPageIndices: [] })).pages)).not.toContain("PrivateAnswer");
});

test("an image added in the app after sharing began (named by a UUID) is in the CLI's PDF", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const fileId = server.share(parityProbeMaterial(), { addedWhileShared: true });
  const ids = [...server.materials.get(fileId)!.assets.keys()];
  expect(ids, "the probe's SVG, stored under a UUID").toEqual([expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)]);
  const output = testInfo.outputPath("probe-added-while-shared.pdf");
  const result = await pdf(fileId, output);
  expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: { pageCount: 1 } });
  // The figure region holds the SVG: a PDF without it, or with another, differs from the app's page there.
  const { failures } = await compareWithApp(PROBE, readFileSync(output), (name, data) => writeFileSync(testInfo.outputPath(`added-${name}`), data));
  expect(failures).toEqual([]);
});

test("an image named by its hash that the server returns with other bytes is refused", async () => {
  const output = path.join(directory, "tampered.pdf");
  const result = await pdf(server.share(parityProbeMaterial(), { tampered: true }), output);
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "INVALID_ASSET_RESPONSE" } } });
  expect(existsSync(output)).toBe(false);
});

test("an image the server returns without a type stops the PDF, as it stops the app's", async () => {
  const output = path.join(directory, "untyped.pdf");
  const result = await pdf(server.share(parityProbeMaterial(), { untyped: true }), output);
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "PDF_IMAGE_UNAVAILABLE", retryable: false } } });
  expect(existsSync(output)).toBe(false);
});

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

/** B5 portrait in one page column: a full-width problem followed by a local two-column section. */
function b5FullWidthProblemMaterial(): SigmaDocument {
  const line = (id: string, value: string): ParagraphNode => paragraph(id, [text(value)]);
  const left = [line("b5_left_0", "左の段：頂点を求める。"), line("b5_left_1", "左の段：軸の方程式を求める。")];
  const right = [line("b5_right_0", "右の段：解の公式を使う。"), line("b5_right_1", "右の段：答えを確認する。")];
  return {
    version: "2.0", docId: "cli_pdf_b5_full_width_problem", metadata: { title: "B5 全幅の問題と2段の解説" },
    content: [
      {
        type: "problem", id: "b5_problem", tags: [], lead: [], hints: [], numbering: { enabled: false },
        prompt: [paragraph("b5_prompt", [text("次の二次方程式を解け。 "), math("b5_formula", String.raw`x^2-5x+6=0`)])],
        solution: [],
      },
      {
        type: "layoutSection", id: "b5_explanation",
        layout: { columnCount: 2, columnGapMm: 6, columnStartIds: [left[0]!.id, right[0]!.id] },
        children: [...left, ...right],
      },
    ],
    outputProfiles,
    pageLayout: {
      preset: "B5", orientation: "portrait", pageSize: { widthMm: 182, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

test("a chosen font keeps the KaTeX fallback formula in the printed worksheet", async ({}, testInfo) => {
  const file = testInfo.outputPath("series.sigma");
  const output = testInfo.outputPath("series.pdf");
  const doc = worksheet(1);
  doc.content = [
    paragraph("control", [text("A  "), math("plain", String.raw`1+2+\dots+n`)]),
    paragraph("generic", [text("B  "), math("serif", String.raw`\htmlStyle{font-family:serif}{1+2+\dots+n}`)]),
    paragraph("control-cdots", [text("C  "), math("cdots", String.raw`\htmlStyle{font-family:serif}{1+2+\cdots+n}`)]),
    paragraph("series", [text("D  "), math("styled", String.raw`\htmlStyle{font-family:'Times New Roman', Times, 'STIX Two Math', serif}{1+2+\dots+n}`)]),
    paragraph("array", [math("border", String.raw`\htmlStyle{font-family:serif}{\begin{array}{c}7\\\hline 8\end{array}}`)]),
    paragraph("masked", [math("hidden", String.raw`\htmlStyle{font-family:serif}{9+\dots+\phantom{6262}}`)]),
  ];
  writeFileSync(file, JSON.stringify(doc));
  const result = await runCli(["local", "pdf", file, output], env);
  expect(result.output).toMatchObject({ ok: true, data: { pageCount: 1 } });
  expect(result.output.data).not.toHaveProperty("missingGlyphs");
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify(doc));
  const { pages } = await inspectPdf(readFileSync(output));
  // PDF.js maps some embedded serif fonts' centred ellipsis to U+2026.
  // Check every labelled row, including both operands and every plus sign.
  const printed = pdfText(pages).replaceAll("…", "⋯");
  expect(printed).not.toContain("htmlStyle");
  for (const label of ["A", "B", "C", "D"]) expect(printed).toContain(label + "1+2+⋯+n");
  expect(printed).toContain("78");
  expect(printed).toContain("9+⋯+");
  expect(printed).not.toContain("6262");

  // The numbers alone are not sufficient: a horizontal rule must separate them.
  const { image, textItems } = pages[0]!;
  const upper = textItems.find(item => item.str === "7")!;
  const lower = textItems.find(item => item.str === "8")!;
  let rule = false;
  for (let y = Math.ceil(upper.baselineY); y < lower.baselineY - lower.height * 0.7; y++) {
    const start = (y * image!.width + Math.ceil(upper.x)) * 4;
    const pixels = image!.rgba.subarray(start, start + Math.floor(upper.width) * 4);
    if (pixels.every((value, i) => i % 4 === 3 || value < 210)) rule = true;
  }
  expect(rule).toBe(true);
});

test("an answer book prints literal short answers like ordinary text and formulas like inline math", async () => {
  const file = path.join(directory, "answers.sigma");
  const doc = worksheet(1);
  doc.outputProfiles = { ...outputProfiles, answerBook: { onlySolutions: true, includeAnswers: true } };
  const answers = [
    { type: "text", expected: "25%増加" },
    { type: "text", expected: "I used to walk to school, but now I take the bus." },
    { type: "math", expected: "x^2=49" },
  ] as const;
  const render = async (profile: "answerBook" | "student", control = false) => {
    doc.content = answers.map((answer, i) => ({
      type: "problem", id: `problem_${i}`, tags: [], lead: [], hints: [],
      prompt: [paragraph(`question_${i}`, [text(`Question ${i + 1}`)])],
      answer: control ? undefined : answer,
      solution: control ? [paragraph(`control_${i}`, [
        answer.type === "math" ? math("formula", answer.expected) : text(answer.expected),
      ], { align: "center" })] : [],
    }));
    writeFileSync(file, JSON.stringify(doc));
    const out = path.join(directory, control ? "control" : profile);
    const result = await runCli(["local", "preview", file, "--output-profile", profile, "--pdf", `${out}.pdf`, "--png-dir", out], env);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true, data: { outputProfile: profile, pageCount: 1 } } });
    const { pages } = await inspectPdf(readFileSync(`${out}.pdf`), { renderPageIndices: [] });
    return { contents: pdfText(pages), image: readFileSync(path.join(out, "page-1.png")) };
  };
  const key = await render("answerBook");
  const control = await render("answerBook", true);
  // Compare the PNG as well: removing whitespace to compare PDF text alone masks lost word spacing.
  expect(key.image.equals(control.image)).toBe(true);
  expect(key.contents).toBe(control.contents);
  expect(key.contents).toContain("25%増加");
  expect(key.contents).toContain("Iusedtowalktoschool,butnowItakethebus.");
  const student = await render("student");
  expect(student.contents).toContain("Question3");
  expect(student.contents).not.toMatch(/25|増加|walk|49/u);
});

test("local check --paper locates a stranded heading in B5 page columns, not just layout sections", async () => {
  const file = path.join(directory, "b5-columns.sigma");
  const doc = b5FullWidthProblemMaterial();
  doc.pageLayout!.flow = { type: "columns", columnCount: 2, columnGapMm: 8 };
  const heading = { type: "heading" as const, level: 2 as const, id: "stranded", children: [text("解法")] };
  const body = paragraph("next", [text("右段・最初に微分する。")]);
  doc.content = [
    ...Array.from({ length: 24 }, (_, index) => paragraph(`q${index}`, [text(`左段・問題 ${index + 1}　増減を調べよ。`)])),
    heading, { ...body, pagination: { break: true } },
  ];
  const before = JSON.stringify(doc);
  writeFileSync(file, before);
  const args = ["local", "check", file, "--paper"];
  const failed = await runCli(args, env);
  expect(failed, JSON.stringify(failed.output)).toMatchObject({
    exitCode: 1, output: { ok: false, error: { code: "DOCUMENT_INVALID", nextAction: expect.stringContaining("見出しの前") }, data: {
      pageCount: 1, issues: [{ code: "orphan-heading", id: "stranded", page: 1, column: 1 }],
    } },
  });
  expect(readFileSync(file, "utf8")).toBe(before);

  // Move the break before the heading so the same body follows in the same column.
  doc.content.splice(-2, 2, { ...heading, pagination: { break: true } }, body);
  writeFileSync(file, JSON.stringify(doc));
  const repaired = await runCli(args, env);
  expect(repaired, JSON.stringify(repaired.output)).toMatchObject({
    exitCode: 0, output: { ok: true, data: { pageCount: 1, issues: [] } },
  });
});

test("local check --paper accepts automatic column breaks within one B5 text run", async () => {
  const file = path.join(directory, "automatic.sigma");
  const doc = b5FullWidthProblemMaterial();
  doc.pageLayout!.flow = { type: "columns", columnCount: 2, columnGapMm: 8 };
  doc.content = Array.from({ length: 40 }, (_, i) => paragraph(`run_${i + 1}`, [text(`問${i + 1}`)]));
  writeFileSync(file, JSON.stringify(doc));
  const check = await runCli(["local", "check", file, "--paper"], env);
  expect(check, JSON.stringify(check.output)).toMatchObject({
    exitCode: 0, output: { ok: true, data: { pageCount: 1, issues: [] } },
  });

  // Check the measured geometry too: simply ignoring overflow, losing the
  // second column or moving the text onto another page must not pass.
  server.access = "write";
  const fileId = server.share(doc);
  const draft = await saveDraft(fileId, "automatic", "確認");
  const preview = await runCli(["--profile", path.join(directory, "profile"), "preview", draft, "--inspect"], env);
  expect(preview.exitCode, JSON.stringify(preview.output)).toBe(0);
  const { inspection } = preview.output as unknown as { inspection: PrintInspection };
  const first = inspection.blocks.find(block => block.id === "run_1");
  const last = inspection.blocks.find(block => block.id === "run_40");
  expect(first).toMatchObject({ page: 1, column: { index: 1 } });
  expect(last).toMatchObject({ page: 1, column: { index: 2 } });
  // B5 body: (182 - 15 - 15 - 8) / 2 = 72 mm per lane; lane 2 begins at 95 mm.
  expect(last!.column!.width).toBeCloseTo(72 * 96 / 25.4, 0);
  expect(last!.rect.x).toBeGreaterThanOrEqual(95 * 96 / 25.4 - 1);
  expect(last!.rect.x + last!.rect.width).toBeLessThanOrEqual(167 * 96 / 25.4 + 1);
  expect(inspection.issues).toEqual([]);
  expect(server.approveRequests).toBe(0);
});

test("blocks that go on in the next column or page are not cut off, but what runs off the paper there still is", async ({}, testInfo) => {
  const file = path.join(directory, "continued.sigma");
  const doc = b5FullWidthProblemMaterial();
  doc.pageLayout!.flow = { type: "columns", columnCount: 2, columnGapMm: 8 };
  const long = (id: string, times: number, ...end: InlineNode[]) =>
    paragraph(id, [text("増減と極値を調べ、グラフの概形をかけ。".repeat(times)), ...end]);
  const lines = (name: string, count: number) => Array.from({ length: count }, (_, i) => paragraph(`${name}_${i}`, [text(`${name} ${i + 1}`)]));
  const run = async (name: string, ...end: InlineNode[]) => {
    writeFileSync(file, JSON.stringify({ ...doc, content: [
      // The space puts hidden lines of the next paragraph across the edge of the sheet.
      { ...long("before", 22), spaceAfterPx: 12 },
      // Its first lines end the first column, and the others begin the second one.
      long("next_column", 12, ...end),
      // Whole in the second column, unlike the run it belongs to.
      { type: "quote", id: "quote", blocks: lines("quote", 12) },
      long("next_page", 20),
      // The left column of this section goes on in the page's second column.
      { type: "layoutSection", id: "section", layout: { columnCount: 2, columnGapMm: 6, columnStartIds: ["left_0", "right_0"] },
        children: [...lines("left", 20), ...lines("right", 3)] },
    ] }));
    return {
      check: await runCli(["local", "check", file, "--paper"], env),
      preview: await runCli(["local", "preview", file, "--png-dir", testInfo.outputPath(name)], env),
    };
  };

  const correct = await run("correct");
  for (const result of [correct.check, correct.preview]) {
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true, data: { pageCount: 2, issues: [] } } });
  }

  // The same paragraph now ends, in the second column, with a formula that runs off the sheet.
  const wide = await run("wide", math("sum", Array.from({ length: 16 }, (_, i) => `a_{${i + 1}}`).join("+")));
  const clip = { code: "clip", id: "next_column", page: 1 };
  expect(wide.check, JSON.stringify(wide.check.output)).toMatchObject({
    exitCode: 1, output: { ok: false, data: { pageCount: 2, issues: [{ ...clip, code: "overflow" }, clip] } },
  });
  expect(wide.preview, JSON.stringify(wide.preview.output)).toMatchObject({
    exitCode: 1, output: { ok: false, data: { pageCount: 2, issues: [clip] } },
  });
});

test("update_page_layout prints the common header and numbers after the cover on three B5 pages", async () => {
  const file = path.join(directory, "numbered.sigma");
  const doc = worksheet(3);
  doc.metadata.title = "微分と接線";
  doc.content = ["表紙", "演習", "解答"].map((label, index) => paragraph("p" + index, [text(label)],
    index === 0 ? {} : { pagination: { break: true } }));
  writeFileSync(file, JSON.stringify(doc));
  const read = await runCli(["local", "read", file], env);
  expect(read.exitCode, JSON.stringify(read.output)).toBe(0);
  const input = JSON.stringify({
    expectedRevision: (read.output.data as { file: { revision: number } }).file.revision,
    preset: "B5", pageNumberStart: 0,
    header: { enabled: true, text: "講座　{title}", showOnFirstPage: false, align: "right" },
    footer: { enabled: true, text: "{page}/{total}", showOnFirstPage: false },
  });
  const edit = await runCli(["local", "call", file, "update_page_layout", "--input", input], env);
  expect(edit.exitCode, JSON.stringify(edit.output)).toBe(0);
  const output = path.join(directory, "numbered.pdf");
  const result = await runCli(["local", "pdf", file, output], env);
  expect(result.output, JSON.stringify(result.output)).toMatchObject({
    ok: true, data: { pageCount: 3, pageWidthMm: 182, pageHeightMm: 257 },
  });
  const { pages } = await inspectPdf(readFileSync(output));
  expect(pdfText([pages[0]])).toBe("表紙");
  for (const index of [1, 2]) {
    const printed = pdfText([pages[index]]);
    expect(printed).toContain("講座微分と接線");
    expect(printed).toContain(index + "/2");
    expect(printed).not.toMatch(/\{(?:title|page|total)\}/);
  }
});

test("a 360px flow preview applies the paper profile to both problem text and anchored figures", async () => {
  const doc = worksheet(1);
  const file = path.join(directory, "flow.sigma");
  // Unique inks let the test read the PNG itself, not the requested profile or pre-render text.
  const prompt = "#008000", solution = "#ff0000", promptFigure = "#0000ff", solutionFigure = "#ff00ff";
  const marker = (id: string, color: string) =>
    paragraph(id, [{ type: "text", text: id, color, fontSize: 16, marks: ["bold"] }]);
  doc.content = [{
    id: "exercise", type: "problem", tags: [], lead: [], hints: [],
    prompt: [marker("PROMPT_ONLY", prompt)], solution: [marker("SOLUTION_ONLY", solution)],
  }];
  const figure = (id: string, blockId: string, color: string): OverlayShape => ({
    type: "geo", id, x: 12, y: 72, anchor: { type: "block", blockId, dx: 12, dy: 42 },
    props: { geo: "rectangle", w: 90, h: 28, color, fillColor: color, fill: "solid", labelColor: color, size: "m", dash: "solid" },
  });
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [
    figure("prompt-image", "PROMPT_ONLY", promptFigure), figure("solution-image", "SOLUTION_ONLY", solutionFigure),
  ] } };
  const original = JSON.stringify(doc);
  writeFileSync(file, original);
  let revision: number | undefined;
  for (const profile of ["teacher", "student", "answerBook"]) {
    const pngDir = path.join(directory, profile);
    const result = await runCli(["local", "preview", file, "--flow-width", "360", "--png-dir", pngDir, "--output-profile", profile], env);
    const png = path.join(pngDir, "page-1.png");
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true, data: {
      flowWidth: 360, outputProfile: profile, file: { revision: revision ?? expect.any(Number) }, pngFiles: [png],
    } } });
    revision = (result.output.data!.file as { revision: number }).revision;
    const image = await loadImage(png);
    expect(image.width).toBe(360);
    const context = createCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const hasInk = (color: string) => {
      const rgb = parseInt(color.slice(1), 16);
      for (let i = 0; i < data.length; i += 4) {
        if (((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) === rgb && data[i + 3] === 255) return true;
      }
      return false;
    };
    for (const ink of [prompt, promptFigure]) expect(hasInk(ink), profile + ink).toBe(profile !== "answerBook");
    for (const ink of [solution, solutionFigure]) expect(hasInk(ink), profile + ink).toBe(profile !== "student");
  }
  expect(readFileSync(file, "utf8")).toBe(original);
});

test("a 30:70 local section prints the right column after 30% of the usable width and one gap", async () => {
  const file = path.join(directory, "columns.sigma");
  const pdfFile = path.join(directory, "columns.pdf");
  const doc = worksheet(1);
  doc.pageLayout!.marginsMm = { top: 18, bottom: 18, left: 17, right: 17 };
  doc.content = [paragraph("q", [text("発問")]), paragraph("note", [text("ノート")])];
  writeFileSync(file, JSON.stringify(doc));
  const opened = await runCli(["local", "read", file, "--full"], env);
  const input = { scope: "blocks", blockIds: ["q", "note"], columnCount: 2, columnGapMm: 8,
    columnWidths: [3000, 7000], expectedRevision: (opened.output.data!.file as { revision: number }).revision };
  const changed = await runCli(["local", "call", file, "update_column_layout", "--input", JSON.stringify(input)], env);
  expect(changed.output).toMatchObject({ ok: true });
  const result = await runCli(["local", "pdf", file, pdfFile], env);
  expect(result.output).toMatchObject({ ok: true, data: { pageCount: 1 } });
  const { pages } = await inspectPdf(readFileSync(pdfFile), { renderPageIndices: [] });
  const left = pages[0]!.textItems.find(item => item.str.includes("発"))!;
  const right = pages[0]!.textItems.find(item => item.str.includes("ノ"))!;
  expect(left).toBeDefined();
  expect(right).toBeDefined();
  const expectedMm = (210 - 2 * 17 - 8) * 0.3 + 8;
  const actualMm = (right.x - left.x) / (PT_PER_MM * PDF_TO_CSS_SCALE);
  expect(Math.abs(actualMm - expectedMm)).toBeLessThan(0.6);
  expect(Math.abs(right.baselineY - left.baselineY)).toBeLessThan(2);
});

/** Simulate committed remote edits between real, separate CLI invocations. */
function appendSharedLine(fileId: string, id: string, label: string) {
  const document = server.materials.get(fileId)!.document;
  const before = document.project();
  const next = { ...before, content: [...(before.content as ObjectValue[]), paragraph(id, [text(label)])] };
  document.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
}

test("shared PDF pins peer edits even after a self edit, and remembers only the successful version", async () => {
  const fileId = server.share(worksheet(1));
  const output = path.join(directory, "copy.pdf");
  const profile = ["--profile", path.join(directory, "profile")];
  const first = await pdf(fileId, output);
  expect(first.output).toMatchObject({ ok: true, data: { revisionCheckpointSaved: true } });
  const original = readFileSync(output);
  appendSharedLine(fileId, "peer", "変更した問題");
  server.pdfRevision!.lastOtherSeq = 2;
  appendSharedLine(fileId, "self", "見直した問題");
  const blocked = await pdf(fileId, output);
  expect(blocked).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "PDF_REVISION_CONFIRMATION_REQUIRED", retryable: false,
    details: { fileId, previousRevision: first.output.data!.revision, reason: "other_account" },
  } } });
  const details = blocked.output.error!.details as { currentRevision: number; confirmation: string };
  expect(details.currentRevision).not.toBe(first.output.data!.revision);
  expect(readFileSync(output).equals(original)).toBe(true);

  // An edit between the user's review and export invalidates that pin, even if ours.
  appendSharedLine(fileId, "self2", "確認後の変更");
  const stale = await runCli([...profile, "pdf", fileId, output, "--confirm-revision", details.confirmation], env);
  expect(stale).toMatchObject({ exitCode: 1, output: { error: {
    code: "PDF_REVISION_CHANGED", details: { reason: "stale_confirmation" },
  } } });
  expect(readFileSync(output).equals(original)).toBe(true);
  const next = stale.output.error!.details as { currentRevision: number; confirmation: string };
  const accepted = await runCli([...profile, "call", "export_pdf", "--input", JSON.stringify({
    fileId, outputPath: output, confirmRevision: next.confirmation, outputProfile: "student",
  })], env);
  expect(accepted.output, JSON.stringify(accepted.output)).toMatchObject({ ok: true, data: {
    revision: next.currentRevision, outputProfile: "student", revisionCheckpointSaved: true,
  } });
  const printed = pdfText((await inspectPdf(readFileSync(output), { renderPageIndices: [] })).pages);
  for (const line of ["変更した問題", "見直した問題", "確認後の変更"]) expect(printed).toContain(line);
  expect(printed).not.toContain("平方完成すると");

  // The watermark did not advance: only the same account made the next change.
  appendSharedLine(fileId, "self3", "本人の追記");
  const own = await pdf(fileId, output);
  expect(own.output).toMatchObject({ ok: true, data: { revisionCheckpointSaved: true } });
  expect(own.output.data!.revision).not.toBe(next.currentRevision);
  expect(pdfText((await inspectPdf(readFileSync(output), { renderPageIndices: [] })).pages)).toContain("本人の追記");
  server.pdfRevision!.lastOtherSeq = 6;
  appendSharedLine(fileId, "peer2", "別の追記");
  expect((await pdf(fileId, output)).output).toMatchObject({ ok: false, error: {
    code: "PDF_REVISION_CONFIRMATION_REQUIRED", details: { previousRevision: own.output.data!.revision },
  } });
  expect(server.approveRequests).toBe(0);
});

test("shared PDF rechecks the version after rendering and preserves the old PDF on a racing change", async () => {
  const fileId = server.share(worksheet(1));
  const out = path.join(directory, "out");
  mkdirSync(out);
  const output = path.join(out, "handout.pdf");
  writeFileSync(output, "existing PDF");
  let requests = 0;
  server.beforeSnapshot = () => {
    if (++requests === 2) {
      appendSharedLine(fileId, "concurrent-peer", "描画中の変更");
      server.pdfRevision!.lastOtherSeq = 1;
    }
  };
  const result = await pdf(fileId, output);
  expect(requests).toBe(2);
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "PDF_REVISION_CHANGED", retryable: false, details: {
      reason: "changed_during_export", renderingRevision: expect.any(Number), currentRevision: expect.any(Number),
    },
  } } });
  expect(readFileSync(output, "utf8")).toBe("existing PDF");
  expect(readdirSync(out)).toEqual(["handout.pdf"]);
  expect((await pdf(fileId, output)).output).toMatchObject({ ok: false, error: { code: "PDF_REVISION_CONFIRMATION_REQUIRED" } });
  expect(server.approveRequests).toBe(0);
});

test("shared PDF on an older server confirms one exact snapshot, not the next unknown change", async () => {
  server.pdfRevision = undefined;
  const fileId = server.share(worksheet(1));
  const output = path.join(directory, "legacy.pdf");
  const blocked = await pdf(fileId, output);
  expect(blocked.output).toMatchObject({ ok: false, error: {
    code: "PDF_REVISION_CONFIRMATION_REQUIRED", details: { reason: "history_unavailable" },
  } });
  expect(existsSync(output)).toBe(false);
  const details = blocked.output.error!.details as { currentRevision: number; confirmation: string };
  const accepted = await runCli(["--profile", path.join(directory, "profile"), "pdf", fileId, output,
    "--confirm-revision", details.confirmation, "--output-profile", "answerBook"], env);
  expect(accepted.output).toMatchObject({ ok: true, data: { revision: details.currentRevision, outputProfile: "answerBook" } });
  expect(pdfText((await inspectPdf(readFileSync(output), { renderPageIndices: [] })).pages)).toContain("平方完成すると");
  expect((await pdf(fileId, output)).output).toMatchObject({ ok: true, data: { revision: details.currentRevision } });
  appendSharedLine(fileId, "new", "不明な変更");
  expect((await pdf(fileId, output)).output).toMatchObject({ ok: false, error: {
    code: "PDF_REVISION_CONFIRMATION_REQUIRED", details: { previousRevision: details.currentRevision, reason: "history_unavailable" },
  } });
  expect(server.approveRequests).toBe(0);
});

test("readable text keeps its typeface and missing glyphs only warn on paper and PDF", async () => {
  const file = path.join(directory, "font.sigma");
  const output = path.join(directory, "font.pdf");
  const doc = worksheet(1);
  const long = 'Arial, "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Noto Sans CJK JP", "BIZ UDPGothic", "Yu Gothic", Meiryo, "IPA P Gothic", "Takao P Gothic", "Microsoft YaHei", sans-serif';
  expect(long.length).toBe(174);
  doc.content = [
    paragraph("serif", [{ type: "text", text: "ABC 123", fontFamily: "serif" }]),
    paragraph("long", [{ type: "text", text: "Arial chosen for this line", fontFamily: long }]),
    paragraph("repeat", [{ type: "text", text: "Known Arial line", fontFamily: 'Arial, "Arial", sans-serif' }]),
    paragraph("square", [text("□")]),
  ];
  writeFileSync(file, JSON.stringify(doc));
  const commands = [["check", file, "--paper"], ["pdf", file, output]];
  for (const args of commands) {
    const result = await runCli(["local", ...args], env);
    expect.soft(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true } });
    for (const list of ["missingGlyphs", "fontFallbacks"]) expect.soft(result.output.data).not.toHaveProperty(list);
  }

  doc.content.push(paragraph("unprintable", [text("字形なし\u{10FFFF}と\u{10FFFF}"), { type: "text", text: "\u{10FFFF}", marks: ["bold"] }], { pagination: { break: true } }));
  writeFileSync(file, JSON.stringify(doc));
  for (const args of commands) {
    const result = await runCli(["local", ...args], env);
    expect.soft(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true, data: {
      missingGlyphs: [{ character: "\u{10FFFF}", codePoint: "U+10FFFF", page: 2, id: "unprintable", count: 3 }],
    } } });
    expect(result.output.data?.warnings ?? []).toEqual([]);
  }
  expect((await inspectPdf(readFileSync(output))).pages).toHaveLength(2);
});

const fontMaterial = (name: string) => JSON.parse(readFileSync(path.join(__dirname, "font-materials", `${name}.sigma`), "utf8")) as SigmaDocument;
const pdfText = (pages: { textItems: { str: string }[] }[]) => pages.flatMap(page => page.textItems).map(item => item.str).join("").replace(/\s/gu, "");
const spoken = (blocks: SigmaDocument["content"]) => blocks
  .flatMap(block => block.type === "paragraph" || block.type === "heading" ? block.children : [])
  .map(node => node.type === "text" ? node.text : "").join("").replace(/\s/gu, "");

test("a teacher PDF reports omitted short answers without changing the student or teacher sheets", async () => {
  const doc = worksheet(1);
  doc.content = ["short", "solution", "both"].map(id => ({
    type: "problem", id, tags: [], lead: [], hints: [],
    prompt: [paragraph(id + "_prompt", [text("Question-" + id)])],
    answer: id === "solution" ? undefined : { type: "text", expected: "Answer-" + id },
    solution: id === "short" ? [] : [paragraph(id + "_solution", [text("Explanation-" + id)])],
  }));
  const expected = { count: 2, problemIds: ["short", "both"] };
  const file = path.join(directory, "drill.sigma");
  writeFileSync(file, JSON.stringify(doc));
  const render = async (profile: "teacher" | "student") => {
    const out = path.join(directory, profile);
    const result = await runCli(["local", "preview", file, "--output-profile", profile, "--pdf", `${out}.pdf`, "--png-dir", out], env);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true,
      data: { outputProfile: profile, pageCount: 1, file: { revision: expect.any(Number) } } } });
    const { pages } = await inspectPdf(readFileSync(`${out}.pdf`), { renderPageIndices: [] });
    const contents = pdfText(pages);
    for (const id of ["short", "solution", "both"]) expect(contents).toContain("Question-" + id);
    expect(contents).not.toContain("Answer-");
    return { data: result.output.data!, contents };
  };
  const teacher = await render("teacher");
  expect(teacher.data.omittedShortAnswers).toEqual(expected);
  expect(teacher.contents.match(/Explanation-/gu)).toHaveLength(2);
  const student = await render("student");
  expect(student.data).not.toHaveProperty("omittedShortAnswers");
  expect(student.data.file).toEqual(teacher.data.file);
  expect(student.contents).not.toContain("Explanation-");
  const shared = await pdf(server.share(doc), path.join(directory, "shared.pdf"));
  expect(shared.output).toMatchObject({ ok: true, data: {
    outputProfile: "teacher", revision: expect.any(Number), omittedShortAnswers: expected,
  } });
});

test("the bare Linux font fixture does not search extra directories from system fontconfig", () => {
  test.skip(process.platform !== "linux", "uses fontconfig");
  const bare = bareLinux();
  const files = execFileSync("fc-list", ["--format", "%{file}\\n"], { env: { ...process.env, ...bare }, encoding: "utf8" }).trim().split("\n");
  const liberation = execFileSync("fc-list", [":family=Liberation Sans", "file"], { encoding: "utf8" }).split(":")[0];
  expect(files).toContain(liberation);
  expect([...new Set(files.map(file => path.dirname(file)))]).toEqual([path.dirname(liberation)]);
});

/** The environment of a Linux that has only Liberation and the fonts in the test's own folder. */
function bareLinux() {
  const fonts = execFileSync("fc-list", [":family=Liberation Sans", "file"], { encoding: "utf8" }).split(":")[0];
  expect(fonts, "fonts-liberation, which Chromium's dependencies install").toContain("Liberation");
  const config = path.join(directory, "fonts.conf");
  // Keep system aliases (e.g. Arial → Liberation Sans), but discard any font
  // directories they registered: Latin Modern Math can otherwise supply ≦.
  const folders = "<reset-dirs/>" + [path.dirname(fonts), directory].map(folder => `<dir>${folder}</dir>`).join("");
  writeFileSync(config, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/conf.d</include>${folders}<cachedir>${path.join(directory, "fontcache")}</cachedir></fontconfig>`);
  return { ...env, FONTCONFIG_FILE: config };
}

test("native circled-list markers have ink in PDFs without a system symbol font", async ({}, testInfo) => {
  test.skip(process.platform !== "linux", "isolates host fonts with fontconfig");
  const file = testInfo.outputPath("circled.sigma");
  const bare = bareLinux();
  const make = (family: string): SigmaDocument => {
    const run = (value: string): InlineNode => ({ type: "text", text: value, fontFamily: family, fontSize: 12 });
    const list = (id: string, start: number, labels: string[], markerStyle: ListNode["markerStyle"] = "circled"): ListNode => ({
      type: "list", id, listType: "ordered", markerStyle, start,
      items: labels.map(label => ({ type: "listItem", id: label, children: [run(label)] })),
    });
    const first = list("main", 1, ["ItemOne", "ItemTwo", "ItemThree", "ItemFour", "ItemFive"]);
    first.items[2]!.nested = [list("nested", 20, ["ItemTwenty", "ItemTwentyOne"])];
    return {
      ...worksheet(1),
      docId: "doc_circled_marker_pdf",
      content: [
        paragraph("intro", [{ type: "text", text: "【検証】　①。", fontFamily: "serif", fontSize: 12 }]),
        first,
        list("tail", 49, ["ItemFortyNine", "ItemFifty", "ItemFiftyOne"]),
        list("paren", 2, ["ItemParen"], "paren"),
        list("decimal", 7, ["ItemDecimal"], "decimal"),
      ],
    };
  };
  const draw = async (name: string, family: string) => {
    const output = testInfo.outputPath(name + ".pdf");
    const source = JSON.stringify(make(family));
    writeFileSync(file, source);
    const result = await runCli(["local", "pdf", file, output], bare);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true, data: { pageCount: 1 } } });
    expect(readFileSync(file, "utf8")).toBe(source);
    const { pages } = await inspectPdf(readFileSync(output));
    return { page: pages[0]!, output: result.output.data! };
  };
  const candidate = await draw("circled", "serif");
  const labeled = candidate.page.textItems.filter(item => item.str.startsWith("Item"));
  const labels = ["ItemOne", "ItemTwo", "ItemThree", "ItemFour", "ItemFive", "ItemTwenty", "ItemTwentyOne", "ItemFortyNine", "ItemFifty"];
  const ordinals = ["①", "②", "③", "④", "⑤", "⑳", "㉑", "㊾", "㊿"];
  const findMarker = (label: string, ordinal: string) => {
    const body = labeled.find(item => item.str === label)!;
    expect(body, label).toBeDefined();
    return candidate.page.textItems.find(item => item.str.trim() === ordinal && item.x < body.x
      && Math.abs(item.baselineY - body.baselineY) < 3);
  };
  for (const [index, label] of labels.entries()) {
    const marker = findMarker(label, ordinals[index]!);
    expect(marker, label + " has its own ordinal").toBeDefined();
    // ToUnicode may claim a circled digit for a .notdef. Prove there is dark ink in the
    // left gutter around the marker, not just an extractable character or the body label.
    const image = candidate.page.image!;
    const left = Math.floor(marker!.x);
    const top = Math.floor(marker!.baselineY - marker!.height * .9);
    const right = Math.ceil(marker!.x + marker!.width);
    const bottom = Math.ceil(marker!.baselineY + marker!.height * .15);
    let inkPixels = 0;
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const offset = (y * image.width + x) * 4;
      if (image.rgba[offset]! < 160) inkPixels++;
    }
    expect(inkPixels, label + " visible marker").toBeGreaterThan(8);
  }
  expect(pdfText([candidate.page])).toContain("51ItemFiftyOne");
  expect(pdfText([candidate.page])).toContain("(2)ItemParen");
  expect(pdfText([candidate.page])).toContain("7.ItemDecimal");
  expect(candidate.output).not.toHaveProperty("missingGlyphs");
  const control = await draw("explicit-marker-fallback", 'serif, "Noto Sans Symbols", "Noto Serif JP"');
  const nonCircled = (page: typeof candidate.page) => pdfText([page]).replace(/[①-⑳㉑-㉟㊱-㊿\0\uFFFD]/gu, "");
  expect(nonCircled(candidate.page)).toBe(nonCircled(control.page));
  expect(candidate.page.widthPt).toBe(control.page.widthPt);
  expect(candidate.page.heightPt).toBe(control.page.heightPt);
  const actualImage = candidate.page.image!;
  const controlImage = control.page.image!;
  for (const label of labels) {
    const body = labeled.find(item => item.str === label)!;
    // PDF.js can fuse the visible marker and the following body text in one
    // text item. Compare the actual body pixels regardless of PDF text runs.
    const left = Math.floor(body.x);
    const right = Math.ceil(body.x + body.width) + 1;
    const top = Math.floor(body.baselineY - body.height * .9);
    const bottom = Math.ceil(body.baselineY + body.height * .2);
    for (let y = top; y < bottom; y++) {
      const row = (y * actualImage.width + left) * 4;
      const end = row + (right - left) * 4;
      expect(Buffer.from(actualImage.rgba.subarray(row, end)).equals(Buffer.from(controlImage.rgba.subarray(row, end))), label).toBe(true);
    }
  }
});

test("math negation survives a chosen typeface in PDF text and pixels", async ({}, testInfo) => {
  const file = testInfo.outputPath("negation.sigma");
  const output = testInfo.outputPath("negation.pdf");
  const times = (tex: string) => `\\htmlStyle{font-family:'Times New Roman', Times, 'STIX Two Math', serif}{${tex}}`;
  const doc = worksheet(1);
  doc.content = ["=", String.raw`\ne`, "1=-1", String.raw`1\ne -1`, String.raw`x\not\in A`].map((tex, i) => (
    paragraph(`p${i}`, [{ type: "mathInline", id: `m${i}`, display: "inline", tex: times(tex), fontSize: 32 }])
  ));
  writeFileSync(file, JSON.stringify(doc));
  const result = await runCli(["local", "pdf", file, output], env);
  expect(result.output).toMatchObject({ ok: true, data: { pageCount: 1 } });
  expect(result.output.data).not.toHaveProperty("missingGlyphs");
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify(doc));
  const { pages } = await inspectPdf(readFileSync(output));
  expect(pdfText(pages)).toContain("=≠1=−11≠−1x∉A");

  // A real slash crosses the gap between the two bars. Equal signs have
  // two separate bands of ink; the not-equal sign has one connected band.
  const { image, textItems } = pages[0]!;
  const bands = (symbol: string) => {
    const glyph = textItems.find(item => item.str === symbol)!;
    const left = Math.floor(glyph.x);
    const rows: boolean[] = [];
    for (let y = Math.floor(glyph.baselineY - glyph.height * .85); y < glyph.baselineY + glyph.height * .2; y++) {
      const start = (y * image!.width + left) * 4;
      rows.push(image!.rgba.subarray(start, start + Math.ceil(glyph.width) * 4).some(value => value < 160));
    }
    return rows.filter((ink, i) => ink && !rows[i - 1]).length;
  };
  expect(bands("=")).toBe(2);
  expect(bands("≠")).toBe(1);
});

test("an undrawable math negation stops export but remains inspectable", async ({}, testInfo) => {
  test.skip(process.platform !== "linux", "isolates host fonts with fontconfig");
  const bare = bareLinux();
  const file = testInfo.outputPath("missing-negation.sigma");
  const output = testInfo.outputPath("withheld.pdf");
  const doc = worksheet(1);
  // An unmatched private negation glyph in a non-math font cannot be composed.
  doc.content = [paragraph("lost", [math("m", "\\htmlStyle{font-family:serif}{\\text{\uE020}}")])];
  writeFileSync(file, JSON.stringify(doc));
  const report = await runCli(["local", "check", file, "--paper"], bare);
  expect(report.output).toMatchObject({ ok: true, data: { missingGlyphs: [{ id: "lost", codePoint: "U+E020" }] } });
  const result = await runCli(["local", "pdf", file, output], bare);
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "PDF_MATH_NEGATION_MISSING", retryable: false, message: expect.stringContaining("U+E020"),
  } } });
  expect(existsSync(output)).toBe(false);
});

test("a Linux without a Japanese font draws every character a bundled face has, and reports the rest", async () => {
  test.skip(process.platform !== "linux", "hides the host's fonts with fontconfig");
  const bare = bareLinux();
  const file = path.join(directory, "arial.sigma");
  const output = path.join(directory, "arial.pdf");
  const doc = fontMaterial("linux-arial");
  const draw = async () => {
    writeFileSync(file, JSON.stringify(doc));
    const result = await runCli(["local", "pdf", file, output], bare);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true } });
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(doc));
    const { pages } = await inspectPdf(readFileSync(output));
    expect(result.output.data).not.toHaveProperty("warnings");
    const { missingGlyphs, fontFallbacks } = result.output.data!;
    return { missingGlyphs, fontFallbacks, text: pdfText(pages), fonts: [...new Set(pages.flatMap(page => page.fonts.map(font => font.name)))] };
  };
  // A character drawn as a .notdef is U+0000 in the PDF's text.
  const arial = await draw();
  expect(arial.text).toBe(spoken(doc.content));
  expect(arial.missingGlyphs).toBeUndefined();
  expect(arial.fontFallbacks).toEqual([{ font: "Arial", fallback: "M PLUS 1p", id: "h", page: 1 }]);
  expect([...new Set(arial.fonts.map(name => name.split("-")[0]))].sort()).toEqual(["LiberationSans", "MPLUS1p"]);

  const sentence = "次の二次関数のグラフと最大値・最小値を調べよ。点Pが放物線y=x²上を動く。";
  const styled = (id: string, value: string, fontFamily?: string) => paragraph(id, [{ type: "text", text: value, ...(fontFamily ? { fontFamily } : {}) }]);
  doc.content = [
    styled("named", sentence, 'Arial, sans-serif, "M PLUS 1p"'),
    styled("courier", sentence, '"Courier New", Courier, monospace'),
    styled("mincho", "①②③の条件と\u3000≦≧を用いる。", '"Yu Mincho", serif'),
    // STIX Two Math has U+E000, but its meaning belongs to that face alone.
    styled("bullet", "\uF0B7項目\uE000", '"Helvetica Neue", Helvetica, Arial, sans-serif'),
    styled("default", "最小値\u4E10"),
  ];
  const mixed = await draw();
  expect(mixed.text).toBe(spoken(doc.content).replace(/[\uF0B7\uE000\u4E10]/gu, "\0"));
  expect(mixed.missingGlyphs).toEqual([
    { id: "bullet", page: 1, character: "\uF0B7", codePoint: "U+F0B7", count: 1 },
    { id: "bullet", page: 1, character: "\uE000", codePoint: "U+E000", count: 1 },
    { id: "default", page: 1, character: "\u4E10", codePoint: "U+4E10", count: 1 },
  ]);
  expect(mixed.fontFallbacks).toEqual([
    { font: "Arial", fallback: "M PLUS 1p", id: "named", page: 1 },
    { font: "Courier New", fallback: "M PLUS 1p", id: "courier", page: 1 },
    { font: "Yu Mincho", fallback: "Noto Serif JP", id: "mincho", page: 1 },
    { font: "Yu Mincho", fallback: "Noto Sans Symbols", id: "mincho", page: 1 },
    { font: "Yu Mincho", fallback: "STIX Two Math", id: "mincho", page: 1 },
    { font: "Helvetica Neue", fallback: "M PLUS 1p", id: "bullet", page: 1 },
  ]);
});

test("360px flow renders distinct Japanese glyphs and faces without host fonts", async () => {
  test.skip(process.platform !== "linux", "hides the host's fonts with fontconfig");
  const bare = bareLinux();
  const file = path.join(directory, "flow-fonts.sigma");
  const doc = worksheet(1);
  const render = async (name: string, value: string, fontFamily?: string) => {
    doc.content = [paragraph("line", [{ type: "text", text: value, ...(fontFamily ? { fontFamily } : {}) }])];
    const json = JSON.stringify(doc);
    writeFileSync(file, json);
    const pngDir = path.join(directory, name);
    const result = await runCli(["local", "preview", file, "--flow-width", "360", "--png-dir", pngDir], bare);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true, data: { flowWidth: 360, pageCount: 1 } } });
    expect(readFileSync(file, "utf8")).toBe(json);
    const image = await loadImage(readFileSync(path.join(pngDir, "page-1.png")));
    expect(image.width).toBe(360);
    const context = createCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  };
  // Compare the ink, not PNG bytes: ignore encoding and tiny antialiasing differences.
  const changedPixels = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
    let changed = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i += 4) {
      if (Math.abs((a[i] ?? 255) - (b[i] ?? 255)) > 32) changed++;
    }
    return changed;
  };
  // Equal-length all-Japanese lines render identically if either face falls back to boxes.
  const prompt = "自然数を求めよ";
  const other = "中央値を調べよ";
  const gothic = await render("gothic", prompt, '"M PLUS 1p", sans-serif');
  const mincho = await render("mincho", prompt, '"Noto Serif JP", serif');
  expect.soft(changedPixels(gothic, mincho), "changing only the face must change the pixels").toBeGreaterThan(50);
  expect.soft(changedPixels(gothic, await render("gothic-other", other, '"M PLUS 1p", sans-serif'))).toBeGreaterThan(50);
  expect.soft(changedPixels(mincho, await render("mincho-other", other, '"Noto Serif JP", serif'))).toBeGreaterThan(50);
  expect.soft(changedPixels(gothic, await render("default", prompt)), "unmarked body text uses the bundled Gothic face").toBe(0);
});

test("filling a character leaves the rest to the material's own fonts: a □ that looks like a missing glyph, and the end of a long list", async () => {
  test.skip(process.platform !== "linux", "installs a font with fontconfig");
  // A font that draws □ exactly as its .notdef, and the only one with U+E123.
  const glyph = (name: string, unicode: number | undefined, ...points: [number, number][]) => {
    const path = new opentype.Path();
    points.forEach(([x, y], index) => index ? path.lineTo(x, y) : path.moveTo(x, y));
    if (points.length) path.close();
    return new opentype.Glyph({ name, unicode, advanceWidth: 750, path });
  };
  const box: [number, number][] = [[80, 0], [80, 700], [670, 700], [670, 0]];
  writeFileSync(path.join(directory, "square.otf"), Buffer.from(new opentype.Font({
    familyName: "Sigma Test Square", styleName: "Regular", unitsPerEm: 1000, ascender: 880, descender: -120,
    glyphs: [glyph(".notdef", undefined, ...box), glyph("space", 0x20), glyph("A", 0x41, [60, 0], [375, 720], [690, 0]),
      glyph("square", 0x25A1, ...box), glyph("private", 0xE123, [60, 0], [60, 720], [690, 360])],
  }).toArrayBuffer()));
  const bare = bareLinux();
  const square = "'Sigma Test Square'";
  const longest = (first: string) => `${first},"${"Unknown ".padEnd(200 - `${first},"",`.length - square.length, "Z")}",${square}`;
  const long = longest("Arial");
  const numbers = longest('"Courier New"');
  for (const list of [long, numbers]) expect(list).toHaveLength(200);
  const styled = (value: string, fontFamily: string): InlineNode => ({ type: "text", text: value, fontFamily });
  const draw = async (second: string) => {
    const name = `own-${second.length}`;
    const doc = worksheet(1);
    doc.content = [
      paragraph("square", [styled("A□AAA", square)]), paragraph("tail", [styled("A\uE123A", long)]),
      // The renderer does not draw a longer list than these on a problem, its number or a figure.
      { type: "problem", id: "problem", tags: [], hints: [], solution: [], lead: [], prompt: [paragraph("prompt", [text("A\uE123A")])], fontFamily: long, numbering: { enabled: true, fontFamily: numbers } },
      // Fonts named like the copies: the one ahead of `long` was `_f1_0`.
      ...["_f1_0Extra", "_f1_0"].map(font => paragraph(font, [styled("iiiiWWWW1234", `${font}, monospace`)])),
      paragraph("figures", [styled("A", square)]),
      paragraph("second", [styled(second, square), styled(second, long), styled(second, numbers)], { pagination: { break: true } }),
    ];
    const cell = (index: number, children: InlineNode[]) => ({ id: `cell_${index}`, rowId: "row", columnId: `column_${index}`, content: [paragraph(`cell_text_${index}`, children)] });
    doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: "table", type: "tableShape", x: 0, y: 0, anchor: { type: "block", blockId: "figures", dx: 0, dy: 40 },
      props: { w: 240, h: 40, table: {
        version: 1, kind: "plain", columns: [0, 1].map(index => ({ id: `column_${index}`, width: { mode: "fixed", value: 120 } })),
        rows: [{ id: "row", height: { mode: "fixed", value: 40 } }], cells: [cell(0, [text("A\uE123A")]), cell(1, [styled("A\uE123A", long)])],
        grid: { borderColor: "#334155", borderWidth: 1 }, defaultCellStyle: { fontSize: 12, fontFamily: long },
      } },
    }] } };
    const file = path.join(directory, `${name}.sigma`);
    const images = path.join(directory, name);
    writeFileSync(file, JSON.stringify(doc));
    const result = await runCli(["local", "preview", file, "--pdf", `${images}.pdf`, "--png-dir", images], bare);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true } });
    const { pages } = await inspectPdf(readFileSync(`${images}.pdf`), { renderPageIndices: [] });
    expect(pages).toHaveLength(2);
    return { data: result.output.data!, text: pages.map(page => pdfText([page])), fonts: pages[0]!.fonts.map(font => font.name).sort(), image: readFileSync((result.output.data!.pngFiles as string[])[0]!) };
  };
  const readable = await draw("A");
  const filled = await draw("A日本語A");
  expect(readable.data).not.toHaveProperty("fontFallbacks");
  expect(filled.data.fontFallbacks).toEqual([
    { font: "Sigma Test Square", fallback: "M PLUS 1p", page: 2, id: "second" }, { font: "Arial", fallback: "M PLUS 1p", page: 2, id: "second" },
    { font: "Courier New", fallback: "M PLUS 1p", page: 2, id: "second" },
  ]);
  for (const { data } of [readable, filled]) expect(data).not.toHaveProperty("missingGlyphs");
  expect(filled.text[0]!.split("A\uE123A"), "body, problem and two cells").toHaveLength(5);
  expect(filled.text[1]).toBe("A日本語A".repeat(3));
  expect(filled.fonts).toEqual(readable.fonts);
  expect(filled.image.equals(readable.image), "the first page, pixel for pixel").toBe(true);
});

for (const [template, size, width, height] of [
  ["classroom-thirds", "A5", 148, 210],
  ["classroom-columns", "B4", 364, 257],
] as const) {
  test(`classroom handout: ${template} keeps native paper dimensions and reading order`, async () => {
    const file = path.join(directory, "授業.sigma");
    const pdfFile = path.join(directory, "授業.pdf");
    const created = await runCli(["local", "create", file, "--template", template, "--paper-size", size], env);
    expect(created.output).toMatchObject({ ok: true });
    const result = await runCli(["local", "pdf", file, pdfFile, "--output-profile", "student"], env);
    expect(result.output).toMatchObject({ ok: true, data: { pageCount: 1, pageWidthMm: width, pageHeightMm: height } });
    const { pages } = await inspectPdf(readFileSync(pdfFile), { renderPageIndices: [] });
    expect(pages).toHaveLength(1);
    const page = pages[0]!;
    expect(page.widthPt).toBeCloseTo(width * PT_PER_MM, 0);
    expect(page.heightPt).toBeCloseTo(height * PT_PER_MM, 0);
    const stacked = template === "classroom-thirds";
    const labels = ["見", "解", "検"].map(ch => page.textItems.find(item => item.str.includes(ch))!);
    for (const label of labels) expect(label).toBeDefined();
    const starts = labels.map(item => stacked ? item.baselineY : item.x);
    const cross = labels.map(item => stacked ? item.x : item.baselineY);
    expect(Math.max(...cross) - Math.min(...cross)).toBeLessThan(2);
    expect(starts[1] - starts[0]).toBeGreaterThan(100);
    expect(Math.abs((starts[2] - starts[1]) - (starts[1] - starts[0]))).toBeLessThan(3);
  });
}

test("classroom handout: long working rolls over instead of losing the last section", async () => {
  const file = path.join(directory, "演習.sigma");
  const pdfFile = path.join(directory, "演習.pdf");
  const created = await runCli(["local", "create", file, "--template", "classroom-thirds", "--paper-size", "A5"], env);
  expect(created.output).toMatchObject({ ok: true });
  const doc = JSON.parse(readFileSync(file, "utf8")) as SigmaDocument;
  const edit = {
    action: "update", targetId: doc.content[1].id,
    prompt: Array.from({ length: 24 }, (_, i) => ({
      type: "paragraph", runs: [`式 ${i + 1}　`, { type: "math", tex: "(x+1)^2+(x-1)^2=2x^2+2" }],
    })),
  };
  const expectedRevision = (created.output.data!.file as { revision: number }).revision;
  const edited = await runCli(["local", "call", file, "edit_problem", "--input", JSON.stringify({ expectedRevision, edit })], env);
  expect(edited.output, JSON.stringify(edited.output)).toMatchObject({ ok: true });
  const result = await runCli(["local", "pdf", file, pdfFile, "--output-profile", "student"], env);
  expect(result.output).toMatchObject({ ok: true });
  const { pages } = await inspectPdf(readFileSync(pdfFile), { renderPageIndices: [] });
  expect(pages.length).toBeGreaterThan(1);
  expect(result.output.data!.pageCount).toBe(pages.length);
  expect(pdfText(pages)).toContain("式24");
  expect(pdfText(pages.slice(1))).toContain("検算");
});

test("one character no face has changes neither the typeface nor the lines and pages of the rest", async () => {
  const file = path.join(directory, "one-missing.sigma");
  const output = path.join(directory, "one-missing.pdf");
  const draw = async (doc: SigmaDocument) => {
    writeFileSync(file, JSON.stringify(doc));
    const result = await runCli(["local", "pdf", file, output], env);
    expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 0, output: { ok: true } });
    const { pages } = await inspectPdf(readFileSync(output), { renderPageIndices: [] });
    const items = pages.map(page => page.textItems.filter(item => item.str.trim())
      .map(({ str, x, baselineY, width }) => ({ str, x, baselineY, width })));
    // The last line holds the character itself.
    const lastLine = Math.max(...items.at(-1)!.map(item => item.baselineY));
    const { missingGlyphs, fontFallbacks } = result.output.data!;
    return { missingGlyphs, fontFallbacks, fonts: new Set(pages.flatMap(page => page.fonts.map(font => font.name))), pages: items.map((page, index) => index < items.length - 1 ? page : page.filter(item => item.baselineY !== lastLine)) };
  };
  const doc = fontMaterial("mac-one-missing");
  const missing = await draw(doc);
  const readable = await draw(JSON.parse(JSON.stringify(doc).replaceAll("\uF0B7", "")) as SigmaDocument);
  expect(missing.pages).toEqual(readable.pages);
  expect(missing.fonts).toEqual(readable.fonts);
  expect(readable.missingGlyphs).toBeUndefined();
  expect(missing.missingGlyphs).toEqual([{ id: "bad", page: missing.pages.length, character: "\uF0B7", codePoint: "U+F0B7", count: 1 }]);
  expect(missing.fontFallbacks).toEqual(readable.fontFallbacks);
});

for (const pages of [10, 40]) {
  test(`speed: a ${pages}-page material prints in one command`, async ({}, testInfo) => {
    test.setTimeout(300_000);
    const fileId = server.share(worksheet(pages));
    const output = testInfo.outputPath(`speed-${pages}.pdf`);
    const result = await pdf(fileId, output);
    expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: { pageCount: pages } });
    const read = await inspectPdf(readFileSync(output), { renderPageIndices: [] });
    expect(read.pageCount).toBe(pages);
    expect(read.pages.at(-1)?.fullText).toContain(`第${pages}問`);
    const timing = { pages, platform: `${process.platform}-${process.arch}`, seconds: Number(result.seconds.toFixed(2)) };
    console.log(JSON.stringify(timing));
    writeFileSync(testInfo.outputPath("timing.json"), JSON.stringify(timing));
  });
}

test("without Chromium, the CLI names the command that installs it and exits 1", async () => {
  const fileId = server.share(b4TwoColumnMaterial());
  const empty = path.join(directory, "empty");
  const output = path.join(directory, "missing.pdf");
  const result = await pdf(fileId, output, {
    PATH: empty,
    HOME: empty,
    XDG_CACHE_HOME: empty,
    PLAYWRIGHT_BROWSERS_PATH: empty,
    PUPPETEER_CACHE_DIR: empty,
    SIGMA_CHROMIUM: "",
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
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

test("doctor and preflight verify real Chromium, bundled fonts, skills, and permissions on the built CLI", async () => {
  server.share(b4TwoColumnMaterial());
  const doctor = await runCli(["doctor", "--verify-chromium"], env);
  expect(doctor.exitCode, JSON.stringify(doctor.output)).toBe(0);
  expect(doctor.output).toMatchObject({
    ok: true,
    chromium: { available: true, verified: { ok: true } },
    pdfAssets: { available: true, fonts: { japaneseBundled: true, mathBundled: true } },
  });

  // Read-only token fails juku-math preflight with PERMISSION_DENIED.
  const denied = await runCli(["preflight", "--state-dir", path.join(directory, "state"), "--profile", "juku-math", "--json", "--non-interactive"], env);
  expect(denied.exitCode).toBe(1);
  expect(denied.output).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });

  // Write token passes juku-math preflight with real bundled fonts and real Chromium.
  server.access = "write";
  const passed = await runCli(["preflight", "--state-dir", path.join(directory, "state"), "--profile", "juku-math", "--json", "--non-interactive"], env);
  expect(passed.exitCode, JSON.stringify(passed.output)).toBe(0);
  expect(passed.output).toMatchObject({
    ok: true,
    profile: "juku-math",
    checks: {
      pdfRenderer: { ok: true, japaneseFontsReady: true, mathFontsReady: true },
      auth: { ok: true, canWrite: true, accessibleDocumentCount: 1 },
    },
  });
});

test("call --dry-run --draft-out and preview render PDF and PNGs with the real renderer without changing the shared revision", async ({}, testInfo) => {
  test.setTimeout(240_000);
  server.access = "write";
  const fileId = server.share(worksheet(1));
  const profileDir = path.join(directory, "profile");

  const readBefore = await runCli(["--profile", profileDir, "read", fileId], env);
  expect(readBefore.exitCode).toBe(0);
  const revisionBefore = (readBefore.output.data as { file: { revision: number } }).file.revision;

  const draftPath = path.join(directory, "draft.json");
  const editInput = JSON.stringify({
    fileId,
    expectedRevision: revisionBefore,
    targetId: "END_OF_DOCUMENT",
    content: { format: "markdown", markdown: "下書きプレビュー検品用の追加段落 $x^2 + 1$" },
  });
  const dryRun = await runCli(["--profile", profileDir, "call", "insert_content", "--input", editInput, "--dry-run", "--draft-out", draftPath], env);
  expect(dryRun.exitCode, JSON.stringify(dryRun.output)).toBe(0);
  expect(dryRun.output).toMatchObject({ ok: true, draftFile: draftPath });

  const previewPdf = testInfo.outputPath("draft-preview.pdf");
  const pngDir = path.join(directory, "preview-pngs");
  const preview = await runCli(["--profile", profileDir, "preview", draftPath, "--pdf", previewPdf, "--png-dir", pngDir], env);
  expect(preview.exitCode, JSON.stringify(preview.output)).toBe(0);
  expect(preview.output).toMatchObject({
    ok: true,
    previewGenerated: true,
    unchangedSharedRevision: true,
    fileId,
    baseRevision: revisionBefore,
    currentRevision: revisionBefore,
    revisionMatches: true,
    pageCount: 1,
    pdf: previewPdf,
    pngDir,
    pngFiles: [path.join(pngDir, "page-1.png")],
  });

  // Verify the rendered PDF contains the new draft text, and the PNG is valid.
  const pdfBytes = readFileSync(previewPdf);
  expect(pdfBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  const inspected = await inspectPdf(pdfBytes, { renderPageIndices: [] });
  expect(inspected.pageCount).toBe(1);
  expect(inspected.pages[0]?.fullText).toContain("下書きプレビュー検品用の追加段落");

  const pngBytes = readFileSync(path.join(pngDir, "page-1.png"));
  expect(pngBytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  // Shared revision on the server must remain completely unchanged.
  expect(server.approveRequests).toBe(0);
  const readAfter = await runCli(["--profile", profileDir, "read", fileId], env);
  expect((readAfter.output.data as { file: { revision: number } }).file.revision).toBe(revisionBefore);

  // Reusing a non-empty --png-dir is refused so stale page PNGs from an earlier preview cannot mix in.
  const reusePngDir = await runCli(["--profile", profileDir, "preview", draftPath, "--png-dir", pngDir], env);
  expect(reusePngDir).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "INVALID_OUTPUT" } } });

  // Even if the content hash stays the same, a newly reported peer edit must roll back both outputs.
  const unpublished = path.join(directory, "cancelled-pages");
  let reads = 0;
  server.beforeSnapshot = () => {
    if (++reads === 2) server.pdfRevision!.lastOtherSeq = 1;
  };
  const raced = await runCli(["--profile", profileDir, "preview", draftPath, "--pdf", previewPdf,
    "--png-dir", unpublished, "--allow-stale"], env);
  expect(raced).toMatchObject({ exitCode: 1, output: { error: { code: "PDF_REVISION_CHANGED" } } });
  expect(readFileSync(previewPdf).equals(pdfBytes)).toBe(true);
  expect(existsSync(unpublished)).toBe(false);
});

test("visual comparison uses the current shared snapshot and the dry-run draft without approval", async ({}, testInfo) => {
  test.setTimeout(240_000);
  server.access = "write";
  const fileId = server.share(worksheet(1));
  const draft = await saveDraft(fileId, "comparison", "平方完成の確認");
  const { baseRevision } = JSON.parse(readFileSync(draft, "utf8"));
  const pngDir = testInfo.outputPath("dry-run");
  const profile = path.join(directory, "profile");
  const pdfPath = testInfo.outputPath("proposed.pdf");
  const result = await runCli(["--profile", profile, "preview", draft, "--compare-with", "base", "--png-dir", pngDir, "--pdf", pdfPath], env);
  const image = path.join(pngDir, "diff-1.png");
  expect(result.output, JSON.stringify(result.output)).toMatchObject({
    ok: true, revisionMatches: true, unchangedSharedRevision: true, pngFiles: [image],
    comparison: {
      before: { pageCount: 1, revision: baseRevision }, after: { pageCount: 1, draftBaseRevision: baseRevision },
      changedPages: [1], addedPages: [], removedPages: [], pages: [{ kind: "modified", image }],
    },
  });
  const png = readFileSync(image);
  expect(png.readUInt32BE(16)).toBeGreaterThan(png.readUInt32BE(20)); // two A4 sheets side by side
  expect((await inspectPdf(readFileSync(pdfPath), { renderPageIndices: [] })).pages[0].fullText).toContain("平方完成の確認");
  expect(server.approveRequests).toBe(0);
  expect((await runCli(["--profile", profile, "read", fileId], env)).output).toMatchObject({ data: { file: { revision: baseRevision } } });
});

test("a review numbers the blocks of every page, then shows only what the next edit changed", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const doc = worksheet(2);
  const file = path.join(directory, "review.sigma"), root = testInfo.outputPath("review");
  const review = async () => (await runCli(["local", "preview", file, "--review", root], env)).output as {
    ok: boolean; data: { round: number; design: { notes: unknown[]; previousNotes?: number }; review: {
      sheet: string; marks: Array<{ page: number; id: string }>; pages: Array<{ kind: string; image?: string; diff?: string; changedIds?: string[] }>;
    } };
  };
  writeFileSync(file, JSON.stringify(doc));
  const first = await review();
  const at = (round: number, name: string) => path.join(root, `round-${round}`, name);
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true, data: { round: 1, review: { sheet: at(1, "sheet.png"), pages: [
    { page: 1, kind: "first", image: at(1, "page-1.png") }, { page: 2, kind: "first", image: at(1, "page-2.png") },
  ] } } });
  expect(first.data.review.marks).toEqual(expect.arrayContaining([expect.objectContaining({ page: 2, id: "speed_prompt_1" })]));
  const problem = doc.content[1];
  if (problem.type !== "problem") throw new Error("problem expected");
  problem.prompt[0] = paragraph("speed_prompt_1", [text("第2問　直した問題文。")]);
  writeFileSync(file, JSON.stringify(doc));
  const second = await review();
  expect(second, JSON.stringify(second)).toMatchObject({ ok: true, data: { round: 2, previousRound: 1,
    design: { previousNotes: first.data.design.notes.length }, review: { pages: [
      { page: 1, kind: "unchanged" },
      { page: 2, kind: "modified", image: at(2, "page-2.png"), diff: at(2, "diff-2.png"), changedIds: expect.arrayContaining(["speed_prompt_1"]) },
    ] } } });
  expect(second.data.review.pages[0]).not.toHaveProperty("image");
  expect(readdirSync(path.join(root, "round-2")).sort()).toEqual(["diff-2.png", "material.json", "page-2.png", "sheet.png"]);
});

test("a shared material is reviewed by its file ID without being changed", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const fileId = server.share(worksheet(1));
  const root = testInfo.outputPath("shared-review");
  const result = await runCli(["--profile", path.join(directory, "profile"), "preview", fileId, "--review", root], env);
  expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: {
    fileId, draft: false, round: 1, review: { pages: [{ kind: "first", image: path.join(root, "round-1", "page-1.png") }] },
  } });
  expect(server.approveRequests).toBe(0);
});

test("visual comparison locates frame padding and a moved graph, and skips the unchanged page", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const doc = worksheet(3);
  const problem = doc.content[0];
  if (problem.type !== "problem") throw new Error("problem expected");
  problem.frame = { enabled: true };
  const padding = { top: 8, right: 8, bottom: 8, left: 8 };
  problem.areaLayout = { prompt: { paddingPx: padding } };
  const anchor = { type: "block" as const, blockId: "speed_solution_2", dx: 0, dy: 8 };
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
    id: "quadratic", type: "graph2dShape", x: 0, y: 0, anchor,
    props: { w: 240, h: 190, spec: { ...createGraph2DSpecPreset("quadratic"), width: 240, height: 190 } },
  }] } };
  const before = path.join(directory, "before.sigma"), after = path.join(directory, "after.sigma");
  writeFileSync(before, JSON.stringify(doc));
  padding.left += 14;
  anchor.dx += 24;
  writeFileSync(after, JSON.stringify(doc));
  const pngDir = testInfo.outputPath("two-changes");
  const compare = ["local", "preview", after, "--compare-with", before, "--png-dir", pngDir];
  const result = await runCli(compare, env);
  const includes = (id: string) => expect.arrayContaining([expect.objectContaining({
    targetIds: expect.arrayContaining([id]), top: expect.any(Number), width: expect.any(Number),
  })]);
  expect(result.output, JSON.stringify(result.output)).toMatchObject({ ok: true, data: {
    pngFiles: [path.join(pngDir, "diff-1.png"), path.join(pngDir, "diff-3.png")],
    comparison: { changedPages: [1, 3], pages: [
      { kind: "modified", regions: includes("speed_problem_0") },
      { kind: "unchanged", regions: [] },
      { kind: "modified", regions: includes("quadratic") },
    ] },
  } });
  expect((await runCli(compare, env)).output).toMatchObject({ ok: false, error: { code: "INVALID_OUTPUT" } });
});

test("visual comparison pairs the same problem across a middle page break in either direction", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const doc = worksheet(3);
  // The moved problem can legitimately have different pixels (its number and subpixel rounding
  // of fractional rules). Give its prompt a deterministic edit and require that exact target.
  const two = path.join(directory, "two.sigma"), three = path.join(directory, "three.sigma");
  writeFileSync(three, JSON.stringify(doc));
  doc.content.splice(1, 1);
  const last = doc.content[1];
  if (last.type !== "problem") throw new Error("problem expected");
  last.prompt[0] = paragraph("speed_prompt_2", [text("第2問　次の関数の最小値を平方完成で求めよ。")]);
  writeFileSync(two, JSON.stringify(doc));
  const compare = async (from: string, to: string, dir: string) =>
    (await runCli(["local", "preview", to, "--compare-with", from, "--png-dir", testInfo.outputPath(dir), "--output-profile", "student"], env)).output;
  const promptRegion = expect.arrayContaining([expect.objectContaining({
    targetIds: expect.arrayContaining(["speed_problem_2", "speed_prompt_2"]),
  })]);
  const forward = await compare(two, three, "insert");
  expect(forward, JSON.stringify(forward)).toMatchObject({ ok: true, data: { comparison: {
    outputProfile: "student", addedPages: [2], removedPages: [], changedPages: [3], pages: [
      { beforePage: 1, afterPage: 1, kind: "unchanged" },
      { beforePage: null, afterPage: 2, kind: "added" },
      { beforePage: 2, afterPage: 3, kind: "modified", regions: promptRegion },
    ],
  } } });
  const backward = await compare(three, two, "remove");
  expect(backward, JSON.stringify(backward)).toMatchObject({ ok: true, data: { comparison: {
    addedPages: [], removedPages: [2], changedPages: [2], pages: [
      { beforePage: 1, afterPage: 1, kind: "unchanged" },
      { beforePage: 2, afterPage: null, kind: "removed" },
      { beforePage: 3, afterPage: 2, kind: "modified", regions: promptRegion },
    ],
  } } });
});

test("two previews into the same new PNG folder at once: one succeeds, and the folder holds only its pages", async () => {
  test.setTimeout(240_000);
  server.access = "write";
  const profileDir = path.join(directory, "profile");
  const drafts: string[] = [];
  for (const pages of [2, 1]) {
    const fileId = server.share(worksheet(pages));
    const read = await runCli(["--profile", profileDir, "read", fileId], env);
    expect(read.exitCode).toBe(0);
    const draftPath = path.join(directory, `draft-${pages}-pages.json`);
    const dryRun = await runCli(["--profile", profileDir, "call", "insert_content", "--input", JSON.stringify({
      fileId,
      expectedRevision: (read.output.data as { file: { revision: number } }).file.revision,
      targetId: "END_OF_DOCUMENT",
      content: { format: "markdown", markdown: `${pages}ページの下書き` },
    }), "--dry-run", "--draft-out", draftPath], env);
    expect(dryRun.exitCode, JSON.stringify(dryRun.output)).toBe(0);
    drafts.push(draftPath);
  }

  const pngDir = path.join(directory, "shared-pngs");
  const results = await Promise.all(drafts.map((draftPath) => runCli(["--profile", profileDir, "preview", draftPath, "--png-dir", pngDir], env)));
  const succeeded = results.filter((result) => result.exitCode === 0);
  expect(succeeded, JSON.stringify(results.map((result) => result.output))).toHaveLength(1);
  expect(results.find((result) => result.exitCode !== 0)).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "INVALID_OUTPUT" } } });
  const winner = succeeded[0]!.output as unknown as { pageCount: number; pngFiles: string[] };
  expect(winner.pngFiles).toHaveLength(winner.pageCount);
  expect(readdirSync(pngDir).sort()).toEqual(winner.pngFiles.map((file) => path.basename(file)).sort());

  // A PDF asked for inside the (empty) PNG folder is written after the pages, not counted as another export's file.
  const together = path.join(directory, "together");
  mkdirSync(together);
  const both = await runCli(["--profile", profileDir, "preview", drafts[1]!, "--pdf", path.join(together, "preview.pdf"), "--png-dir", together], env);
  expect(both.exitCode, JSON.stringify(both.output)).toBe(0);
  expect(readdirSync(together).sort()).toEqual(["page-1.png", "preview.pdf"]);
});

test("a PDF that cannot be saved leaves no page images, and the same preview succeeds once it can", async () => {
  test.skip(process.getuid?.() === 0, "root can write into a read-only folder");
  test.setTimeout(240_000);
  server.access = "write";
  const profileDir = path.join(directory, "profile");
  const fileId = server.share(worksheet(1));
  const read = await runCli(["--profile", profileDir, "read", fileId], env);
  expect(read.exitCode).toBe(0);
  const draftPath = path.join(directory, "retry-draft.json");
  const dryRun = await runCli(["--profile", profileDir, "call", "insert_content", "--input", JSON.stringify({
    fileId,
    expectedRevision: (read.output.data as { file: { revision: number } }).file.revision,
    targetId: "END_OF_DOCUMENT",
    content: { format: "markdown", markdown: "保存先を直して再試行" },
  }), "--dry-run", "--draft-out", draftPath], env);
  expect(dryRun.exitCode, JSON.stringify(dryRun.output)).toBe(0);

  const locked = path.join(directory, "locked");
  mkdirSync(locked);
  const pngDir = path.join(directory, "retry-pngs");
  const preview = ["--profile", profileDir, "preview", draftPath, "--pdf", path.join(locked, "preview.pdf"), "--png-dir", pngDir];
  chmodSync(locked, 0o555);
  try {
    const failed = await runCli(preview, env);
    expect(failed).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "INVALID_OUTPUT", message: expect.stringContaining("PDF") } } });
    expect(existsSync(pngDir), "the PNG folder is as it was before the command").toBe(false);
    expect(readdirSync(locked)).toEqual([]);
  } finally {
    chmodSync(locked, 0o755);
  }

  const retried = await runCli(preview, env);
  expect(retried.exitCode, JSON.stringify(retried.output)).toBe(0);
  expect(retried.output).toMatchObject({ ok: true, pageCount: 1, pdf: path.join(locked, "preview.pdf"), pngFiles: [path.join(pngDir, "page-1.png")] });
  expect(readdirSync(pngDir)).toEqual(["page-1.png"]);
  expect(readdirSync(locked)).toEqual(["preview.pdf"]);
});

test("PNG-only preview refuses a material with an unavailable image just like PDF does", async () => {
  test.setTimeout(240_000);
  server.access = "write";
  const fileId = server.share(parityProbeMaterial(), { untyped: true });
  const profileDir = path.join(directory, "profile");
  const readBefore = await runCli(["--profile", profileDir, "read", fileId], env);
  expect(readBefore.exitCode).toBe(0);
  const revisionBefore = (readBefore.output.data as { file: { revision: number } }).file.revision;

  const draftPath = path.join(directory, "untyped-draft.json");
  const editInput = JSON.stringify({
    fileId,
    expectedRevision: revisionBefore,
    targetId: "END_OF_DOCUMENT",
    content: { format: "markdown", markdown: "画像欠落の確認" },
  });
  const dryRun = await runCli(["--profile", profileDir, "call", "insert_content", "--input", editInput, "--dry-run", "--draft-out", draftPath], env);
  expect(dryRun.exitCode, JSON.stringify(dryRun.output)).toBe(0);

  const pngDir = path.join(directory, "missing-image-pngs");
  const preview = await runCli(["--profile", profileDir, "preview", draftPath, "--png-dir", pngDir], env);
  expect(preview).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "PDF_IMAGE_UNAVAILABLE", retryable: false } },
  });
  expect(existsSync(pngDir)).toBe(false);
});

/** A draft of `fileId` saved by `call --dry-run --draft-out`, for `preview`. */
async function saveDraft(fileId: string, name: string, markdown: string): Promise<string> {
  const profileDir = path.join(directory, "profile");
  const read = await runCli(["--profile", profileDir, "read", fileId], env);
  expect(read.exitCode, JSON.stringify(read.output)).toBe(0);
  const draftPath = path.join(directory, `${name}.json`);
  const dryRun = await runCli(["--profile", profileDir, "call", "insert_content", "--input", JSON.stringify({
    fileId,
    expectedRevision: (read.output.data as { file: { revision: number } }).file.revision,
    targetId: "END_OF_DOCUMENT",
    content: { format: "markdown", markdown },
  }), "--dry-run", "--draft-out", draftPath], env);
  expect(dryRun.exitCode, JSON.stringify(dryRun.output)).toBe(0);
  return draftPath;
}

test("preview --inspect reports measured geometry for a full-width B5 problem with a local two-column explanation without changing the shared material", async ({}, testInfo) => {
  test.setTimeout(240_000);
  server.access = "write";
  const fileId = server.share(b5FullWidthProblemMaterial());
  const shared = server.materials.get(fileId)!;
  const sharedBytesBefore = Buffer.from(shared.document.snapshot());
  const profileDir = path.join(directory, "profile");
  const readBefore = await runCli(["--profile", profileDir, "read", fileId], env);
  expect(readBefore.exitCode, JSON.stringify(readBefore.output)).toBe(0);
  const revisionBefore = (readBefore.output.data as { file: { revision: number } }).file.revision;

  const draftPath = await saveDraft(fileId, "b5-inspect-draft", "平方完成の手順を整理する。");
  const previewPdf = testInfo.outputPath("b5-inspect.pdf");
  const pngDir = path.join(directory, "b5-inspect-pngs");
  const preview = await runCli(["--profile", profileDir, "preview", draftPath, "--inspect", "--pdf", previewPdf, "--png-dir", pngDir], env);
  expect(preview.exitCode, JSON.stringify(preview.output)).toBe(0);
  const output = preview.output as unknown as {
    ok: boolean; previewGenerated: boolean; unchangedSharedRevision: boolean; fileId: string;
    currentRevision: number; revisionMatches: boolean; pageCount: number; pageWidthMm: number; pageHeightMm: number;
    pdf: string; pngDir: string; pngFiles: string[]; inspection: PrintInspection;
  };
  expect(output).toMatchObject({
    ok: true, previewGenerated: true, unchangedSharedRevision: true, fileId,
    currentRevision: revisionBefore, revisionMatches: true, pdf: previewPdf, pngDir,
  });
  expect(output.inspection).toMatchObject({
    coordinateSystem: "page-relative-css-px", revision: revisionBefore, pageCount: output.pageCount,
  });
  expect(output.pageCount).toBeGreaterThanOrEqual(1);

  const blockOf = (id: string) => {
    const block = output.inspection.blocks.find((candidate) => candidate.id === id);
    expect(block, `inspection block ${id}`).toBeDefined();
    return block!;
  };
  // The paged surface marks a problem's areas with data-problem-id, not data-sigma-doc-id, so the
  // inspection measures the problem through the paragraphs inside it: here its prompt.
  const problem = blockOf("b5_prompt");
  const explanation = blockOf("b5_explanation");
  const left = blockOf("b5_left_0");
  const right = blockOf("b5_right_0");
  const pageWidthPx = output.pageWidthMm * 96 / 25.4;
  const pageHeightPx = output.pageHeightMm * 96 / 25.4;
  for (const block of [problem, explanation, left, right]) {
    expect(block.page).toBeGreaterThanOrEqual(1);
    expect(block.page).toBeLessThanOrEqual(output.pageCount);
    expect(block.rect.width).toBeGreaterThan(0);
    expect(block.rect.height).toBeGreaterThan(0);
    expect(block.rect.x).toBeGreaterThanOrEqual(0);
    expect(block.rect.y).toBeGreaterThanOrEqual(0);
    expect(block.rect.x + block.rect.width).toBeLessThanOrEqual(pageWidthPx + 0.5);
    expect(block.rect.y + block.rect.height).toBeLessThanOrEqual(pageHeightPx + 0.5);
  }
  // On a one-column page the top-level blocks sit in no column element, so their column is null;
  // only the blocks inside the local two-column explanation carry a column index.
  expect(problem.column?.index ?? 1).toBe(1);
  expect(explanation.column?.index ?? 1).toBe(1);
  expect(left.column).toMatchObject({ index: 1 });
  expect(right.column).toMatchObject({ index: 2 });
  expect(left.column?.width).toBeGreaterThanOrEqual(left.rect.width - 0.5);
  expect(right.column?.width).toBeGreaterThanOrEqual(right.rect.width - 0.5);
  // The prompt sits inside the problem area, a few px in from the page body, so the full-width
  // problem and the explanation line up within a small margin rather than to the pixel.
  expect(Math.abs(problem.rect.x - explanation.rect.x)).toBeLessThanOrEqual(6);
  expect(problem.rect.width).toBeGreaterThanOrEqual(explanation.rect.width - 12);
  expect(problem.rect.width).toBeGreaterThan(left.rect.width * 1.5);
  expect(Math.abs(left.rect.width - right.rect.width)).toBeLessThanOrEqual(1);
  expect(right.rect.x).toBeGreaterThanOrEqual(left.rect.x + left.rect.width);
  expect(left.rect.x).toBeGreaterThanOrEqual(explanation.rect.x - 0.5);
  expect(right.rect.x + right.rect.width).toBeLessThanOrEqual(explanation.rect.x + explanation.rect.width + 0.5);
  expect(left.page).toBe(right.page);

  const pdfBytes = readFileSync(previewPdf);
  expect(pdfBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  const pdf = await inspectPdf(pdfBytes, { renderPageIndices: [] });
  expect(pdf.pageCount).toBe(output.pageCount);
  expect(output.pngFiles).toHaveLength(output.pageCount);
  expect(readdirSync(pngDir).sort()).toEqual(output.pngFiles.map((file) => path.basename(file)).sort());
  for (const file of output.pngFiles) {
    expect(readFileSync(file).subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  expect(pdf.pages[left.page - 1]?.fullText).toContain("左の段：頂点を求める。");
  expect(pdf.pages[right.page - 1]?.fullText).toContain("右の段：解の公式を使う。");

  expect(server.approveRequests).toBe(0);
  expect(Buffer.from(shared.document.snapshot()).equals(sharedBytesBefore), "shared document bytes").toBe(true);
  const readAfter = await runCli(["--profile", profileDir, "read", fileId], env);
  expect(readAfter.exitCode, JSON.stringify(readAfter.output)).toBe(0);
  expect((readAfter.output.data as { file: { revision: number } }).file.revision).toBe(revisionBefore);
});

/**
 * Loaded into the CLI with `--require`: holds it right after the first `fs.promises` call named by
 * SIGMA_TEST_HOLD ("<method> <regexp of the path it wrote>") until SIGINT or SIGTERM comes, as if the
 * signal had come at that moment. A CLI with no handler of its own is then ended by the signal.
 */
const HOLD_SCRIPT = `
const { promises } = require("node:fs");
const spec = process.env.SIGMA_TEST_HOLD;
const method = spec.slice(0, spec.indexOf(" "));
const pattern = new RegExp(spec.slice(spec.indexOf(" ") + 1));
const original = promises[method];
let held = false;
promises[method] = async function (...args) {
  const result = await original.apply(this, args);
  const written = String(method === "link" || method === "rename" ? args[1] : args[0]);
  if (!held && pattern.test(written)) {
    held = true;
    await new Promise((resolve) => {
      const release = (signal) => {
        process.off("SIGINT", release);
        process.off("SIGTERM", release);
        if (!process.listenerCount(signal)) process.kill(process.pid, signal);
        resolve();
      };
      process.on("SIGINT", release);
      process.on("SIGTERM", release);
      process.stderr.write("SIGMA_TEST_HOLD " + written + "\\n");
    });
  }
  return result;
};
`;

/** Starts the CLI; `held` resolves once a SIGMA_TEST_HOLD hold (`HOLD_SCRIPT`) is reached. */
function startCli(args: string[], options: { hold?: string; env?: Record<string, string>; detached?: boolean } = {}) {
  const hold = path.join(directory, "hold.cjs");
  if (options.hold && !existsSync(hold)) writeFileSync(hold, HOLD_SCRIPT);
  const child = spawn(process.execPath, [...(options.hold ? ["--require", hold] : []), CLI, ...args], {
    detached: options.detached,
    env: { ...env, ...options.env, ...(options.hold ? { SIGMA_TEST_HOLD: options.hold } : {}) } as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  const held = new Promise<void>((resolve, reject) => {
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.includes("SIGMA_TEST_HOLD ")) resolve();
    });
    child.once("close", () => reject(new Error(`the CLI ended before the hold\n${stdout}\n${stderr}`)));
  });
  held.catch(() => undefined);
  const ended = once(child, "close").then(([exitCode, signal]) => {
    let output: CliOutput | undefined;
    try { output = JSON.parse(stdout) as CliOutput; } catch { output = undefined; }
    return { exitCode: exitCode as number | null, signal: signal as NodeJS.Signals | null, output, stderr };
  });
  return { child, held, ended };
}

test("a PDF saves next to a file named like another run's temporary one, and under long, Japanese and spaced names", async () => {
  test.setTimeout(300_000);
  server.access = "write";
  const profileDir = path.join(directory, "profile");
  const fileId = server.share(worksheet(1));
  const draftPath = await saveDraft(fileId, "names-draft", "名前の確認");

  // The name 100b8da6 gave its temporary PDF: a file someone has there keeps what it holds.
  const beside = path.join(directory, "beside");
  mkdirSync(beside);
  const run = startCli(["--profile", profileDir, "pdf", fileId, path.join(beside, "preview.pdf")]);
  const neighbour = `.sigma-pending-${run.child.pid}-preview.pdf`;
  writeFileSync(path.join(beside, neighbour), "someone else's file");
  const besideResult = await run.ended;
  expect(besideResult.exitCode, JSON.stringify(besideResult.output)).toBe(0);
  expect(readdirSync(beside).sort()).toEqual([neighbour, "preview.pdf"]);
  expect(readFileSync(path.join(beside, neighbour), "utf8")).toBe("someone else's file");

  // 240 bytes, 238 bytes of Japanese, and spaces: each saves with both commands, and nothing else stays.
  const names = [`${"a".repeat(236)}.pdf`, `${"検".repeat(78)}.pdf`, "第 1 回 検品 プレビュー.pdf"];
  for (const command of ["pdf", "preview"] as const) {
    const folder = path.join(directory, command);
    mkdirSync(folder);
    for (const name of names) {
      const output = path.join(folder, name);
      const result = command === "pdf"
        ? await pdf(fileId, output)
        : await runCli(["--profile", profileDir, "preview", draftPath, "--pdf", output], env);
      expect(result.exitCode, `${command} ${Buffer.byteLength(name)} bytes: ${JSON.stringify(result.output)}`).toBe(0);
      expect(readFileSync(output).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    }
    expect(readdirSync(folder).sort()).toEqual([...names].sort());
  }
});

test("a PDF written where a link is leaves the file the link points to as it was", async () => {
  test.setTimeout(240_000);
  const fileId = server.share(worksheet(1));
  const elsewhere = path.join(directory, "elsewhere");
  const out = path.join(directory, "out");
  mkdirSync(elsewhere);
  mkdirSync(out);
  // A link named like a PDF to a material in another folder, and a link to nothing.
  const lesson = path.join(elsewhere, "lesson.sigma");
  writeFileSync(lesson, "the material itself");
  symlinkSync(lesson, path.join(out, "lesson.pdf"));
  symlinkSync(path.join(elsewhere, "missing.sigma"), path.join(out, "gone.pdf"));
  for (const name of ["lesson.pdf", "gone.pdf"]) {
    const result = await pdf(fileId, path.join(out, name));
    expect(result.exitCode, JSON.stringify(result.output)).toBe(0);
    expect(readFileSync(path.join(out, name)).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  }
  expect(readFileSync(lesson, "utf8")).toBe("the material itself");
  expect(readdirSync(elsewhere)).toEqual(["lesson.sigma"]);
  expect(readdirSync(out).sort()).toEqual(["gone.pdf", "lesson.pdf"]);
});

test("Ctrl-C while Chromium starts and does not answer ends the run in seconds, with Chromium and its profile gone", async () => {
  test.setTimeout(120_000);
  const fileId = server.share(worksheet(1));
  const tmp = path.join(directory, "tmp");
  mkdirSync(tmp);
  // Starts, never answers on the CDP pipe, and ignores SIGTERM: only SIGKILL ends it.
  const pidFile = path.join(directory, "silent-chromium.pid");
  const silent = path.join(directory, "silent-chromium");
  writeFileSync(silent, `#!/bin/sh\ntrap '' TERM\necho $$ > ${JSON.stringify(pidFile)}\nexec /bin/sleep 600\n`);
  chmodSync(silent, 0o755);
  const output = path.join(directory, "silent.pdf");
  const run = startCli(["--profile", path.join(directory, "profile"), "pdf", fileId, output], { env: { SIGMA_CHROMIUM: silent, TMPDIR: tmp } });
  await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", { timeout: 60_000 }).toBe(true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  const started = performance.now();
  run.child.kill("SIGINT");
  const stopped = await run.ended;
  const seconds = (performance.now() - started) / 1000;
  expect(stopped, stopped.stderr).toMatchObject({ exitCode: 130, signal: null, output: { ok: false, error: { code: "INTERRUPTED", retryable: true } } });
  expect(seconds, "from Ctrl-C to the end").toBeLessThan(5);
  await expect.poll(() => isRunning(pid), { timeout: 1_000, message: "the stand-in Chromium is gone" }).toBe(false);
  expect(readdirSync(tmp).filter((name) => name.startsWith("sigma-pdf-"))).toEqual([]);
  expect(existsSync(output)).toBe(false);
});

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * A launcher script for `SIGMA_CHROMIUM` that starts the browser without exec and waits for it. The script
 * and browser ignore SIGTERM, and the browser never answers or ends by itself.
 */
function chromiumLaunchedWithoutExec(): { launcher: string; started: () => boolean; pids: () => number[] } {
  const scriptPidFile = path.join(directory, "launcher.pid");
  const browserPidFile = path.join(directory, "launched-browser.pid");
  const browser = path.join(directory, "launched-browser.cjs");
  writeFileSync(browser, `process.on("SIGTERM", () => undefined);
require("node:fs").writeFileSync(${JSON.stringify(browserPidFile)}, String(process.pid));
setInterval(() => undefined, 60_000);
`);
  const launcher = path.join(directory, "launcher-chromium");
  writeFileSync(launcher, `#!/bin/sh\ntrap '' TERM\necho $$ > ${JSON.stringify(scriptPidFile)}\n${JSON.stringify(process.execPath)} ${JSON.stringify(browser)} "$@"\nexit $?\n`);
  chmodSync(launcher, 0o755);
  return {
    launcher,
    started: () => existsSync(browserPidFile) && readFileSync(browserPidFile, "utf8").trim() !== "",
    pids: () => [Number(readFileSync(scriptPidFile, "utf8")), Number(readFileSync(browserPidFile, "utf8"))],
  };
}

/** `ended`, or undefined if the CLI has not ended within `ms`. */
async function endedWithin<T>(ended: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([ended, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

test("Ctrl-C while a launcher script that starts Chromium without exec waits for it ends the run in seconds, with the script, its browser and the profile gone", async () => {
  test.setTimeout(120_000);
  const fileId = server.share(worksheet(1));
  const tmp = path.join(directory, "tmp");
  mkdirSync(tmp);
  const chromium = chromiumLaunchedWithoutExec();
  const output = path.join(directory, "launcher.pdf");
  const run = startCli(["--profile", path.join(directory, "profile"), "pdf", fileId, output], { env: { SIGMA_CHROMIUM: chromium.launcher, TMPDIR: tmp } });
  let pids: number[] = [];
  try {
    await expect.poll(chromium.started, { timeout: 60_000 }).toBe(true);
    pids = chromium.pids();
    expect(pids[0], "the script waits for a browser of its own").not.toBe(pids[1]);
    const started = performance.now();
    run.child.kill("SIGINT");
    const stopped = await endedWithin(run.ended, 15_000);
    const seconds = (performance.now() - started) / 1000;
    expect(stopped, "the CLI ends without waiting for the browser").toBeDefined();
    expect(stopped, stopped?.stderr).toMatchObject({ exitCode: 130, signal: null, output: { ok: false, error: { code: "INTERRUPTED", retryable: true } } });
    expect(seconds, "from Ctrl-C to the end").toBeLessThan(5);
    for (const pid of pids) await expect.poll(() => isRunning(pid), { timeout: 1_000, message: `process ${pid} is gone` }).toBe(false);
    expect(readdirSync(tmp).filter((name) => name.startsWith("sigma-pdf-"))).toEqual([]);
    expect(existsSync(output)).toBe(false);
  } finally {
    run.child.kill("SIGKILL");
    for (const pid of pids) {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  }
});

test("SIGHUP with stdout closed ends the CLI, its launcher script and Chromium, and removes the profile", async () => {
  const fileId = server.share(worksheet(1));
  const tmp = path.join(directory, "tmp");
  mkdirSync(tmp);
  const chromium = chromiumLaunchedWithoutExec();
  const output = path.join(directory, "hangup.pdf");
  const run = startCli(["--profile", path.join(directory, "profile"), "pdf", fileId, output], { env: { SIGMA_CHROMIUM: chromium.launcher, TMPDIR: tmp } });
  let pids: number[] = [];
  try {
    await expect.poll(chromium.started, { timeout: 60_000 }).toBe(true);
    pids = chromium.pids();
    expect(readdirSync(tmp).some((name) => name.startsWith("sigma-pdf-"))).toBe(true);
    run.child.stdout.destroy();
    run.child.kill("SIGHUP");
    const stopped = await endedWithin(run.ended, 10_000);
    expect(stopped, stopped?.stderr).toMatchObject({ exitCode: 129, signal: null, output: undefined });
    for (const pid of pids) await expect.poll(() => isRunning(pid), { timeout: 1_000, message: `process ${pid} is gone` }).toBe(false);
    expect(readdirSync(tmp).filter((name) => name.startsWith("sigma-pdf-"))).toEqual([]);
    expect(existsSync(output)).toBe(false);
  } finally {
    run.child.kill("SIGKILL");
    for (const pid of pids) {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  }
});

test("a second Ctrl-C ends the CLI at once, and the Chromium it started with it", async () => {
  test.setTimeout(120_000);
  const fileId = server.share(worksheet(1));
  const tmp = path.join(directory, "tmp");
  mkdirSync(tmp);
  const chromium = chromiumLaunchedWithoutExec();
  const run = startCli(["--profile", path.join(directory, "profile"), "pdf", fileId, path.join(directory, "twice.pdf")], {
    env: { SIGMA_CHROMIUM: chromium.launcher, TMPDIR: tmp },
  });
  let pids: number[] = [];
  try {
    await expect.poll(chromium.started, { timeout: 60_000 }).toBe(true);
    pids = chromium.pids();
    run.child.kill("SIGINT");
    // The first stops the browser, which ignores SIGTERM, and would send SIGKILL after 2 seconds: the second comes first.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = performance.now();
    run.child.kill("SIGINT");
    const stopped = await endedWithin(run.ended, 15_000);
    expect(stopped, "the CLI ends").toMatchObject({ exitCode: 130, signal: null });
    expect((performance.now() - started) / 1000, "without waiting for the cleanup").toBeLessThan(1.5);
    for (const pid of pids) await expect.poll(() => isRunning(pid), { timeout: 1_000, message: `process ${pid} is gone` }).toBe(false);
  } finally {
    run.child.kill("SIGKILL");
    for (const pid of pids) {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  }
});

test("SIGKILL to the CLI group ends the Chromium and launcher it started without exec", async () => {
  test.skip(process.platform !== "darwin" && process.platform !== "linux", "Chromium supervision uses POSIX process groups");
  const tmp = path.join(directory, "tmp");
  mkdirSync(tmp);
  const chromium = chromiumLaunchedWithoutExec();
  const output = path.join(directory, "killed.pdf");
  const args = ["--profile", path.join(directory, "profile"), "pdf", server.share(worksheet(1)), output];
  const run = startCli(args, { detached: true, env: { SIGMA_CHROMIUM: chromium.launcher, TMPDIR: tmp } });
  let pids: number[] = [];
  try {
    await expect.poll(chromium.started, { timeout: 60_000 }).toBe(true);
    pids = chromium.pids();
    process.kill(-run.child.pid!, "SIGKILL");
    expect(await endedWithin(run.ended, 5_000)).toMatchObject({ exitCode: null, signal: "SIGKILL" });
    await expect.poll(() => pids.filter(isRunning), { timeout: 3_000, message: "the launcher and Chromium have exited" }).toEqual([]);
    expect(existsSync(output)).toBe(false);
    // SIGKILL interrupts file cleanup even though Chromium has stopped.
    expect(readdirSync(tmp).filter((name) => name.startsWith("sigma-pdf-"))).toHaveLength(1);
  } finally {
    run.child.kill("SIGKILL");
    for (const pid of pids) {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  }
});

/**
 * A Chromium that answers every CDP request but never says a page has loaded (`Page.loadEventFired`).
 * It writes its process id to `navigated` when it is asked to load a page, and ends on `Browser.close`.
 * With `crash`, it ends by itself (SIGKILL) 0.2 seconds after it is asked to load a page.
 */
function chromiumThatNeverLoads(navigated: string, options: { crash?: boolean } = {}): string {
  const cdp = path.join(directory, "never-loads.cjs");
  writeFileSync(cdp, `const fs = require("node:fs");
const net = require("node:net");
const input = new net.Socket({ fd: 3, readable: true, writable: false });
const output = new net.Socket({ fd: 4, readable: false, writable: true });
const results = {
  "Browser.getVersion": { product: "NeverLoads/1", userAgent: "NeverLoads" },
  "Target.createTarget": { targetId: "target-1" },
  "Target.attachToTarget": { sessionId: "session-1" },
  "Page.navigate": { frameId: "frame-1" },
};
let buffer = "";
input.setEncoding("utf8");
input.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\0")) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    output.write(JSON.stringify({ id: message.id, result: results[message.method] ?? {} }) + "\\0");
    if (message.method === "Page.navigate") {
      fs.writeFileSync(${JSON.stringify(navigated)}, String(process.pid));
      ${options.crash ? 'setTimeout(() => process.kill(process.pid, "SIGKILL"), 200);' : ""}
    }
    if (message.method === "Browser.close") output.end(() => process.exit(0));
  }
});
input.on("end", () => process.exit(0));
`);
  const executable = path.join(directory, "never-loads-chromium");
  writeFileSync(executable, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cdp)} "$@"\n`);
  chmodSync(executable, 0o755);
  return executable;
}

test("SIGTERM while the page loads in a Chromium that never says it has loaded ends the run in seconds, with Chromium and its profile gone", async () => {
  test.setTimeout(120_000);
  const fileId = server.share(worksheet(1));
  const tmp = path.join(directory, "tmp");
  mkdirSync(tmp);
  const navigated = path.join(directory, "navigated.pid");
  const output = path.join(directory, "never-loads.pdf");
  const run = startCli(["--profile", path.join(directory, "profile"), "pdf", fileId, output], {
    env: { SIGMA_CHROMIUM: chromiumThatNeverLoads(navigated), TMPDIR: tmp },
  });
  await expect.poll(() => existsSync(navigated) && readFileSync(navigated, "utf8") !== "", { timeout: 60_000 }).toBe(true);
  const pid = Number(readFileSync(navigated, "utf8"));
  const started = performance.now();
  run.child.kill("SIGTERM");
  const stopped = await run.ended;
  const seconds = (performance.now() - started) / 1000;
  expect(stopped, stopped.stderr).toMatchObject({ exitCode: 143, signal: null, output: { ok: false, error: { code: "INTERRUPTED", retryable: true } } });
  expect(seconds, "from SIGTERM to the end").toBeLessThan(5);
  expect(() => process.kill(pid, 0), "the stand-in Chromium is gone").toThrow();
  expect(readdirSync(tmp).filter((name) => name.startsWith("sigma-pdf-"))).toEqual([]);
  expect(existsSync(output)).toBe(false);
});

test("a Chromium that crashes while the page loads fails the PDF at once as PDF_LAYOUT_FAILED, which can be retried", async () => {
  test.setTimeout(120_000);
  const fileId = server.share(worksheet(1));
  const tmp = path.join(directory, "tmp");
  mkdirSync(tmp);
  const navigated = path.join(directory, "navigated.pid");
  const output = path.join(directory, "crashes.pdf");
  const result = await pdf(fileId, output, { SIGMA_CHROMIUM: chromiumThatNeverLoads(navigated, { crash: true }), TMPDIR: tmp });
  expect(result, JSON.stringify(result.output)).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "PDF_LAYOUT_FAILED", retryable: true } } });
  expect(existsSync(navigated), "it crashed after it was asked to load the page").toBe(true);
  // The load's own wait is 60 seconds.
  expect(result.seconds, "without waiting for the load to time out").toBeLessThan(20);
  expect(readdirSync(tmp).filter((name) => name.startsWith("sigma-pdf-"))).toEqual([]);
  expect(existsSync(output)).toBe(false);
});

test("a local preview can reuse the same PNG folder after SIGKILL before its first page", async () => {
  const lesson = path.join(directory, "lesson.sigma");
  writeFileSync(lesson, JSON.stringify(worksheet(1)));
  const pages = path.join(directory, "kill-pages");
  const lock = path.join(pages, ".sigma-pending-publish.lock");
  const args = ["local", "preview", lesson, "--png-dir", pages];
  // The folder does not exist at preflight. Its first listing is the final check under the lock.
  const run = startCli(args, { hold: String.raw`readdir /kill-pages$`, env: { TMPDIR: directory } });
  try {
    await run.held;
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(path.join(pages, "page-1.png"))).toBe(false);
    const busy = await runCli(args, env);
    expect(busy).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_OUTPUT", nextAction: expect.stringContaining("--png-dir") } } });
  } finally {
    run.child.kill("SIGKILL");
    expect(await run.ended).toMatchObject({ signal: "SIGKILL" });
  }
  expect(existsSync(lock)).toBe(true);
  const retried = await runCli(args, env);
  expect(retried.exitCode, JSON.stringify(retried.output)).toBe(0);
  expect(retried.output.data?.pngFiles).toEqual([path.join(pages, "page-1.png")]);
  expect(existsSync(path.join(pages, "page-1.png"))).toBe(true);
});

test("a preview stopped after writing its PDF or after placing its pages leaves nothing behind, and the same command runs again", async () => {
  test.setTimeout(300_000);
  server.access = "write";
  const profileDir = path.join(directory, "profile");
  const draftPath = await saveDraft(server.share(worksheet(2)), "stopped-draft", "止めてから同じコマンドで");
  const out = path.join(directory, "out");
  const tmp = path.join(directory, "tmp");
  mkdirSync(out);
  mkdirSync(tmp);
  const pdfPath = path.join(out, "preview.pdf");
  const pngDir = path.join(out, "pages");
  const args = ["--profile", profileDir, "preview", draftPath, "--pdf", pdfPath, "--png-dir", pngDir];
  const stops = [
    { hold: String.raw`writeFile \.sigma-pending-.*\.pdf$`, signal: "SIGTERM", exitCode: 143 },
    { hold: String.raw`link /page-2\.png$`, signal: "SIGTERM", exitCode: 143 },
    { hold: String.raw`link /page-2\.png$`, signal: "SIGINT", exitCode: 130 },
  ] as const;
  for (const stop of stops) {
    const run = startCli(args, { hold: stop.hold, env: { TMPDIR: tmp } });
    await run.held;
    run.child.kill(stop.signal);
    const stopped = await run.ended;
    expect(stopped, `${stop.signal} at ${stop.hold}: ${stopped.stderr}`).toMatchObject({
      exitCode: stop.exitCode,
      signal: null,
      output: { ok: false, error: { code: "INTERRUPTED", retryable: true } },
    });
    expect(readdirSync(out), `${stop.signal} at ${stop.hold}`).toEqual([]);
    expect(readdirSync(tmp).filter((name) => name.startsWith("sigma-pdf-"))).toEqual([]);
  }

  const retried = await runCli(args, env);
  expect(retried.exitCode, JSON.stringify(retried.output)).toBe(0);
  expect(retried.output).toMatchObject({ ok: true, pageCount: 2, pdf: pdfPath });
  expect(readdirSync(out).sort()).toEqual(["pages", "preview.pdf"]);
  expect(readdirSync(pngDir).sort()).toEqual(["page-1.png", "page-2.png"]);
});

test("pdf stopped by SIGTERM after writing its PDF keeps the file it was to replace, and the same command runs again", async () => {
  test.setTimeout(240_000);
  const fileId = server.share(worksheet(1));
  const out = path.join(directory, "out");
  mkdirSync(out);
  const output = path.join(out, "worksheet.pdf");
  writeFileSync(output, "the PDF from before");
  const run = startCli(["--profile", path.join(directory, "profile"), "pdf", fileId, output], { hold: String.raw`writeFile \.sigma-pending-.*\.pdf$` });
  await run.held;
  run.child.kill("SIGTERM");
  const stopped = await run.ended;
  expect(stopped, stopped.stderr).toMatchObject({ exitCode: 143, signal: null, output: { ok: false, error: { code: "INTERRUPTED", retryable: true } } });
  expect(readdirSync(out)).toEqual(["worksheet.pdf"]);
  expect(readFileSync(output, "utf8")).toBe("the PDF from before");

  const retried = await pdf(fileId, output);
  expect(retried.exitCode, JSON.stringify(retried.output)).toBe(0);
  expect(readFileSync(output).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(readdirSync(out)).toEqual(["worksheet.pdf"]);
});

test("math-only rows use the preceding text face and size without changing TeX glyph roles", async () => {
  const file = path.join(directory, "math-row-font.sigma");
  const output = path.join(directory, "math-row-font.pdf");
  const doc: SigmaDocument = {version: "2.0", docId: "math-row-font", metadata: {title: "Math row fonts", styleUnits: {fontSize: "pt"}},
    content: [], outputProfiles: {student:{}, teacher:{}, answerBook:{}}};
  const font = { fontFamily: "monospace", fontSize: 24 };
  const tex = "x+\\mathrm{A}+\\text{Sample}";
  const eq = (id: string, explicit = false): InlineNode =>
    ({ type: "mathInline", display: "inline", id, tex, ...(explicit ? font : {}) });
  doc.content = [
    paragraph("number", [{type: "text", text: "(1)", ...font}]),
    paragraph("spacer", [text("　 ")]), paragraph("implicit", [eq("a")]),
    paragraph("explicit", [eq("b", true)]), paragraph("next-part", [text("(2)")]),
    paragraph("default", [eq("c")]),
    {type:"problem",id:"parent-face",tags:[],lead:[],solution:[],hints:[],fontFamily:"monospace",
      prompt:[paragraph("parent-label",[text("(3)")]),paragraph("parent-math",[math("d","\\text{Scoped}")])]},
    {type:"boxBlock",id:"box-face",styleId:"fancybox",frame:{bodyFontFamily:"monospace",bodyFontSizePx:32},
      blocks:[paragraph("box-label",[text("(4)")]),paragraph("box-math",[math("e","\\text{Scoped}")])]},
  ];
  const original = JSON.stringify(doc);
  writeFileSync(file, original);
  const result = await runCli(["local", "pdf", file, output], env);
  expect(result, JSON.stringify(result.output)).toMatchObject({exitCode: 0, output: {ok: true}});
  const {pages} = await inspectPdf(readFileSync(output), {renderPageIndices: []});
  expect(pages).toHaveLength(1);
  const runs = (word: string) => pages[0].textItems.filter(item => item.str.trim() === word);
  for (const word of ["x", "Sample"]) {
    const rows = runs(word);
    expect(rows, word).toHaveLength(3);
    expect(rows[0].fontName).toBe(rows[1].fontName);
    expect(rows[0].width).toBeCloseTo(rows[1].width, 1);
    expect(rows[0].width).toBeGreaterThan(rows[2].width * 1.5);
  }
  expect(runs("Scoped")).toHaveLength(2);
  for (const row of runs("Scoped")) expect(row.fontName).toBe(runs("Sample")[0].fontName);
  expect(runs("Scoped")[1].width).toBeCloseTo(runs("Scoped")[0].width * 2, 1);
  expect(runs("x")[0].fontName).toBe(runs("x")[2].fontName);
  expect(runs("Sample")[0].fontName).not.toBe(runs("Sample")[2].fontName);
  expect(readFileSync(file, "utf8")).toBe(original);
});
