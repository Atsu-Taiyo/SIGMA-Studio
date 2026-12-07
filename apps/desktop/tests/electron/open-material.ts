import { expect, type Page } from "@playwright/test";

/**
 * Shows a material that is already in the library, the way the workspace's own links open one
 * (`?fileId=…`), and waits until it is the material on show and the page has finished starting.
 *
 * Do not reload and count on the newest material to come up. The app records which material is open
 * when it finishes starting. If that record is written after `createFileFromDocument`, the reload
 * opens the startup material (「無題の教材」) instead, and the test fails on the first look for its
 * content. Which comes first depends on the machine's speed: problem-frame-ai-chat failed about one
 * run in two on a Mac, and ai-proposal-merge failed on CI. `tests/electron/startup-delay/` makes that
 * record late on purpose, to check a test against it.
 *
 * The page drops `fileId` from its address once it has written its own record, so after this returns
 * that record can no longer land over a workspace the test saves.
 */
export async function openMaterial(page: Page, fileId: string): Promise<void> {
  const url = new URL(page.url());
  url.searchParams.set("fileId", fileId);
  await page.goto(url.href);
  await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${fileId}"]`)).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has("fileId")).toBe(false);
}

/**
 * Shows several materials in tabs, in this order, with the first one in front. Saving the workspace
 * and reloading has the race `openMaterial` describes: the startup record can replace the tabs.
 */
export async function openMaterials(page: Page, fileIds: readonly string[]): Promise<void> {
  const [first] = fileIds;
  if (!first) throw new Error("openMaterials needs at least one material");
  await openMaterial(page, first);
  await page.evaluate(ids => window.desktopAPI!.storage.saveWorkspace({ openFileIds: ids, activeFileId: ids[0]! }), [...fileIds]);
  await openMaterial(page, first);
  const tabs = page.locator(".workspace-tab[data-tab-id^='document:']").filter({ visible: true });
  await expect.poll(() => tabs.evaluateAll(elements => elements.map(element => element.getAttribute("data-tab-id"))))
    .toEqual(fileIds.map(fileId => `document:${fileId}`));
}
