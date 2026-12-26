// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

it("leaves the paper where it is when a text gets the focus with `preventScroll`", async () => {
  document.body.innerHTML = `<div><p contenteditable="true" tabindex="0"></p></div>`;
  const paper = document.querySelector("div")!, text = document.querySelector("p")!;
  paper.scrollTo = vi.fn(to => { paper.scrollTop = (to as ScrollToOptions).top!; }) as typeof paper.scrollTo;
  // As WebKit does it: the caret, which is far above, comes into sight in any case.
  const native = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) { native.call(this); paper.scrollTop = 40; });
  await import("../../focus-in-place");
  const after = (options?: FocusOptions) => { text.blur(); paper.scrollTop = 1500; text.focus(options); expect(document.activeElement).toBe(text); return paper.scrollTop; };
  expect(after({ preventScroll: true })).toBe(1500);
  expect(after()).toBe(40);
});
