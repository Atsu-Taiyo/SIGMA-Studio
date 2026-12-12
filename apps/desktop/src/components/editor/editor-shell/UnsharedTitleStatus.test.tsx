// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SharedCatalogStatus, UnsharedTitle } from "@/lib/runtime/shared-catalog";
import type { DesktopAPI } from "@/types/desktop";
import { UnsharedTitleStatus } from "./SaveStatusIndicators";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// What main keeps, and when it sends: `electron/collaboration/shared-titles.test.ts`.
const status = (...unsharedTitles: UnsharedTitle[]): SharedCatalogStatus => ({ state: "ready", actorId: "owner", revision: 1, ...(unsharedTitles.length ? { unsharedTitles } : {}) });
const title = (change: Partial<UnsharedTitle> = {}): UnsharedTitle => ({ nodeId: "node-1", title: "B", state: "failed", retrying: false, ...change });
let root: Root;
let container: HTMLElement;
let answer: PromiseWithResolvers<SharedCatalogStatus>;
let listeners: Set<(status: SharedCatalogStatus) => void>;
const retryTitle = vi.fn(async () => {});

/** A window that has just opened. */
function open() {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root.render(<UnsharedTitleStatus />));
}
const close = () => { act(() => root.unmount()); container.remove(); };
const change = (next: SharedCatalogStatus) => act(() => listeners.forEach((listener) => listener(next)));
const shown = () => container.querySelector("[role=status]");
const button = () => container.querySelector("button")!;

beforeEach(() => {
  answer = Promise.withResolvers();
  listeners = new Set();
  retryTitle.mockClear();
  window.desktopAPI = { sharedCatalog: {
    status: () => answer.promise, retryTitle,
    onChange: (listener: (next: SharedCatalogStatus) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  } } as unknown as DesktopAPI;
  open();
});
afterEach(() => {
  close();
  delete window.desktopAPI;
});

it("shows what main already has when the window opens, and follows it", async () => {
  expect(shown()).toBeNull();
  await act(async () => answer.resolve(status(title())));
  expect(shown()!.textContent).toContain("教材名の共有に失敗");
  expect(shown()!.getAttribute("title")).toContain("「B」");
  change(status());
  expect(shown()).toBeNull();

  close();
  expect(listeners.size).toBe(0);
  answer = Promise.withResolvers();
  answer.resolve(status(title({ title: "C" })));
  open();
  await act(async () => {});
  expect(shown()!.getAttribute("title")).toContain("「C」");
});

it("does not go back to an answer older than a change", async () => {
  change(status());
  await act(async () => answer.resolve(status(title())));
  expect(shown()).toBeNull();
});

it("retries the node it shows, the latest one", () => {
  change(status(title(), title({ nodeId: "node-2", title: "C" })));
  act(() => button().click());
  expect(retryTitle).toHaveBeenCalledExactlyOnceWith("node-2");
  change(status(title({ nodeId: "node-2", title: "C", retrying: true })));
  expect(button().disabled).toBe(true);
});

it("says when the account may not rename the material", () => {
  change(status(title({ state: "denied" })));
  expect(shown()!.textContent).toContain("権限がなく共有できません");
  expect(shown()!.getAttribute("title")).toContain("「B」");
  expect(button().disabled).toBe(false);
});
