import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { APP_ROOT, close, launch, WINDOW, type Session } from "./harness";
import { CLIPS, drawPointer, placePointer } from "./videos";

/**
 * Records the README's operation videos (`videos.ts`) from the prepared desktop build, one app and
 * throwaway profile per clip. Only the filmed part is recorded (`page.screencast`), into
 * `tmp/docs-videos/<name>.webm`; `scripts/encode-docs-videos.mjs` turns those into the README's GIFs.
 */
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));
const VIDEO_DIR = process.env.SIGMA_DOCS_VIDEOS_DIR ?? path.resolve(APP_ROOT, "../../tmp/docs-videos");

for (const clip of CLIPS) {
  test(clip.name, async () => {
    test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
    mkdirSync(VIDEO_DIR, { recursive: true });
    const file = path.join(VIDEO_DIR, `${clip.name}.webm`);
    let session: Session | undefined;
    try {
      session = await launch(() => undefined);
      const { page } = session;
      // Videos do not show the pointer: draw one, in this page and after any reload.
      await page.addInitScript(drawPointer);
      await page.evaluate(drawPointer);
      await clip.run(session, async (action) => {
        await placePointer(page, { x: WINDOW.width - 240, y: WINDOW.height - 160 });
        await page.screencast.start({ path: file, size: WINDOW, quality: 90 });
        try {
          await action();
        } finally {
          await page.screencast.stop();
        }
      });
      writeFileSync(path.join(VIDEO_DIR, `${clip.name}.json`), `${JSON.stringify({ name: clip.name, shows: clip.shows }, null, 2)}\n`);
    } finally {
      await close(session);
    }
  });
}
