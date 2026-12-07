import { expect, type Page } from "@playwright/test";

/**
 * Shows a material that is already in the library, the way the workspace's own links open one
 * (`?fileId=…`), and waits until it is the material on show.
 *
 * Do not reload and count on the newest material to come up. The app records which material is open
 * when it finishes starting. If that record is written after `createFileFromDocument`, the reload
 * opens the startup material (「無題の教材」) instead, and the test fails on the first look for its
 * content. Which comes first depends on the machine's speed: problem-frame-ai-chat failed about one
 * run in two on a Mac, and ai-proposal-merge failed on CI.
 */
export async function openMaterial(page: Page, fileId: string): Promise<void> {
  const url = new URL(page.url());
  url.searchParams.set("fileId", fileId);
  await page.goto(url.href);
  await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${fileId}"]`)).toBeVisible();
}
