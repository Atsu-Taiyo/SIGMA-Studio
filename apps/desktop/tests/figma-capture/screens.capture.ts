import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { APP_ROOT, close, launch, type Session } from "../docs-shots/harness";
import { GROUPS, SHOTS } from "../docs-shots/manifest";
import { SCENES } from "../docs-shots/scenes";
import { foundations } from "./foundations";
import { CAPTURE_DIR, record } from "./record";
import { EXTRA_SCENES } from "./scenes";

/**
 * Records the app's screens as Figma layers: every screen the usage guide's scenes open
 * (`tests/docs-shots/`, without the guide's red frames and crops), the screens of `scenes.ts` the guide
 * has no picture of, and the foundations sheet. A record is always the whole window, as a user sees it.
 */
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));

function recorded(group: string, run: (session: Session) => Promise<void>): void {
  test(group, async () => {
    test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
    let session: Session | undefined;
    try {
      session = await launch(() => undefined, { bypassCSP: true });
      await run(session);
    } catch (error) {
      const failures = path.join(CAPTURE_DIR, "_failures");
      mkdirSync(failures, { recursive: true });
      await session?.page.screenshot({ path: path.join(failures, `${group}.png`), scale: "css" }).catch(() => undefined);
      const tree = await session?.page.locator("body").ariaSnapshot().catch(() => "");
      if (tree) writeFileSync(path.join(failures, `${group}.aria.yml`), tree);
      throw error;
    } finally {
      await close(session);
    }
  });
}

for (const group of GROUPS) {
  const shots = SHOTS.filter((shot) => shot.group === group && !shot.gone);
  if (shots.length === 0) continue;
  recorded(group, async (session) => {
    session.shot = async (file) => {
      const shot = shots.find((entry) => entry.file === file);
      if (!shot) throw new Error(`${file} is not in the manifest for group ${group}`);
      await record(session.page, { name: file.replace(/\.jpg$/, ""), title: shot.shows, group });
    };
    await SCENES[group]!(session);
  });
}

for (const [group, scene] of Object.entries(EXTRA_SCENES)) {
  recorded(`extra-${group}`, (session) => scene(session, (name, title) => record(session.page, { name, title, group: `extra-${group}` })));
}

recorded("foundations", async (session) => {
  await foundations(session.page);
  await record(session.page, { name: "foundations", title: "基礎（色・文字・余白・角丸・影・アイコン）", group: "foundations" });
});
