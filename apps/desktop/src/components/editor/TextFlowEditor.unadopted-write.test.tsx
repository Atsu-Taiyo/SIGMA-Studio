// @vitest-environment happy-dom

import { act, startTransition, useEffect, useInsertionEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";

import { TextFlowEditor, UNADOPTED_WRITE_REPLACED_COUNTER } from "@/components/editor/TextFlowEditor";
import { clearTextRunSpan, getTextRunEditors } from "@/components/editor/text-flow/text-run-span";
import { isTextFlowMeasurementReady } from "@/components/editor/text-flow/measurement-revision";
import type { TextFlowBlock } from "@/features/text-editing";
import type { DocumentSession } from "@/features/document-session/contracts";
import type { SigmaDocument } from "@/features/document";
import { DELETED_ENTITY_WRITE_COUNTERS, RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import type { CollaborationBridge } from "@/features/collaboration/model/bridge";
import { createBlankDocument } from "@/lib/blank-document";
import { setAppLocale } from "@/lib/i18n/react";
import { DocumentSessionContext, DocumentWriteReport, DocumentWriteReportContext } from "./document-session-context";

/**
 * MISS R26. An editing surface draws its input first and tells the page measurement that this
 * content is in its DOM; the measurement then waits for the render that carries the same content.
 * When the document does not take the write as written, that render never comes: the surface
 * stayed "not ready" for good and the whole page stopped being paginated. The surface now goes
 * back to the document whenever the host reports that it did not simply adopt the write.
 */
let container: HTMLDivElement;
let root: Root;

const paragraph = (id: string, text: string): TextFlowBlock => ({ type: "paragraph", id, children: text ? [{ type: "text", text }] : [] });
const textOf = (blocks: readonly TextFlowBlock[]) => blocks.map((block) => "children" in block
  ? block.children.map((child) => child.type === "text" ? child.text : "").join("") : "").join("\n");
const counter = (name: string) => window.__SIGMA_STUDIO_PERFORMANCE__?.counters[name] ?? 0;
const editorOf = (group: string): Editor => {
  const editors = getTextRunEditors(group);
  expect(editors).toHaveLength(1);
  return editors[0].editor;
};

beforeEach(() => {
  setAppLocale("ja");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  delete window.__SIGMA_STUDIO_PERFORMANCE__;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  clearTextRunSpan();
  act(() => root.unmount());
  container.remove();
});

describe("a write the document does not take as written", () => {
  it("brings the surface back to the document when the host refuses the write", async () => {
    const report = new DocumentWriteReport();
    const refused: TextFlowBlock[][] = [];
    function Host() {
      const [blocks] = useState([paragraph("p1", "本文")]);
      return <DocumentWriteReportContext.Provider value={report}><TextFlowEditor
        blocks={blocks} selectedId={null} historyRevision={0} onSelect={() => {}} textRunGroupId="refused" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
        onChange={(_ids, next) => {
          // Read-only, an AI lock: the document stays as it is.
          refused.push(next);
          report.markUnsettled();
        }}
      /></DocumentWriteReportContext.Provider>;
    }
    await act(async () => root.render(<Host />));
    const editor = editorOf("refused");
    expect(isTextFlowMeasurementReady(container)).toBe(true);

    await act(async () => { editor.commands.insertContentAt(editor.state.doc.content.size - 1, "を追記"); });
    expect(textOf(refused.at(-1)!)).toBe("本文を追記");
    // The surface shows the document again, and nothing waits for a render that will not come.
    expect(editor.state.doc.textContent).toBe("本文");
    expect(isTextFlowMeasurementReady(container)).toBe(true);
    expect(counter(UNADOPTED_WRITE_REPLACED_COUNTER)).toBe(1);
  });

  it("waits until the caret has left before it replaces what someone is typing", async () => {
    const report = new DocumentWriteReport();
    function Host() {
      const [blocks] = useState([paragraph("p1", "本文")]);
      return <DocumentWriteReportContext.Provider value={report}><TextFlowEditor
        blocks={blocks} selectedId={null} historyRevision={0} onSelect={() => {}} textRunGroupId="typing" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
        onChange={() => report.markUnsettled()}
      /></DocumentWriteReportContext.Provider>;
    }
    await act(async () => root.render(<Host />));
    const editor = editorOf("typing");
    await act(async () => { editor.view.focus(); editor.commands.setTextSelection(3); });
    expect(editor.isFocused).toBe(true);
    await act(async () => { editor.commands.insertContent("を追記"); });
    // A render can reach a focused surface late; its own input is not taken away under the caret.
    expect(editor.state.doc.textContent).toBe("本文を追記");
    expect(counter(UNADOPTED_WRITE_REPLACED_COUNTER)).toBe(0);

    await act(async () => { editor.view.dom.blur(); });
    expect(editor.isFocused).toBe(false);
    expect(editor.state.doc.textContent).toBe("本文");
    expect(isTextFlowMeasurementReady(container)).toBe(true);
    expect(counter(UNADOPTED_WRITE_REPLACED_COUNTER)).toBe(1);
  });

  it("leaves an adopted write alone", async () => {
    const report = new DocumentWriteReport();
    function Host() {
      const [blocks, setBlocks] = useState([paragraph("p1", "本文")]);
      return <DocumentWriteReportContext.Provider value={report}><TextFlowEditor
        blocks={blocks} selectedId={null} historyRevision={0} onSelect={() => {}} textRunGroupId="adopted" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
        onChange={(_ids, next) => setBlocks(next)}
      /></DocumentWriteReportContext.Provider>;
    }
    await act(async () => root.render(<Host />));
    const editor = editorOf("adopted");
    await act(async () => { editor.commands.insertContentAt(editor.state.doc.content.size - 1, "を追記"); });
    expect(editor.state.doc.textContent).toBe("本文を追記");
    expect(isTextFlowMeasurementReady(container)).toBe(true);
    expect(counter(UNADOPTED_WRITE_REPLACED_COUNTER)).toBe(0);
  });

  it("brings the surface back when a shared session drops the write", async () => {
    const report = new DocumentWriteReport();
    const document = { ...createBlankDocument("共有教材"), content: [paragraph("p1", "本文")] } as SigmaDocument;
    // A session that accepts the change and keeps its document: what a shared document does with
    // a write under a deleted id.
    const session: DocumentSession = {
      writable: true,
      project: () => document,
      change: () => document,
      restore: () => null,
      subscribe: () => () => {},
      flush: async () => {},
    };
    function Host() {
      const [blocks, setBlocks] = useState(session.project().content as TextFlowBlock[]);
      return <DocumentSessionContext.Provider value={session}><DocumentWriteReportContext.Provider value={report}><TextFlowEditor
        blocks={blocks} selectedId={null} historyRevision={0} onSelect={() => {}} textRunGroupId="dropped" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
        onChange={(_ids, next) => {
          report.markUnsettled();
          const before = session.project();
          setBlocks(session.change(before, { ...before, content: next }).content as TextFlowBlock[]);
        }}
      /></DocumentWriteReportContext.Provider></DocumentSessionContext.Provider>;
    }
    await act(async () => root.render(<Host />));
    const editor = editorOf("dropped");
    await act(async () => { editor.commands.insertContentAt(editor.state.doc.content.size - 1, "を追記"); });
    expect(editor.state.doc.textContent).toBe("本文");
    expect(isTextFlowMeasurementReady(container)).toBe(true);
    expect(counter(UNADOPTED_WRITE_REPLACED_COUNTER)).toBe(1);
  });

  it("keeps what is typed into a blank block whose derived id the shared document has deleted", async () => {
    const DERIVED = "area_empty";
    const document = { ...createBlankDocument("共有教材"), content: [paragraph("p1", "本文"), paragraph(DERIVED, "前に書いた")] } as SigmaDocument;
    const peer = new SharedDocument();
    peer.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
    // The block was removed once: its id is a tombstone in the shared document.
    const initial = peer.project();
    peer.change(initial, { ...initial, content: (initial.content as ObjectValue[]).filter((block) => block.id !== DERIVED) });
    const session = new RendererDocumentSession(
      { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
      { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
    );
    const report = new DocumentWriteReport();
    // Like an empty problem area: while the document has no block there, the surface shows one
    // blank paragraph under an id derived from its place.
    const areaBlocks = () => {
      const stored = (session.project().content as TextFlowBlock[]).filter((block) => block.id !== "p1");
      return stored.length > 0 ? stored : [paragraph(DERIVED, "")];
    };
    function Host() {
      const [blocks, setBlocks] = useState(areaBlocks);
      useEffect(() => session.subscribe(() => setBlocks(areaBlocks())), []);
      return <DocumentSessionContext.Provider value={session}><DocumentWriteReportContext.Provider value={report}><TextFlowEditor
        blocks={blocks} selectedId={null} historyRevision={0} onSelect={() => {}} textRunGroupId="derived" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
        onChange={(_ids, next) => {
          report.markUnsettled();
          const before = session.project();
          session.change(before, { ...before, content: [before.content[0], ...next] } as SigmaDocument);
          setBlocks(areaBlocks());
        }}
      /></DocumentWriteReportContext.Provider></DocumentSessionContext.Provider>;
    }
    try {
      await act(async () => root.render(<Host />));
      const editor = editorOf("derived");
      await act(async () => { editor.view.focus(); editor.commands.setTextSelection(1); });
      await act(async () => { editor.commands.insertContent("あ"); });
      const stored = () => (session.project().content as TextFlowBlock[]).filter((block) => block.id !== "p1");
      expect(textOf(stored())).toBe("あ");
      const replacement = stored()[0].id;
      expect(replacement).not.toBe(DERIVED);
      expect(counter(DELETED_ENTITY_WRITE_COUNTERS.reassigned)).toBe(1);
      // The surface now holds the block the document has, with the caret after the typed text.
      expect(editor.state.doc.firstChild?.attrs.sigmaDocId).toBe(replacement);
      expect(editor.state.doc.textContent).toBe("あ");
      expect(editor.state.selection.head).toBe(2);
      expect(isTextFlowMeasurementReady(container)).toBe(true);

      await act(async () => { editor.commands.insertContent("い"); });
      expect(textOf(stored())).toBe("あい");
      expect(stored().map((block) => block.id)).toEqual([replacement]);
      expect(editor.state.selection.head).toBe(3);
      expect(isTextFlowMeasurementReady(container)).toBe(true);
      // The write was not lost, so the surface never had to throw its own content away.
      expect(counter(UNADOPTED_WRITE_REPLACED_COUNTER)).toBe(0);
    } finally { session.destroy(); peer.destroy(); }
  });
});

describe("opening a document", () => {
  it("does not write the remembered typing style into a blank line nobody touched", async () => {
    const changes: TextFlowBlock[][] = [];
    // The first surface holds a blank line that stores its own size; mounting it arms the caret
    // with that size, which the window then remembers as the last typing style.
    const styled: TextFlowBlock = { type: "paragraph", id: "styled", children: [{ type: "text", text: "", fontSize: 16 }] };
    function Host() {
      const [first] = useState([styled]);
      const [second] = useState([paragraph("blank", "")]);
      return <>
        <TextFlowEditor blocks={first} selectedId={null} historyRevision={0} onSelect={() => {}} onChange={(_ids, next) => changes.push(next)}
          textRunGroupId="open-styled" textRunUnitId="unit-styled" textRunScopeId="document" textRunOrder={0} />
        <TextFlowEditor blocks={second} selectedId={null} historyRevision={0} onSelect={() => {}} onChange={(_ids, next) => changes.push(next)}
          textRunGroupId="open-blank" textRunUnitId="unit-blank" textRunScopeId="document" textRunOrder={1} />
      </>;
    }
    await act(async () => root.render(<Host />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(editorOf("open-blank").state.doc.firstChild?.attrs.emptyTextStyle ?? null).toBeNull();
    expect(changes).toEqual([]);
    expect(isTextFlowMeasurementReady(container)).toBe(true);
  });
});

/**
 * Typed text is drawn after more urgent changes (automatic heading numbers, a saved figure), so the render
 * of such a change can still hold the text from before the last input. The surface went back to that text,
 * and what had been typed after it was lost.
 */
describe("a render that is older than the surface's last write", () => {
  const writes: { version: number; blocks: TextFlowBlock[] }[] = [];
  let draw: (index: number) => void;
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const shown = (editor: Editor) => editor.state.doc.content.content
    .map((node) => `${node.type.name}${node.attrs.level ?? ""}:${node.textContent}`).join(" ");

  async function mountHost(): Promise<Editor> {
    const report = new DocumentWriteReport();
    writes.splice(0, writes.length, { version: 1, blocks: [paragraph("p1", "本")] });
    function Host() {
      const [drawn, setDrawn] = useState(writes[0]);
      useEffect(() => { draw = (index) => setDrawn(writes.at(index)!); }, []);
      useInsertionEffect(() => report.markDrawn(drawn.version), [drawn]);
      return <DocumentWriteReportContext.Provider value={report}><TextFlowEditor
        blocks={drawn.blocks} selectedId={null} historyRevision={0} onSelect={() => {}} textRunGroupId="older" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
        onChange={(_ids, blocks) => {
          writes.push({ version: writes.length + 1, blocks });
          report.markWritten(writes.length);
        }}
      /></DocumentWriteReportContext.Provider>;
    }
    await act(async () => root.render(<Host />));
    const editor = editorOf("older");
    await act(async () => { editor.view.focus(); editor.commands.setTextSelection(2); });
    return editor;
  }

  it("does not take away what was typed", async () => {
    const editor = await mountHost();
    await act(async () => { editor.commands.insertContent("文"); });
    // Another block type and another paragraph both make a focused surface take the document's text.
    await act(async () => { editor.commands.setNode("heading", { level: 2 }); });
    await act(async () => draw(-2));
    await settle();
    expect(shown(editor)).toBe("heading2:本文");

    await act(async () => { editor.commands.splitBlock(); });
    await act(async () => { editor.commands.insertContent("続き"); });
    await act(async () => draw(-3));
    await settle();
    expect(shown(editor)).toBe("heading2:本文 paragraph:続き");

    await act(async () => draw(-1));
    await settle();
    expect(shown(editor)).toBe("heading2:本文 paragraph:続き");
    expect(isTextFlowMeasurementReady(container)).toBe(true);
  });

  it("is only waited out: the surface follows the document again once its write is drawn", async () => {
    const editor = await mountHost();
    await act(async () => { editor.commands.setNode("heading", { level: 2 }); });
    // The document goes back to the text on the screen before the write is drawn (a paragraph typed into the
    // emptied body and deleted at once): what is drawn does not change, but the surface still shows the write.
    await act(async () => {
      editor.commands.setNode("heading", { level: 1 });
      writes.push({ version: writes.length + 1, blocks: writes[0].blocks });
      startTransition(() => draw(-1));
    });
    await settle();
    expect(shown(editor)).toBe("paragraph:本");
    expect(isTextFlowMeasurementReady(container)).toBe(true);

    writes.push({ version: writes.length + 1, blocks: [{ ...paragraph("p1", "外から"), type: "heading", level: 3 } as TextFlowBlock] });
    await act(async () => draw(-1));
    await settle();
    expect(shown(editor)).toBe("heading3:外から");
  });
});
