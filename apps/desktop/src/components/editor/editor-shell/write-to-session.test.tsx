// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import type { CollaborationBridge } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import type { HeadingNode, OverlayShape, ParagraphNode, SigmaDocument } from "@/features/document";
import type { TextFlowBlock } from "@/features/text-editing";
import { createBlankDocument } from "@/lib/blank-document";
import { setAppLocale } from "@/lib/i18n/react";
import { DocumentChangeRefused } from "@/features/document-session/contracts";
import { DocumentSessionContext, DocumentWriteReport, DocumentWriteReportContext } from "../document-session-context";
import { isTextFlowMeasurementReady } from "../text-flow/measurement-revision";
import { clearTextRunSpan, getTextRunEditors } from "../text-flow/text-run-span";
import { getCaretSurfaces } from "../text-flow/caret-router";
import { RichTextEditor } from "../RichTextEditor";
import { TextFlowEditor } from "../TextFlowEditor";
import { describeFailedWrite, writeToSession } from "./write-to-session";

/**
 * MISS R39. An edit that a shared material cannot take threw out of the key handler, so the browser did the key's own
 * action on top, and that was saved: an empty list item that nobody entered (0.552.0). Here the material is full, which
 * is the way to get there that any user has.
 */
const size = vi.hoisted(() => ({ limit: 16_000_000 }));
vi.mock("@/features/collaboration/model/protocol", async (importOriginal) => {
  const protocol = await importOriginal<typeof import("@/features/collaboration/model/protocol")>();
  return Object.defineProperty({ ...protocol }, "MAX_DOCUMENT_BYTES", { get: () => size.limit, enumerable: true });
});

const item = (id: string, text: string) => ({ type: "listItem" as const, id, children: text ? [{ type: "text" as const, text }] : [] });
const list = (...items: ReturnType<typeof item>[]): TextFlowBlock => ({ type: "list", id: "l", listType: "bullet", items }) as TextFlowBlock;
const sizeOf = (document: SigmaDocument) => new TextEncoder().encode(JSON.stringify(document)).byteLength;

let root: Root;
let container: HTMLDivElement;
let server: SharedDocument;
let session: RendererDocumentSession;
let told: string[];
const sent: string[] = [];

beforeEach(() => {
  setAppLocale("ja");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  size.limit = 16_000_000;
  told = [];
  sent.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument(), content: [list(item("i1", "項目"))] })) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: server.project().docId as string, localFileId: "file" }, state: toBase64(server.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async (_file: string, update: string) => { sent.push(update); }), presence: vi.fn(async () => {}), flush: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
});
afterEach(() => {
  clearTextRunSpan();
  act(() => root.unmount());
  container.remove();
  session.destroy();
  server.destroy();
  vi.restoreAllMocks();
});

/** The text of the material, as the editing surface writes it and the shell hands it to the session. */
function Body({ report }: { report: DocumentWriteReport }) {
  const [current, setCurrent] = useState(() => session.project());
  return <DocumentSessionContext.Provider value={session}><DocumentWriteReportContext.Provider value={report}><TextFlowEditor
    blocks={current.content as TextFlowBlock[]} selectedId={null} historyRevision={0} onSelect={() => {}}
    textRunGroupId="body" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
    onChange={(_ids, content) => {
      const written = writeToSession(session, session.project(), { ...session.project(), content }, { derived: false, report, announce: (message) => told.push(message) });
      if (written) setCurrent(written);
    }}
  /></DocumentWriteReportContext.Provider></DocumentSessionContext.Provider>;
}
async function openBody(): Promise<Editor> {
  await act(async () => root.render(<Body report={new DocumentWriteReport()} />));
  const [{ editor }] = getTextRunEditors("body");
  await act(async () => { editor.view.focus(); editor.commands.setTextSelection(editor.state.doc.content.size - 3); });
  return editor;
}
const type = (editor: Editor, text: string) => act(async () => { editor.commands.insertContent(text); });
const textOf = (document: unknown) => [...JSON.stringify(document).matchAll(/"text":"([^"]*)"/g)].map(([, text]) => text);
/** What the others have, once they got all that was sent. */
async function readServer() {
  await session.flush();
  sent.splice(0).forEach((update) => server.applyUpdate(fromBase64(update)));
  return server.project() as unknown as SigmaDocument;
}

it("Enter in a full material adds no item, and leaves what was typed before", async () => {
  const editor = await openBody();
  await type(editor, "を書く");
  const written = session.project();
  size.limit = sizeOf(written) + 10;

  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => { editor.view.dom.dispatchEvent(enter); });

  // The browser would add a line of its own after a key that nobody took.
  expect(enter.defaultPrevented).toBe(true);
  expect(session.project()).toBe(written);
  expect(await readServer()).toEqual(written);
  expect(editor.state.doc.textContent).toBe("項目を書く");
  expect(editor.state.doc.firstChild!.childCount).toBe(1);
  expect(isTextFlowMeasurementReady(container)).toBe(true);
  expect(told).toEqual(["保存に失敗しました"]);
});

it("typing into a full material keeps what fitted, and names what did not", async () => {
  const editor = await openBody();
  size.limit = sizeOf(session.project()) + 8;
  await type(editor, "い");
  await type(editor, "ろ");
  expect(told).toEqual([]);
  await type(editor, "はに");
  await type(editor, "ほ");

  expect(textOf(session.project().content)).toEqual(["項目いろ"]);
  expect(await readServer()).toEqual(session.project());
  expect(editor.state.doc.textContent).toBe("項目いろ");
  expect(told).toEqual(["保存に失敗しました「はに」", "保存に失敗しました「ほ」"]);

  // There is room again.
  size.limit += 100;
  await type(editor, "へ");
  expect(textOf(await readServer())).toEqual(textOf(session.project()));
  expect(editor.state.doc.textContent).toBe("項目いろへ");
  expect(told).toHaveLength(2);
});

it("text that is still being converted stays until it is entered", async () => {
  const editor = await openBody();
  size.limit = sizeOf(session.project()) + 2;
  await act(async () => { editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
  expect(editor.view.composing).toBe(true);
  await type(editor, "にほん");
  expect(editor.state.doc.textContent).toBe("項目にほん");
  await act(async () => {
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "にほん" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(editor.state.doc.textContent).toBe("項目");
  expect(told.at(-1)).toBe("保存に失敗しました「にほん」");
});

it("reports a refused change to the canvas and tells the author why it was not saved", async () => {
  const report = new DocumentWriteReport();
  const current = session.project();
  const next = structuredClone(current);
  next.metadata.title = "新しい題名";
  vi.spyOn(session, "change").mockImplementationOnce(() => { throw new DocumentChangeRefused("変更できません"); });
  expect(writeToSession(session, current, next, {
    derived: false, report, announce: message => told.push(message),
  })).toBeUndefined();
  expect(report.unsettled).toBe(1);
  expect(report.failed).toBe(1);
  await Promise.resolve();
  expect(told).toEqual(["変更できません"]);
  expect(session.project()).toEqual(current);
  expect(sent).toEqual([]);
});

it("says nothing of what nobody entered", async () => {
  const report = new DocumentWriteReport();
  const current = session.project();
  size.limit = 10;
  expect(writeToSession(session, current, { ...current, content: [] }, { derived: false, report })).toBeUndefined();
  expect(report.failed).toBe(1);
  await act(async () => {});
  expect(told).toEqual([]);
});

it("names the figures when no text is new, in the language of the screen", () => {
  const current = createBlankDocument();
  const add = (...shapes: OverlayShape[]): SigmaDocument => ({ ...current, pageLayout: { ...current.pageLayout!, overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } } } });
  const rectangle = (id: string) => ({ id, type: "geo", x: 0, y: 0, rotation: 0, props: { geo: "rectangle", fill: "none", color: "black", fillColor: "#ffffff", labelColor: "black", dash: "solid", size: "s", w: 40, h: 20 } }) as OverlayShape;
  expect(describeFailedWrite(add(rectangle("a")), add(rectangle("a"), rectangle("b")))).toBe("保存に失敗しました「四角形」");
  setAppLocale("en");
  expect(describeFailedWrite(current, { ...current, content: ["one", "two", "three", "four"].map((text) => ({ type: "paragraph", id: text, children: [{ type: "text", text }] })) }))
    .toBe("Could not save “one”, “two”, “three” and 1 more");
});

it.each(["heading", "paragraph"] as const)("removes rejected text from a standalone %s even when its props did not change", async kind => {
  const report = new DocumentWriteReport();
  const children = [{ type: "text" as const, text: "前" }];
  const block: HeadingNode | ParagraphNode = kind === "heading" ? { type: kind, level: 1 as const, id: "h", children } : { type: kind, id: "p", children };
  session.change(session.project(), { ...session.project(), content: [block] });
  function Field() {
    const [current, setCurrent] = useState(block);
    return <DocumentSessionContext.Provider value={session}><DocumentWriteReportContext.Provider value={report}>
      <RichTextEditor block={current} historyRevision={0} onChange={next => {
        const updated = { ...current, children: next };
        const written = writeToSession(session, session.project(), { ...session.project(), content: [updated] }, {
          derived: false, report, announce: message => told.push(message),
        });
        if (written) setCurrent(updated);
      }} />
    </DocumentWriteReportContext.Provider></DocumentSessionContext.Provider>;
  }
  await act(async () => root.render(<Field />));
  const { editor } = getCaretSurfaces().find(surface => surface.ownsBlock(block.id))!;
  await act(async () => { editor.commands.setTextSelection(editor.state.doc.content.size - 1); });
  await type(editor, "半");
  size.limit = sizeOf(session.project()) + 1;
  await type(editor, "失敗");
  expect(told).toEqual(["保存に失敗しました「失敗」"]);
  expect(editor.state.doc.textContent).toBe("前半");
  await act(async () => { editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
  await type(editor, "にほん");
  expect(editor.state.doc.textContent).toBe("前半にほん");
  await act(async () => {
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "にほん" }));
    await new Promise(resolve => setTimeout(resolve, 50));
  });
  expect(editor.state.doc.textContent).toBe("前半");
  size.limit += 100;
  await type(editor, "後半");
  expect(textOf((await readServer()).content)).toEqual(["前半後半"]);
});
