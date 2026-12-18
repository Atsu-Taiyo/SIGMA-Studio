import { expect, type Page } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { addDocument, openDocument, resetClock, type Session } from "./harness";
import { finishedSample, paragraph, text } from "./fixtures";

/** A short material: a title line and a sentence. */
export function shortDocument(title: string, sentence: string): SigmaDocument {
  const document = createBlankDocument(title);
  document.docId = `doc_docs_shots_${encodeURIComponent(title).replace(/%/g, "").slice(0, 40)}`;
  document.content = [{ type: "heading", id: "h_title", level: 1, children: [text(title)] }, paragraph("p_body", text(sentence))];
  return document;
}

export type Library = { workspaceId: string; folders: Record<string, string>; sampleId: string };

/**
 * The library the workspace pictures show: folders 数学I・数学II・テスト, a few materials in them, and
 * the sample material open in the editor. Everything is stamped at the fixed time.
 */
export async function seedLibrary(session: Session, options: { open?: boolean } = {}): Promise<Library> {
  const { page } = session;
  await resetClock(session);
  const workspaceId = await page.evaluate(async () => {
    const result = await window.desktopAPI!.storage.getWorkspaceOverview();
    if (result.state !== "ready") throw new Error("workspace overview is not ready");
    return result.overview.activeWorkspaceId;
  });
  await dropSampleMaterial(page);
  const folders: Record<string, string> = {};
  for (const name of ["テスト", "数学II", "数学I"]) {
    folders[name] = await page.evaluate(async ({ workspaceId, name }) => {
      const result = await window.desktopAPI!.storage.createFolder(workspaceId, name);
      if (result.state !== "ready") throw new Error("could not create a folder");
      return result.overview.folders.find((folder) => folder.name === name)!.id;
    }, { workspaceId, name });
  }
  await addDocument(page, shortDocument("三角比の基本", "直角三角形の辺の比から sin・cos・tan を定めます。"), { workspaceId, folderId: folders["数学I"] });
  await addDocument(page, shortDocument("数と式の計算", "展開と因数分解の練習です。"), { workspaceId, folderId: folders["数学I"] });
  await addDocument(page, shortDocument("三角関数のグラフ", "y = sin x のグラフを描きます。"), { workspaceId, folderId: folders["数学II"] });
  await addDocument(page, shortDocument("第1回 小テスト", "二次関数の最大・最小の確認テストです。"), { workspaceId, folderId: folders["テスト"] });
  const sampleId = options.open === false
    ? await addDocument(page, finishedSample(), { workspaceId })
    : await openDocument(session, finishedSample(), { workspaceId });
  return { workspaceId, folders, sampleId };
}

/** The app's own サンプル教材 was stamped before the clock was set: take it out so every date is fixed. */
export async function dropSampleMaterial(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const storage = window.desktopAPI!.storage;
    for (const file of await storage.listFiles()) if (file.title === "サンプル教材") await storage.deleteFile(file.fileId);
  });
}

/** From the editor to the workspace screen, with its title-row button. */
export async function toWorkspace(page: Page): Promise<void> {
  await workspaceButton(page).click();
  await expect(page.getByRole("region", { name: "ワークスペース管理" })).toBeVisible();
  await page.mouse.move(800, 900);
}

export const workspaceButton = (page: Page) => page.getByRole("button", { name: "ワークスペース", exact: true }).and(page.locator(".workspace-open-button"));

export const row = (page: Page, name: string) => page.getByRole("region", { name: "教材とフォルダ" }).getByRole("row").filter({ hasText: name }).first();
