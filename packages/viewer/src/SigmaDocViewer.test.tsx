import { readFileSync } from "node:fs";
import path from "node:path";

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { chargedStructures } from "../../../apps/desktop/tests/helpers/charged-structures";
import { apparatusReactions, CHEMISTRY_CASES, methanol, visibleFormulaText } from "../../../apps/desktop/tests/helpers/chemistry";
import {
  SigmaDocViewer,
  parseSigmaDocument,
  type Graph3DSpec,
  type OverlayAnchor,
  type OverlayTextShape,
  type SigmaDocument,
  type SigmaDocViewerError,
} from "./index";

const mountedRoots: Array<{ container: HTMLDivElement; root: Root }> = [];

afterEach(async () => {
  await act(async () => {
    for (const { container, root } of mountedRoots.splice(0)) {
      root.unmount();
      container.remove();
    }
  });
});

describe("SigmaDocViewer", () => {
  it("renders the four notebook papers, including blank sections and a return to the default", async () => {
    const doc = createDocument({ bodyText: "本文" });
    const content = [
      { type: "pageSection", id: "s0" }, ...doc.content,
      { type: "pageSection", id: "s1", background: "halves" },
      { type: "pageSection", id: "s2", background: "checklist" },
      { type: "pageSection", id: "s3", background: "staff" },
      { type: "pageSection", id: "s4" },
    ];
    const note = parseSigmaDocument({ ...doc, version: "2.2", content, pageLayout: { ...doc.pageLayout, background: "cornell" } });
    const { container } = await renderViewer(<SigmaDocViewer document={note} />);
    const pages = Array.from(container.querySelectorAll<HTMLElement>(".print-a4-page"), page => page.style.backgroundImage);
    expect(pages).toHaveLength(5);
    for (const image of pages) expect(image).toContain("data:image/svg+xml");
    expect(new Set(pages).size).toBe(4);
    expect(pages[4]).toBe(pages[0]);
  });

  it("renders a stable loading shell during SSR", () => {
    const html = renderToStaticMarkup(
      <SigmaDocViewer document={createDocument({ bodyText: "SSR_DOCUMENT" })} />,
    );

    expect(html).toContain('data-sigma-viewer="true"');
    expect(html).toContain('data-sigma-viewer-state="loading"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("SSR_DOCUMENT");
    expect(html).not.toContain("contenteditable");
  });

  it("shows the complete problem while omitting author comments and editing controls", async () => {
    const document = createDocument({
      bodyText: "READONLY_PROMPT https://example.com/material",
      problem: true,
      commentText: "AUTHOR_ONLY_COMMENT",
    });

    const { container } = await renderViewer(<SigmaDocViewer document={document} />);

    expect(container.querySelector("[data-sigma-viewer]")?.getAttribute("data-sigma-viewer-state")).toBe("ready");
    expect(container.textContent).toContain("READONLY_PROMPT");
    expect(container.textContent).toContain("https://example.com/material");
    expect(container.textContent).toContain("READONLY_ANSWER");
    expect(container.textContent).toContain("READONLY_HINT");
    expect(container.textContent).toContain("READONLY_SOLUTION");
    const visibleText = container.textContent ?? "";
    expect(visibleText.indexOf("READONLY_PROMPT")).toBeLessThan(visibleText.indexOf("READONLY_ANSWER"));
    expect(visibleText.indexOf("READONLY_ANSWER")).toBeLessThan(visibleText.indexOf("READONLY_HINT"));
    expect(visibleText.indexOf("READONLY_HINT")).toBeLessThan(visibleText.indexOf("READONLY_SOLUTION"));
    expect(container.textContent).not.toContain("AUTHOR_ONLY_COMMENT");
    expect(container.querySelector("[contenteditable]")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("button, input, textarea, select")).toBeNull();
    expect(Array.from(container.querySelectorAll("style"), (style) => style.textContent).join("\n"))
      .not.toContain("@page");
  });

  it.each(["uniform", "texDefault", undefined] as const)("ignores legacy math sizing while respecting explicit textstyle (%s)", async (legacy) => {
    const document = createDocument({ bodyText: "MATH_STYLES" });
    document.metadata.mathFractionSizing = legacy;
    document.content = [{ type: "paragraph", id: "math_styles", children: [
      { type: "mathInline", id: "normal_math", tex: String.raw`\int_0^1 x\,dx`, display: "inline" },
      { type: "mathInline", id: "small_math", tex: String.raw`\textstyle \sum_{i=1}^n i`, display: "inline" },
    ] }];
    const before = structuredClone(document);
    const { container } = await renderViewer(<SigmaDocViewer document={document} />);
    expect(container.querySelector('[data-id="normal_math"] .ML__large-op')).not.toBeNull();
    expect(container.querySelector('[data-id="small_math"] .ML__small-op')).not.toBeNull();
    expect(document).toEqual(before);
  });

  it("shows reaction arrows, conditions, ions and states without changing the shared source", async () => {
    const document = createDocument({ bodyText: "CHEMISTRY" });
    document.content = [{ type: "paragraph", id: "chemistry", children: CHEMISTRY_CASES.map(({ tex }, i) => ({
      type: "mathInline" as const, id: "chem_" + i, tex, display: "inline" as const,
    })) }];
    const before = structuredClone(document);
    const { container } = await renderViewer(<SigmaDocViewer document={document} />);
    CHEMISTRY_CASES.forEach(({ text, arrows }, i) => {
      const math = container.querySelector('[data-id="chem_' + i + '"] .ML__latex')!;
      expect(visibleFormulaText(math)).toBe(text);
      expect(math.querySelectorAll("svg")).toHaveLength(arrows);
    });
    expect(document).toEqual(before);
  });

  it("typesets chemical labels in ordinary text shapes", async () => {
    const document = createDocument({ bodyText: "APPARATUS" });
    document.pageLayout = {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: apparatusReactions.map(({ tex }, i) => ({
        id: "label_" + i, type: "text" as const, x: 20, y: 40 + i * 40,
        anchor: { type: "block" as const, blockId: "prompt", dy: 40 + i * 40 },
        props: { w: 240, h: 30, size: "s" as const, color: "#000000", blocks: [{
          type: "paragraph" as const, id: "p_" + i, children: [
            { type: "mathInline" as const, id: "formula_" + i, tex, display: "inline" as const },
          ],
        }] },
      })) } },
    };
    const { container } = await renderViewer(<SigmaDocViewer document={document} />);
    apparatusReactions.forEach(({ text, tex }, i) => {
      const math = container.querySelector('[data-id="formula_' + i + '"] .ML__latex')!;
      expect(visibleFormulaText(math)).toBe(text);
      expect(math.querySelectorAll("svg")).toHaveLength(Number(tex.includes("->")));
    });
  });

  it("draws a 2.1 note (sections and ink layers) without reporting it or changing it", async () => {
    const source = JSON.parse(readFileSync(path.join(__dirname, "../../../apps/desktop/tests/fixtures/sigmadoc-2.1/ipad-note.sigma"), "utf8")) as SigmaDocument;
    const before = structuredClone(source);
    const onError = vi.fn<(error: SigmaDocViewerError) => void>();
    const { container } = await renderViewer(<SigmaDocViewer document={source} onError={onError} />);
    expect(onError).not.toHaveBeenCalled();
    // A line of one width is stroked. A pencil with pressure is filled, its width changes along the way.
    const colors = new Set(Array.from(container.querySelectorAll("path"), (drawn) => [drawn.getAttribute("stroke"), drawn.getAttribute("fill")]).flat());
    // Every stroke color of the note's ink is drawn (the tape and the highlighter too).
    for (const color of ["#222c40", "#ffdd00", "#47a098", "#444444", "#18293e", "#c03030"]) expect(colors).toContain(color);
    expect(source).toEqual(before);
  });

  it("draws a chemical structure from the saved overlay without mutating it", async () => {
    const document = createDocument({ bodyText: "CHEMISTRY" });
    document.pageLayout = {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [
        { ...methanol, anchor: { type: "block", blockId: "prompt", dy: 60 } },
        ...chargedStructures("prompt"),
      ] } },
    };
    const before = structuredClone(document);
    const { container } = await renderViewer(<SigmaDocViewer document={document} />);
    const svg = container.querySelector(".chemical-structure-svg");
    expect(svg?.textContent).toBe("H3COH");
    expect(svg?.querySelectorAll("line")).toHaveLength(1);
    const ions = Array.from(container.querySelectorAll(".chemical-structure-svg")).slice(1);
    expect(ions.map(ion => ion.textContent)).toEqual(["NHHHH+", "OH−"]);
    for (const ion of ions) expect(ion.querySelectorAll("circle")).toHaveLength(8);
    expect(document).toEqual(before);
  });

  it("leaves the editor's guides off the page: unfilled formula slots and the 3D placeholder", async () => {
    const document = createDocument({ bodyText: "GUIDES" });
    document.content.push({
      type: "paragraph",
      id: "formulas",
      children: [
        { type: "mathInline", id: "m_template", tex: String.raw`\frac{\placeholder{}}{\placeholder{}}`, display: "inline" },
        { type: "mathInline", id: "m_authored", tex: String.raw`x=\square`, display: "inline" },
      ],
    });
    document.pageLayout = {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [{
        id: "shape_graph3d",
        type: "graph3dShape",
        x: 20,
        y: 300,
        // 絵がまだ作られていない図 (previewAssetId が無い)。
        props: { w: 320, h: 220, spec: createGraph3DSpec() },
      }] } },
    };

    const { container } = await renderViewer(<SigmaDocViewer document={document} />);
    const page = container.querySelector(".print-a4-page")!;
    // 3D グラフは仮の「3D」ではなく、図そのものを描く。
    expect(page.querySelector(".print-page-overlay-layer text")).toBeNull();
    const figure = page.querySelector('.print-page-overlay-layer svg svg[x="20"][y="300"]');
    expect(figure?.querySelectorAll("path, polygon").length).toBeGreaterThan(50);
    // 未記入の欄だけに印が付き、styles.css がその印を隠す。著者の書いた \square には付かない。
    const template = page.querySelector('[data-tex*="placeholder"]')!;
    const authored = page.querySelector('[data-tex*="square"]')!;
    expect(template.querySelectorAll(".sigma-math-empty-slot")).toHaveLength(2);
    expect(authored.querySelector(".sigma-math-empty-slot")).toBeNull();
    expect(readFileSync(path.join(import.meta.dirname, "styles.css"), "utf8"))
      .toMatch(/\.sigma-viewer \.sigma-math-empty-slot \{\s*visibility: hidden;\s*\}/);
  });

  it("renders an accessible fallback and reports an invalid SigmaDoc", async () => {
    const onError = vi.fn<(error: SigmaDocViewerError) => void>();
    const invalidDocument = {
      ...createDocument({ bodyText: "SHOULD_NOT_RENDER" }),
      version: "999.0",
    } as unknown as SigmaDocument;

    expect(() => parseSigmaDocument(invalidDocument)).toThrow();

    const { container } = await renderViewer(
      <SigmaDocViewer document={invalidDocument} onError={onError} />,
    );

    const fallback = container.querySelector('[data-sigma-viewer-state="error"]');
    expect(fallback).not.toBeNull();
    expect(fallback?.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain("SHOULD_NOT_RENDER");
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "invalid-document" }));
  });

  it("renders allowed data images and replaces unsupported assets with a reported placeholder", async () => {
    const onError = vi.fn<(error: SigmaDocViewerError) => void>();
    const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const document = createDocument({ bodyText: "IMAGE_DOCUMENT" });
    document.pageLayout = {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: {
        overlaySnapshot: {
          version: 1,
          shapes: [
            {
              id: "shape_data_image",
              type: "image",
              x: 20,
              y: 30,
              props: { assetId: "asset_data_image", w: 120, h: 80 },
            },
            {
              id: "shape_remote_image",
              type: "image",
              x: 160,
              y: 30,
              props: { assetId: "asset_remote_image", w: 120, h: 80 },
            },
            {
              id: "shape_invalid_image",
              type: "image",
              x: 300,
              y: 30,
              props: { assetId: "asset_invalid_image", w: 120, h: 80 },
            },
            {
              id: "shape_empty_image",
              type: "image",
              x: 440,
              y: 30,
              props: { assetId: "asset_empty_image", w: 120, h: 80 },
            },
            {
              id: "shape_graph3d",
              type: "graph3dShape",
              x: 20,
              y: 130,
              props: {
                w: 320,
                h: 220,
                spec: createGraph3DSpec(),
                previewAssetId: "asset_graph3d_preview",
              },
            },
          ],
          assets: {
            asset_data_image: {
              id: "asset_data_image",
              type: "image",
              props: {
                w: 1,
                h: 1,
                name: "pixel.png",
                isAnimated: false,
                mimeType: "image/png",
                src: `  ${dataUrl}\n`,
                fileSize: 42,
              },
            },
            asset_invalid_image: {
              id: "asset_invalid_image",
              type: "image",
              props: {
                w: 1,
                h: 1,
                name: "fake.png",
                isAnimated: false,
                mimeType: "image/png",
                src: "data:image/png;base64,AAAA",
                fileSize: 3,
              },
            },
            asset_empty_image: {
              id: "asset_empty_image",
              type: "image",
              props: {
                w: 1,
                h: 1,
                name: "empty.png",
                isAnimated: false,
                mimeType: "image/png",
                src: "   ",
                fileSize: 0,
              },
            },
            asset_remote_image: {
              id: "asset_remote_image",
              type: "image",
              props: {
                w: 640,
                h: 360,
                name: "remote.png",
                isAnimated: false,
                mimeType: "image/png",
                src: "https://example.com/remote.png",
                fileSize: 1234,
              },
            },
            asset_graph3d_preview: {
              id: "asset_graph3d_preview",
              type: "image",
              props: {
                w: 640,
                h: 440,
                name: "3D preview.png",
                isAnimated: false,
                mimeType: "image/png",
                src: "data:image/png;base64,AAAA",
                fileSize: 3,
              },
            },
          },
        },
      },
    };

    const { container } = await renderViewer(
      <SigmaDocViewer document={document} onError={onError} />,
    );

    const renderedSources = Array.from(container.querySelectorAll("image"), (image) => image.getAttribute("href"));
    expect(renderedSources).toContain(dataUrl);
    expect(renderedSources).not.toContain("https://example.com/remote.png");
    expect(container.querySelector('[data-sigma-viewer-asset-placeholder="asset_remote_image"]')).not.toBeNull();
    expect(container.querySelector('[data-sigma-viewer-asset-placeholder="asset_invalid_image"]')).not.toBeNull();
    expect(container.querySelector('[data-sigma-viewer-asset-placeholder="asset_empty_image"]')).not.toBeNull();
    expect(container.querySelector('[data-sigma-viewer-asset-placeholder="asset_graph3d_preview"]')).not.toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      code: "unsupported-asset",
      assetId: "asset_remote_image",
    }));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      code: "unsupported-asset",
      assetId: "asset_invalid_image",
    }));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      code: "unsupported-asset",
      assetId: "asset_empty_image",
    }));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      code: "unsupported-asset",
      assetId: "asset_graph3d_preview",
    }));
  });

  it("renders an answer label even when answer.expected is empty", async () => {
    const document = createDocument({ bodyText: "EMPTY_ANSWER_PROMPT", problem: true });
    const problem = document.content[0];
    if (problem.type !== "problem") throw new Error("expected problem");
    problem.answer = { type: "text", expected: "" };

    const { container } = await renderViewer(<SigmaDocViewer document={document} />);

    expect(container.textContent).toContain("EMPTY_ANSWER_PROMPT");
    expect(container.textContent).toContain("答");
    expect((container.textContent ?? "").indexOf("答")).toBeLessThan((container.textContent ?? "").indexOf("READONLY_HINT"));
  });

  it("renders only the requested problem parts and removes document-level content", async () => {
    const document = createDocument({ bodyText: "PARTIAL_PROMPT", problem: true });
    document.content.push(paragraph("outside_problem", "OUTSIDE_PROBLEM"));

    const problemOnly = await renderViewer(
      <SigmaDocViewer document={document} visibleParts={["problem"]} />,
    );
    expect(problemOnly.container.textContent).toContain("PARTIAL_PROMPT");
    expect(problemOnly.container.textContent).not.toContain("READONLY_ANSWER");
    expect(problemOnly.container.textContent).not.toContain("READONLY_HINT");
    expect(problemOnly.container.textContent).not.toContain("READONLY_SOLUTION");
    expect(problemOnly.container.textContent).not.toContain("OUTSIDE_PROBLEM");

    const solutionOnly = await renderViewer(
      <SigmaDocViewer document={document} visibleParts={["solution"]} />,
    );
    expect(solutionOnly.container.textContent).toContain("READONLY_SOLUTION");
    expect(solutionOnly.container.textContent).not.toContain("PARTIAL_PROMPT");
    expect(solutionOnly.container.textContent).not.toContain("READONLY_ANSWER");
    expect(solutionOnly.container.textContent).not.toContain("READONLY_HINT");

    const commentsOnly = await renderViewer(
      <SigmaDocViewer document={document} visibleParts={["comments"]} />,
    );
    expect(commentsOnly.container.textContent).toContain("READONLY_HINT");
    expect(commentsOnly.container.textContent).not.toContain("PARTIAL_PROMPT");
    expect(commentsOnly.container.textContent).not.toContain("READONLY_SOLUTION");

    const problemAndSolution = await renderViewer(
      <SigmaDocViewer document={document} visibleParts={["solution", "problem"]} />,
    );
    expect(problemAndSolution.container.textContent).toContain("PARTIAL_PROMPT");
    expect(problemAndSolution.container.textContent).toContain("READONLY_SOLUTION");
    expect(problemAndSolution.container.textContent).not.toContain("READONLY_ANSWER");
    expect(problemAndSolution.container.textContent).not.toContain("READONLY_HINT");
  });

  it("can force problem numbers off without changing the source document", async () => {
    const document = createDocument({ bodyText: "NUMBERED_PROMPT", problem: true });
    const problem = document.content[0];
    if (problem.type !== "problem") throw new Error("expected problem");
    problem.numbering = { enabled: true, value: 7 };

    const numbered = await renderViewer(<SigmaDocViewer document={document} visibleParts={["problem"]} />);
    expect(numbered.container.querySelector(".print-problem-number")?.textContent).toBe("7");

    const hidden = await renderViewer(
      <SigmaDocViewer document={document} visibleParts={["problem"]} hideProblemNumbers />,
    );
    expect(hidden.container.querySelector(".print-problem-number")).toBeNull();
    expect(problem.numbering).toEqual({ enabled: true, value: 7 });
  });

  it("keeps only overlays anchored to visible problem content in partial mode", async () => {
    const document = createDocument({ bodyText: "OVERLAY_PROMPT", problem: true });
    document.pageLayout = {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      header: {
        enabled: true,
        heightMm: 10,
        offsetMm: 0,
        showOnFirstPage: true,
        blocks: [paragraph("header_text", "PARTIAL_HEADER")],
      },
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {},
          shapes: [
            overlayTextShape("prompt_overlay", "PROMPT_OVERLAY", { type: "block", blockId: "prompt", dy: 0 }),
            overlayTextShape("solution_overlay", "SOLUTION_OVERLAY", { type: "block", blockId: "solution", dy: 0 }),
            overlayTextShape("page_overlay", "PAGE_OVERLAY", { type: "page" }),
          ],
        },
      },
    };

    const { container } = await renderViewer(
      <SigmaDocViewer document={document} visibleParts={["problem"]} />,
    );

    expect(container.innerHTML).toContain("PROMPT_OVERLAY");
    expect(container.innerHTML).not.toContain("SOLUTION_OVERLAY");
    expect(container.innerHTML).not.toContain("PAGE_OVERLAY");
    expect(container.textContent).not.toContain("PARTIAL_HEADER");
    expect(document.pageLayout?.header?.blocks[0]?.id).toBe("header_text");
    expect(document.pageLayout?.overlay?.overlaySnapshot?.shapes).toHaveLength(3);
  });

  it("draws a chart from its updated table even when visibleParts hides the table", async () => {
    // 表を更新したあとの教材。グラフの dataSnapshot は更新前の集計のまま残っている。
    const document = createDocument({ bodyText: "CHART_PROMPT", problem: true });
    const cell = (rowId: string, columnId: string, text: string) => ({
      id: `${rowId}-${columnId}`,
      rowId,
      columnId,
      content: [paragraph(`${rowId}-${columnId}-p`, text)],
    });
    document.pageLayout = {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {},
          shapes: [
            {
              id: "chart",
              type: "chartShape",
              x: 0,
              y: 0,
              rotation: 0,
              anchor: { type: "block", blockId: "prompt", dy: 0 },
              props: {
                w: 320,
                h: 200,
                spec: { version: 1, kind: "bar", orientation: "columns", headerRow: true, labelColumn: true, legend: false, seriesColors: {} },
                sourceTableShapeId: "table",
                dataSnapshot: { labels: ["EMBED_STALE_ROW"], series: [{ id: "c2", name: "Score", values: [1] }] },
              },
            },
            {
              id: "table",
              type: "tableShape",
              x: 40,
              y: 600,
              rotation: 0,
              anchor: { type: "page" },
              props: {
                w: 200,
                h: 60,
                table: {
                  version: 1,
                  kind: "plain",
                  columns: [{ id: "c1", width: { mode: "auto" } }, { id: "c2", width: { mode: "auto" } }],
                  rows: [{ id: "r1", height: { mode: "auto" } }, { id: "r2", height: { mode: "auto" } }],
                  cells: [cell("r1", "c1", "EMBED_TABLE_CORNER"), cell("r1", "c2", "Score"), cell("r2", "c1", "EMBED_CURRENT_ROW"), cell("r2", "c2", "5")],
                  grid: { borderColor: "#111827", borderWidth: 1 },
                  defaultCellStyle: {},
                },
              },
            },
          ],
        },
      },
    } as SigmaDocument["pageLayout"];

    for (const visibleParts of [["problem"], ["problem", "solution", "comments"]] as const) {
      const { container } = await renderViewer(<SigmaDocViewer document={document} visibleParts={visibleParts} />);
      expect(container.innerHTML).toContain("EMBED_CURRENT_ROW");
      expect(container.innerHTML).not.toContain("EMBED_STALE_ROW");
      // 一部だけを見せるときはページに固定した図形を描かない。表は参照にだけ使う。
      expect(container.innerHTML).not.toContain("EMBED_TABLE_CORNER");
    }
  });

  it("numbers the footer from pageNumberStart so a cover page can be page 0", async () => {
    const document = createDocument({ bodyText: "COVER_PAGE" });
    document.content.push({ ...paragraph("second_page", "SECOND_PAGE"), pagination: { break: true } });
    document.pageLayout = {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 25, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      footer: {
        enabled: true,
        heightMm: 10,
        offsetMm: 5,
        showOnFirstPage: true,
        blocks: [paragraph("footer_numbers", "{page}/{total}")],
      },
      pageNumberStart: 0,
    };

    const { container } = await renderViewer(<SigmaDocViewer document={document} />);
    const footers = Array.from(container.querySelectorAll('[data-sigma-doc-id="footer_numbers"]'), (node) => node.textContent);

    expect(footers).toEqual(["0/1", "1/1"]);
    // 保存済みの値は変わらない。
    expect(document.pageLayout?.pageNumberStart).toBe(0);
    expect(parseSigmaDocument(JSON.parse(JSON.stringify(document))).pageLayout?.pageNumberStart).toBe(0);
  });

  it("clips overflowing content and expands it from the built-in control", async () => {
    const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return this instanceof HTMLElement && this.classList.contains("sigma-viewer__viewport-content") ? 800 : 0;
      },
    });

    try {
      const mounted = await renderViewer(
        <SigmaDocViewer document={createDocument({ bodyText: "TALL_DOCUMENT" })} maxHeightPx={240} />,
      );
      const viewport = mounted.container.querySelector<HTMLElement>(".sigma-viewer__viewport");
      const button = mounted.container.querySelector<HTMLButtonElement>(".sigma-viewer__expand-button");

      expect(viewport?.dataset.sigmaViewerHeightLimited).toBe("true");
      expect(viewport?.dataset.sigmaViewerOverflow).toBe("true");
      expect(viewport?.style.maxHeight).toBe("240px");
      expect(button?.textContent).toBe("すべて表示");

      await act(async () => {
        button?.click();
      });

      expect(viewport?.dataset.sigmaViewerHeightLimited).toBe("false");
      expect(viewport?.style.maxHeight).toBe("");
      expect(mounted.container.querySelector(".sigma-viewer__expand-button")).toBeNull();

      await mounted.rerender(
        <SigmaDocViewer
          document={createDocument({ bodyText: "REPLACED_TALL_DOCUMENT", docId: "replacement" })}
          maxHeightPx={240}
        />,
      );

      expect(mounted.container.querySelector<HTMLElement>(".sigma-viewer__viewport")?.dataset.sigmaViewerHeightLimited)
        .toBe("true");
      expect(mounted.container.querySelector(".sigma-viewer__expand-button")?.textContent).toBe("すべて表示");
    } finally {
      if (scrollHeightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeightDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
      }
    }
  });

  it("revalidates and redraws when the controlled document is replaced", async () => {
    const first = createDocument({ bodyText: "FIRST_CONTROLLED_DOCUMENT" });
    const second = createDocument({ bodyText: "SECOND_CONTROLLED_DOCUMENT", docId: "doc_second" });
    const mounted = await renderViewer(<SigmaDocViewer document={first} />);

    expect(mounted.container.textContent).toContain("FIRST_CONTROLLED_DOCUMENT");

    await mounted.rerender(<SigmaDocViewer document={second} />);

    expect(mounted.container.textContent).toContain("SECOND_CONTROLLED_DOCUMENT");
    expect(mounted.container.textContent).not.toContain("FIRST_CONTROLLED_DOCUMENT");
  });

  /**
   * publish 済みの `@sigma-studio/viewer` は desktop の描画経路をそのまま同梱するので、
   * 数式 markup の無害化 (`features/rendering/adapters/math-html.ts`) がここにも効く。
   * `viewer-safety.ts` は `tex` を検査しない (= 入口では止まらない) ので、
   * 「出口で守れている」ことをこの DOM 検査が担保する。
   */
  it("never mounts an executable element for math that carries raw HTML", async () => {
    const document = createDocument({ bodyText: "MATH_XSS" });
    document.content = [{
      type: "paragraph",
      id: "prompt",
      children: [{
        type: "mathInline",
        id: "math_xss",
        tex: "\\text{<img src=x onerror=alert(1)>}",
        display: "inline",
      }],
    }];

    const { container } = await renderViewer(<SigmaDocViewer document={document} />);

    expect(container.querySelector("[data-sigma-viewer]")?.getAttribute("data-sigma-viewer-state")).toBe("ready");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    for (const element of Array.from(container.querySelectorAll("*"))) {
      expect(element.getAttributeNames().filter((name) => /^on/i.test(name))).toEqual([]);
    }
    // 落ちた先は「読める文字」であること (黙って消えていない)。
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

function createGraph3DSpec(): Graph3DSpec {
  return {
    version: 1,
    parameters: [],
    objects: [{
      id: "surface",
      kind: "parametricSurface",
      x: "u",
      y: "v",
      z: "sin(u) + cos(v)",
      u: { min: "-5", max: "5", samples: 24 },
      v: { min: "-5", max: "5", samples: 24 },
    }],
    cuts: [],
    regions: [],
    annotations: [],
    camera: {
      projection: "perspective",
      position: { x: 5, y: -6, z: 4 },
      target: { x: 0, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    },
    view: {
      coordinateSystem: "zUp",
      showAxes: true,
      showGrid: true,
      showAxisLabels: true,
      backgroundColor: "#ffffff",
    },
  };
}

async function renderViewer(element: ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.push({ container, root });

  const rerender = async (nextElement: ReactElement) => {
    await act(async () => {
      root.render(nextElement);
    });
    await waitForSettledViewer(container);
  };

  await rerender(element);
  return { container, rerender };
}

async function waitForSettledViewer(container: HTMLElement) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const state = container.querySelector("[data-sigma-viewer]")?.getAttribute("data-sigma-viewer-state");
    if (state === "ready" || state === "error") return;
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
  throw new Error("SigmaDocViewer did not leave its loading state.");
}

function createDocument(options: {
  bodyText: string;
  docId?: string;
  problem?: boolean;
  commentText?: string;
}): SigmaDocument {
  const prompt = paragraph("prompt", options.bodyText);
  const content: SigmaDocument["content"] = options.problem
    ? [{
        type: "problem",
        id: "problem_readonly",
        tags: [],
        lead: [],
        prompt: [prompt],
        answer: { type: "text", expected: "READONLY_ANSWER" },
        hints: [paragraph("hint", "READONLY_HINT")],
        solution: [paragraph("solution", "READONLY_SOLUTION")],
      }]
    : [prompt];

  return {
    version: "2.0",
    docId: options.docId ?? "doc_viewer_test",
    metadata: { title: "Viewer test" },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    comments: options.commentText
      ? [{
          id: "comment_author_only",
          anchor: { type: "block", blockId: "prompt", quote: options.bodyText },
          messages: [{
            id: "comment_message_author_only",
            authorName: "Author",
            body: [{ type: "text", text: options.commentText }],
            createdAt: "2026-07-20T00:00:00.000Z",
          }],
          createdAt: "2026-07-20T00:00:00.000Z",
        }]
      : undefined,
  };
}

function paragraph(id: string, text: string): Extract<SigmaDocument["content"][number], { type: "paragraph" }> {
  return {
    type: "paragraph",
    id,
    children: [{ type: "text", text }],
  };
}

function overlayTextShape(
  id: string,
  text: string,
  anchor: OverlayAnchor,
): OverlayTextShape {
  return {
    id,
    type: "text" as const,
    x: 40,
    y: 40,
    anchor,
    props: {
      w: 160,
      h: 16,
      blocks: [{ type: "paragraph", id: "sigmadocviewer_test_52", children: [{ type: "text", text }] }],
      color: "#111111",
      size: "m" as const,
    },
  };
}
