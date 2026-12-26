import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WorkspaceSearchExcerpt } from "./WorkspaceSearchExcerpt";

const draw = (written?: { page?: number }) =>
  renderToStaticMarkup(<WorkspaceSearchExcerpt excerpt={{ before: "…底辺と", match: "高さ", after: "の積", ...(written && { written }) }} />);
const line = (place: string, read: string) => `<span class="workspace-search-excerpt" title="…底辺と高さの積">${place}<span class="visually-hidden">${read}</span>`
  + '<span class="workspace-search-words" aria-hidden="true"><span class="workspace-search-before">…底辺と</span><span><mark>高さ</mark></span><span class="workspace-search-after">の積</span></span></span>';

describe("WorkspaceSearchExcerpt", () => {
  it("shows a match in the text as it is, and tells only a screen reader where it is", () => {
    expect(draw()).toBe(line("", "本文の一致箇所 …底辺と高さの積"));
  });

  it("shows before a match in handwriting that it is one, and its page where that is known", () => {
    expect(draw({ page: 3 })).toBe(line('<span class="workspace-search-kind">手書き・</span><span class="workspace-search-place">3ページ</span>', "…底辺と高さの積"));
    expect(draw({})).toBe(line('<span class="workspace-search-place">手書き</span>', "…底辺と高さの積"));
  });
});
