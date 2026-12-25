// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import "../../scroll-by";

it("tells the element where to go, from where it is, in every form of `scrollBy`", () => {
  const view = document.createElement("div"), scrollTo = vi.fn();
  Object.assign(view, { scrollTo, scrollLeft: 20, scrollTop: 100 });
  view.scrollBy({ top: 30, behavior: "instant" });
  view.scrollBy(5, -40);
  view.scrollBy({ left: 8, behavior: "smooth" });
  expect(scrollTo.mock.calls).toEqual([
    [{ left: 20, top: 130, behavior: "instant" }],
    [{ left: 25, top: 60 }],
    [{ left: 28, top: 100, behavior: "smooth" }],
  ]);
});
