import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { MathfieldElement } from "mathlive";
import type { SigmaDocument } from "@/features/document";
import { ORDERED_INLINE_MATH_TEMPLATE_GROUPS } from "@/lib/inline-math-templates";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const ARROW = ".sigma-vv-arrow";

function launchEnv(profile: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  return env;
}

async function open(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await (await app.browserWindow(page)).evaluate(window => window.setContentSize(1200, 850));
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  return page;
}

const math = (id: string, tex: string) => ({ type: "paragraph" as const, id, children: [{ type: "mathInline" as const, id: `${id}_math`, tex, display: "inline" as const }] });

async function launch() {
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-vv-"));
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env: launchEnv(profile) });
  const page = await open(app);
  const source: SigmaDocument = {
    version: "2.0", docId: "vv_vectors", metadata: { title: "ベクトル" },
    content: [
      math("vector", String.raw`\vv{AB}`),
      math("roman", String.raw`\vv{\mathrm{OA}}+\vv{\mathrm{OB}}`),
      math("legacy", String.raw`\vec{a}+\overrightarrow{AB}`),
      math("script", String.raw`x_{\vv{u}}+\left\lvert\vv{AB}\right\rvert^{2}`),
      ...["p0", "p1"].map(id => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text: id }] })),
    ],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
  const fileId = await page.evaluate(async document => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    // Main settings and renderer locale storage have separate owners. Seed both before reload.
    localStorage.setItem("sigma-studio:ui-locale", "ja");
    localStorage.setItem("sigma-studio:inline-math-input-mode", "mathlive");
    await window.desktopAPI!.settings!.setUiLocale!("ja");
    const { file } = await window.desktopAPI!.storage.createFileFromDocument({ document });
    await window.desktopAPI!.storage.saveWorkspace({ openFileIds: [file.fileId], activeFileId: file.fileId });
    return file.fileId;
  }, source);
  await openMaterial(page, fileId);
  await expect(page.locator(".startup-splash")).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await page.evaluate(() => document.fonts.ready);
  return { app, page, fileId, profile };
}

/** The arrow's top above the operand's glyph box, and its width, in the vector's em. */
async function arrowGeometry(root: Locator) {
  return root.evaluate(element => {
    const scope = element.querySelector("math-field")?.shadowRoot ?? element;
    const arrow = scope.querySelector<HTMLElement>(".sigma-vv-arrow");
    if (!arrow) return null;
    const operandRow = Array.from(arrow.parentElement!.children).find(row => row !== arrow && !row.querySelector(".ML__rule"));
    const walker = operandRow && document.createTreeWalker(operandRow, NodeFilter.SHOW_TEXT);
    const text = walker?.nextNode();
    if (!text) return null;
    const range = document.createRange();
    range.selectNodeContents(text);
    const em = parseFloat(getComputedStyle(arrow).fontSize);
    const a = arrow.getBoundingClientRect();
    const glyphs = document.createRange();
    glyphs.selectNodeContents(operandRow!);
    const operand = glyphs.getBoundingClientRect();
    return { rise: (range.getBoundingClientRect().top - a.top) / em, width: a.width / em, operandWidth: operand.width / em };
  });
}

async function caretAtParagraphEnd(page: Page, id: string): Promise<Locator> {
  const paragraph = page.locator(`.page-flow [data-sigma-doc-id="${id}"]`).first();
  await paragraph.click();
  await paragraph.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last: Node | null = null;
    while (walker.nextNode()) last = walker.currentNode;
    getSelection()!.collapse(last, last!.textContent!.length);
  });
  return paragraph;
}

async function savedMath(page: Page, fileId: string) {
  const saved = await page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), fileId);
  return Object.fromEntries((saved?.content ?? []).map(block => [
    block.id,
    block.type === "paragraph" ? block.children.map(run => run.type === "mathInline" ? `$${run.tex}$` : run.type === "text" ? run.text : "").join("") : "",
  ]));
}

test("\\vv renders, edits in the same box, inserts from the palette and shortcut, and saves", async () => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
  test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");
  const { app, page, fileId, profile } = await launch();
  let active = app;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const vector = page.locator('.page-flow [data-id="vector_math"]').first();
    await expect(vector.locator(ARROW)).toHaveCount(1);
    // Upright operands: \vv{\mathrm{OA}} draws one arrow per vector, as wide as its letters.
    const roman = page.locator('.page-flow [data-id="roman_math"]').first();
    await expect(roman.locator(ARROW)).toHaveCount(2);
    await expect(roman.locator(".ML__error")).toHaveCount(0);
    const romanGeometry = (await arrowGeometry(roman))!;
    expect(Math.abs(romanGeometry.width - romanGeometry.operandWidth)).toBeLessThan(0.02);
    // Existing \vec and \overrightarrow documents keep rendering as before.
    const legacy = page.locator('.page-flow [data-id="legacy_math"]').first();
    await expect(legacy.locator(ARROW)).toHaveCount(0);
    await expect(legacy.locator(".ML__error")).toHaveCount(0);
    // Inside a script the arrow keeps its place above the operand and its width.
    const script = page.locator('.page-flow [data-id="script_math"]').first();
    await expect(script.locator(ARROW)).toHaveCount(2);
    // (The scripted vector's arrow stays at the 0.8em minimum, not the parent's size.)
    expect((await arrowGeometry(script))!.width).toBeLessThan(0.9);

    // Editing: the same box and arrow as the page, and an edit inside the vector is kept.
    const staticGeometry = (await arrowGeometry(vector))!;
    await vector.click();
    const field = vector.locator("math-field");
    await expect(field).toBeFocused();
    await expect.poll(() => field.evaluate(el => el.shadowRoot?.querySelectorAll(".sigma-vv-arrow").length)).toBe(1);
    const editingGeometry = (await arrowGeometry(vector))!;
    expect(Math.abs(editingGeometry.rise - staticGeometry.rise)).toBeLessThan(0.02);
    expect(Math.abs(editingGeometry.width - staticGeometry.width)).toBeLessThan(0.02);
    await field.evaluate(el => {
      const mf = el as MathfieldElement;
      mf.executeCommand("moveToMathfieldStart");
      mf.executeCommand("moveToNextChar");
      mf.executeCommand("moveToNextChar");
    });
    await page.keyboard.type("C");
    await expect.poll(() => field.evaluate(el => (el as MathfieldElement).getValue("latex"))).toBe(String.raw`\vv{ACB}`);
    // MathLive restores new atom instances from its history snapshots.
    for (const [command, expected] of [["undo", String.raw`\vv{AB}`], ["redo", String.raw`\vv{ACB}`]] as const) {
      await field.evaluate((el, command) => (el as MathfieldElement).executeCommand(command), command);
      await expect.poll(() => field.evaluate(el => (el as MathfieldElement).getValue("latex"))).toBe(expected);
    }
    await page.keyboard.press("Escape");
    await expect(vector.locator("math-field")).toHaveCount(0);
    await roman.click();
    const romanField = roman.locator("math-field");
    await expect(romanField).toBeFocused();
    await expect.poll(() => romanField.evaluate(el => el.shadowRoot?.querySelectorAll(".sigma-vv-arrow").length)).toBe(2);
    const romanEditing = (await arrowGeometry(roman))!;
    expect(Math.abs(romanEditing.rise - romanGeometry.rise)).toBeLessThan(0.02);
    expect(Math.abs(romanEditing.width - romanGeometry.width)).toBeLessThan(0.02);
    await expect.poll(() => romanField.evaluate(el => (el as MathfieldElement).getValue("latex"))).toBe(String.raw`\vv{\mathrm{OA}}+\vv{\mathrm{OB}}`);
    await page.keyboard.press("Escape");
    await expect(roman.locator("math-field")).toHaveCount(0);

    // The Σ palette's vector template and Ctrl+W insert \vv.
    const templates = ORDERED_INLINE_MATH_TEMPLATE_GROUPS.flatMap(group => group.templates);
    const vectorTemplate = page.locator(".inline-math-template-button").nth(templates.findIndex(template => template.id === "vector-accent"));
    const p0 = await caretAtParagraphEnd(page, "p0");
    await page.getByRole("button", { name: "数式", exact: true }).first().hover();
    await vectorTemplate.click();
    await expect(p0.locator("math-field")).toBeFocused();
    await page.keyboard.type("PQ");
    await page.keyboard.press("Escape");
    await expect(p0.locator("math-field")).toHaveCount(0);
    const p1 = await caretAtParagraphEnd(page, "p1");
    await page.keyboard.press("Control+m");
    await expect(p1.locator("math-field")).toBeFocused();
    await page.keyboard.press("Control+w");
    await page.keyboard.type("a");
    await page.keyboard.press("Escape");
    await expect(p1.locator("math-field")).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+s");
    const expected = {
      vector: String.raw`$\vv{ACB}$`,
      roman: String.raw`$\vv{\mathrm{OA}}+\vv{\mathrm{OB}}$`,
      p0: String.raw`p0$\vv{PQ}$`,
      p1: String.raw`p1$\vv{a}$`,
    };
    await expect.poll(() => savedMath(page, fileId)).toMatchObject(expected);
    expect(errors).toEqual([]);

    await active.close();
    active = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env: launchEnv(profile) });
    const restored = await open(active);
    expect(await savedMath(restored, fileId)).toMatchObject(expected);
    await expect(restored.locator(`.page-flow [data-sigma-doc-id="p0"] ${ARROW}`).first()).toBeVisible();
  } finally {
    await active.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("editing a built-in vector leaves another document's own vv unchanged after save and restart", async () => {
  const { app, page, fileId, profile } = await launch();
  let active = app;
  const custom: SigmaDocument = {
    version: "2.0", docId: "custom_vector",
    metadata: { title: "独自ベクトル", texPreamble: String.raw`\newcommand{\vv}[1]{\overset{x}{#1}+#1}` },
    content: [math("custom", String.raw`\vv{AB}`), { type: "paragraph", id: "custom-tail", children: [{ type: "text", text: "保存" }] }],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
  try {
    const customId = await page.evaluate(async ({ custom, fileId }) => {
      const { file } = await window.desktopAPI!.storage.createFileFromDocument({ document: custom });
      await window.desktopAPI!.storage.saveWorkspace({ openFileIds: [fileId, file.fileId], activeFileId: fileId });
      return file.fileId;
    }, { custom, fileId });
    await openMaterial(page, customId);
    const builtIn = page.locator('.page-flow [data-id="vector_math"]').first();
    await builtIn.click();
    const builtInField = builtIn.locator("math-field");
    await expect(builtInField).toBeFocused();
    await builtInField.evaluate(el => {
      const field = el as MathfieldElement;
      field.executeCommand("moveToMathfieldStart");
      field.executeCommand("moveToNextChar");
      field.executeCommand("moveToNextChar");
    });
    await page.keyboard.type("C");
    await expect.poll(() => builtInField.evaluate(el => (el as MathfieldElement).getValue("latex"))).toBe(String.raw`\vv{ACB}`);
    await page.keyboard.press("Escape");
    await expect(builtInField).toHaveCount(0);
    await expect.poll(() => savedMath(page, fileId)).toMatchObject({ vector: String.raw`$\vv{ACB}$` });

    // Stay in the same renderer: the original bug patched every macro's prototype.
    await page.getByRole("tab", { name: "独自ベクトル", exact: true }).click();
    const own = page.locator('.page-flow [data-id="custom_math"]').first();
    await own.click();
    const ownField = own.locator("math-field");
    await expect(ownField).toBeFocused();
    await expect.poll(() => ownField.evaluate(el => (el as MathfieldElement).getValue("latex"))).toBe(String.raw`\vv{AB}`);
    await expect(own.locator(ARROW)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(ownField).toHaveCount(0);
    await caretAtParagraphEnd(page, "custom-tail");
    await page.keyboard.type("X");
    await page.keyboard.press("ControlOrMeta+s");
    const expected = { custom: String.raw`$\vv{AB}$`, "custom-tail": "保存X" };
    await expect.poll(() => savedMath(page, customId)).toMatchObject(expected);
    await active.close();
    active = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env: launchEnv(profile) });
    const restored = await open(active);
    await expect.poll(() => savedMath(restored, customId)).toMatchObject(expected);
    await expect(restored.locator('.page-flow [data-id="custom_math"]').first()).toBeVisible();
  } finally {
    await active.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
