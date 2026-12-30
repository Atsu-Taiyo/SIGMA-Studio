// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEmbeddedDocumentSync } from "@/components/editor/editor-shell/use-embedded-document-sync";
import type { EmbeddedEditorHost } from "@/components/editor/editor-shell/document-lifecycle-types";
import type { NotebookMessage } from "@/components/editor/notebook/host";
import { buildInsertShape } from "@/components/editor/overlay-canvas/shapes/create-shape";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { inkShapes } from "@/lib/notebook-ink";
import { addShapes } from "@/lib/notebook-pages";
import { LETTERS, lettersAtOnce } from "../../../desktop/tests/helpers/letters-at-once";
import { newDocument, NEW_NOTE } from "../../new-note";
import { AppLoading, setOpening } from "../../Loading";
import { OpenNote, type NoteEvents, type Opened } from "../../OpenNote";

/** The shell as far as its host sees it: it holds the note, and hands on each change after it is drawn. */
const shell = vi.hoisted(() => ({ drawn: vi.fn(), given: [] as unknown[], change: (() => {}) as (by: (doc: never) => unknown) => void }));
vi.mock("@/components/editor/EditorShell", () => ({ EditorShell({ embeddedHost }: { embeddedHost: EmbeddedEditorHost }) {
  const [doc, setDoc] = useState(embeddedHost.document);
  shell.drawn();
  useEffect(() => { shell.given.push(embeddedHost.document); shell.change = setDoc as typeof shell.change; });
  useEmbeddedDocumentSync({ embeddedHost, document: doc, initialDocument: doc, currentDocument: () => doc, acceptDocument: setDoc });
  return <p>{doc.metadata.title}</p>;
} }));

const change = (by: (doc: SigmaDocument) => SigmaDocument) => shell.change(by as never);
const letter = (n: number) => change(doc => ({ ...doc, metadata: { ...doc.metadata, tags: [String(n)] } }));
const rename = (title: string) => change(doc => ({ ...doc, metadata: { ...doc.metadata, title } }));
const rect = (id: string) => [buildInsertShape({ kind: "insert", command: "rectangle" } as never, { x: 10, y: 20 }, { x: 50, y: 60 }, id)!];
const note = (title: string): SigmaDocument => { const doc = newDocument(NEW_NOTE); return { ...doc, metadata: { ...doc.metadata, title } }; };
const opened = (doc: SigmaDocument, session = "one", more?: Partial<Opened>): Opened => ({ session, json: JSON.stringify(doc), name: doc.metadata.title, ...more });

let root: Root, sent: NotebookMessage[], app: Record<"drawn" | keyof NoteEvents, ReturnType<typeof vi.fn>>;
/** The app around it, which is drawn again when it is told something of the note. */
function App({ opened, front = true }: { opened: Opened; front?: boolean }) {
  const [note, setNote] = useState<unknown>();
  const [events] = useState<NoteEvents>(() => ({ status: app.status, warn: app.warn, apart: app.apart, error: app.error, changed(doc) { app.changed(doc); setNote(doc); } }));
  app.drawn(note);
  return <OpenNote opened={opened} front={front} covered={false} events={events}/>;
}
const show = (at: Opened, front?: boolean) => act(async () => root.render(<App opened={at} front={front}/>));
const saves = () => sent.filter(({ action }) => action === "save").map(({ json }) => JSON.parse(json!) as SigmaDocument);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sent = [];
  Object.assign(window, { webkit: { messageHandlers: { notebook: { postMessage: (message: NotebookMessage) => sent.push(message) } } } });
  app = { drawn: vi.fn(), status: vi.fn(), warn: vi.fn(), apart: vi.fn(), error: vi.fn(), changed: vi.fn() };
  shell.given = [];
  root = createRoot(document.body.appendChild(document.createElement("main")));
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); vi.restoreAllMocks(); });

it("keeps a desktop box's four margins through editing, saving and reopening a 2.0 material", async () => {
  const file = createBlankDocument("教材");
  const frame = { borderWidthPx: 2, marginPx: { left: 25, right: 110, top: 0, bottom: 7 } };
  file.content = [{ type: "boxBlock", id: "box", styleId: "fancybox", frame, blocks: [
    { type: "paragraph", id: "p", children: [{ type: "text", text: "元" }] },
  ] }];
  await show(opened(file));
  expect(saves()).toEqual([]);
  act(() => change(doc => ({ ...doc, content: doc.content.map(block => block.type === "boxBlock"
    ? { ...block, blocks: [{ type: "paragraph", id: "p", children: [{ type: "text", text: "編集後" }] }] }
    : block) })));
  const saved = parseSigmaDocument(saves().at(-1));
  expect(saved).toMatchObject({ version: "2.0", content: [{ frame, blocks: [{ children: [{ text: "編集後" }] }] }] });
  await show(opened(saved, "two"));
  expect(shell.given.at(-1)).toMatchObject({ content: [{ frame }] });
});

it("saves each letter, however fast they come, and the app around it is not drawn again for one", async () => {
  await show(opened(note("ノート")));
  window.dispatchEvent(new Event("beforeinput"));
  shell.drawn.mockClear(); app.drawn.mockClear();
  lettersAtOnce(letter);
  expect(saves().map(doc => doc.metadata.tags?.[0])).toEqual(Array.from({ length: LETTERS }, (_, n) => String(n + 1)));
  expect(app.drawn).not.toHaveBeenCalled();
  expect(shell.drawn).toHaveBeenCalledTimes(LETTERS);
  // The shell has what is written. What it was given stays the same.
  expect(new Set(shell.given).size).toBe(1);
});

it("tells the app around it only what that shows: the name and the comments, while the note is in front", async () => {
  const one = opened(note("ノート")), told = () => app.changed.mock.calls.map(([note]) => note && [note.metadata.title, note.comments?.length ?? 0]);
  await show(one, false);
  act(() => rename("物理"));
  expect(told()).toEqual([]);
  await show(one);
  expect(told()).toEqual([["物理", 0]]);
  act(() => letter(1));
  act(() => change(doc => ({ ...doc, comments: [{ id: "c" }] as never })));
  act(() => letter(2));
  act(() => rename("化学"));
  expect(told()).toEqual([["物理", 0], ["物理", 1], ["化学", 1]]);
});

it("goes on with what was drawn here when the file changed elsewhere", async () => {
  const file = note("ノート");
  await show(opened(file));
  act(() => change(doc => addShapes(doc, rect("here"), {})));
  await show(opened(addShapes(file, rect("there"), {}), "two", { again: true }));
  const ids = (doc: unknown) => inkShapes(doc as SigmaDocument).map(({ id }) => id);
  expect(ids(shell.given.at(-1))).toEqual(["there", "here"]);
  expect([sent.at(-1)!.session, ids(saves().at(-1))]).toEqual(["two", ["there", "here"]]);
});

it("a note whose screen stops says so in its place, and another one goes on. What was written is with the app, which opens it again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const other = opened(note("ほか"), "two"), logo = () => document.querySelector(".note-loading");
  const both = (one: Opened) => act(async () => root.render(<><App opened={other} front={false}/><App opened={one}/><AppLoading visible shown={false} giveUp={() => {}}/></>));
  const screen = (session: string) => document.querySelector(`[data-note-session=${session}]`)!;
  await both(opened(note("ノート")));
  window.dispatchEvent(new Event("beforeinput"));
  act(() => letter(1));
  expect(saves().at(-1)!.metadata.tags).toEqual(["1"]);
  act(() => setOpening(true));
  expect(logo()).not.toBeNull();
  sent = [];
  act(() => change(() => { throw new Error("cannot be drawn"); }));
  // The card is the one of the desktop app, with two ways on side by side.
  const card = screen("one").querySelector(".renderer-crash-card[role=alert]")!;
  expect(card.querySelector("h2")!.textContent).toBe("画面が止まりました");
  expect([...card.querySelectorAll("button")].map(button => button.textContent)).toEqual(["もう一度開く", "ノートの一覧に戻る"]);
  expect(screen("two").textContent).toBe("ほか");
  // Neither the logo nor the launch screen of the app stays over the words.
  expect(logo()).toBeNull();
  for (const button of screen("one").querySelectorAll("button")) act(() => button.click());
  expect(sent).toEqual([{ action: "visible" }, { action: "restart" }, { action: "workspace" }]);
  // Its file changed meanwhile, and it is read again: that is a new screen.
  await both(opened(note("ノート"), "three", { again: true }));
  expect(screen("three").textContent).toBe("ノート");
});
