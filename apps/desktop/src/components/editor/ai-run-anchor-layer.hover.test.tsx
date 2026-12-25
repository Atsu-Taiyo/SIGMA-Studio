// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { aiRunSessionStore } from "@/lib/ai/ai-run-session-store";
import { createBlankDocument } from "@/lib/blank-document";

import { AiRunAnchorLayer } from "./ai-run-anchor-layer";

const ROOM_ID = "room-hover-test";
const document_ = createBlankDocument();
let root: Root;

function page(covered: boolean) {
  return (
    <main>
      <AiRunAnchorLayer
        documentIdentityKey="file"
        document={document_}
        blockRects={new Map([["block", { id: "block", top: 20, left: 40, width: 500, height: 24 }]])}
        blockIdsWithProposalCards={new Set()}
        canvasElement={null}
        onFocusSession={() => {}}
      />
      {covered && <div data-cover="" />}
    </main>
  );
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  aiRunSessionStore.startRun(ROOM_ID, {
    runId: "run", provider: "chatgpt", startedAt: Date.now(),
    anchor: { primaryBlockId: "block", blockIds: ["block"], shapeIds: [], documentId: "file" },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(page(true)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  aiRunSessionStore.resetSession(ROOM_ID);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("opens its card when what covered it goes away under the pointer", async () => {
  await act(async () => root.render(page(false)));
  expect(document.querySelector(".ai-run-anchor-card")).toBeNull();

  // The browser then says only this: the pointer is over the badge, and it came from the parent of what is gone.
  await act(async () => {
    document.querySelector(".ai-run-anchor-badge-logo")!.dispatchEvent(new MouseEvent("mouseover", {
      bubbles: true, relatedTarget: document.querySelector("main"),
    }));
  });

  expect(document.querySelector(".ai-run-anchor-card")).not.toBeNull();
});
