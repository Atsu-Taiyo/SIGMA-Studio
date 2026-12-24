// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type * as AiConnectionModule from "@/lib/ai/ai-connection";
import { aiChatRoomsStore } from "@/lib/ai/ai-run-controller";
import { createBlankDocument } from "@/lib/blank-document";

import { AiEditPanel } from "./AiEditPanel";
import { EMPTY_OVERLAY_SELECTION } from "./editor-shell/constants";

// The panel shows the text field once the AI is known to be connected, which it asks anew each time it is made.
const connection = vi.hoisted(() => ({ state: { kind: "loggedIn" } }));
vi.mock("@/lib/ai/ai-connection", async (original) => ({
  ...await original<typeof AiConnectionModule>(),
  useAiConnection: () => connection, useClaudeConnection: () => connection,
  useGeminiConnection: () => connection, useSigmaAiConnection: () => connection,
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  vi.useRealTimers();
  connection.state = { kind: "loggedIn" };
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const sigmaDocument = createBlankDocument();
/** Like the shell: the panel is made anew when it goes to the side chat, and back above the page, unseen, when that is closed. */
function show(place: "inline" | "sidebar" | "closed", documentIdentityKey = "file") {
  const variant = place === "sidebar" ? "sidebar" : "inline";
  root.render(
    <StrictMode>
      <AiEditPanel
        key={variant} variant={variant} inlineSessionId={1} inlineOpen={place === "inline"} inlineAnchor={{ left: 0, top: 0 }}
        document={sigmaDocument} documentIdentityKey={documentIdentityKey} selectedId={null} selectedBlock={null}
        reference={null} overlaySelection={EMPTY_OVERLAY_SELECTION}
        staleProposalGroups={[]} onDiscardStaleProposals={() => undefined}
        onPromoteToSidebar={() => show("sidebar", documentIdentityKey)}
      />
    </StrictMode>,
  );
}
const field = () => document.querySelector<HTMLTextAreaElement>(".ai-chat-composer textarea");
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
async function write(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
    field()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const openSideChat = () => act(async () => {
  document.querySelector<HTMLElement>('button[aria-label="サイドチャットで開く"]')!.click();
});

/** Writes above the page and opens the side chat, whose text field comes after `meanwhile`. */
async function continueInSideChat(text: string, meanwhile = () => {}) {
  await act(async () => show("inline"));
  await settle();
  await write(text);
  connection.state = { kind: "checking" };
  await openSideChat();
  expect(field()).toBeNull();
  meanwhile();
  connection.state = { kind: "loggedIn" };
  await act(async () => show("sidebar"));
  await settle();
}

it("moves what has been written to the side chat, with the caret after it", async () => {
  await continueInSideChat("この図を直して");

  expect(field()!.value).toBe("この図を直して");
  expect(document.activeElement).toBe(field());
  expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([7, 7]);
});

it("leaves the caret where the person has put it before the text field came", async () => {
  const page = document.body.appendChild(document.createElement("input"));
  await continueInSideChat("この図を直して", () => page.focus());

  expect(field()!.value).toBe("この図を直して");
  expect(document.activeElement).toBe(page);
});

it("keeps what is written as soon as the side chat is open", async () => {
  await act(async () => show("inline"));
  await settle();
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  await openSideChat();
  await write("すぐに書いた文");
  await act(async () => { vi.runAllTimers(); });

  expect(field()!.value).toBe("すぐに書いた文");
});

it("keeps the conversation when the side chat is closed", async () => {
  await act(async () => show("inline"));
  await settle();
  await openSideChat();
  const active = () => [aiChatRoomsStore.getActiveRoomId("file"), aiChatRoomsStore.getRoomsForDocument("file").length];
  const before = active();
  await act(async () => show("closed"));
  await settle();

  expect(active()).toEqual(before);
});

it("starts empty in another material", async () => {
  await act(async () => show("sidebar"));
  await write("前の教材への指示");
  await act(async () => show("sidebar", "other file"));
  await settle();

  expect(field()!.value).toBe("");
});
