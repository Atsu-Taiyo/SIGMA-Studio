import { expect, type CDPSession, type Locator, type Page } from "@playwright/test";

/**
 * ModalFrame で組んだダイアログの、重なり・焦点・キーの検査。
 * 置き換えたダイアログごとの e2e (教材一覧・素材・テンプレート) が使う。
 */

export type OpenDialog = { name: string; modal: boolean; inert: boolean; zIndex: string | null };

/** 開いているダイアログを DOM の順 (同じ段では後ろほど手前) に、名前・aria-modal・隔離・背面の z-index で返す。 */
export async function openDialogs(page: Page): Promise<OpenDialog[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).map((dialog) => {
    const labelledBy = dialog.getAttribute("aria-labelledby");
    const name = dialog.getAttribute("aria-label") ?? (labelledBy ? document.getElementById(labelledBy)?.textContent ?? "" : "");
    const backdrop = dialog.closest<HTMLElement>("[data-modal-backdrop]");
    return {
      name,
      modal: dialog.getAttribute("aria-modal") === "true",
      inert: dialog.closest("[inert]") !== null,
      zIndex: backdrop ? getComputedStyle(backdrop).zIndex : null,
    };
  }));
}

/** 面の四隅の内側と中心で、いちばん手前に描かれているのがこの面 (か面の中の要素) であること。 */
export async function expectPaintedInFront(dialog: Locator): Promise<void> {
  const hits = await dialog.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const inset = 16;
    const points: Array<[number, number]> = [
      [rect.left + inset, rect.top + inset],
      [rect.right - inset, rect.top + inset],
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + inset, rect.bottom - inset],
      [rect.right - inset, rect.bottom - inset],
    ];
    return points.map(([x, y]) => element.contains(document.elementFromPoint(x, y)));
  });
  expect(hits).toEqual([true, true, true, true, true]);
}

/** Tab・Shift+Tab を繰り返しても、焦点がこの面の背面 (面と、面の中から開いて背面へ出した部品) の外へ出ないこと。 */
export async function expectTabStaysInside(page: Page, dialog: Locator, presses = 16): Promise<void> {
  for (let index = 0; index < presses; index += 1) {
    await page.keyboard.press(index % 4 === 3 ? "Shift+Tab" : "Tab");
    const inside = await dialog.evaluate((element) => {
      const backdrop = element.closest("[data-modal-backdrop]") ?? element;
      return document.activeElement !== null && document.activeElement !== document.body && backdrop.contains(document.activeElement);
    });
    expect(inside, `Tab ${index + 1} 回目の焦点がダイアログの中にある`).toBe(true);
  }
}

/** いま焦点のある要素に印を付ける。閉じたあとに同じ要素へ戻ったかを `expectFocusReturned` で確かめる。 */
export async function markFocusedElement(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    document.querySelectorAll("[data-e2e-return-target]").forEach((element) => element.removeAttribute("data-e2e-return-target"));
    active?.setAttribute("data-e2e-return-target", "");
    return active === document.body || !active ? "body" : `${active.tagName}:${active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 24) ?? ""}`;
  });
}

export async function expectFocusReturned(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-e2e-return-target") ?? false)).toBe(true);
}

/** 焦点のある要素の短い説明 (失敗したときに読める形)。 */
export async function focusedDescription(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body) return "body";
    return `${active.tagName}:${active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 24) ?? ""}`;
  });
}

/** CDP で日本語入力の変換を始める (Chromium の IME と同じ composition イベントが出る)。 */
export async function startComposition(page: Page, steps: string[]): Promise<CDPSession> {
  const session = await page.context().newCDPSession(page);
  for (const text of steps) {
    await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  }
  return session;
}

/** 変換を確定する Enter (keyCode 229 の keydown のあとに確定した文字が入る)。 */
export async function commitCompositionWithEnter(session: CDPSession, committed: string): Promise<void> {
  await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 36 });
  await session.send("Input.insertText", { text: committed });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 36 });
}

/** 変換を取り消す Esc (keyCode 229 の keydown のあとに変換中の文字が消える)。 */
export async function cancelCompositionWithEscape(session: CDPSession): Promise<void> {
  await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 53 });
  await session.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 53 });
}
