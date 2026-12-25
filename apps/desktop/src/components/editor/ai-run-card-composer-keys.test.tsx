// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startRun } from "@/lib/ai/ai-run-controller";
import { sampleDocument } from "@/lib/sample-document";

import { AiRunCardComposer } from "./ai-run-card-composer";

vi.mock("@/lib/ai/ai-run-controller", async (original) => ({
  ...await original<typeof import("@/lib/ai/ai-run-controller")>(),
  startRun: vi.fn(),
}));

/** 変換を確定する Enter。Safari では変換が終わった後に届き、`keyCode` にしか印が残らない。 */
const CONFIRM = [
  ["Chromium", { key: "Enter", isComposing: true, keyCode: 229 }],
  ["Safari", { key: "Enter", isComposing: false, keyCode: 229 }],
] as const;
const ENTER = { key: "Enter", isComposing: false, keyCode: 13 };
const AT = "2026-12-25T00:00:00.000Z";

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(startRun).mockClear();
  window.desktopAPI = {
    storage: {
      listFiles: async () => [{ fileId: "file-2", workspaceId: "w", folderId: null, docId: "doc-2", title: "二次関数の復習", revision: 1, createdAt: AT, updatedAt: AT }],
      loadDocument: async () => sampleDocument,
    },
    aiResources: {
      getTree: async () => ({ resources: [{ id: "skill-1", kind: "skill", title: "作図の決まり", sourcePath: "", enabled: true, providers: ["claude"], loadMode: "manual", description: "", tags: [], updatedAt: AT }] }),
    },
  } as unknown as NonNullable<typeof window.desktopAPI>;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(
    <AiRunCardComposer
      roomId="room-1"
      documentIdentityKey="doc-1"
      document={sampleDocument}
      anchor={{ primaryBlockId: null, blockIds: [], shapeIds: [] }}
      provider="claude"
    />,
  ));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  delete window.desktopAPI;
  vi.unstubAllGlobals();
});

const field = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
const shown = (text: string) => container.textContent!.includes(text);

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
    field().setSelectionRange(text.length, text.length);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(init: KeyboardEventInit & { keyCode: number }) {
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

describe("AI の返事のカードの、続きの欄", () => {
  it.each(CONFIRM)("変換を確定する Enter では送らず、次の Enter で送る (%s)", async (_name, confirm) => {
    await type("例を足して");
    await press(confirm);
    expect(startRun).not.toHaveBeenCalled();
    expect(field().value).toBe("例を足して");

    await press(ENTER);
    expect(startRun).toHaveBeenCalledOnce();
    expect(field().value).toBe("");
  });

  it.each(CONFIRM)("変換を確定する Enter では @ の候補を選ばず、次の Enter で選ぶ (%s)", async (_name, confirm) => {
    await type("@二次");
    expect(shown("二次関数の復習")).toBe(true);
    await press(confirm);
    expect(field().value).toBe("@二次");

    await press(ENTER);
    expect(field().value).toBe("");
    expect(startRun).not.toHaveBeenCalled();
  });

  it.each(CONFIRM)("変換を確定する Enter では / の候補を選ばず、次の Enter で選ぶ (%s)", async (_name, confirm) => {
    await type("/作図");
    expect(shown("作図の決まり")).toBe(true);
    await press(confirm);
    expect(field().value).toBe("/作図");

    await press(ENTER);
    expect(field().value).toBe("");
    expect(startRun).not.toHaveBeenCalled();
  });
});
