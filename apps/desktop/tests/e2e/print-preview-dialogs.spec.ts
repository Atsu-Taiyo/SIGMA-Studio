import { expect, test, type Locator, type Page } from "@playwright/test";

import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

/**
 * 印刷プレビュー (全画面の ModalFrame)、そこから開く書き出しの完了、ウィンドウを閉じる前の保存の確認。
 *
 * どれも共通の ModalFrame で、開くと決まった所へ焦点が移り、Tab は中だけを巡り、閉じると開いた元へ
 * 焦点が戻る。中のキーと押下は背後の本文へ届かない。プレビューから開いたダイアログとツールチップは
 * プレビューより手前に出て、プレビューは本文の上に浮かぶ表のツールバー (z-index 190) を覆う。
 * プレビューは body へ移さず `.app-shell` の中に置く (埋め込みの印刷で、紙面がアプリの位置に流れる)。
 * 重なり順は CSS と同じで、入れ子の段 (閉じるときの保存) は、後から開いた基本の段 (書き出しの完了) より手前にある。
 * 同じ段では DOM で後ろにある面が手前に描かれるので、body のダイアログを開いたままアプリの中のプレビューが開いても、
 * ダイアログが手前で操作の対象のまま残る。
 */

type ProbeWindow = Window & {
  __requestClose?: () => void;
  __failSave?: boolean;
  __closeCalls?: string[];
  __finishExport?: () => void;
  __menuAction?: (action: string) => void;
};

async function openEditor(page: Page, document: SigmaDocument = sampleDocument): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installDesktopRuntimeMock(page, document);
  await page.addInitScript(() => {
    const probe = window as ProbeWindow;
    const api = window.desktopAPI as unknown as {
      app: {
        onCloseRequested: (callback: () => void) => () => void;
        notifyCloseReady: () => Promise<boolean>;
        cancelCloseRequest: () => Promise<boolean>;
      };
      storage: { saveDocument: (...args: unknown[]) => Promise<unknown> };
      onMenuAction: (handler: (action: string) => void) => () => void;
    };
    probe.__closeCalls = [];
    // デスクトップのメニュー (File → PDF Preview… など) は、レンダラへ menu:action で届く。
    api.onMenuAction = (handler) => {
      probe.__menuAction = handler;
      return () => undefined;
    };
    api.app.onCloseRequested = (callback) => {
      probe.__requestClose = callback;
      return () => undefined;
    };
    api.app.notifyCloseReady = async () => { probe.__closeCalls!.push("ready"); return true; };
    api.app.cancelCloseRequest = async () => { probe.__closeCalls!.push("cancel"); return true; };
    const saveDocument = api.storage.saveDocument.bind(api.storage);
    api.storage.saveDocument = async (...args: unknown[]) => {
      if (probe.__failSave) throw new Error("e2e: 保存に失敗しました");
      return saveDocument(...args);
    };
  });
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
}

/** 編集画面の本文。プレビューの紙面も同じ部品で組むので、モーダルの面の中のものは除く。 */
const BODY_EDITOR = ".text-flow-editor:not([data-modal-backdrop] .text-flow-editor)";

async function focusBody(page: Page): Promise<void> {
  await page.locator(BODY_EDITOR).first().click();
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".text-flow-editor")))).toBe(true);
}

async function openPreview(page: Page): Promise<Locator> {
  await page.keyboard.press("ControlOrMeta+Shift+p");
  const preview = page.getByRole("dialog", { name: "PDFプレビュー", exact: true });
  await expect(preview).toBeVisible();
  return preview;
}

async function waitForPreviewReady(preview: Locator): Promise<Locator> {
  const save = preview.getByRole("button", { name: "PDF保存", exact: true });
  await expect(save).toBeEnabled({ timeout: 30_000 });
  return save;
}

/**
 * 要素の中心で一番手前にあるものが、`owner` の中にあるか。押下を通すツールチップ (`pointer-events: none`) は
 * `elementFromPoint` に拾われないので、測る間だけ押下を受ける状態にする。
 */
async function isTopmostAt(page: Page, target: Locator, owner: Locator): Promise<boolean> {
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const ownerHandle = await owner.elementHandle();
  return page.evaluate(({ x, y, owner: ownerElement }) => {
    const passThrough = ownerElement instanceof HTMLElement && getComputedStyle(ownerElement).pointerEvents === "none";
    if (passThrough) ownerElement.style.pointerEvents = "auto";
    const hit = document.elementFromPoint(x, y);
    if (passThrough) ownerElement.style.pointerEvents = "";
    return Boolean(hit && ownerElement?.contains(hit));
  }, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2, owner: ownerHandle });
}

/** Tab を押すたびに、焦点が `scope` (背面ごと) の中に留まるかを集める。 */
async function focusTrail(page: Page, scope: Locator, presses: number, shift = false): Promise<Array<{ inside: boolean; label: string }>> {
  const scopeHandle = await scope.evaluateHandle((element) => element.closest("[data-modal-backdrop]") ?? element);
  const trail: Array<{ inside: boolean; label: string }> = [];
  for (let index = 0; index < presses; index += 1) {
    await page.keyboard.press(shift ? "Shift+Tab" : "Tab");
    trail.push(await page.evaluate((root) => {
      const active = document.activeElement as HTMLElement | null;
      return {
        inside: Boolean(active && (root as Element).contains(active)),
        label: active?.getAttribute("aria-label") ?? active?.textContent?.trim() ?? "",
      };
    }, scopeHandle));
  }
  return trail;
}

async function backdropZIndex(dialog: Locator): Promise<number> {
  return dialog.evaluate((element) => Number(getComputedStyle(element.closest("[data-modal-backdrop]")!).zIndex));
}

async function bodyText(page: Page): Promise<string> {
  return page.locator(BODY_EDITOR).first().innerText();
}

/** 本文 (面の外の編集画面) が、どれも inert の中にあるか。 */
async function bodyIsolated(page: Page): Promise<boolean[]> {
  return page.locator(BODY_EDITOR).evaluateAll((elements) => elements.map((element) => element.closest("[inert]") !== null));
}

test.describe("print preview", () => {
  test("moves focus to its close button, keeps Tab and keys inside, ignores Escape, and returns focus to the body", async ({ page }) => {
    await openEditor(page);
    await focusBody(page);
    const before = await bodyText(page);

    const preview = await openPreview(page);
    const close = preview.getByRole("button", { name: "閉じる", exact: true });
    await expect(close).toBeFocused();
    await expect(preview).toHaveAttribute("aria-modal", "true");
    // body へ移さず、アプリの `.app-shell` の中に置く。背面 (本文を含む) は隔離し、プレビューを含む祖先は隔離しない。
    expect(await preview.evaluate((element) => element.closest("[data-modal-backdrop]")!.parentElement!.matches(".app-shell"))).toBe(true);
    expect(new Set(await bodyIsolated(page))).toEqual(new Set([true]));
    expect(await page.locator(".editor-menubar").first().evaluate((element) => element.closest("[inert]") !== null)).toBe(true);
    expect(await preview.evaluate((element) => element.closest("[inert]") === null)).toBe(true);
    expect(await backdropZIndex(preview)).toBe(5000);
    // 全画面の面の背面は暗幕を持たない (面が透けている開きぎわに画面を暗くしない)。
    expect(await preview.evaluate((element) => getComputedStyle(element.closest("[data-modal-backdrop]")!).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    await waitForPreviewReady(preview);

    // 閉じるボタンから前後へ巡っても、紙面の中の操作を含めてプレビューの外へ出ない。
    const backward = await focusTrail(page, preview, 6, true);
    await close.focus();
    const forward = await focusTrail(page, preview, 6);
    expect([...backward, ...forward].every((step) => step.inside), JSON.stringify([...backward, ...forward])).toBe(true);

    // Esc では閉じない。中で押したキーや押下は背後の本文へ届かない。
    await page.keyboard.press("Escape");
    await expect(preview).toBeVisible();
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type("x");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ControlOrMeta+z");
    await preview.locator(".preview-scroll").click({ position: { x: 20, y: 20 } });
    await expect(preview).toBeVisible();
    expect(await bodyText(page)).toBe(before);

    expect(await isTopmostAt(page, preview.locator(".preview-scroll"), preview)).toBe(true);

    await close.click();
    await expect(preview).toBeHidden();
    expect(new Set(await bodyIsolated(page))).toEqual(new Set([false]));
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".text-flow-editor")))).toBe(true);
  });

  test("covers the floating table toolbar that was open in the body", async ({ page }) => {
    await openEditor(page, tableDocument());
    await page.waitForTimeout(800);
    const shape = page.locator('[data-overlay-shape-id="preview_table"]').first();
    await expect(shape).toBeVisible();
    const box = (await shape.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await expect(shape.locator(".overlay-table-shape.editing")).toBeVisible();
    await shape.getByTestId("overlay-table-column-boundary").first().click();
    const toolbar = page.locator(".overlay-table-floating-toolbar");
    await expect(toolbar).toBeVisible();
    expect(await isTopmostAt(page, toolbar, toolbar)).toBe(true);

    const preview = await openPreview(page);
    // ツールバー (z-index 190) は残っているが、全画面のプレビュー (5000) の下になる。
    await expect(toolbar).toHaveCount(1);
    expect(await isTopmostAt(page, toolbar, preview)).toBe(true);
  });
});

test.describe("pdf export success dialog", () => {
  test("opens above the preview, closes with Escape, its close button, or a backdrop press, and returns focus to save", async ({ page }) => {
    await openEditor(page);
    const preview = await openPreview(page);
    const save = await waitForPreviewReady(preview);
    // 上にダイアログがある間、プレビューは背面として支援技術から隠れる (role では引けない)。
    const previewSurface = page.locator(".preview-drawer");
    const success = page.getByRole("dialog", { name: "PDFを保存しました", exact: true });
    const close = success.getByRole("button", { name: "閉じる", exact: true });

    await save.click();
    await expect(success).toBeVisible();
    await expect(close).toBeFocused();
    await expect(success).toHaveAttribute("aria-modal", "true");
    await expect(previewSurface).toHaveAttribute("aria-modal", "false");
    expect(await previewSurface.evaluate((element) => element.closest('[aria-hidden="true"]') !== null)).toBe(true);
    await expect(success).toContainText("PDFをこのPCに保存しました。");
    await expect(success.locator("code")).toHaveAttribute("title", /\.pdf$/u);
    expect(await backdropZIndex(success)).toBe(5000);
    expect(await success.evaluate((element, previewElement) => {
      const own = element.closest("[data-modal-backdrop]")!;
      const below = previewElement!.closest("[data-modal-backdrop]")!;
      return Boolean(below.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING);
    }, await previewSurface.elementHandle())).toBe(true);
    expect(await isTopmostAt(page, success, success)).toBe(true);

    // 中の操作は閉じるボタンだけなので、Tab はそこに留まる。中の押下ではダイアログもプレビューも閉じない。
    const trail = [...await focusTrail(page, success, 3), ...await focusTrail(page, success, 3, true)];
    expect(trail.every((step) => step.inside && step.label === "閉じる"), JSON.stringify(trail)).toBe(true);
    await success.locator("code").click();
    await expect(success).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(success).toBeHidden();
    await expect(preview).toBeVisible();
    await expect(save).toBeFocused();

    await save.click();
    await expect(close).toBeFocused();
    await close.click();
    await expect(success).toBeHidden();
    await expect(save).toBeFocused();

    await save.click();
    await expect(close).toBeFocused();
    // 背面の押下では閉じるが、下のプレビューは閉じない。押下のあとの焦点は ModalFrame 共通の動き
    // (押した所に焦点を移せる要素が無ければ body) で、このダイアログ固有の決まりは無い。
    await page.mouse.click(8, 880);
    await expect(success).toBeHidden();
    await expect(preview).toBeVisible();
  });

  test("shows the failed export toast inside the preview with its tooltip above the preview", async ({ page }) => {
    await openEditor(page);
    const preview = await openPreview(page);
    const save = await waitForPreviewReady(preview);
    await page.evaluate(() => { (window as ProbeWindow).__failSave = true; });
    await save.click();
    const toast = preview.getByRole("alert").filter({ hasText: "e2e: 保存に失敗しました" });
    await expect(toast).toBeVisible();
    expect(await isTopmostAt(page, toast, toast)).toBe(true);

    await toast.getByRole("button", { name: "エラーを閉じる", exact: true }).hover();
    const tooltip = page.getByRole("tooltip").filter({ hasText: "エラーを閉じる" });
    await expect(tooltip).toBeVisible();
    expect(await isTopmostAt(page, tooltip, tooltip)).toBe(true);
  });
});

test.describe("window close save dialog", () => {
  async function requestCloseWithFailedSave(page: Page): Promise<Locator> {
    await focusBody(page);
    await page.keyboard.type("変更");
    await page.evaluate(() => {
      const probe = window as ProbeWindow;
      probe.__failSave = true;
      probe.__requestClose!();
    });
    const dialog = page.getByRole("dialog", { name: "保存できませんでした", exact: true });
    await expect(dialog).toBeVisible({ timeout: 20_000 });
    return dialog;
  }

  const closeCalls = (page: Page) => page.evaluate(() => [...(window as ProbeWindow).__closeCalls!]);

  test("focuses retry, cycles the three choices, keeps keys inside, and cancels with Escape", async ({ page }) => {
    await openEditor(page);
    const dialog = await requestCloseWithFailedSave(page);
    const retry = dialog.getByRole("button", { name: "もう一度保存", exact: true });
    await expect(retry).toBeFocused();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(await dialog.evaluate((element) => document.getElementById(element.getAttribute("aria-describedby")!)?.textContent))
      .toBe("終了する前に、もう一度保存を試すか、保存せずに閉じるかを選んでください。");
    await expect(dialog.getByRole("alert")).toHaveText("e2e: 保存に失敗しました");
    await expect(dialog.getByRole("button", { name: "閉じる", exact: true })).toHaveCount(0);
    expect(await backdropZIndex(dialog)).toBe(5100);
    expect(await isTopmostAt(page, dialog, dialog)).toBe(true);

    const forward = await focusTrail(page, dialog, 4);
    expect(forward.map((step) => step.label)).toEqual(["キャンセル", "保存せずに閉じる", "もう一度保存", "キャンセル"]);
    const backward = await focusTrail(page, dialog, 2, true);
    expect(backward.map((step) => step.label)).toEqual(["もう一度保存", "保存せずに閉じる"]);

    const before = await bodyText(page);
    await page.keyboard.type("zz");
    await dialog.getByRole("alert").click();
    await expect(dialog).toBeVisible();
    expect(await bodyText(page)).toBe(before);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await closeCalls(page)).toEqual(["cancel"]);
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".text-flow-editor")))).toBe(true);
  });

  test("stays in front of a PDF export done dialog that opens behind it, and its first Escape cancels the close", async ({ page }) => {
    await openEditor(page);
    // 書き出しを保留にしておき、プレビューを閉じて編集を続ける。
    await page.evaluate(() => {
      const probe = window as ProbeWindow;
      const file = (window.desktopAPI as unknown as {
        file: { exportPdf: (payload: { suggestedName?: string; pageCount: number }) => Promise<unknown> };
      }).file;
      file.exportPdf = (payload) => new Promise((resolve) => {
        probe.__finishExport = () => resolve({ filePath: `/Users/e2e/Downloads/${payload.suggestedName ?? "document.pdf"}`, pageCount: payload.pageCount });
      });
    });
    const preview = await openPreview(page);
    await (await waitForPreviewReady(preview)).click();
    await expect.poll(() => page.evaluate(() => typeof (window as ProbeWindow).__finishExport)).toBe("function");
    await preview.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(preview).toBeHidden();

    // 閉じるときの保存が失敗して確かめが出たあとで、書き出しが終わり、完了 (基本の段) が開く。
    const dialog = await requestCloseWithFailedSave(page);
    const retry = dialog.getByRole("button", { name: "もう一度保存", exact: true });
    await expect(retry).toBeFocused();
    await page.evaluate(() => (window as ProbeWindow).__finishExport!());
    const success = page.locator(".pdf-export-success-dialog");
    await expect(success).toBeAttached();

    // 手前に見えている保存の確かめが、操作の対象のまま。後から開いた完了は背面として隔離される。
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(success).toHaveAttribute("aria-modal", "false");
    expect(await success.evaluate((element) => element.closest("[inert]") !== null)).toBe(true);
    expect(await dialog.evaluate((element) => element.closest("[inert]") === null)).toBe(true);
    await expect(retry).toBeFocused();
    expect(await isTopmostAt(page, dialog, dialog)).toBe(true);
    expect((await focusTrail(page, dialog, 2)).map((step) => step.label)).toEqual(["キャンセル", "保存せずに閉じる"]);

    // 最初の Esc は、閉じるのをキャンセルする。完了はそのあとで操作の対象になる。
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await closeCalls(page)).toEqual(["cancel"]);
    const successDialog = page.getByRole("dialog", { name: "PDFを保存しました", exact: true });
    await expect(successDialog).toHaveAttribute("aria-modal", "true");
    await expect(successDialog.getByRole("button", { name: "閉じる", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(successDialog).toBeHidden();
    expect(await closeCalls(page)).toEqual(["cancel"]);
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".text-flow-editor")))).toBe(true);
  });

  test("runs each choice: cancel by a backdrop press, close without saving, and retry", async ({ page }) => {
    await openEditor(page);
    let dialog = await requestCloseWithFailedSave(page);
    await page.mouse.click(8, 8);
    await expect(dialog).toBeHidden();
    expect(await closeCalls(page)).toEqual(["cancel"]);

    dialog = await requestCloseWithFailedSave(page);
    await dialog.getByRole("button", { name: "保存せずに閉じる", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await closeCalls(page)).toEqual(["cancel", "ready"]);

    dialog = await requestCloseWithFailedSave(page);
    await page.evaluate(() => { (window as ProbeWindow).__failSave = false; });
    await dialog.getByRole("button", { name: "もう一度保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await closeCalls(page)).toEqual(["cancel", "ready", "ready"]);
  });
});

function tableDocument(): SigmaDocument {
  const id = "preview_table";
  const document = structuredClone(sampleDocument) as SigmaDocument;
  document.docId = "doc_e2e_print_preview_table";
  document.content = [{ type: "paragraph", id: "p_preview_table", children: [{ type: "text", text: "本文です。".repeat(20) }] }];
  document.pageLayout = {
    ...document.pageLayout!,
    overlay: {
      overlaySnapshot: {
        version: 1,
        shapes: [{
          id,
          type: "tableShape",
          x: 160,
          y: 320,
          rotation: 0,
          props: {
            w: 240,
            h: 68,
            table: {
              version: 1,
              kind: "plain",
              columns: [
                { id: `${id}_c1`, width: { mode: "fr", value: 1, min: 60 } },
                { id: `${id}_c2`, width: { mode: "fr", value: 1, min: 60 } },
              ],
              rows: [{ id: `${id}_r1`, height: { mode: "auto", min: 34 }, role: "body" }],
              cells: [
                { id: `${id}_x1`, rowId: `${id}_r1`, columnId: `${id}_c1`, content: [{ type: "paragraph", id: `${id}_p1`, align: "center", children: [{ type: "text", text: "あ" }] }] },
                { id: `${id}_x2`, rowId: `${id}_r1`, columnId: `${id}_c2`, content: [{ type: "paragraph", id: `${id}_p2`, align: "center", children: [{ type: "text", text: "い" }] }] },
              ],
              grid: { borderColor: "#111827", borderWidth: 1, borderStyle: "solid", showOuterBorder: true, showInnerBorders: true },
              defaultCellStyle: { align: "center", verticalAlign: "middle", paddingX: 8, paddingY: 5, color: "#111827", fontSize: 15, fontWeight: "normal" },
            },
          },
        }],
        assets: {},
      },
    },
  } as SigmaDocument["pageLayout"];
  return document;
}

test.describe("dialogs and the print preview opened in either order", () => {
  async function runMenuAction(page: Page, action: string): Promise<void> {
    await expect.poll(() => page.evaluate(() => typeof (window as ProbeWindow).__menuAction)).toBe("function");
    await page.evaluate((name) => (window as ProbeWindow).__menuAction!(name), action);
  }

  const DIALOGS = [
    {
      name: "設定",
      open: (page: Page) => runMenuAction(page, "open-settings"),
    },
    {
      name: "ショートカット設定",
      open: async (page: Page) => {
        await page.getByRole("button", { name: "設定", exact: true }).click();
        // 項目名の後ろにショートカットの表記が付くので、名前は部分一致で探す。
        await page.getByRole("menuitem", { name: "ショートカット設定" }).click();
      },
    },
    {
      name: "ページ設定",
      open: async (page: Page) => {
        await page.getByRole("button", { name: "設定", exact: true }).click();
        await page.getByRole("menuitem", { name: "ページ設定", exact: true }).click();
      },
    },
  ] as const;

  for (const { name, open } of DIALOGS) {
    test(`keeps ${name} in front and in charge when the menu opens the preview behind it`, async ({ page }) => {
      await openEditor(page);
      await focusBody(page);
      await open(page);
      const dialog = page.getByRole("dialog", { name, exact: true });
      await expect(dialog).toBeVisible();

      // 開いたまま、デスクトップのメニュー File → PDF Preview… を選ぶ。
      await runMenuAction(page, "print-document");
      const previewSurface = page.locator(".preview-drawer");
      await expect(previewSurface).toBeAttached();
      await expect(previewSurface).toHaveAttribute("aria-modal", "false");
      expect(await previewSurface.evaluate((element) => element.closest("[inert]") !== null)).toBe(true);
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(await dialog.evaluate((element) => element.closest("[inert]") === null && element.contains(document.activeElement))).toBe(true);
      const closeButton = dialog.getByRole("button", { name: "閉じる", exact: true });
      expect(await isTopmostAt(page, closeButton, dialog)).toBe(true);

      if (name === "設定") {
        // 手前の設定のボタンが効く。既定のフォントの一覧を開き、選ばれている項目を選び直して閉じる (値は変えない)。
        await dialog.getByRole("combobox", { name: "既定のフォント" }).click();
        const fonts = page.getByRole("listbox");
        await expect(fonts).toBeVisible();
        await fonts.locator('[role="option"][aria-selected="true"]').click();
        await expect(fonts).toHaveCount(0);
        await expect(dialog).toHaveAttribute("aria-modal", "true");
      }

      // 最初の Esc は手前のダイアログだけを閉じ、焦点はプレビューへ移る。
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      const preview = page.getByRole("dialog", { name: "PDFプレビュー", exact: true });
      await expect(preview).toHaveAttribute("aria-modal", "true");
      expect(await preview.evaluate((element) => element.closest("[inert]") === null)).toBe(true);
      await expect(preview.getByRole("button", { name: "閉じる", exact: true })).toBeFocused();
      expect(new Set(await bodyIsolated(page))).toEqual(new Set([true]));
    });
  }

  test("puts settings opened from the menu over the preview and returns focus to the preview", async ({ page }) => {
    await openEditor(page);
    await focusBody(page);
    const preview = await openPreview(page);
    const previewClose = preview.getByRole("button", { name: "閉じる", exact: true });
    await expect(previewClose).toBeFocused();

    await runMenuAction(page, "open-settings");
    const settings = page.getByRole("dialog", { name: "設定", exact: true });
    await expect(settings).toHaveAttribute("aria-modal", "true");
    expect(await settings.evaluate((element) => element.closest("[inert]") === null && element.contains(document.activeElement))).toBe(true);
    const previewSurface = page.locator(".preview-drawer");
    await expect(previewSurface).toHaveAttribute("aria-modal", "false");
    expect(await previewSurface.evaluate((element) => element.closest("[inert]") !== null)).toBe(true);
    expect(await isTopmostAt(page, settings.getByRole("button", { name: "閉じる", exact: true }), settings)).toBe(true);

    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(preview).toHaveAttribute("aria-modal", "true");
    await expect(previewClose).toBeFocused();
  });

  test("returns focus to the body after the language dialog, settings and the preview behind them close, so Space types a space", async ({ page }) => {
    await openEditor(page);
    await focusBody(page);
    const before = await bodyText(page);
    const url = page.url();

    // 本文 → メニューの「設定…」→「表示言語を変更」→ メニューの File → PDF Preview…
    await runMenuAction(page, "open-settings");
    const settings = page.getByRole("dialog", { name: "設定", exact: true });
    await expect(settings).toHaveAttribute("aria-modal", "true");
    const languageTrigger = settings.getByRole("button", { name: /^表示言語を変更/ });
    await languageTrigger.click();
    const language = page.getByRole("dialog", { name: "表示言語を選択", exact: true });
    await expect(language).toHaveAttribute("aria-modal", "true");
    await runMenuAction(page, "print-document");
    const previewSurface = page.locator(".preview-drawer");
    await expect(previewSurface).toHaveAttribute("aria-modal", "false");
    await expect(language).toHaveAttribute("aria-modal", "true");

    // Esc 2回で、表示言語・設定の順に閉じ、焦点はプレビューの「閉じる」へ移る。
    await page.keyboard.press("Escape");
    await expect(language).toHaveCount(0);
    await expect(languageTrigger).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    const preview = page.getByRole("dialog", { name: "PDFプレビュー", exact: true });
    const previewClose = preview.getByRole("button", { name: "閉じる", exact: true });
    await expect(previewClose).toBeFocused();

    // プレビューを閉じると、開く前の本文へ戻る (文書で最初のボタン「ワークスペース」へは移らない)。
    await previewClose.click();
    await expect(preview).toHaveCount(0);
    expect(new Set(await bodyIsolated(page))).toEqual(new Set([false]));
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".text-flow-editor")))).toBe(true);

    // 続けて Space を押しても画面は変わらず、本文に空白が入る。
    await page.keyboard.press("Space");
    await expect.poll(() => bodyText(page)).not.toBe(before);
    expect((await bodyText(page)).replace(/[\s ]/g, "")).toBe(before.replace(/[\s ]/g, ""));
    await expect(page.locator(BODY_EDITOR).first()).toBeVisible();
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".text-flow-editor")))).toBe(true);
    expect(page.url()).toBe(url);
  });
});
