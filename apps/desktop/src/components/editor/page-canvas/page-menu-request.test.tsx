// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { dismissPageMenu, isPageMenuOpen, requestPageMenu, usePageMenuRequest } from "./page-menu-request";

/** How the notebook opens the menu of the page and closes it again: the page hears nothing of the presses which its tools take. */
let root: Root;
function Page() {
  const canvas = useRef<HTMLDivElement>(null), [at, setAt] = useState<number>();
  const extras = usePageMenuRequest(canvas, press => {
    if ((press.target as Element).id !== "problem") return;
    press.preventDefault();
    setAt(press.clientX);
  }, () => {
    setAt(undefined);
    return at !== undefined;
  });
  return <><div ref={canvas} id="page"><p id="problem"/><p id="blank"/></div>{at !== undefined && <div className="problem-context-menu">{at} {extras}</div>}</>;
}
const on = (id: string) => document.getElementById(id)!;
const menu = () => document.querySelector(".problem-context-menu")?.textContent;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement("main")));
  act(() => root.render(<Page/>));
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); });

it("opens the menu of what the page has one for, and closes it for a press which only the notebook hears", () => {
  let told = false;
  act(() => { told = requestPageMenu(on("blank"), { x: 5, y: 5 }); });
  expect([told, menu(), isPageMenuOpen()]).toEqual([false, undefined, false]);
  act(() => { told = requestPageMenu(on("problem"), { x: 40, y: 5 }, "書式"); });
  expect([told, menu(), isPageMenuOpen()]).toEqual([true, "40 書式", true]);
  act(() => { told = dismissPageMenu(on("page")); });
  expect([told, menu(), isPageMenuOpen()]).toEqual([true, undefined, false]);
  act(() => { told = dismissPageMenu(on("page")); });
  expect(told, "none was open").toBe(false);
});
