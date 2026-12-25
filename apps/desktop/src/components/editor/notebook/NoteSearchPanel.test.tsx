// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SearchHighlightExtension } from "@/components/tiptap/search-highlight-extension";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { NO_WORDS } from "../SearchPanel";
import { NoteSearchPanel } from "./NoteSearchPanel";

/** The search as the shell of the editor holds it, beside a body which is written in with Tiptap. */
const doc: SigmaDocument = { ...createBlankDocument("関数"), content: [{ id: "line", type: "paragraph", children: [{ type: "text", text: "関数と関数" }] } as SigmaBlock] };
const hidden = { blocks: new Set<string>(), shapes: new Set<string>() }, looking = vi.fn(), none = () => {};
let root: Root, surface: HTMLElement;
const editors: Editor[] = [];
/** A line of the body is drawn. */
const draw = (text: string) => editors.push(new Editor({ element: surface.querySelector<HTMLElement>("[data-sigma-doc-id]")!, extensions: [StarterKit, SearchHighlightExtension], content: `<p>${text}</p>` }));
function Search({ open }: { open: boolean }) {
  const [words, setWords] = useState({ ...NO_WORDS, query: "関数" });
  return open && <NoteSearchPanel surface={surface} words={words} change={some => setWords(now => ({ ...now, ...some }))} looking={looking} doc={doc} hidden={hidden}
    selected={null} select={none} commit={() => false} replaced={none}/>;
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const marked = () => Array.from(surface.querySelectorAll(".ProseMirror .search-match-highlight"), mark => mark.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div class="editor-canvas"><div class="page-canvas"><div data-sigma-doc-id="line"></div></div></div><div></div>';
  surface = document.querySelector(".editor-canvas")!;
  root = createRoot(document.body.lastElementChild!);
  draw("関数と関数");
});
afterEach(() => { act(() => root.unmount()); editors.splice(0).forEach(editor => editor.destroy()); vi.useRealTimers(); vi.clearAllMocks(); document.body.replaceChildren(); });

it("marks the letters in the body as long as it is open, also in a line which is drawn later", async () => {
  act(() => root.render(<Search open/>));
  expect(looking).toHaveBeenLastCalledWith(true);
  await wait(200);
  expect(marked()).toEqual(["関数", "関数"]);
  draw("関数");
  expect(marked()).toHaveLength(3);
  act(() => root.render(<Search open={false}/>));
  expect(looking).toHaveBeenLastCalledWith(false);
  expect(marked()).toEqual([]);
});
