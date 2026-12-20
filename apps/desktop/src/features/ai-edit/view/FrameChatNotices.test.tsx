// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { BoxBlockNode, ProblemNode, SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";
import type { CustomFrameTarget } from "@/lib/custom-frame";
import { FRAME_LIBRARY_STORAGE_KEY } from "@/lib/frame-library";
import type { DesktopAiSkillDraftResult } from "@/types/desktop";

import { frameChatStore } from "../application/frame-chat-store";
import { frameChatKey } from "../model/frame-chat";
import { FrameChatNotices } from "./FrameChatNotices";

const SVG = '<svg viewBox="0 0 160 100"><rect x="2" y="2" width="156" height="96" fill="none" stroke="#c0a"/></svg>';
const KEY = frameChatKey("doc", { kind: "problem", id: "p1" });
const BOX = createBoxBlock("tcolorbox", "定理", { id: "box_1" });
const PROBLEM = { type: "problem", id: "p1", tags: [], lead: [], prompt: [], solution: [], hints: [] } as unknown as ProblemNode;
const DOCUMENT = { content: [PROBLEM, BOX] } as unknown as SigmaDocument;

let container: HTMLDivElement;
let root: Root;
let finishRun: (result: DesktopAiSkillDraftResult) => void;

function startRun(id = "p1", documentIdentityKey = "doc", kind: CustomFrameTarget["kind"] = "problem") {
  (window as { desktopAPI?: unknown }).desktopAPI = {
    aiSkillDraft: {
      cancel: vi.fn(),
      generate: (...args: unknown[]) => {
        (args[2] as ((runId: string) => void) | undefined)?.("run-1");
        return new Promise<DesktopAiSkillDraftResult>((resolve) => { finishRun = resolve; });
      },
    },
  };
  const target = { kind, id };
  frameChatStore.send({
    key: frameChatKey(documentIdentityKey, target),
    documentIdentityKey,
    target,
    instruction: "桜の枠",
    provider: "claude",
    baseSvg: "",
  });
}

async function finish(result: DesktopAiSkillDraftResult) {
  await act(async () => {
    finishRun(result);
    await Promise.resolve();
  });
}

function mount(props: Partial<Parameters<typeof FrameChatNotices>[0]> = {}) {
  const onChange = (props.onChange ?? vi.fn()) as Mock;
  act(() => root.render(
    <FrameChatNotices documentIdentityKey="doc" document={DOCUMENT} onChange={onChange} {...props} />,
  ));
  return onChange;
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const useButton = () => document.body.querySelector<HTMLButtonElement>('[data-testid="custom-frame-ai-notice-use"]');
const buttonByText = (text: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === text);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  window.localStorage.removeItem(FRAME_LIBRARY_STORAGE_KEY);
  act(() => frameChatStore.resetForTests());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as { desktopAPI?: unknown }).desktopAPI;
});

describe("FrameChatNotices", () => {
  it("says nothing while nothing has finished, or when what finished belongs to another document", async () => {
    mount();
    expect(dialog()).toBeNull();

    act(() => startRun("p9", "other-doc"));
    await finish({ ok: true, text: SVG });
    expect(frameChatStore.getNotices()).toHaveLength(1);
    expect(dialog()).toBeNull();
  });

  it("tells the reader a frame is ready after the dialog was closed, and puts it on the problem when asked", async () => {
    const onChange = mount();
    act(() => startRun());
    await finish({ ok: true, text: SVG, message: "桜を四隅に入れました。" });

    expect(dialog()?.textContent).toContain("枠を描き終えました");
    expect(dialog()?.textContent).toContain("桜を四隅に入れました。");
    expect(dialog()?.querySelector("img")?.getAttribute("src")).toContain("data:image/svg+xml");

    act(() => useButton()!.click());

    expect(onChange).toHaveBeenCalledTimes(1);
    const [blockId, updater] = onChange.mock.calls[0];
    expect(blockId).toBe("p1");
    const updated = updater(PROBLEM);
    expect(updated.frame).toMatchObject({ enabled: true, styleId: "custom", custom: { width: 160, height: 100, slice: 24 } });
    // It is kept on the shelf of the user's own frames, as every frame put on a problem is.
    expect(JSON.parse(window.localStorage.getItem(FRAME_LIBRARY_STORAGE_KEY)!)).toHaveLength(1);
    expect(frameChatStore.getSession(KEY)?.appliedTurnId).not.toBeNull();
    expect(frameChatStore.getNotices()).toEqual([]);
    expect(dialog()).toBeNull();
  });

  it("puts a box's frame on the box, in the box's own words", async () => {
    const onChange = mount();
    act(() => startRun("box_1", "doc", "box"));
    await finish({ ok: true, text: SVG });

    expect(dialog()?.textContent).toContain("この囲み枠に使いますか？");
    expect(useButton()?.textContent).toBe("この囲み枠に使う");
    act(() => useButton()!.click());

    const [blockId, updater] = onChange.mock.calls[0];
    expect(blockId).toBe("box_1");
    const updated = updater(BOX) as BoxBlockNode;
    expect(updated.styleId).toBe("custom");
    expect(updated.frame?.custom).toMatchObject({ width: 160, height: 100, slice: 24 });
    expect(updated.blocks).toEqual(BOX.blocks);
    expect(JSON.parse(window.localStorage.getItem(FRAME_LIBRARY_STORAGE_KEY)!)).toHaveLength(1);
  });

  it("does not offer a box's frame to a problem that happens to have the box's id", async () => {
    mount({ document: { content: [{ ...PROBLEM, id: "box_1" }] } as unknown as SigmaDocument });
    act(() => startRun("box_1", "doc", "box"));
    await finish({ ok: true, text: SVG });

    expect(dialog()?.textContent).toContain("枠を描き終えました");
    expect(useButton()).toBeNull();
  });

  it("closes without touching the problem, and the drawing stays in the conversation", async () => {
    const onChange = mount();
    act(() => startRun());
    await finish({ ok: true, text: SVG });

    act(() => buttonByText("閉じる")!.click());

    expect(onChange).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(FRAME_LIBRARY_STORAGE_KEY)).toBeNull();
    expect(dialog()).toBeNull();
    const turn = frameChatStore.getSession(KEY)!.turns.at(-1)!;
    expect(turn.role === "assistant" && turn.drawing).toBeTruthy();
  });

  it("reports a failure without offering to use anything", async () => {
    mount();
    act(() => startRun());
    await finish({ ok: false, error: "生成がタイムアウトしました" });

    expect(dialog()?.textContent).toContain("枠を描けませんでした");
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("生成がタイムアウトしました");
    expect(useButton()).toBeNull();
  });

  it("does not offer to use a frame on a problem that has since been deleted", async () => {
    mount({ document: { content: [] } as unknown as SigmaDocument });
    act(() => startRun());
    await finish({ ok: true, text: SVG });

    expect(dialog()?.textContent).toContain("枠を描き終えました");
    expect(useButton()).toBeNull();
  });

  it("shows that a frame is being drawn while nobody is looking at the conversation, and can stop it", async () => {
    const cancel = vi.fn(async () => ({ ok: true, cancelled: true }));
    mount();
    act(() => startRun());
    (window as { desktopAPI?: { aiSkillDraft: { cancel: unknown } } }).desktopAPI!.aiSkillDraft.cancel = cancel;
    const busy = () => document.body.querySelector<HTMLElement>('[data-testid="custom-frame-ai-busy"]');
    expect(busy()?.textContent).toContain("枠を描いています");

    act(() => busy()!.querySelector("button")!.click());
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(busy()).toBeNull();
  });

  it("shows no status for a conversation that is on screen, or for another document's run", async () => {
    mount();
    let unwatch = () => {};
    act(() => { unwatch = frameChatStore.watch(KEY, () => {}); });
    act(() => startRun());
    expect(document.body.querySelector('[data-testid="custom-frame-ai-busy"]')).toBeNull();
    act(() => unwatch());
    expect(document.body.querySelector('[data-testid="custom-frame-ai-busy"]')).not.toBeNull();
    await finish({ ok: false, error: "x" });
    expect(document.body.querySelector('[data-testid="custom-frame-ai-busy"]')).toBeNull();

    act(() => startRun("p9", "other-doc"));
    expect(document.body.querySelector('[data-testid="custom-frame-ai-busy"]')).toBeNull();
  });

  it("shows one notice at a time", async () => {
    mount();
    act(() => startRun());
    await finish({ ok: true, text: SVG, message: "一つ目" });
    act(() => startRun());
    await finish({ ok: true, text: SVG, message: "二つ目" });

    expect(dialog()?.textContent).toContain("一つ目");
    act(() => buttonByText("閉じる")!.click());
    expect(dialog()?.textContent).toContain("二つ目");
  });
});
