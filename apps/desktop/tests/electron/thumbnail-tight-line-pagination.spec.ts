import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { createKyodaiTemplate } from "@/lib/official-templates/kyodai";
import { createBlankDocument } from "@/lib/blank-document";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const PREPARED = Boolean(devUrl) || (existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html")));

/**
 * 1枚のサムネイルで `.page-flow` の矩形を読む回数の上限。ページ割りの計算は毎回ここから始まり、1回の計算で
 * 数回読む。落ち着く紙面では13回ほどで終わり、測り直しが続く紙面では描き終わるまでに超える。
 */
const MAX_FLOW_READS = 40;

/** 京大型の、配点の行の高さだけを変えたもの。印の文で、どちらの紙面を測ったかを見分ける。 */
function withLeadLineHeight(lineHeight: string, marker: string): SigmaDocument {
  const document = structuredClone(createKyodaiTemplate().document);
  document.docId = `tight_line_${marker}`;
  for (const block of document.content) {
    if (block.type !== "problem") continue;
    for (const line of block.lead ?? []) {
      if (line.type === "paragraph") line.lineHeight = lineHeight;
    }
  }
  document.content.push({ type: "paragraph", id: `marker_${marker}`, children: [{ type: "text", text: marker }] });
  return document;
}

/**
 * 行の高さを詰めた紙面のサムネイルでも、ページ割りの計算が繰り返されない。時間は Mac の混み具合で変わるので、
 * 計算の回数で見る。配布と同じビルドには計測用の数え上げが無いため、計算が必ず読む矩形の回数を外から数える。
 */
test("a thumbnail of a page with a tightened line does not repeat its pagination", async () => {
  test.skip(!PREPARED, "Build Electron and the static renderer first, or point SIGMA_STUDIO_E2E_BASE_URL at a dev server.");
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-thumbnail-tight-line-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  Object.assign(env, { SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "" });
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    const fileId = await page.evaluate(async ({ open, templates }) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const { file } = await window.desktopAPI!.storage.createFileFromDocument({ document: open });
      for (const { name, document } of templates) {
        await window.desktopAPI!.templates!.createTemplate({ workspaceId: file.workspaceId, name, document });
      }
      return file.fileId;
    }, {
      open: createBlankDocument("開いている教材"),
      templates: [
        { name: "ふつうの行", document: withLeadLineHeight("1", "MARKNORMAL") },
        { name: "詰めた行", document: withLeadLineHeight("0.8", "MARKTIGHT") },
      ],
    });
    await openMaterial(page, fileId);

    // サムネイルは隠した窓の印刷ページで描かれる (`renderTemplateThumbnail`)。開く前に、その窓にも数え上げを入れる。
    await app.context().addInitScript(() => {
      const reads: Record<string, number> = { MARKNORMAL: 0, MARKTIGHT: 0 };
      (window as unknown as { __flowReads: typeof reads }).__flowReads = reads;
      const original = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
        if (this.classList.contains("page-flow") && this.closest(".paged-thumbnail-host")) {
          const marker = Object.keys(reads).find((key) => this.textContent?.includes(key));
          if (marker) reads[marker]! += 1;
        }
        return original.call(this);
      };
    });

    await page.getByRole("button", { name: "新規教材", exact: true }).hover();
    await page.getByRole("menuitem", { name: "テンプレートから新規" }).click();
    const cards = page.locator(".template-gallery-dialog .template-gallery-card");
    await expect(cards).toHaveCount(2);
    for (const name of ["ふつうの行", "詰めた行"]) {
      await expect(cards.filter({ hasText: name }).locator("img.template-gallery-card-image")).toBeVisible({ timeout: 60_000 });
    }

    const thumbnailPage = app.windows().find((candidate) => candidate.url().includes("task=thumbnail"));
    expect(thumbnailPage, "サムネイルを描いた隠し窓").toBeTruthy();
    const reads = await thumbnailPage!.evaluate(() => (window as unknown as { __flowReads: Record<string, number> }).__flowReads);
    test.info().annotations.push({ type: "page-flow reads", description: JSON.stringify(reads) });
    for (const [marker, count] of Object.entries(reads)) {
      expect(count, `${marker}: ページ割りを数えられている`).toBeGreaterThan(0);
      expect(count, `${marker}: ページ割りを繰り返していない`).toBeLessThanOrEqual(MAX_FLOW_READS);
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});
