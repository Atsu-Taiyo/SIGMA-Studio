import { expect, test, type Page } from "@playwright/test";

import {
  cancelCompositionWithEscape,
  commitCompositionWithEnter,
  expectPaintedInFront,
  expectTabStaysInside,
  focusedDescription,
  openDialogs,
  startComposition,
} from "./dialog-checks";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import type { ParagraphNode, SigmaBlock, SigmaDocument } from "@/types/sigma-doc";
import type { TemplateItem } from "@/types/template";

// テンプレートギャラリー (ModalFrame)。開く・焦点・Tab・重なりと、中で Esc を使う所 (検索語の入った検索欄、
// 名前の変更中の入力欄) が先に Esc を受けることを確かめる。

const NOW = "2026-06-20T00:00:00.000Z";

function paragraph(id: string, text: string): ParagraphNode {
  return { id, type: "paragraph", children: text ? [{ type: "text", text }] : [] };
}

function createDocument(content: SigmaBlock[]): SigmaDocument {
  return { version: "2.0", docId: "template_gallery_e2e", metadata: { title: "テンプレギャラリーE2E" }, content, outputProfiles: { student: {}, teacher: {}, answerBook: {} } };
}

function createTemplate(): TemplateItem {
  return {
    version: 1, id: "template_two_column", workspaceId: "workspace_e2e", name: "二段組プリント",
    document: createDocument([paragraph("template_p", "テンプレ本文")]), createdAt: NOW, updatedAt: NOW,
  };
}

async function openGallery(page: Page) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([paragraph("intro_p", "前の本文")]), { templates: [createTemplate()] });
  await page.goto("/");
  await page.getByRole("button", { name: "新規教材" }).hover();
  await page.getByRole("menuitem", { name: "テンプレートを挿入" }).click();
  const dialog = page.getByRole("dialog", { name: "テンプレートギャラリー" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function storedTemplateNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const api = (window as unknown as { desktopAPI: { templates: { listTemplates(workspaceId?: string): Promise<Array<{ name: string }>> } } }).desktopAPI;
    return (await api.templates.listTemplates("workspace_e2e")).map((template) => template.name);
  });
}

test("テンプレートギャラリーは検索欄に焦点を置き、検索語があるときの Esc は語だけを消し、次の Esc で閉じる", async ({ page }) => {
  const dialog = await openGallery(page);
  const search = dialog.getByLabel("テンプレート・ワークスペースを検索");
  await expect(search).toBeFocused();
  expect(await openDialogs(page)).toEqual([{ name: "テンプレートギャラリー", modal: true, inert: false, zIndex: "5000" }]);
  await expectPaintedInFront(dialog);
  await expectTabStaysInside(page, dialog);

  // 検索語を変換している間の Esc では、ダイアログを閉じない (検索欄は type="search" なので、語はブラウザが消す)。
  await search.fill("二段");
  const composition = await startComposition(page, ["く"]);
  await cancelCompositionWithEscape(composition);
  await expect(dialog).toBeVisible();

  await search.fill("二段");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(dialog).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // 焦点は、メニューを開いた「新規教材」へ戻る。
  await expect.poll(() => focusedDescription(page)).toBe("BUTTON:新規教材");
});

test("テンプレートの名前の変更は、変換中の Enter では保存せず、Esc で変更だけを取り消す", async ({ page }) => {
  const dialog = await openGallery(page);
  const card = dialog.locator(".template-gallery-card", { hasText: "二段組プリント" });
  await card.hover();
  await card.getByRole("button", { name: "名前を変更" }).click();
  const input = dialog.getByLabel("テンプレート名を編集");
  await expect(input).toBeFocused();

  await page.keyboard.press("End");
  const composition = await startComposition(page, ["あ", "あん"]);
  await commitCompositionWithEnter(composition, "案");
  await expect(input).toHaveValue("二段組プリント案");
  await expect(input).toBeVisible();
  expect(await storedTemplateNames(page)).toEqual(["二段組プリント"]);

  await page.keyboard.press("Escape");
  await expect(input).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(card).toContainText("二段組プリント");
  expect(await storedTemplateNames(page)).toEqual(["二段組プリント"]);

  await card.hover();
  await card.getByRole("button", { name: "名前を変更" }).click();
  await input.fill("二段組プリント改");
  await page.keyboard.press("Enter");
  await expect(input).toBeHidden();
  await expect.poll(() => storedTemplateNames(page)).toEqual(["二段組プリント改"]);
  await expect(dialog).toBeVisible();
});
