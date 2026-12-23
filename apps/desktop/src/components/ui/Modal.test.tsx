// @vitest-environment happy-dom

import { act, StrictMode, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLocale } from "@/lib/i18n/react";

import { ModalBody, ModalFrame, ModalHeader, returnModalFocusTo } from "./Modal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ModalFrame", () => {
  let root: Root;

  beforeEach(() => {
    setAppLocale("ja");
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
  });

  async function nextFrame() {
    await act(async () => {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    });
  }

  function pressEscape() {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  }

  it("marks the fullscreen size on the backdrop and the surface", async () => {
    await act(async () => {
      root.render(
        <ModalFrame open onDismiss={() => {}} size="fullscreen" ariaLabel="PDFプレビュー" surfaceClassName="preview-drawer">
          <button type="button">閉じる</button>
        </ModalFrame>,
      );
    });
    const surface = document.body.querySelector<HTMLElement>('[role="dialog"]')!;

    expect(surface.dataset.size).toBe("fullscreen");
    expect(surface.parentElement?.dataset.size).toBe("fullscreen");
    expect(surface.parentElement?.hasAttribute("data-modal-backdrop")).toBe(true);
    expect(surface.classList.contains("preview-drawer")).toBe(true);
    expect(surface.getAttribute("aria-label")).toBe("PDFプレビュー");
  });

  it("asks for no focus ring on the first button when a pointer opened it, and keeps the ring for a key", async () => {
    const focus = vi.spyOn(HTMLButtonElement.prototype, "focus");
    for (const [input, ring] of [[new PointerEvent("pointerdown"), false], [new KeyboardEvent("keydown", { key: "Enter" }), undefined]] as const) {
      window.dispatchEvent(input);
      focus.mockClear();
      await act(async () => root.render(<ModalFrame open onDismiss={() => {}} size="sm" ariaLabel="確認"><button type="button">閉じる</button></ModalFrame>));
      await nextFrame();
      expect((focus.mock.calls[0]?.[0] as { focusVisible?: boolean }).focusVisible).toBe(ring);
      await act(async () => root.render(null));
    }
    focus.mockRestore();
  });

  it("marks the body only while it is scrolled, so the line under the header shows then", async () => {
    const onScroll = vi.fn();
    await act(async () => {
      root.render(
        <ModalFrame open onDismiss={() => {}} ariaLabel="設定">
          <ModalHeader title="設定" onClose={() => {}} />
          <ModalBody onScroll={onScroll}><p>本文</p></ModalBody>
        </ModalFrame>,
      );
    });
    const body = document.body.querySelector<HTMLElement>("[data-padding]")!;
    const scrollTo = (top: number) => act(async () => {
      body.scrollTop = top;
      body.dispatchEvent(new Event("scroll"));
    });

    expect(body.hasAttribute("data-scrolled")).toBe(false);
    await scrollTo(12);
    expect(body.hasAttribute("data-scrolled")).toBe(true);
    await scrollTo(0);
    expect(body.hasAttribute("data-scrolled")).toBe(false);
    expect(onScroll).toHaveBeenCalledTimes(2);
  });

  it("describes the surface with the given element and keeps the header title as its name", async () => {
    await act(async () => {
      root.render(
        <ModalFrame open onDismiss={() => {}} size="sm" ariaDescribedBy="close-save-description">
          <ModalHeader title="保存できませんでした" onClose={() => {}} hideCloseButton />
          <ModalBody><p id="close-save-description">説明</p></ModalBody>
        </ModalFrame>,
      );
    });
    const surface = document.body.querySelector<HTMLElement>('[role="dialog"]')!;

    expect(surface.getAttribute("aria-describedby")).toBe("close-save-description");
    expect(document.getElementById(surface.getAttribute("aria-labelledby")!)?.textContent).toBe("保存できませんでした");
    expect(surface.querySelector("button")).toBeNull();
  });

  it("puts a dialog opened from a fullscreen surface on top and leaves Escape to it", async () => {
    const closePreview = vi.fn();
    const closeChild = vi.fn();
    const render = (childOpen: boolean) => root.render(
      <ModalFrame open onDismiss={closePreview} size="fullscreen" closeOnEscape={false} ariaLabel="PDFプレビュー">
        <button type="button" data-modal-initial-focus>プレビューを閉じる</button>
        <ModalFrame open={childOpen} onDismiss={closeChild} size="sm" ariaLabel="保存しました">
          <button type="button">閉じる</button>
        </ModalFrame>
      </ModalFrame>,
    );
    await act(async () => render(false));
    await nextFrame();
    const previewClose = document.body.querySelector<HTMLButtonElement>("button")!;
    expect(document.activeElement).toBe(previewClose);

    pressEscape();
    expect(closePreview).not.toHaveBeenCalled();

    await act(async () => render(true));
    await nextFrame();
    const [preview, child] = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'));
    const [previewBackdrop, childBackdrop] = [preview.parentElement!, child.parentElement!];
    expect(child.getAttribute("aria-modal")).toBe("true");
    expect(preview.getAttribute("aria-modal")).toBe("false");
    expect(previewBackdrop.compareDocumentPosition(childBackdrop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(previewBackdrop.hasAttribute("inert")).toBe(true);
    expect(child.contains(document.activeElement)).toBe(true);

    pressEscape();
    expect(closeChild).toHaveBeenCalledTimes(1);
    expect(closePreview).not.toHaveBeenCalled();

    await act(async () => render(false));
    expect(previewBackdrop.hasAttribute("inert")).toBe(false);
    expect(preview.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(previewClose);
  });

  it("leaves Escape to IME composition and to the parts inside that own it", async () => {
    const dismiss = vi.fn();
    await act(async () => {
      root.render(
        <ModalFrame open onDismiss={dismiss} size="sm" ariaLabel="素材の編集">
          <input aria-label="名前" data-modal-initial-focus />
          <div data-owns-escape=""><button type="button">図の編集面</button></div>
        </ModalFrame>,
      );
    });
    await nextFrame();
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="名前"]')!;
    expect(document.activeElement).toBe(input);

    // 変換中の Esc (isComposing、または keyCode 229) は変換の取り消し。
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    // 自分で Esc を使う所 (図の編集面など) の中の Esc は、その部品が受ける。
    const surfaceButton = document.body.querySelector<HTMLButtonElement>("[data-owns-escape] button")!;
    surfaceButton.focus();
    const owned = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    surfaceButton.dispatchEvent(owned);
    expect(owned.defaultPrevented).toBe(false);
    expect(dismiss).not.toHaveBeenCalled();

    // それ以外の場所では、焦点がどこにあっても Esc で閉じる。
    input.focus();
    pressEscape();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("keeps a surface in place without the body portal and isolates the siblings on its way to the body", async () => {
    // ホストのページが、アプリの外 (body の直下) に持つ要素。
    const hostChrome = document.createElement("header");
    document.body.prepend(hostChrome);
    const isolated = (element: Element) => element.hasAttribute("inert") && element.getAttribute("aria-hidden") === "true";
    const render = ({ open, childOpen = false, toast = false }: { open: boolean; childOpen?: boolean; toast?: boolean }) => root.render(
      <div className="app">
        <main><button type="button">本文</button></main>
        {toast ? <aside className="toast">通知</aside> : null}
        <ModalFrame open={open} portal={false} onDismiss={() => {}} size="fullscreen" closeOnEscape={false} ariaLabel="PDFプレビュー">
          <button type="button" data-modal-initial-focus>プレビューを閉じる</button>
          <ModalFrame open={childOpen} onDismiss={() => {}} size="sm" ariaLabel="保存しました">
            <button type="button">閉じる</button>
          </ModalFrame>
        </ModalFrame>
      </div>,
    );
    await act(async () => render({ open: false }));
    const app = document.body.querySelector<HTMLElement>(".app")!;
    const container = app.parentElement!;
    const main = app.querySelector("main")!;
    main.querySelector("button")!.focus();

    await act(async () => render({ open: true }));
    await nextFrame();
    const preview = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const previewBackdrop = preview.parentElement!;
    // 置いた場所 (アプリの中) に描き、body へは移さない。
    expect(previewBackdrop.parentElement).toBe(app);
    expect(preview.getAttribute("aria-modal")).toBe("true");
    // 面から body までの各段の兄弟を隔離し、面を含む祖先は隔離しない。
    expect({ main: isolated(main), hostChrome: isolated(hostChrome), app: app.hasAttribute("inert"), container: container.hasAttribute("inert") })
      .toEqual({ main: true, hostChrome: true, app: false, container: false });
    expect(document.activeElement?.textContent).toBe("プレビューを閉じる");

    // 開いている間に増えた兄弟も隔離する。
    await act(async () => render({ open: true, toast: true }));
    expect(isolated(app.querySelector(".toast")!)).toBe(true);

    // 上に body のダイアログが開くと、面を含むアプリの根ごと隔離し、閉じると面の隔離へ戻る。
    await act(async () => render({ open: true, toast: true, childOpen: true }));
    await nextFrame();
    const child = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find((element) => element !== preview)!;
    expect(child.parentElement!.parentElement).toBe(document.body);
    expect(isolated(container)).toBe(true);
    expect(preview.getAttribute("aria-modal")).toBe("false");
    await act(async () => render({ open: true, toast: true }));
    expect({ container: container.hasAttribute("inert"), main: isolated(main), preview: preview.getAttribute("aria-modal") })
      .toEqual({ container: false, main: true, preview: "true" });

    await act(async () => render({ open: false, toast: true }));
    expect([main, hostChrome, app.querySelector(".toast")!].map((element) => element.hasAttribute("inert") || element.hasAttribute("aria-hidden")))
      .toEqual([false, false, false]);
    expect(document.activeElement).toBe(main.querySelector("button"));
  });
});

describe("ModalFrame keeps Tab inside", () => {
  let root: Root;

  beforeEach(() => {
    // happy-dom は配置をしない。実際のブラウザでも、下の「止まらない部品」はどれも大きさを持っている。
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  /** 面の中の `from` から Tab を押し、折り返した先を返す。折り返さずブラウザに任せたときは null。 */
  function tab(from: string, shiftKey = false): string | null {
    document.getElementById(from)!.focus();
    expect(document.activeElement?.id).toBe(from);
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented ? document.activeElement!.id : null;
  }

  async function open(children: ReactNode) {
    await act(async () => root.render(
      <ModalFrame open onDismiss={() => {}} size="sm" ariaLabel="設定"><button type="button" id="first">閉じる</button>{children}</ModalFrame>,
    ));
  }

  // `fieldset[disabled]` の中は、happy-dom の `:disabled` が見ないので `tests/e2e/dialog-focus.spec.ts` で確かめる。
  it.each<[string, () => ReactNode]>([
    ["hidden with visibility", () => <><button type="button" id="last">保存</button><button type="button" style={{ visibility: "hidden" }}>高さ</button></>],
    ["inside a hidden part", () => <><button type="button" id="last">保存</button><div style={{ visibility: "hidden" }}><button type="button">高さ</button></div></>],
    ["inside closed details", () => <details><summary id="last" tabIndex={0}>詳細</summary><p><button type="button">控えを作る</button></p></details>],
    ["a radio next to the chosen one", () => <><input type="radio" name="scope" id="last" defaultChecked /><input type="radio" name="scope" /></>],
  ])("wraps at the last part that takes focus when the end is %s", async (_, children) => {
    await open(children());
    expect(tab("last")).toBe("first");
    expect(tab("first", true)).toBe("last");
    // 途中では折り返さず、ブラウザの順に任せる。
    expect(tab("first")).toBeNull();
    expect(tab("last", true)).toBeNull();
  });

  it("wraps from a focused part that is not a Tab stop itself", async () => {
    await open(<><button type="button" id="save">保存</button><div id="page" tabIndex={-1}>紙面</div></>);
    expect(tab("page")).toBe("first");
    expect(tab("page", true)).toBeNull();
    expect(tab("save")).toBe("first");
  });

  it("goes on to the parts of details that are open and to every radio while none is chosen", async () => {
    await open(<>
      <input type="radio" name="scope" id="all" /><input type="radio" name="scope" id="some" />
      <details open><summary>詳細</summary><p><button type="button" id="copy">控えを作る</button></p></details>
    </>);
    expect(tab("some")).toBeNull();
    expect(tab("copy")).toBe("first");
    expect(tab("first", true)).toBe("copy");
  });
});

describe("ModalFrame layer precedence", () => {
  let container: HTMLDivElement;
  let root: Root;

  function modal(name: string, layer: "base" | "nested") {
    const dismiss = vi.fn();
    return {
      dismiss,
      frame: (
        <ModalFrame key={name} open ariaLabel={name} layer={layer} onDismiss={dismiss}>
          <button type="button" data-modal-initial-focus>{name}の最初の操作</button>
          <button type="button">{name}の次の操作</button>
        </ModalFrame>
      ),
    };
  }

  function renderDialogs(modals: ReturnType<typeof modal>[]) {
    root.render(<>
      <button type="button">別の操作</button>
      <button type="button" id="modal-trigger">ダイアログを開く</button>
      {modals.map(({ frame }) => frame)}
    </>);
  }

  function render(...modals: ReturnType<typeof modal>[]) {
    act(() => renderDialogs(modals));
    act(() => vi.advanceTimersToNextFrame());
  }

  function dialog(name: string) {
    return document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${name}"]`)!;
  }

  function modalState(element: HTMLElement) {
    return {
      ariaModal: element.getAttribute("aria-modal"),
      inert: element.parentElement!.hasAttribute("inert"),
    };
  }

  function pressEscape() {
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape", bubbles: true, cancelable: true,
      }));
    });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    // happy-dom has no layout, so give the focus helpers a visible client rect.
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    render();
    container.querySelector<HTMLButtonElement>("#modal-trigger")!.focus();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps a nested dialog active when a base notification opens later", () => {
    const confirmation = modal("確認", "nested");
    const notification = modal("完了通知", "base");
    const trigger = document.activeElement;
    render(confirmation);
    const confirmationDialog = dialog("確認");
    const confirmationAction = confirmationDialog.querySelectorAll("button")[1];
    confirmationAction.focus();

    render(confirmation, notification);
    const notificationDialog = dialog("完了通知");
    expect(Array.from(document.querySelectorAll("[data-modal-backdrop]"), (backdrop) => backdrop.getAttribute("data-layer")))
      .toEqual(["nested", "base"]);
    expect.soft({
      confirmation: modalState(confirmationDialog),
      notification: modalState(notificationDialog),
      focused: document.activeElement?.textContent,
    }).toEqual({
      confirmation: { ariaModal: "true", inert: false },
      notification: { ariaModal: "false", inert: true },
      focused: confirmationAction.textContent,
    });

    // Electron can commit the dismissal before the next document listener runs.
    confirmation.dismiss.mockImplementationOnce(() => flushSync(() => renderDialogs([notification])));
    pressEscape();
    expect({
      confirmationDismissals: confirmation.dismiss.mock.calls.length,
      notificationDismissals: notification.dismiss.mock.calls.length,
    }).toEqual({
      confirmationDismissals: 1,
      notificationDismissals: 0,
    });

    expect(confirmationDialog.isConnected).toBe(false);
    expect(modalState(notificationDialog)).toEqual({ ariaModal: "true", inert: false });
    expect(document.activeElement).toBe(notificationDialog.querySelector("button"));
    pressEscape();
    expect(notification.dismiss).toHaveBeenCalledTimes(1);

    render();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container.hasAttribute("aria-hidden")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it.each([
    ["base", "base"],
    ["nested", "nested"],
    ["base", "nested"],
  ] as const)("activates the later %s → %s dialog and returns focus when it closes", (firstLayer, secondLayer) => {
    const first = modal("最初", firstLayer);
    const second = modal("後から", secondLayer);
    render(first);
    const firstDialog = dialog("最初");
    const firstAction = firstDialog.querySelectorAll("button")[1];
    firstAction.focus();

    render(first, second);
    const secondDialog = dialog("後から");
    expect(modalState(firstDialog)).toEqual({ ariaModal: "false", inert: true });
    expect(modalState(secondDialog)).toEqual({ ariaModal: "true", inert: false });
    expect(document.activeElement).toBe(secondDialog.querySelector("button"));

    pressEscape();
    expect(second.dismiss).toHaveBeenCalledTimes(1);
    expect(first.dismiss).not.toHaveBeenCalled();
    render(first);
    expect(modalState(firstDialog)).toEqual({ ariaModal: "true", inert: false });
    expect(document.activeElement).toBe(firstAction);
  });
});

describe("ModalFrame paint order across placements", () => {
  let container: HTMLDivElement;
  let root: Root;
  const closeSettings = vi.fn();
  const closePreview = vi.fn();

  // 設定は body へ移すダイアログ、プレビューはアプリの中に置く全画面の面 (印刷プレビューと同じ置き方)。
  // どちらも同じ段 (base) なので、見た目では DOM で後ろにある body の設定が手前になる。
  function renderApp({ settings, preview }: { settings: boolean; preview: boolean }) {
    act(() => root.render(<>
      <div className="app">
        <main><button type="button" id="modal-trigger">本文</button></main>
        <ModalFrame open={preview} portal={false} size="fullscreen" ariaLabel="PDFプレビュー" onDismiss={closePreview}>
          <button type="button" data-modal-initial-focus>プレビューを閉じる</button>
        </ModalFrame>
      </div>
      <ModalFrame open={settings} ariaLabel="設定" onDismiss={closeSettings}>
        <button type="button" data-modal-initial-focus>設定の最初の操作</button>
        <button type="button">設定の次の操作</button>
      </ModalFrame>
    </>));
    act(() => vi.advanceTimersToNextFrame());
  }

  function dialog(name: string) {
    return document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${name}"]`)!;
  }

  function state(name: string) {
    const element = dialog(name);
    return { ariaModal: element.getAttribute("aria-modal"), isolated: element.closest("[inert]") !== null };
  }

  function pressEscape() {
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    closeSettings.mockReset();
    closePreview.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    renderApp({ settings: false, preview: false });
    container.querySelector<HTMLButtonElement>("#modal-trigger")!.focus();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps a body dialog in front when an in-place surface opens behind it later", () => {
    const trigger = document.activeElement;
    renderApp({ settings: true, preview: false });
    const settingsAction = dialog("設定").querySelectorAll("button")[1];
    settingsAction.focus();

    // 設定を開いたまま、メニューなどからプレビューを開く。
    renderApp({ settings: true, preview: true });
    expect({ settings: state("設定"), preview: state("PDFプレビュー"), focused: document.activeElement?.textContent }).toEqual({
      settings: { ariaModal: "true", isolated: false },
      preview: { ariaModal: "false", isolated: true },
      focused: "設定の次の操作",
    });

    // 最初の Esc は手前の設定だけを閉じる。
    pressEscape();
    expect({ settings: closeSettings.mock.calls.length, preview: closePreview.mock.calls.length }).toEqual({ settings: 1, preview: 0 });
    renderApp({ settings: false, preview: true });
    expect(state("PDFプレビュー")).toEqual({ ariaModal: "true", isolated: false });
    expect(container.querySelector("main")!.hasAttribute("inert")).toBe(true);
    expect(document.activeElement?.textContent).toBe("プレビューを閉じる");

    pressEscape();
    expect(closePreview).toHaveBeenCalledTimes(1);
    renderApp({ settings: false, preview: false });
    expect(container.querySelector("main")!.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("puts a body dialog opened from an in-place surface in front and returns focus to the surface", () => {
    const trigger = document.activeElement;
    renderApp({ settings: false, preview: true });
    expect(document.activeElement?.textContent).toBe("プレビューを閉じる");

    renderApp({ settings: true, preview: true });
    expect({ settings: state("設定"), preview: state("PDFプレビュー"), focused: document.activeElement?.textContent }).toEqual({
      settings: { ariaModal: "true", isolated: false },
      preview: { ariaModal: "false", isolated: true },
      focused: "設定の最初の操作",
    });

    pressEscape();
    expect({ settings: closeSettings.mock.calls.length, preview: closePreview.mock.calls.length }).toEqual({ settings: 1, preview: 0 });
    renderApp({ settings: false, preview: true });
    expect(state("PDFプレビュー")).toEqual({ ariaModal: "true", isolated: false });
    expect(document.activeElement?.textContent).toBe("プレビューを閉じる");

    pressEscape();
    expect(closePreview).toHaveBeenCalledTimes(1);
    renderApp({ settings: false, preview: false });
    expect(document.activeElement).toBe(trigger);
  });
});

describe("ModalFrame focus return across a chain of surfaces", () => {
  let container: HTMLDivElement;
  let root: Root;
  const closeSettings = vi.fn();
  const closeLanguage = vi.fn();
  const closePreview = vi.fn();

  // 実アプリの手順: 本文 → 設定 → 設定の中の「表示言語を変更」から入れ子の言語のダイアログ → メニューから印刷プレビュー
  // (アプリの中に置く全画面の面なので、設定より下に開く)。文書で最初のボタンは、左上の「ワークスペース」。
  function renderApp({ settings, language, preview, menuItem = false }: {
    settings: boolean; language: boolean; preview: boolean; menuItem?: boolean;
  }) {
    act(() => root.render(<>
      <div className="app">
        <header><button type="button">ワークスペース</button></header>
        <main>
          <div id="body-editor" tabIndex={0}>本文</div>
          {menuItem ? <button type="button" id="menu-item">メニューの項目</button> : null}
        </main>
        <ModalFrame open={preview} portal={false} size="fullscreen" ariaLabel="PDFプレビュー" onDismiss={closePreview}>
          <button type="button" data-modal-initial-focus>プレビューを閉じる</button>
        </ModalFrame>
      </div>
      <ModalFrame open={settings} ariaLabel="設定" onDismiss={closeSettings}>
        <button type="button" data-modal-initial-focus>設定の最初の操作</button>
        <button type="button" id="language-trigger">表示言語を変更</button>
      </ModalFrame>
      <ModalFrame open={language} layer="nested" ariaLabel="表示言語を選択" onDismiss={closeLanguage}>
        <button type="button" data-modal-initial-focus>Englishへ切り替える</button>
      </ModalFrame>
    </>));
    act(() => vi.advanceTimersToNextFrame());
  }

  function state(name: string) {
    const element = document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${name}"]`)!;
    return { ariaModal: element.getAttribute("aria-modal"), isolated: element.closest("[inert]") !== null };
  }

  function pressEscape() {
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  }

  function bodyEditor() {
    return container.querySelector<HTMLElement>("#body-editor")!;
  }

  /** 本文 → 設定 → 表示言語 → 後ろにプレビュー、の順に開く。 */
  function openThree() {
    renderApp({ settings: true, language: false, preview: false });
    expect(document.activeElement?.textContent).toBe("設定の最初の操作");
    document.querySelector<HTMLButtonElement>("#language-trigger")!.focus();
    renderApp({ settings: true, language: true, preview: false });
    expect(document.activeElement?.textContent).toBe("Englishへ切り替える");
    renderApp({ settings: true, language: true, preview: true });
    expect({ language: state("表示言語を選択"), settings: state("設定"), preview: state("PDFプレビュー") }).toEqual({
      language: { ariaModal: "true", isolated: false },
      settings: { ariaModal: "false", isolated: true },
      preview: { ariaModal: "false", isolated: true },
    });
    expect(document.activeElement?.textContent).toBe("Englishへ切り替える");
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    closeSettings.mockReset();
    closeLanguage.mockReset();
    closePreview.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    renderApp({ settings: false, language: false, preview: false });
    bodyEditor().focus();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("returns focus to the body after the three surfaces close from the front", () => {
    openThree();

    pressEscape();
    expect(closeLanguage).toHaveBeenCalledTimes(1);
    renderApp({ settings: true, language: false, preview: true });
    expect(document.activeElement?.textContent).toBe("表示言語を変更");

    pressEscape();
    expect(closeSettings).toHaveBeenCalledTimes(1);
    renderApp({ settings: false, language: false, preview: true });
    expect(state("PDFプレビュー")).toEqual({ ariaModal: "true", isolated: false });
    expect(document.activeElement?.textContent).toBe("プレビューを閉じる");

    // プレビューが受け継いだ戻り先 (設定の中の「表示言語を変更」) はもう無い。たどった先の本文へ戻り、
    // 文書で最初のボタン (ワークスペース) には焦点を置かない。
    renderApp({ settings: false, language: false, preview: false });
    expect(document.activeElement).toBe(bodyEditor());
  });

  it("returns focus to the body when the middle surface closes first", () => {
    openThree();

    // 手前の言語のダイアログを残したまま、間の設定だけが閉じる。焦点は手前に残る。
    renderApp({ settings: false, language: true, preview: true });
    expect(state("表示言語を選択")).toEqual({ ariaModal: "true", isolated: false });
    expect(document.activeElement?.textContent).toBe("Englishへ切り替える");

    // 言語の戻り先 (設定の中のボタン) は消えたので、次に一番上になるプレビューが焦点を受ける。
    renderApp({ settings: false, language: false, preview: true });
    expect(document.activeElement?.textContent).toBe("プレビューを閉じる");

    renderApp({ settings: false, language: false, preview: false });
    expect(document.activeElement).toBe(bodyEditor());
  });

  it("returns focus to the place a closed menu hands over, when its item opened the dialog", () => {
    renderApp({ settings: false, language: false, preview: false, menuItem: true });
    container.querySelector<HTMLButtonElement>("#menu-item")!.focus();
    renderApp({ settings: true, language: false, preview: false, menuItem: true });
    // 開いた元の項目が消える (閉じたメニューの項目)。
    renderApp({ settings: true, language: false, preview: false });
    const inDialog = document.activeElement!;
    // ダイアログの中の場所や、どのダイアログにも入っていない場所からは渡さない。
    expect(returnModalFocusTo(inDialog, document.querySelector<HTMLElement>("#language-trigger")!)).toBe(false);
    expect(returnModalFocusTo(bodyEditor(), container.querySelector<HTMLElement>("header button")!)).toBe(false);
    // 閉じたメニュー (ContextMenu) が、メニューを開く前の場所 (本文) をダイアログに渡す。
    expect(returnModalFocusTo(inDialog, bodyEditor())).toBe(true);
    // 戻り先が決まった後は上書きしない。
    expect(returnModalFocusTo(inDialog, container.querySelector<HTMLElement>("header button")!)).toBe(false);

    renderApp({ settings: false, language: false, preview: false });
    expect(document.activeElement).toBe(bodyEditor());
  });

  it("keeps the place it opened from through the StrictMode effect replay", () => {
    function renderStrict({ language, menuItem }: { language: boolean; menuItem: boolean }) {
      act(() => root.render(<StrictMode>
        <ModalFrame open ariaLabel="設定" onDismiss={closeSettings}>
          <button type="button" data-modal-initial-focus>設定の最初の操作</button>
          <button type="button" id="menu-trigger">設定の項目の操作</button>
          {menuItem ? <button type="button" id="menu-item">メニューの項目</button> : null}
        </ModalFrame>
        <ModalFrame open={language} ariaLabel="表示言語を選択" onDismiss={closeLanguage}>
          <button type="button" data-modal-initial-focus>Englishへ切り替える</button>
        </ModalFrame>
      </StrictMode>));
      act(() => vi.advanceTimersToNextFrame());
    }
    renderStrict({ language: false, menuItem: true });
    document.querySelector<HTMLButtonElement>("#menu-item")!.focus();
    // メニューの項目が消えると同時に、上の面が開く (メニューの「編集」から編集のダイアログを開くのと同じ)。
    renderStrict({ language: true, menuItem: false });
    expect(document.activeElement?.textContent).toBe("Englishへ切り替える");
    // 付け直しの前の片付けで焦点が下の面の最初の操作へ移っても、それを戻り先にしない。
    const menuTrigger = document.querySelector<HTMLElement>("#menu-trigger")!;
    expect(returnModalFocusTo(document.activeElement!, menuTrigger)).toBe(true);

    renderStrict({ language: false, menuItem: false });
    expect(document.activeElement).toBe(menuTrigger);
  });

  it("keeps the place a dialog opened from when a menu hands over another place", () => {
    renderApp({ settings: true, language: false, preview: false });
    expect(returnModalFocusTo(document.activeElement!, container.querySelector<HTMLElement>("header button")!)).toBe(false);
    renderApp({ settings: false, language: false, preview: false });
    expect(document.activeElement).toBe(bodyEditor());
  });

  it("leaves focus on the body instead of the first button when nothing to return to is left", () => {
    renderApp({ settings: false, language: false, preview: false, menuItem: true });
    container.querySelector<HTMLButtonElement>("#menu-item")!.focus();
    renderApp({ settings: true, language: false, preview: false, menuItem: true });
    expect(document.activeElement?.textContent).toBe("設定の最初の操作");

    // 開いた元の項目が、開いている間に消える (閉じたメニューの項目など)。
    renderApp({ settings: true, language: false, preview: false });
    renderApp({ settings: false, language: false, preview: false });
    expect(document.activeElement).toBe(document.body);
  });
});
