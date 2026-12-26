// @vitest-environment happy-dom
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Editor } from "@tiptap/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { requestInlineMathEdit } from "@/components/tiptap/inline-math-edit-request";
import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import { setAppLocale } from "@/lib/i18n/react";
import { setInlineMathInputMode, type InlineMathInputMode } from "@/lib/inline-math-mode";
import { InlineMathDetails } from "./EditorSettings";

/**
 * The palette is open while a formula is written, and a press in it belongs to the writing. Until 0.2026.1238 a press
 * on 「TeX」 or 「リアルタイム表示」 ended the formula, and with no formula left to choose for, the palette closed.
 */
let editor: Editor;
let root: Root;
let palette: HTMLElement;

beforeAll(async () => {
  // The real field: for Node the package only has the part that draws.
  const fonts = { ready: Promise.resolve(), status: "loaded", add() {}, check: () => true, load: async () => [], addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: class { state = "running"; async resume() {} } });
  const browserEntry = join(dirname(new URL(import.meta.resolve("mathlive")).pathname), "mathlive.mjs");
  const { MathfieldElement } = await import(/* @vite-ignore */ pathToFileURL(browserEntry).href) as typeof import("mathlive");
  MathfieldElement.soundsDirectory = null;
  MathfieldElement.fontsDirectory = null;
});
beforeEach(async () => {
  setAppLocale("ja");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  palette = document.createElement("div");
  palette.className = "inline-math-toolbar-popover";
  document.body.append(element, palette);
  editor = new Editor({ element, extensions: createRichTextEngineExtensions(), content: { type: "doc", content: [
    { type: "paragraph", attrs: { sigmaDocId: "p1" }, content: [
      { type: "text", text: "前" }, { type: "mathInline", attrs: { id: "m1", tex: "x" } }, { type: "text", text: "後" },
    ] },
  ] } });
  root = createRoot(palette);
  await act(async () => root.render(<InlineMathDetails selectedInlineMath={null} onInsertTemplate={() => {}} />));
});
afterEach(async () => {
  await act(async () => { root.unmount(); editor.destroy(); });
  document.body.replaceChildren();
  setInlineMathInputMode("mathlive");
});

type LiveField = HTMLElement & { value: string; executeCommand: (command: [string, string]) => void };
const liveField = () => document.querySelector<LiveField>("math-field");
const texField = () => document.querySelector<HTMLTextAreaElement>("textarea.inline-math-tex-field");
const formulaInDocument = () => editor.state.doc.nodeAt(2)?.attrs.tex;
const modeButton = (name: string) => [...palette.querySelectorAll("button")].find((button) => button.textContent === name)!;

/** The value of the field that is open, once it has the focus. There is never more than one. */
async function openField(kind: InlineMathInputMode): Promise<string> {
  const [open, other] = kind === "tex" ? [texField, liveField] : [liveField, texField];
  await act(async () => { await vi.waitFor(() => { expect(open()).not.toBeNull(); expect(document.activeElement).toBe(open()); }, 10_000); });
  expect(other()).toBeNull();
  return open()!.value;
}
async function openFormula(kind: InlineMathInputMode) {
  setInlineMathInputMode(kind);
  await act(async () => { requestInlineMathEdit(editor, "m1"); });
  expect(await openField(kind)).toBe("x");
}
/** Past React's own record of the value, so that it takes the input event for typing. */
const writeTex = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(texField(), value);
  texField()!.setSelectionRange(value.length, value.length);
  texField()!.dispatchEvent(new Event("input", { bubbles: true }));
});
const pressKey = (key: string) => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true }));
});
/** A press leaves the focus where it is only if the page keeps the browser from moving it to what is pressed. */
async function press(target: HTMLElement) {
  const options = { bubbles: true, button: 0, cancelable: true };
  await act(async () => { target.dispatchEvent(new PointerEvent("pointerdown", options)); });
  expect(target.dispatchEvent(new MouseEvent("mousedown", options))).toBe(false);
  await act(async () => { target.click(); });
}

it("goes on with the draft in the kind of field that is pressed", async () => {
  await openFormula("mathlive");
  await act(async () => liveField()!.executeCommand(["typedText", "+1"]));
  await press(modeButton("TeX"));
  expect(await openField("tex")).toBe("x+1");

  await writeTex("x+12");
  await press(modeButton("リアルタイム表示"));
  expect(await openField("mathlive")).toBe("x+12");

  // Nothing was written into the document on the way.
  expect(formulaInDocument()).toBe("x");
  await pressKey("Enter");
  expect(formulaInDocument()).toBe("x+12");
});

it("takes along a command that is still being typed", async () => {
  await openFormula("mathlive");
  for (const key of ["\\", "a", "l"]) await pressKey(key);
  await press(modeButton("TeX"));
  expect(await openField("tex")).toBe("x\\alpha");
});

it("leaves a reaction in the TeX field, the only one it can be changed in", async () => {
  await openFormula("tex");
  await writeTex("\\ce{H2O}");
  await press(modeButton("リアルタイム表示"));
  expect(await openField("tex")).toBe("\\ce{H2O}");

  await writeTex("y");
  await press(modeButton("リアルタイム表示"));
  expect(await openField("mathlive")).toBe("y");
});

it("puts a template into the TeX that is being written", async () => {
  await openFormula("tex");
  await writeTex("x+");
  await press(palette.querySelector<HTMLElement>('.inline-math-template-button[aria-label*="fraction"]')!);
  expect(await openField("tex")).toBe("x+\\frac{}{}");
});

it("gives way to a value that comes from the document", async () => {
  const change = (tex: string) => act(async () => { editor.view.dispatch(editor.state.tr.setNodeMarkup(2, undefined, { id: "m1", tex })); });
  await openFormula("mathlive");
  await act(async () => liveField()!.executeCommand(["typedText", "+1"]));
  await press(modeButton("TeX"));
  expect(await openField("tex")).toBe("x+1");
  await change("y");
  await vi.waitFor(() => expect(texField()!.value).toBe("y"));
  await change("x");
  await vi.waitFor(() => expect(texField()!.value).toBe("x"));
});
