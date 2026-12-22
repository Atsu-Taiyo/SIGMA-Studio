// @vitest-environment happy-dom

import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Editor } from "@tiptap/core";

import { TextFlowEditor } from "@/components/editor/TextFlowEditor";
import { clearTextRunSpan, getTextRunEditors } from "@/components/editor/text-flow/text-run-span";
import { isTextFlowMeasurementReady } from "@/components/editor/text-flow/measurement-revision";
import type { TextFlowBlock } from "@/features/text-editing";

let container: HTMLDivElement;
let root: Root;

const paragraph = (id: string, text: string): TextFlowBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const editorOf = (group: string): Editor => {
  const editors = getTextRunEditors(group);
  expect(editors).toHaveLength(1);
  return editors[0].editor;
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  clearTextRunSpan();
  act(() => root.unmount());
  container.remove();
});

describe("a surface which is created again", () => {
  // Only the first text of a document has a placeholder. When sheets change places, the text which
  // comes first loses its break and gets the placeholder, and its editor is created again.
  it("reports the content it was created with, and not the content of the first mount", async () => {
    let change: (next: { blocks: TextFlowBlock[]; first: boolean }) => void = () => {};
    function Host() {
      const [{ blocks, first }, set] = useState<{ blocks: TextFlowBlock[]; first: boolean }>({
        blocks: [{ ...paragraph("p1", "本文"), pagination: { break: true } } as TextFlowBlock], first: false,
      });
      useEffect(() => { change = set; }, []);
      return <TextFlowEditor
        blocks={blocks} selectedId={null} historyRevision={0} onSelect={() => {}} textRunGroupId="again" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
        showPlaceholder={first} onChange={() => {}}
      />;
    }
    await act(async () => root.render(<Host />));
    const before = editorOf("again");
    expect(isTextFlowMeasurementReady(container)).toBe(true);

    await act(async () => change({ blocks: [paragraph("p1", "本文と続き")], first: true }));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    const after = editorOf("again");
    expect(after).not.toBe(before);
    expect(after.state.doc.textContent).toBe("本文と続き");
    expect(isTextFlowMeasurementReady(container)).toBe(true);

    // And back again: neither the text nor the report may be the one of an earlier editor.
    await act(async () => change({ blocks: [paragraph("p1", "書き直し")], first: false }));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(editorOf("again").state.doc.textContent).toBe("書き直し");
    expect(isTextFlowMeasurementReady(container)).toBe(true);
  });
});
