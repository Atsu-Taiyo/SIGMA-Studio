// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { graphVideoCss } from "./graph2d-video";

afterEach(() => {
  document.head.innerHTML = "";
});

describe("graphVideoCss", () => {
  it("carries the document values the graph rules read, since a frame image has no page :root", async () => {
    const style = document.createElement("style");
    style.textContent = [
      ":root { --doc-graph-axis: #30343b; --shadow-doc-page-edge: inset 0 0 0 1px #dadada; --space-sm: 8px; }",
      ".graph2d-axes line { stroke: var(--doc-graph-axis); }",
      ".unrelated-toolbar { color: red; }",
    ].join("\n");
    document.head.append(style);

    const css = await graphVideoCss();

    expect(css).toContain(".graph2d-axes line");
    expect(css).not.toContain("unrelated-toolbar");
    const root = /:root\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(root).toMatch(/--doc-graph-axis:\s*#30343b;/);
    expect(root).toMatch(/--shadow-doc-page-edge:/);
    expect(root).not.toContain("--space-sm");
  });
});
