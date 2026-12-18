import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { APP_ROOT, close, launch, OUTPUT_DIR, type Session } from "./harness";
import { GROUPS, SHOTS } from "./manifest";
import { SCENES } from "./scenes";

/**
 * Takes the usage guide's pictures (`manifest.ts`) from the prepared desktop build. One test per scene
 * group, each with its own app and throwaway profile, so a failing group does not stop the others and
 * `--grep <group>` retakes just that group. Every run writes `report.json` next to the pictures.
 */
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));

for (const group of GROUPS) {
  const expected = SHOTS.filter((shot) => shot.group === group && !shot.gone).map((shot) => shot.file);
  if (expected.length === 0) continue;
  test(group, async () => {
    test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
    const scene = SCENES[group];
    if (!scene) throw new Error(`no scene for group ${group} (tests/docs-shots/scenes/)`);
    const taken: string[] = [];
    let session: Session | undefined;
    try {
      session = await launch((file) => {
        if (!expected.includes(file)) throw new Error(`${file} is not in the manifest for group ${group}`);
        taken.push(file);
      });
      await scene(session);
    } catch (error) {
      // Keep what the window showed when the scene stopped, to fix the scene from.
      const failures = path.join(OUTPUT_DIR, "_failures");
      mkdirSync(failures, { recursive: true });
      await session?.page.screenshot({ path: path.join(failures, `${group}.png`), scale: "css" }).catch(() => undefined);
      const tree = await session?.page.locator("body").ariaSnapshot().catch(() => "");
      if (tree) writeFileSync(path.join(failures, `${group}.aria.yml`), tree);
      throw error;
    } finally {
      await close(session);
      record(group, taken);
    }
    const missing = expected.filter((file) => !taken.includes(file));
    if (missing.length) throw new Error(`group ${group} did not take: ${missing.join(", ")}`);
  });
}

/** `report.json`: for every manifest entry, whether this or an earlier run took it, or why it is not taken. */
function record(group: string, taken: string[]): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const file = path.join(OUTPUT_DIR, "report.json");
  const previous = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as { shots: Record<string, unknown> } : { shots: {} };
  const shots: Record<string, unknown> = { ...previous.shots };
  for (const entry of SHOTS) {
    if (entry.gone) shots[entry.file] = { chapter: entry.chapter, shows: entry.shows, status: "not-taken", reason: entry.gone };
    else if (entry.group === group) shots[entry.file] = { chapter: entry.chapter, shows: entry.shows, status: taken.includes(entry.file) ? "taken" : "failed", at: new Date().toISOString() };
  }
  writeFileSync(file, `${JSON.stringify({ outputDir: OUTPUT_DIR, shots }, null, 2)}\n`);
}
