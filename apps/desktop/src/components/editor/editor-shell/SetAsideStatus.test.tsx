// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createEditorStore, EditorStoreProvider, type EditorStore } from "@/features/editor-state";
import { SetAsideStatus, useForgetOpenedBackups } from "./SaveStatusIndicators";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let store: EditorStore;
const open = vi.fn(async () => {});

function Shell({ active, tabs }: { active: string; tabs: string[] }) {
  useForgetOpenedBackups(active, tabs);
  return <SetAsideStatus open={open} />;
}
const show = (active: string, tabs: string[]) => act(() => root.render(<EditorStoreProvider store={store}><Shell active={active} tabs={tabs} /></EditorStoreProvider>));
const setAside = (fileId: string) => act(() => store.getState().addUnopenedBackup(fileId));
const shown = () => container.querySelector("[role=status]")?.textContent ?? null;

beforeEach(() => {
  open.mockClear();
  store = createEditorStore({ selectedId: null });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  show("a", ["a"]);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

it("offers the newest set-aside material until each one has been opened", () => {
  expect(shown()).toBeNull();
  setAside("backup-1");
  show("a", ["a", "backup-1"]);
  setAside("backup-2");
  show("a", ["a", "backup-1", "backup-2"]);
  expect(shown()).toContain("別の教材に残しました");
  act(() => container.querySelector("button")!.click());
  expect(open).toHaveBeenCalledExactlyOnceWith("backup-2");

  show("backup-2", ["a", "backup-1", "backup-2"]);
  act(() => container.querySelector("button")!.click());
  expect(open).toHaveBeenLastCalledWith("backup-1");
  show("backup-1", ["a", "backup-1", "backup-2"]);
  expect(shown()).toBeNull();
  show("a", ["a", "backup-1", "backup-2"]);
  expect(shown()).toBeNull();
});

it("goes away with the closed tab, but not because the material has no tab", () => {
  setAside("backup-1");
  show("a", ["a", "b"]);
  expect(shown()).not.toBeNull();
  show("a", ["a", "b", "backup-1"]);
  expect(shown()).not.toBeNull();
  show("a", ["a", "b"]);
  expect(shown()).toBeNull();
});
