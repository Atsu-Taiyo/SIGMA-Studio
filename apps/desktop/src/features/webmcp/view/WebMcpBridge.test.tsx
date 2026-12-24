// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createEmptyEditorDocument } from "@/lib/blank-document";
import { LETTERS, lettersAtOnce } from "../../../../tests/helpers/letters-at-once";
import { WebMcpBridge, type WebMcpBridgeProps } from "./WebMcpBridge";

it("leaves nothing to be drawn later with each letter while there is no proposal, however fast they come", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const document = createEmptyEditorDocument(), drawn = vi.fn();
  const ports: Omit<WebMcpBridgeProps, "getRevision"> = {
    enabled: false, instructionScopeId: "file", commitDocumentChange: vi.fn(), getDocument: () => document, getSelectedBlockId: () => null,
    getSelection: () => null, navigateToTarget: vi.fn(), onPreviewGroupsChange: vi.fn(), onHistoryChange: vi.fn(),
  } as never;
  let write: (letter: number) => void = () => {};
  function Shell() {
    const [letter, setLetter] = useState(0);
    useEffect(() => { write = setLetter; }, []);
    return <WebMcpBridge {...ports} getRevision={() => { drawn(); return letter; }}/>;
  }
  const root = createRoot(window.document.createElement("div"));
  act(() => root.render(<Shell/>));
  drawn.mockClear();
  lettersAtOnce(letter => write(letter));
  expect(drawn).toHaveBeenCalledTimes(LETTERS);
  act(() => root.unmount());
});
