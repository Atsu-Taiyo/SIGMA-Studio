// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";

import type { SigmaTableCellContent, SigmaTableSpec } from "@/features/document";

import { OverlayTableCellContentEditor } from "./table-cell-content-editor";

vi.mock("mathlive", () => ({}));

const emptyTable: SigmaTableSpec = {
  version: 1, kind: "plain", columns: [], rows: [], cells: [],
  grid: { borderColor: "#000000", borderWidth: 1 }, defaultCellStyle: {},
};
const cellWith = (text: string): SigmaTableCellContent => (
  { type: "paragraph", id: "paragraph", children: [{ type: "text", text }] }
);

let root: Root;
let editor: Editor | null;
let saved: SigmaTableCellContent;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  editor = null;
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

/** The table keeps what the cell reports and draws the cell again with it, as the real one does. */
function show(content: SigmaTableCellContent) {
  saved = content;
  root.render(
    <OverlayTableCellContentEditor
      shapeId="shape" cell={undefined} cellId="cell" content={content} editing showFormulaSource={false}
      table={emptyTable} rowIndex={0} columnIndex={0} colSpan={1}
      onFocus={() => undefined} onNavigate={() => false}
      onChange={(_cellId, _contentId, next) => show(next)}
      onRegisterEditor={(_cellId, _contentId, mounted) => {
        editor = mounted;
        return () => undefined;
      }}
    />,
  );
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

it("keeps the selection when a size typed in the toolbar changes the selected text", async () => {
  await act(async () => show(cellWith("前 対象 後")));
  await settle();
  expect(editor!.isFocused).toBe(false);

  // The size field has the focus, and hands it back to the cell only in a later frame.
  await act(async () => { editor!.chain().setTextSelection({ from: 3, to: 5 }).setFontSize(24).run(); });
  await settle();

  expect(saved).toMatchObject({ children: [{ text: "前 " }, { text: "対象", fontSize: 24 }, { text: " 後" }] });
  expect(editor!.state.selection).toMatchObject({ from: 3, to: 5 });
});

it("shows content put back from outside, also when the table is drawn again at once", async () => {
  await act(async () => show(cellWith("あと")));
  await settle();

  await act(async () => show(cellWith("まえ")));
  await act(async () => show(cellWith("まえ")));
  await settle();

  expect(editor!.getText()).toBe("まえ");
});
