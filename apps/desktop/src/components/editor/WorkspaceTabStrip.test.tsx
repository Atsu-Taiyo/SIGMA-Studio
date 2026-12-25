// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createEditorStore, EditorStoreProvider } from "@/features/editor-state";
import { setAppLocale } from "@/lib/i18n";
import type { DocumentMetadata } from "@/lib/storage";
import { aiWorkspaceTab, createSingleGroupWorkspaceLayout, type WorkspaceLayoutV2 } from "@/lib/workspace-tab-groups";

import { WorkspaceTabStrip, type WorkspaceTabStripProps } from "./WorkspaceTabStrip";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const metadata = ["a", "b"].map((fileId) => ({ fileId, title: `教材${fileId}` })) as unknown as DocumentMetadata[];

async function render(layout: WorkspaceLayoutV2, props: Partial<WorkspaceTabStripProps> = {}) {
  const handlers = { onCloseTab: vi.fn(), onCloseOtherTabs: vi.fn() };
  await act(async () => root.render(<EditorStoreProvider store={createEditorStore({ selectedId: null })}><WorkspaceTabStrip
    layout={layout} aiRoomTitles={new Map([["room", "AI の部屋"]])} metadata={metadata} activeFileId="a" loadingFileId={null}
    activeDocumentTitle="教材a" onActivateTab={vi.fn()} onMoveTab={vi.fn()} onSplitTab={vi.fn()} onFocusGroup={vi.fn()}
    {...handlers} {...props}
  /></EditorStoreProvider>));
  return handlers;
}

const openMenu = async (name: string) => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((element) => element.getAttribute("aria-label") === name);
  await act(async () => tab?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
};
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

describe("WorkspaceTabStrip の右クリックのメニュー", () => {
  it("「タブを閉じる」の次に、iPad と同じ「ほかを閉じる」を出し、押したタブとその組を渡す", async () => {
    const layout = createSingleGroupWorkspaceLayout(["a", "b"], "a");
    const { onCloseOtherTabs, onCloseTab } = await render(layout);
    await openMenu("教材b");
    expect(items().map((item) => item.textContent)).toEqual(["右に並べて開く", "下に並べて開く", "タブを閉じる", "ほかを閉じる"]);
    await act(async () => items()[3].click());
    expect(onCloseOtherTabs).toHaveBeenCalledWith("group-1", layout.groups[0].tabs[1]);
    expect(onCloseTab).not.toHaveBeenCalled();
  });

  it("ほかに閉じるタブが無いときは出さない", async () => {
    await render(createSingleGroupWorkspaceLayout(["a"], "a"));
    await openMenu("教材a");
    expect(items().map((item) => item.textContent)).toEqual(["右に並べて開く", "下に並べて開く", "タブを閉じる"]);
  });

  it("AI のタブでは出さない (iPad に無いタブで、教材を残す決まりが無い)", async () => {
    const base = createSingleGroupWorkspaceLayout(["a"], "a");
    const withAi = { ...base, groups: [{ ...base.groups[0], tabs: [...base.groups[0].tabs, aiWorkspaceTab("room", "a")] }] };
    await render(withAi);
    await openMenu("AI の部屋");
    expect(items().map((item) => item.textContent)).not.toContain("ほかを閉じる");
  });
});
