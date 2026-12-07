import { expect, type Page } from "@playwright/test";

/**
 * Shows a material that is already in the library as the only open tab, the way the workspace's own
 * links open one (`?fileId=…`), and waits until the page has finished starting. That is what a reload
 * right after `createFileFromDocument` shows when nothing else is in the way: creating a material
 * records it as the one open material.
 *
 * Do not reload and count on the newest material to come up. The app records which materials are open
 * when it finishes starting. If that record is written after `createFileFromDocument`, the reload
 * opens the startup material (「無題の教材」) instead, and the test fails on the first look for its
 * content. Which comes first depends on the machine's speed: problem-frame-ai-chat failed about one
 * run in two on a Mac, and ai-proposal-merge failed on CI. `tests/electron/startup-delay/` makes that
 * record late on purpose, to check a test against it.
 */
export async function openMaterial(page: Page, fileId: string): Promise<void> {
  await openMaterials(page, [fileId]);
}

/**
 * Shows several materials in tabs, in this order and nothing else, with the first one in front.
 * Saving the workspace and reloading has the race `openMaterial` describes: the startup record can
 * replace the tabs.
 */
export async function openMaterials(page: Page, fileIds: readonly string[]): Promise<void> {
  const [first] = fileIds;
  if (!first) throw new Error("openMaterials needs at least one material");
  const expected = fileIds.map(fileId => `document:${fileId}`);
  const tabs = page.locator(".workspace-tab[data-tab-id^='document:']").filter({ visible: true });
  const openTabs = () => tabs.evaluateAll(elements => elements.map(element => element.getAttribute("data-tab-id")));
  await showRequested(page, first);
  if (JSON.stringify(await openTabs()) !== JSON.stringify(expected)) {
    // The page added the material to what its startup found open (a late startup record), or other
    // materials are meant to be open. Its own record is written by now, so this one stays.
    await page.evaluate(ids => window.desktopAPI!.storage.saveWorkspace({ openFileIds: ids, activeFileId: ids[0]! }), [...fileIds]);
    await showRequested(page, first);
  }
  await expect.poll(openTabs).toEqual(expected);
}

/** Opens `?fileId=…` and waits until the page has written its own record of open materials: it drops `fileId` from its address then. */
async function showRequested(page: Page, fileId: string): Promise<void> {
  const url = new URL(page.url());
  url.searchParams.set("fileId", fileId);
  await page.goto(url.href);
  await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${fileId}"]`)).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has("fileId")).toBe(false);
}
