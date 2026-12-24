// @vitest-environment happy-dom
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TextFormat } from "./text-format";
import type { TextPage } from "./TextFormatRows";
import { WrittenFormat } from "./TextIsland";

/** Which of the two is there. Their places and their tools are tried in WebKit (`apps/ipad/tests/browser/text-island.spec.ts`). */
vi.mock("./TextFormatPanel", () => ({ TextFormatPanel: ({ page }: { page: string }) => <p>{"panel " + page}</p> }));
vi.mock("../editor-shell/selection-toolbar/TextSelectionTools", () => ({ TextSelectionTools: ({ more }: { more: ReactNode }) => more }));

const toolbar = { text: { fontFamily: {} } } as unknown as TextFormat;
let canvas: HTMLElement, root: Root;
/** With the row of the menu of the body which opens all settings. */
function Tools({ writing }: { writing?: string }) {
  const [page, setPage] = useState<TextPage>();
  return <>
    <button data-row="format" onClick={() => setPage("all")}/>
    <WrittenFormat writing={writing} canvas={canvas} scale={1} toolbar={toolbar} page={page} open={setPage} paragraph={undefined}/>
  </>;
}
const write = (writing?: string) => act(() => root.render(<Tools writing={writing}/>));
const press = (within: string) => act(() => document.querySelector<HTMLElement>(within)!.click());
const seen = () => [document.querySelector(".notebook-actions[data-text]") && "island", document.querySelector("p")?.textContent].filter(Boolean);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "<div></div><main></main>";
  canvas = document.querySelector("div")!;
  root = createRoot(document.querySelector("main")!);
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); });

it("shows all settings in the place of the island, and they go with the writing: the next text has the island again", () => {
  write();
  expect(seen()).toEqual([]);
  write("box");
  expect(seen()).toEqual(["island"]);
  press(".notebook-actions button");
  expect(seen()).toEqual(["panel all"]);
  // From the box to the body it is still the same writing.
  write("body");
  expect(seen()).toEqual(["panel all"]);
  write();
  expect(seen()).toEqual([]);
  write("box");
  expect(seen()).toEqual(["island"]);
});

it("shows all settings at once where they were asked for before the caret is there, as from the menu of the body", () => {
  write();
  press("[data-row=format]");
  expect(seen()).toEqual([]);
  write("body");
  expect(seen()).toEqual(["panel all"]);
});
