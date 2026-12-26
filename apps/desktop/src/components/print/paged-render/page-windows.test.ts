// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import { buildPageWindows, compactPagedCodeBlocks, measurePageOwnership, preserveSettledTextBlockHeights } from "./page-windows";

describe("settled output text boxes", () => {
  it("retains fractional border-box heights without mutating the editor or its content", () => {
    const source = document.createElement("div");
    source.innerHTML = '<div class="text-flow-editor"><p style="padding-bottom: 12px">日本語 <em>text</em></p><h2>Heading</h2><p><br></p></div>';
    const blocks = source.querySelectorAll<HTMLElement>("p, h2");
    [26.078125, 42.375, 14.7421875].forEach((height, index) => {
      blocks[index].getBoundingClientRect = () => domRect(0, index * 50, 200, height);
    });
    const original = source.outerHTML;
    const clone = source.cloneNode(true) as HTMLElement;
    preserveSettledTextBlockHeights(source, clone);
    expect(source.outerHTML).toBe(original);
    const reparsed = document.createElement("div");
    reparsed.innerHTML = clone.outerHTML;
    expect(Array.from(reparsed.querySelectorAll<HTMLElement>("p, h2"), p => p.style.getPropertyValue("--paged-settled-text-height"))).toEqual(["26.078125px", "42.375px", "14.7421875px"]);
    expect(clone.querySelector("p")!.style.height).toBe("var(--paged-settled-text-height)");
    expect(clone.querySelector("p")!.style.boxSizing).toBe("border-box");
    expect(clone.querySelector("p")!.style.paddingBottom).toBe("12px");
    expect(clone.textContent).toBe(source.textContent);
  });

  it("normalizes a transformed source and leaves unmeasured boxes alone", () => {
    const source = document.createElement("div");
    source.style.transform = "matrix(2, 0, 0, 2, 0, 0)";
    source.innerHTML = '<div class="text-flow-editor"><p>Scaled</p><p>Hidden</p></div>';
    document.body.append(source);
    source.querySelector("p")!.getBoundingClientRect = () => domRect(0, 0, 400, 50.25);
    const clone = source.cloneNode(true) as HTMLElement;
    preserveSettledTextBlockHeights(source, clone);
    source.remove();
    expect(clone.querySelector("p")!.style.getPropertyValue("--paged-settled-text-height")).toBe("25.125px");
    expect(clone.querySelectorAll<HTMLElement>("p")[1].style.height).toBe("");
  });
});

describe("buildPageWindows", () => {
  it("omits only off-page text ink while retaining frozen boxes, crossings and unknown content", () => {
    const stageRoot = document.createElement("div");
    stageRoot.className = "page-mode";
    stageRoot.innerHTML = `<div class="page-canvas"><div class="text-flow-editor"><div class="ProseMirror">
      <p data-sigma-doc-id="first" style="margin: 7px 0"><span class="ML__latex">first formula</span><img class="ProseMirror-separator" alt=""></p>
      <p data-sigma-doc-id="cross"><span class="ML__latex">crossing formula</span></p>
      <p data-sigma-doc-id="last"><span class="ML__latex">last formula</span><img class="ProseMirror-separator" alt=""></p>
      <p data-sigma-doc-id="raised"><span class="ML__latex">raised ink</span></p>
      <p data-sigma-doc-id="unknown"><span>unmeasured</span></p>
      <p data-sigma-doc-id="svg"><svg><defs id="shared" /></svg></p>
      <p data-sigma-doc-id="image"><img class="ProseMirror-separator" src="data:image/png;base64,test"></p>
    </div></div></div>`;
    const canvas = stageRoot.querySelector<HTMLElement>(".page-canvas")!;
    stageRoot.getBoundingClientRect = canvas.getBoundingClientRect = () => domRect(0, 0, 200, 640);
    const positions = [[50, 20], [190, 100], [550, 20], [550, 20], [0, 0], [550, 20], [550, 20]];
    const paragraphs = Array.from(stageRoot.querySelectorAll("p"));
    paragraphs.forEach((p, i) => { p.getBoundingClientRect = () => domRect(0, positions[i][0], 180, positions[i][1]); });
    // Descendant ink reaches beyond its paragraph border into the first paper.
    paragraphs[3].firstElementChild!.getBoundingClientRect = () => domRect(0, 50, 20, 520);
    const original = stageRoot.outerHTML;
    const container = document.createElement("div");
    buildPageWindows({ stageRoot, canvas, container, metrics: {
      pageCount: 3, pageHeightPx: 200, pageStridePx: 220, pageWidthPx: 200,
    } });
    const pages = Array.from(container.querySelectorAll(".paged-surface-page"));
    expect(pages.map(p => Array.from(p.querySelectorAll(".ML__latex"), e => e.textContent)))
      .toEqual([["first formula", "crossing formula", "raised ink"], ["crossing formula", "raised ink"], ["last formula", "raised ink"]]);
    for (const page of pages) {
      expect(page.querySelectorAll("p")).toHaveLength(7);
      expect(page.querySelector("p")!.style.margin).toBe("7px 0px");
      expect(page.querySelector("p")!.style.getPropertyValue("--paged-settled-text-height")).toBe("20px");
      expect(page.textContent).toContain("unmeasured");
      expect(page.querySelector("#shared")).not.toBeNull();
      expect(page.querySelector('img[src="data:image/png;base64,test"]')).not.toBeNull();
    }
    expect(stageRoot.outerHTML).toBe(original);
  });

  it("drops the marker with an off-page item's text so it cannot push the frozen paragraph down", () => {
    const stageRoot = document.createElement("div");
    stageRoot.innerHTML = `<div class="page-canvas"><div class="text-flow-editor"><ol>
      <li><p>first</p><ol><li><p>nested</p></li></ol></li><li><p>pushed by its marker</p></li><li><p>last</p></li>
    </ol></div></div>`;
    const canvas = stageRoot.querySelector<HTMLElement>(".page-canvas")!;
    stageRoot.getBoundingClientRect = canvas.getBoundingClientRect = () => domRect(0, 0, 200, 420);
    const tops = [20, 50, 90, 300];
    stageRoot.querySelectorAll("li").forEach((item, index) => {
      item.getBoundingClientRect = () => domRect(0, tops[index], 180, 30);
      item.querySelector("p")!.getBoundingClientRect = () => domRect(0, tops[index] + (index === 2 ? 4 : 0), 180, 20);
    });
    const container = document.createElement("div");
    buildPageWindows({ stageRoot, canvas, container, metrics: {
      pageCount: 2, pageHeightPx: 200, pageStridePx: 220, pageWidthPx: 200,
    } });
    const pages = Array.from(container.querySelectorAll(".paged-surface-page"), (page) => Array.from(page.querySelectorAll("li"), (item) => (
      [item.firstElementChild!.textContent, item.style.listStyleType]
    )));
    const empty = ["\u200b", "none"];
    expect(pages).toEqual([
      [["first", ""], ["nested", ""], ["pushed by its marker", ""], empty],
      [empty, empty, ["pushed by its marker", ""], ["last", ""]],
    ]);
  });

  it("keeps a continued paragraph's identity on the page showing its visible lines", () => {
    const canvas = document.createElement("div");
    canvas.className = "page-canvas";
    canvas.innerHTML = '<div class="editor-box-fragment-viewport"><p data-sigma-doc-id="continued">two pages</p></div>';
    const viewport = canvas.firstElementChild as HTMLElement;
    const paragraph = viewport.firstElementChild as HTMLElement;
    canvas.getBoundingClientRect = () => domRect(0, 0, 200, 220);
    viewport.getBoundingClientRect = () => domRect(10, 130, 180, 50);
    paragraph.getBoundingClientRect = () => domRect(10, 80, 180, 100);
    expect(measurePageOwnership(canvas, { pageCount: 2, pageHeightPx: 100, pageStridePx: 120, pageWidthPx: 200 })).toEqual([1]);
  });
  it("keeps each page queryable while adding a numbered preview slot", () => {
    const stageRoot = document.createElement("div");
    stageRoot.className = "page-mode";
    const canvas = document.createElement("div");
    canvas.className = "page-canvas";
    stageRoot.appendChild(canvas);
    const container = document.createElement("div");

    stageRoot.getBoundingClientRect = () => ({
      bottom: 0,
      height: 0,
      left: 0,
      right: 0,
      top: 0,
      width: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    canvas.getBoundingClientRect = () => ({
      bottom: 2240,
      height: 2240,
      left: 0,
      right: 794,
      top: 0,
      width: 794,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const written = buildPageWindows({
      stageRoot,
      canvas,
      container,
      metrics: {
        pageCount: 2,
        pageHeightPx: 1120,
        pageStridePx: 1120,
        pageWidthPx: 794,
      },
    });

    expect(written).toBe(2);
    expect(container.querySelectorAll(".paged-surface-page")).toHaveLength(2);
    expect(container.querySelectorAll(".paged-surface-page-slot")).toHaveLength(2);
    expect(Array.from(container.querySelectorAll(".paged-surface-page-number")).map((node) => node.textContent))
      .toEqual(["1 / 2", "2 / 2"]);
  });

  it("clones only visible overlay shapes while retaining a shape across paper boundaries", () => {
    const stageRoot = document.createElement("div");
    stageRoot.className = "page-mode";
    const canvas = document.createElement("div");
    canvas.className = "page-canvas";
    stageRoot.appendChild(canvas);
    const shapes = [
      { id: "first", top: 10, height: 10 },
      { id: "cross", top: 96, height: 35 },
      { id: "last", top: 300, height: 10 },
    ];
    for (const shape of shapes) {
      const element = document.createElement("div");
      element.className = "overlay-shape";
      element.dataset.overlayShapeId = shape.id;
      element.dataset.testShape = shape.id;
      element.getBoundingClientRect = () => domRect(0, shape.top, 20, shape.height);
      canvas.appendChild(element);
    }
    stageRoot.getBoundingClientRect = () => domRect(0, 0, 200, 340);
    canvas.getBoundingClientRect = () => domRect(0, 0, 200, 340);
    const container = document.createElement("div");
    buildPageWindows({ stageRoot, canvas, container, metrics: {
      pageCount: 3, pageHeightPx: 100, pageStridePx: 120, pageWidthPx: 200,
    } });
    const pages = Array.from(container.querySelectorAll(".paged-surface-page"));
    const present = (page: Element) => Array.from(page.querySelectorAll("[data-test-shape]"))
      .map((shape) => shape.getAttribute("data-test-shape"));
    expect(pages.map(present)).toEqual([["first", "cross"], ["cross"], ["last"]]);
    expect(pages[0].querySelector('[data-overlay-shape-id="cross"]')).not.toBeNull();
    expect(pages[1].querySelector('[data-overlay-shape-id="cross"]')).toBeNull();
  });

  it("hydrates only the code continuation owned by each cloned page", () => {
    const stageRoot = document.createElement("div");
    stageRoot.className = "page-mode";
    const canvas = document.createElement("div");
    canvas.className = "page-canvas";
    canvas.innerHTML = `
      <pre class="print-code text-flow-box-fragment-source" data-sigma-doc-id="large_code"
        data-flow-dx="0" data-flow-dy="267" style="position:relative;top:267px;left:0px;--text-flow-box-fragment-visible-height:100px;--text-flow-box-fragment-hidden-bottom:100px"><span class="editor-control-anchor" contenteditable="false" data-editor-only="true"><button data-code-block-action-button="true">⋯</button></span><span class="hljs-keyword">line 1</span><br><span style="color: red">line 2</span></pre>
      <div class="editor-box-fragment-viewport" data-paged-code-fragment
        data-fragment-page-index="1" data-box-source-id="large_code">
        <div class="editor-box-fragment-editor"></div>
      </div>
    `;
    stageRoot.appendChild(canvas);
    const container = document.createElement("div");
    stageRoot.getBoundingClientRect = () => domRect(0, 0, 794, 2240);
    canvas.getBoundingClientRect = () => domRect(0, 0, 794, 2240);

    buildPageWindows({
      stageRoot,
      canvas,
      container,
      metrics: { pageCount: 2, pageHeightPx: 1120, pageStridePx: 1120, pageWidthPx: 794 },
    });

    const pages = container.querySelectorAll(".paged-surface-page");
    expect(pages[0].querySelectorAll("[data-paged-code-fragment] .print-code")).toHaveLength(0);
    const continuation = pages[1].querySelector<HTMLElement>("[data-paged-code-fragment] .print-code");
    expect(continuation?.textContent).toBe("line 1line 2");
    expect(continuation?.querySelector("br")).not.toBeNull();
    expect(continuation?.querySelector(".hljs-keyword")?.textContent).toBe("line 1");
    expect(continuation?.querySelector<HTMLElement>("span[style]")?.style.color).toBe("red");
    expect(continuation?.querySelector("[data-code-block-action-button], .editor-control-anchor")).toBeNull();
    expect(continuation?.classList.contains("text-flow-box-fragment-source")).toBe(false);
    expect(continuation?.style.getPropertyValue("--text-flow-box-fragment-visible-height")).toBe("");
    expect(continuation?.hasAttribute("data-sigma-doc-id")).toBe(false);
    // ページ割りのずらしは続きには付かない (残ると、次のページのコードが消える)。
    expect(continuation?.style.position).toBe("");
    expect(continuation?.style.top).toBe("");
    expect(continuation?.hasAttribute("data-flow-dy")).toBe(false);
  });

  it("prunes off-page backdrop sheets and collapses off-page flow units with exact collapsed-margin spacers", () => {
    const stageRoot = document.createElement("div");
    stageRoot.className = "page-mode";
    stageRoot.innerHTML = `<div class="page-canvas">
      <div class="page-backdrop">
        <div class="a4-page-sheet" data-sheet="0"></div>
        <div class="a4-page-sheet" data-sheet="1"></div>
        <div class="a4-page-sheet" data-sheet="2"></div>
      </div>
      <div class="page-flow" style="display: block">
        <div data-unit="u0" data-text-run-group="g1" data-text-run-continues="true" style="display: block; margin-top: -6px"><svg><path d="M0 0 L10 10" /></svg></div>
        <div data-unit="u1" data-text-run-group="g1" style="display: block; margin-top: 10px">page 2 lead</div>
        <div data-unit="u2" style="display: block"><div style="display: grid; margin-top: 8px">page 3 grid child</div></div>
        <div data-unit="u3" style="display: block"><svg><defs><linearGradient id="shared-grad"></linearGradient></defs></svg></div>
      </div>
    </div>`;
    const canvas = stageRoot.querySelector<HTMLElement>(".page-canvas")!;
    const flow = stageRoot.querySelector<HTMLElement>(".page-flow")!;
    const sheets = Array.from(stageRoot.querySelectorAll<HTMLElement>(".a4-page-sheet"));
    const units = Array.from(flow.children) as HTMLElement[];

    stageRoot.getBoundingClientRect = () => domRect(0, 0, 200, 960);
    canvas.getBoundingClientRect = () => domRect(0, 0, 200, 960);
    flow.getBoundingClientRect = () => domRect(0, 0, 200, 960);
    sheets.forEach((s, i) => { s.getBoundingClientRect = () => domRect(0, i * 320, 200, 300); });
    // u0 on p0 (top=20, h=40, marginTop=-6 => origin 26)
    // u1 on p1 (top=400, h=40, marginTop=10; well past p0+64px bleed)
    // u2 on p2 (top=720, h=40, inner grid marginTop=8; well past p1+64px bleed)
    // u3 on p2 (top=780, h=40, protected <svg><defs>)
    const unitRects = [
      domRect(0, 20, 180, 40),
      domRect(0, 400, 180, 40),
      domRect(0, 720, 180, 40),
      domRect(0, 780, 180, 40),
    ];
    units.forEach((u, i) => { u.getBoundingClientRect = () => unitRects[i]; });

    const container = document.createElement("div");
    document.body.append(stageRoot);
    try {
      buildPageWindows({
        stageRoot,
        canvas,
        container,
        metrics: { pageCount: 3, pageHeightPx: 300, pageStridePx: 320, pageWidthPx: 200 },
      });
    } finally {
      stageRoot.remove();
    }

    const pages = Array.from(container.querySelectorAll(".paged-surface-page"));
    // Each page retains only its own backdrop sheet.
    expect(pages.map((p) => Array.from(p.querySelectorAll(".a4-page-sheet"), (el) => el.getAttribute("data-sheet"))))
      .toEqual([["0"], ["1"], ["2"]]);

    // Page 0: u0 (local inline svg, no defs) + spacer + protected u3 (<svg><defs>), omitting u1 & u2.
    expect(Array.from(pages[0].querySelectorAll("[data-unit]"), (el) => el.getAttribute("data-unit")))
      .toEqual(["u0", "u3"]);

    expect(pages[0].querySelector('[data-unit="u0"]')?.hasAttribute("data-text-run-continues")).toBe(true);

    // Page 1: preceding u0 collapsed into a spacer preserving data-text-run-group, then u1, then spacer + protected u3.
    expect(Array.from(pages[1].querySelectorAll("[data-unit]"), (el) => el.getAttribute("data-unit")))
      .toEqual(["u1", "u3"]);
    const p1Spacer = pages[1].querySelector<HTMLElement>('.page-flow > [data-paged-flow-spacer="true"]');
    expect(p1Spacer).not.toBeNull();
    expect(p1Spacer!.getAttribute("data-text-run-group")).toBe("g1");
    // firstFlowOrigin = 20 - (-6) = 26; u1.naturalTop(400) - 26 - u1.marginTop(10) = 364px
    expect(p1Spacer!.style.getPropertyValue("--paged-flow-spacer-height")).toBe("364px");

    // Page 2: preceding u0+u1 collapsed into a single spacer accounting for u2's inner grid marginTop(8).
    expect(Array.from(pages[2].querySelectorAll("[data-unit]"), (el) => el.getAttribute("data-unit")))
      .toEqual(["u2", "u3"]);
    const p2Spacer = pages[2].querySelector<HTMLElement>('.page-flow > [data-paged-flow-spacer="true"]');
    expect(p2Spacer).not.toBeNull();
    // u2.naturalTop(720) - firstFlowOrigin(26) - u2.marginTop(8) = 686px
    expect(p2Spacer!.style.getPropertyValue("--paged-flow-spacer-height")).toBe("686px");
  });
});

describe("compactPagedCodeBlocks", () => {
  it("removes the editing action without adding its label to compacted plain code", () => {
    const root = document.createElement("div");
    root.innerHTML = '<pre class="print-code"><span class="editor-control-anchor" contenteditable="false" data-editor-only="true"><button data-code-block-action-button="true">⋯</button></span>one<br>two</pre>';

    compactPagedCodeBlocks(root);

    const code = root.querySelector(".print-code")!;
    expect(code.textContent).toBe("one\ntwo");
    expect(code.childNodes).toHaveLength(1);
    expect(code.querySelector("button, .editor-control-anchor")).toBeNull();
  });

  it("keeps syntax highlighting and inline styles in the cloned code", () => {
    const root = document.createElement("div");
    root.innerHTML = '<pre class="print-code"><span class="editor-control-anchor" contenteditable="false" data-editor-only="true"><button data-code-block-action-button="true">⋯</button></span><span class="hljs-keyword">const</span> <span style="font-size: 18pt; color: red">answer</span><br><strong>42</strong></pre>';

    compactPagedCodeBlocks(root);

    const code = root.querySelector(".print-code")!;
    expect(code.querySelector("button")).toBeNull();
    expect(code.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(code.querySelector<HTMLElement>("span[style]")?.style.fontSize).toBe("18pt");
    expect(code.querySelector("strong")?.textContent).toBe("42");
    expect(code.querySelector("br")).not.toBeNull();
  });

  it("removes wrapping fences without losing styles inside them", () => {
    const root = document.createElement("div");
    root.innerHTML = '<pre class="print-code">```js<br><span class="hljs-keyword">const</span> <span style="color: red">answer</span><br>```</pre>';

    compactPagedCodeBlocks(root);

    const code = root.querySelector(".print-code")!;
    expect(code.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(code.querySelector<HTMLElement>("span[style]")?.style.color).toBe("red");
    expect(code.textContent).toBe("const answer");
  });

  it("does not keep a wrapping markdown fence at the start of compacted print code", () => {
    const root = document.createElement("div");
    const ordinary = document.createElement("pre");
    ordinary.className = "print-code";
    ordinary.textContent = "const a = 1;";
    const fenced = document.createElement("pre");
    fenced.className = "print-code";
    fenced.textContent = "```js\nconst fence = \"```\";\n```";
    root.append(ordinary, fenced);

    compactPagedCodeBlocks(root);

    expect(ordinary.textContent).toBe("const a = 1;");
    expect(ordinary.textContent?.startsWith("```")).toBe(false);
    expect(fenced.textContent).toBe("const fence = \"```\";");
    expect(fenced.textContent?.startsWith("```")).toBe(false);
  });

  it("drops a leading opening fence without a closing fence", () => {
    const root = document.createElement("div");
    const code = document.createElement("pre");
    code.className = "print-code";
    code.textContent = "```asdasda\nasdasdasdsaadasdasdas";
    root.append(code);
    compactPagedCodeBlocks(root);
    expect(code.textContent).toBe("asdasda\nasdasdasdsaadasdasdas");
  });
});

function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    bottom: top + height,
    height,
    left,
    right: left + width,
    top,
    width,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}
