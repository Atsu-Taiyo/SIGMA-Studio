// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPACT_CHROME_MAX_WIDTH, NOTICE_CHROME_MAX_WIDTH, useCompactChrome } from "./use-compact-chrome";

let root: Root;
let container: HTMLDivElement;
let observers: Array<{ callback: () => void; disconnected: boolean }>;
let headerWidth = 0;
let menuWidth = 0;

function Shell({ withMenu = false }: { withMenu?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useCompactChrome(ref, "docs");
  return (
    <div ref={ref} className="app-shell">
      <header className="editor-menubar">
        {withMenu && (
          <div className="menubar-row">
            <div className="brand">
              <nav className="app-menu-list" />
            </div>
          </div>
        )}
      </header>
    </div>
  );
}

const shell = () => container.querySelector<HTMLElement>(".app-shell")!;
/** ウィンドウやサイドバーの幅が変わったことにする。 */
const resizeHeader = (width: number) => {
  headerWidth = width;
  act(() => observers.forEach((observer) => !observer.disconnected && observer.callback()));
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  observers = [];
  headerWidth = 1000;
  menuWidth = 0;
  globalThis.ResizeObserver = class {
    private readonly entry: { callback: () => void; disconnected: boolean };
    constructor(callback: () => void) {
      this.entry = { callback, disconnected: false };
      observers.push(this.entry);
    }
    observe() {}
    unobserve() {}
    disconnect() { this.entry.disconnected = true; }
  } as unknown as typeof ResizeObserver;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.classList.contains("editor-menubar") ? headerWidth : 0; } });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.classList.contains("app-menu-list") ? menuWidth : 0; } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
});

describe("useCompactChrome", () => {
  it.each([
    ["chromeCompact", COMPACT_CHROME_MAX_WIDTH],
    ["chromeNoticeCompact", NOTICE_CHROME_MAX_WIDTH],
  ])("sets %s only while the title bar's column is narrower than its threshold", (mark, threshold) => {
    headerWidth = threshold;
    act(() => root.render(<Shell />));
    expect(shell().dataset[mark]).toBeUndefined();
    resizeHeader(threshold - 1);
    expect(shell().dataset[mark]).toBe("true");
    resizeHeader(threshold);
    expect(shell().dataset[mark]).toBeUndefined();
  });

  it("starts out marked when the column is already narrow, and clears the mark on unmount", () => {
    headerWidth = 600;
    act(() => root.render(<Shell />));
    const element = shell();
    expect(element.dataset).toMatchObject({ chromeCompact: "true", chromeNoticeCompact: "true" });
    act(() => root.unmount());
    expect(element.dataset.chromeCompact).toBeUndefined();
    expect(element.dataset.chromeNoticeCompact).toBeUndefined();
    root = createRoot(container);
  });

  // メニューの幅がタイトルの列の下限にならないよう、測った幅を CSS に渡す。狭いとき縮むのは
  // タイトルだけで、共有・過去の版などのボタンは押しつぶされない (controls.css)。
  it("passes the menu's width to the title bar and marks the shell while it can be measured", () => {
    menuWidth = 260;
    act(() => root.render(<Shell withMenu />));
    expect(shell().dataset.appMenuMeasured).toBe("true");
    expect(shell().style.getPropertyValue("--app-menu-width")).toBe("260px");

    menuWidth = 295;
    resizeHeader(540);
    expect(shell().style.getPropertyValue("--app-menu-width")).toBe("295px");

    // 隠れて測れないときは、メニューの幅で列を決める従来の並びに戻す。
    menuWidth = 0;
    resizeHeader(540);
    expect(shell().dataset.appMenuMeasured).toBeUndefined();
    expect(shell().style.getPropertyValue("--app-menu-width")).toBe("");

    menuWidth = 260;
    resizeHeader(540);
    const element = shell();
    act(() => root.unmount());
    expect(element.dataset.appMenuMeasured).toBeUndefined();
    expect(element.style.getPropertyValue("--app-menu-width")).toBe("");
    root = createRoot(container);
  });

  it("leaves the shell unmarked when the title bar has no menu (Word-style layout)", () => {
    act(() => root.render(<Shell />));
    expect(shell().dataset.appMenuMeasured).toBeUndefined();
  });
});
