import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { APP_ROOT, close, launch, type Session } from "../docs-shots/harness";
import { GROUPS, SHOTS } from "../docs-shots/manifest";
import { SCENES } from "../docs-shots/scenes";
import { EXTRA_SCENES } from "../figma-capture/scenes";
import { readScreenRules, RULE_SOURCES } from "./design-rules";
import { findingId, mergeFindings, runDir, writePart, type Finding } from "./findings";
import { measureScreen } from "./screen-measure";
import { MATERIAL_SELECTOR } from "./material";

/**
 * The screen detector. It walks every screen the usage guide and the Figma record open
 * (`tests/docs-shots/scenes`, `tests/figma-capture/scenes.ts`: workspace, editor, settings, dialogs,
 * menus, docks), and at each one measures the UI from the DOM against the numbers of DESIGN.md.
 * One picture per screen goes next to the findings so the report can mark where each one is.
 */
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));
const DIR = runDir();
const SCREENS_DIR = path.join(DIR, "screens");
const RULES = readScreenRules();
const only = process.env.SIGMA_LAYOUT_AUDIT_GROUPS?.split(",").filter(Boolean);
const findings: Finding[] = [];
const screens: { name: string; title: string; group: string; checked: number; issues: number }[] = [];
const failures: { group: string; error: string }[] = [];

test.describe.configure({ mode: "serial" });

async function audit(page: Page, name: string, title: string, group: string): Promise<void> {
  if (name !== "startup-splash") await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  // Overlay scrollbars, as on a Mac with a trackpad, so classic bars do not count as layout.
  await page.addStyleTag({ content: "* { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none !important; }" });
  await page.evaluate(() => document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  await page.waitForTimeout(400);
  mkdirSync(SCREENS_DIR, { recursive: true });
  const picture = `screens/${name}.png`;
  await page.screenshot({ path: path.join(DIR, picture), scale: "css", animations: "disabled", caret: "hide" });
  const { issues, checked } = await page.evaluate(measureScreen, { rules: RULES, exclude: MATERIAL_SELECTOR });
  screens.push({ name, title, group, checked, issues: issues.length });
  for (const issue of issues) {
    findings.push({
      id: findingId("screen", issue.rule, issue.signature),
      detector: "screen",
      rule: issue.rule,
      severity: issue.severity,
      summary: summaryOf(issue.rule, issue.property),
      signature: issue.signature,
      source: RULE_SOURCES[issue.rule] ?? "DESIGN.md",
      occurrences: [{
        where: name, title, screenshot: picture, rect: issue.rect, text: issue.text,
        measure: { property: issue.property, value: issue.value, expected: issue.expected, deviation: issue.deviation, unit: "px" },
      }],
    });
  }
}

function summaryOf(rule: string, property: string): string {
  switch (rule) {
    case "font-size-scale": return "文字の大きさが段階 (10・11・12・13・14・16・18・20・22px) から外れている";
    case "spacing-scale": return `${property} が余白の段階 (--space-*) から外れている`;
    case "radius-scale": return "角丸が --radius-* から外れている";
    case "icon-size": return "アイコンの大きさが 12〜16px・18px から外れている";
    case "button-height": return "共通 Button の高さが data-size の高さと違う";
    case "search-field-height": return "共通 SearchField の高さが data-size の高さと違う";
    case "dialog-width": return "ダイアログの幅が content-width-* と違う";
    case "control-height": return "ボタンの高さが DESIGN.md の高さのどれでもない";
    case "row-align": return `横に並ぶ要素の${property.startsWith("center") ? "中心" : property.startsWith("top") ? "上端" : "下端"}が揃っていない`;
    case "row-size-mismatch": return "同じ並びの同じ種類の操作で高さが違う";
    case "text-clipped": return "文字が薄れ・省略記号なしで切れている";
    case "text-spill": return "文字が操作や面の外へはみ出している";
    case "outside-window": return "操作やメニューがウィンドウの外へ出ている";
    case "overlap": return "操作や文字が同じ層で重なっている";
    default: return rule;
  }
}

function audited(group: string, run: (session: Session) => Promise<void>): void {
  test(group, async () => {
    test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
    test.skip(Boolean(only && !only.includes(group)), "not in SIGMA_LAYOUT_AUDIT_GROUPS");
    let session: Session | undefined;
    try {
      session = await launch(() => undefined);
      await run(session);
    } catch (error) {
      // A scene that cannot open its screen is not a layout finding: record it and keep the rest of the tour.
      failures.push({ group, error: String(error instanceof Error ? error.message : error).split("\n")[0]!.slice(0, 300) });
      await session?.page.screenshot({ path: path.join(SCREENS_DIR, `_failed-${group}.png`), scale: "css" }).catch(() => undefined);
    } finally {
      await close(session);
    }
  });
}

for (const group of GROUPS) {
  const shots = SHOTS.filter((shot) => shot.group === group && !shot.gone);
  if (shots.length === 0) continue;
  audited(group, async (session) => {
    session.shot = async (file) => {
      const shot = shots.find((entry) => entry.file === file);
      if (!shot) throw new Error(`${file} is not in the manifest for group ${group}`);
      await audit(session.page, file.replace(/\.jpg$/, ""), shot.shows, group);
    };
    await SCENES[group]!(session);
  });
}

for (const [group, scene] of Object.entries(EXTRA_SCENES)) {
  audited(`extra-${group}`, (session) => scene(session, (name, title) => audit(session.page, name, title, `extra-${group}`)));
}

test.afterAll(() => {
  mkdirSync(DIR, { recursive: true });
  writePart(DIR, "screens", mergeFindings(findings), { screens, failures, rules: RULES });
  writeFileSync(path.join(DIR, "screens.done"), new Date().toISOString());
});
