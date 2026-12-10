import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  cancelCompositionWithEscape,
  commitCompositionWithEnter,
  expectFocusReturned,
  expectPaintedInFront,
  expectTabStaysInside,
  markFocusedElement,
  openDialogs,
  startComposition,
} from "./dialog-checks";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import type { MaterialItem } from "@/types/material";
import type { ParagraphNode, SigmaBlock, SigmaDocument } from "@/types/sigma-doc";

// 素材の一覧・「…」のメニュー・編集・「AIが読む素材情報」・追加 (どれも ModalFrame / ContextMenu)。
// 2〜3枚が重なる組み合わせで、手前の面が焦点と Esc を持ち、閉じると開いた所へ戻ることを確かめる。

const NOW = "2026-06-20T00:00:00.000Z";

function paragraph(id: string, text: string): ParagraphNode {
  return { id, type: "paragraph", children: text ? [{ type: "text", text }] : [] };
}

function createDocument(content: SigmaBlock[]): SigmaDocument {
  return { version: "2.0", docId: "material_dialogs_e2e", metadata: { title: "素材ダイアログE2E" }, content, outputProfiles: { student: {}, teacher: {}, answerBook: {} } };
}

function textMaterial(): MaterialItem {
  return {
    version: 1, id: "material_formula", name: "公式素材",
    content: { blocks: [paragraph("material_p", "素材本文")], overlaySnapshot: { version: 1, shapes: [], assets: {} } },
    createdAt: NOW, updatedAt: NOW,
  };
}

function figureMaterial(): MaterialItem {
  return {
    version: 1, id: "material_figure", name: "図形素材",
    content: {
      blocks: [],
      overlaySnapshot: {
        version: 1,
        shapes: [{
          id: "material_shape", type: "geo", x: 360, y: 420, anchor: { type: "page" },
          props: { w: 80, h: 44, geo: "rectangle", fill: "solid", color: "#111111", fillColor: "#dbeafe", labelColor: "#111111", dash: "solid", size: "m" },
        }],
        assets: {},
      },
    },
    createdAt: NOW, updatedAt: NOW,
  };
}

async function openEditor(page: Page, materials: MaterialItem[]) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([paragraph("intro_p", "前の本文"), paragraph("target_p", "")]), { materials });
  await page.goto("/");
  await expect(page.locator('[data-editor-toolbar="quick"]').first()).toBeVisible();
}

async function storedMaterials(page: Page): Promise<MaterialItem[]> {
  return page.evaluate(async () => {
    const api = (window as unknown as { desktopAPI: { materials: { listMaterials(): Promise<MaterialItem[]> } } }).desktopAPI;
    return api.materials.listMaterials();
  });
}

async function storedDocument(page: Page): Promise<string> {
  return page.evaluate(() => window.localStorage.getItem("sigma-studio:e2e-document") ?? "");
}

/** 本文の短い自作の素材 (`自作01` から)。一覧のカードが低くなり、同じ列の2つの「…」が窓の下端に並ぶ。 */
function shortMaterial(index: number): MaterialItem {
  const id = String(index).padStart(2, "0");
  return {
    version: 1, id: `material_short_${id}`, name: `自作${id}`,
    content: { blocks: [paragraph(`material_short_${id}_p`, "短い本文")], overlaySnapshot: { version: 1, shapes: [], assets: {} } },
    createdAt: NOW, updatedAt: NOW,
  };
}

/** 開き直したメニューに焦点があり、消えた古いメニューの後始末 (次の拍の焦点の戻し) でも動かない。 */
async function expectFocusStaysInReopenedMenu(page: Page, menu: Locator) {
  await expect.poll(() => menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(await menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
}

async function focusBodyText(page: Page) {
  const intro = page.locator('.text-flow-editor [data-sigma-doc-id="intro_p"]').first();
  await expect(intro).toBeVisible();
  await intro.click();
  await expect(page.locator(".text-flow-selected-line")).toBeVisible();
}

test("素材の一覧は検索欄に焦点を置き、キーを本文へ渡さず、Tab を中に留め、Esc で閉じて開く前の本文へ戻る", async ({ page }) => {
  await openEditor(page, [textMaterial(), figureMaterial()]);
  await focusBodyText(page);
  await markFocusedElement(page);
  const documentBefore = await storedDocument(page);

  await page.locator('button[aria-label="素材"]').first().click();
  const library = page.getByRole("dialog", { name: "素材" });
  await expect(library).toBeVisible();
  await expect(library.getByLabel("素材を検索")).toBeFocused();
  expect(await openDialogs(page)).toEqual([{ name: "素材", modal: true, inert: false, zIndex: "5000" }]);
  await expectPaintedInFront(library);
  expect(await page.locator(".text-flow-editor").first().evaluate((element) => element.closest("[inert]") !== null)).toBe(true);

  // 検索語があるときの最初の Esc は語だけを消し (main の検索欄と同じ)、ダイアログは閉じない。
  const search = library.getByLabel("素材を検索");
  await search.fill("図形");
  await expect(library.locator(".material-library-item")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(library).toBeVisible();
  await expect(search).toBeFocused();

  // ダイアログのボタンに焦点があるときの文字・削除のキーは、後ろの本文へ届かない。
  await library.getByRole("button", { name: "閉じる" }).focus();
  for (const key of ["a", "Backspace", "Delete"]) await page.keyboard.press(key);
  expect(await storedDocument(page)).toBe(documentBefore);
  await expectTabStaysInside(page, library);

  await page.keyboard.press("Escape");
  await expect(library).toBeHidden();
  await expectFocusReturned(page);
});

test("「…」のメニュー・編集・AIが読む素材情報は手前の1枚が焦点と Esc を持ち、閉じると開いた所へ戻る", async ({ page }) => {
  await openEditor(page, [textMaterial(), figureMaterial()]);
  await page.locator('button[aria-label="素材"]').first().click();
  const library = page.getByRole("dialog", { name: "素材" });
  const card = library.locator(".material-library-item").filter({ hasText: "公式素材" });
  const menuButton = card.getByRole("button", { name: "公式素材 の操作" });
  const menu = page.getByRole("menu", { name: "公式素材 の操作" });

  // メニュー: 開くと焦点がメニューへ移り、最初の Esc はメニューだけを閉じて「…」へ戻る。
  await menuButton.click();
  await expect(menu).toBeVisible();
  await expect.poll(() => menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await expectPaintedInFront(menu);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(library).toBeVisible();
  await expect(menuButton).toBeFocused();

  // 編集: 一覧の上に重なり、名前の欄に焦点を置く。後ろの一覧は隔離する。
  await menuButton.click();
  await menu.getByRole("menuitem", { name: "編集" }).click();
  const edit = page.getByRole("dialog", { name: "素材を編集" });
  await expect(edit).toBeVisible();
  await expect(edit.getByLabel("素材名")).toBeFocused();
  expect(await openDialogs(page)).toEqual([
    { name: "素材", modal: false, inert: true, zIndex: "5000" },
    { name: "素材を編集", modal: true, inert: false, zIndex: "5000" },
  ]);
  await expectPaintedInFront(edit);

  // AIが読む素材情報: 3枚目として手前に開き、閉じるボタンに焦点を置く。Esc はこの1枚だけを閉じる。
  const helpButton = edit.getByRole("button", { name: "AIが読む情報" });
  await helpButton.click();
  const info = page.getByRole("dialog", { name: "AIが読む素材情報" });
  await expect(info).toBeVisible();
  await expect(info.getByRole("button", { name: "閉じる" })).toBeFocused();
  expect(await openDialogs(page)).toEqual([
    { name: "素材", modal: false, inert: true, zIndex: "5000" },
    { name: "素材を編集", modal: false, inert: true, zIndex: "5000" },
    { name: "AIが読む素材情報", modal: true, inert: false, zIndex: "5000" },
  ]);
  await expectPaintedInFront(info);
  await expectTabStaysInside(page, info, 4);
  await page.keyboard.press("Escape");
  await expect(info).toBeHidden();
  await expect(edit).toBeVisible();
  await expect(helpButton).toBeFocused();
  await expectTabStaysInside(page, edit, 8);

  // 本文と図を編集する面の中の Esc は面が使う (ダイアログは閉じない)。
  await edit.locator('[data-sigma-doc-id="material_p"]').first().click();
  await page.keyboard.press("Escape");
  await expect(edit).toBeVisible();

  // 名前を変えたあとの Esc は「閉じる」と同じ (保存せずに閉じる)。焦点は「…」へ戻る。
  await edit.getByLabel("素材名").fill("変えた名前");
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();
  expect((await storedMaterials(page)).map((material) => material.name)).toContain("公式素材");
  expect((await storedMaterials(page)).map((material) => material.name)).not.toContain("変えた名前");
  await expect(library).toBeVisible();
  await expect(menuButton).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(library).toBeHidden();
});

test("「…」のメニューを開いたまま別の素材の「…」を押すと、編集を閉じたあとはその素材の「…」へ戻る", async ({ page }) => {
  await openEditor(page, [textMaterial(), figureMaterial()]);
  await page.locator('button[aria-label="素材"]').first().click();
  const library = page.getByRole("dialog", { name: "素材" });
  const firstButton = library.getByRole("button", { name: "公式素材 の操作" });
  const secondButton = library.getByRole("button", { name: "図形素材 の操作" });
  const firstMenu = page.getByRole("menu", { name: "公式素材 の操作" });
  const secondMenu = page.getByRole("menu", { name: "図形素材 の操作" });

  await firstButton.click();
  await expect(firstMenu).toBeVisible();
  await secondButton.click();
  await expect(secondMenu).toBeVisible();
  await expect(firstMenu).toBeHidden();
  await expectFocusStaysInReopenedMenu(page, secondMenu);

  await secondMenu.getByRole("menuitem", { name: "編集" }).click();
  const edit = page.getByRole("dialog", { name: "素材を編集" });
  await expect(edit).toBeVisible();
  await expect(edit.getByLabel("素材名")).toHaveValue("図形素材");
  await edit.getByRole("button", { name: "閉じる" }).click();
  await expect(edit).toBeHidden();
  await expect(secondButton).toBeFocused();

  // 戻った「…」で Enter を押すと、同じ素材のメニューが開く。
  await page.keyboard.press("Enter");
  await expect(secondMenu).toBeVisible();
  await expect(firstMenu).toBeHidden();
});

test("別の素材の「…」が同じ座標にメニューを開いても、開き直したメニューから開いた編集を閉じるとその素材の「…」へ戻る", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openEditor(page, Array.from({ length: 60 }, (_, index) => shortMaterial(index + 1)));
  await page.setViewportSize({ width: 1400, height: 840 });
  await page.locator('button[aria-label="素材"]').first().click();
  const library = page.getByRole("dialog", { name: "素材" });
  await library.getByLabel("素材を検索").fill("自作");
  await expect(library.locator(".material-library-item")).toHaveCount(60);

  // 一覧のカードは潰れて (main からの不具合)、「…」がカードの外にはみ出して隠れることがある。押すときに
  // 見える所へ寄せると、その scroll でメニューが閉じるので、先に寄せておく (scroll は次の描画で届く)。
  await library.evaluate(async (dialog) => {
    for (const button of dialog.querySelectorAll<HTMLButtonElement>('.material-library-item button[aria-label$=" の操作"]')) {
      button.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

  // メニューは「…」の下に開き、窓の下端では押し上げる (controller の 124px の高さと 12px の余白)。同じ列で
  // 下端の近くに見えている2つの「…」は、同じ座標にメニューを開く。
  const [lowerName, upperName] = await library.evaluate((dialog) => {
    const lowestTop = window.innerHeight - 124 - 12;
    const columns = new Map<number, string[]>();
    for (const button of dialog.querySelectorAll<HTMLButtonElement>('.material-library-item button[aria-label$=" の操作"]')) {
      const rect = button.getBoundingClientRect();
      const visible = button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      if (!visible || rect.bottom + 6 < lowestTop) continue;
      const column = Math.round(rect.right);
      columns.set(column, [...(columns.get(column) ?? []), button.getAttribute("aria-label")!]);
    }
    const pair = [...columns.values()].find((names) => names.length >= 2) ?? [];
    return [pair[1] ?? "", pair[0] ?? ""];
  });
  expect(lowerName && upperName, "窓の下端に、同じ座標にメニューを開く2つの「…」がある").toBeTruthy();
  const lowerButton = library.getByRole("button", { name: lowerName, exact: true });
  const upperButton = library.getByRole("button", { name: upperName, exact: true });
  const lowerMenu = page.getByRole("menu", { name: lowerName, exact: true });
  const upperMenu = page.getByRole("menu", { name: upperName, exact: true });
  const anchorPoint = () => page.locator("[data-context-menu-anchor]").evaluate((element: HTMLElement) => [element.style.left, element.style.top]);

  await lowerButton.click();
  await expect(lowerMenu).toBeVisible();
  const lowerPoint = await anchorPoint();
  await upperButton.click();
  await expect(upperMenu).toBeVisible();
  await expect(lowerMenu).toBeHidden();
  expect(await anchorPoint()).toEqual(lowerPoint);
  await expectFocusStaysInReopenedMenu(page, upperMenu);

  await upperMenu.getByRole("menuitem", { name: "編集" }).click();
  const edit = page.getByRole("dialog", { name: "素材を編集" });
  await expect(edit.getByLabel("素材名")).toHaveValue(upperName.replace(/ の操作$/u, ""));
  await edit.getByRole("button", { name: "閉じる" }).click();
  await expect(edit).toBeHidden();
  await expect(upperButton).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(upperMenu).toBeVisible();
  await expect(lowerMenu).toBeHidden();
});

test("図の編集面で押した Esc は、図形を選んでいても図形の道具を選んだ後でも、素材の編集を閉じない", async ({ page }) => {
  await openEditor(page, [figureMaterial()]);
  await page.locator('button[aria-label="素材"]').first().click();
  const library = page.getByRole("dialog", { name: "素材" });
  await library.getByRole("button", { name: "図形素材 の操作" }).click();
  await page.getByRole("menu", { name: "図形素材 の操作" }).getByRole("menuitem", { name: "編集" }).click();
  const edit = page.getByRole("dialog", { name: "素材を編集" });
  const shape = edit.locator(".material-edit-overlay-layer .overlay-shape-geo");
  await expect(shape).toBeVisible();

  await edit.locator(".material-edit-shape-row").filter({ hasText: "四角形" }).click();
  await expect(edit.getByRole("button", { name: "選択図形を削除" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(edit).toBeVisible();
  await expect(shape).toHaveCount(1);

  const rectangleTool = edit.locator('[data-editor-toolbar="quick"]').getByRole("button", { name: "四角形", exact: true });
  await rectangleTool.click();
  await expect(rectangleTool).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(edit).toBeVisible();

  // 面の外 (名前の欄) の Esc は閉じる。
  await edit.getByLabel("素材名").click();
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();
  await expect(library).toBeVisible();
  expect((await storedMaterials(page))[0].content.overlaySnapshot.shapes).toHaveLength(1);
});

test("右クリックの「素材に追加」は名前の欄に焦点を置き、変換中の Enter では追加せず、Esc で閉じて本文へ戻る", async ({ page }) => {
  await openEditor(page, []);
  await focusBodyText(page);
  await markFocusedElement(page);
  const intro = page.locator('.text-flow-editor [data-sigma-doc-id="intro_p"]').first();
  const box = await intro.boundingBox();
  await page.mouse.click(box!.x + 8, box!.y + box!.height / 2, { button: "right" });
  await page.locator(".page-context-menu").getByRole("menuitem", { name: "素材に追加", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "素材に追加" });
  const name = dialog.getByLabel("素材名");
  await expect(dialog).toBeVisible();
  await expect(name).toBeFocused();
  expect(await openDialogs(page)).toEqual([{ name: "素材に追加", modal: true, inert: false, zIndex: "5000" }]);
  await expectPaintedInFront(dialog);

  // 名前は選んだ本文から入る。変換を確定する Enter では追加しない。変換を取り消す Esc では閉じない。
  await expect(name).toHaveValue("前の本文");
  await page.keyboard.press("End");
  const composition = await startComposition(page, ["そ", "そざい"]);
  await commitCompositionWithEnter(composition, "素材");
  await expect(name).toHaveValue("前の本文素材");
  await expect(dialog).toBeVisible();
  await composition.send("Input.imeSetComposition", { text: "か", selectionStart: 1, selectionEnd: 1 });
  await cancelCompositionWithEscape(composition);
  await expect(dialog).toBeVisible();
  expect(await storedMaterials(page)).toHaveLength(0);
  await expectTabStaysInside(page, dialog, 8);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await storedMaterials(page)).toHaveLength(0);
  await expectFocusReturned(page);
});

test("一覧の「選択範囲を素材として保存」から開く追加は一覧の上に重なり、閉じると一覧のそのボタンへ戻る", async ({ page }) => {
  await openEditor(page, [textMaterial()]);
  await focusBodyText(page);
  await page.locator('button[aria-label="素材"]').first().click();
  const library = page.getByRole("dialog", { name: "素材" });
  const addButton = library.getByRole("button", { name: "選択範囲を素材として保存" });
  await addButton.click();

  const dialog = page.getByRole("dialog", { name: "素材に追加" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("素材名")).toBeFocused();
  expect(await openDialogs(page)).toEqual([
    { name: "素材", modal: false, inert: true, zIndex: "5000" },
    { name: "素材に追加", modal: true, inert: false, zIndex: "5000" },
  ]);
  await expectPaintedInFront(dialog);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(library).toBeVisible();
  await expect(addButton).toBeFocused();

  // Enter で追加すると、一覧に並ぶ。
  await addButton.click();
  await dialog.getByLabel("素材名").fill("キーで追加した素材");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(library.locator(".material-library-item").filter({ hasText: "キーで追加した素材" })).toHaveCount(1);
});

test("開く動き (縮小から戻る) は、素材の編集が開いたときに測る紙面の寸法を変えない", async ({ page }) => {
  await openEditor(page, [figureMaterial()]);
  const measure = async () => {
    await page.locator('button[aria-label="素材"]').first().click();
    const library = page.getByRole("dialog", { name: "素材" });
    await library.getByRole("button", { name: "図形素材 の操作" }).click();
    await page.getByRole("menu", { name: "図形素材 の操作" }).getByRole("menuitem", { name: "編集" }).click();
    const edit = page.getByRole("dialog", { name: "素材を編集" });
    await expect(edit.locator(".overlay-shape-geo")).toBeVisible();
    // 開く動き (170ms) が終わってから、開いた直後に測った値 (紙面の大きさ・図形の大きさ) を読む。
    await page.waitForTimeout(400);
    const size = await edit.evaluate((element) => {
      const composite = element.querySelector<HTMLElement>(".material-edit-composite")!;
      const shape = element.querySelector<HTMLElement>(".overlay-shape-geo")!;
      return { composite: [composite.style.width, composite.style.height], shape: [shape.offsetWidth, shape.offsetHeight] };
    });
    await edit.getByRole("button", { name: "閉じる" }).first().click();
    await expect(edit).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(library).toBeHidden();
    return size;
  };
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const animated = await measure();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const still = await measure();
  expect(animated).toEqual(still);
  expect(animated.shape).toEqual([80, 44]);
});
