// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DocumentSessionContext } from "@/components/editor/document-session-context";
import type { DocumentSession } from "@/features/document-session/contracts";
import { createTranslator } from "@/lib/i18n";

import { KeptPagesNotice } from "./KeptPagesNotice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listeners = new Set<() => void>();
const session = { subscribeKeptPages: (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
} } as DocumentSession;
const undo = () => act(() => listeners.forEach(listener => listener()));
const wait = (time: number) => act(() => { vi.advanceTimersByTime(time); });
const notice = () => document.querySelector('[data-toast="info"]')?.textContent;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<DocumentSessionContext value={session}><KeptPagesNotice/></DocumentSessionContext>));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

it("tells why a page is still there after an undo, and goes away by itself", () => {
  expect(notice()).toBeUndefined();
  undo();
  expect(notice()).toBe("ほかの書き込みがあるため、ページは残しました");
  wait(5_000);
  // Another page kept meanwhile: the time to read it starts again.
  undo();
  wait(5_000);
  expect(notice()).toBeDefined();
  wait(1_000);
  expect(notice()).toBeUndefined();
  act(() => root.render(null));
  expect(listeners.size).toBe(0);
});

it("has the English words", () => {
  expect(createTranslator("en", "editor")("status.pageKept")).toBe("Kept the page because it has other writing on it");
});
