import { describe, expect, it } from "vitest";

import type { SigmaBlock } from "@/features/document";
import { findInlineTextMatches, searchableLines } from "@/features/text-editing";

/** 見つけた所のブロックを、見つけた順に。 */
const found = (query: string, hidden?: ReadonlySet<string>): string[] => searchableLines(searchableContent(), hidden)
  .flatMap(({ id, children }) => findInlineTextMatches(children, query).map(() => id));

function searchableContent(): SigmaBlock[] {
  return [
    {
      id: "top-section",
      type: "section",
      title: "top needle",
    },
    {
      id: "problem",
      type: "problem",
      tags: [],
      lead: [paragraph("problem-lead", "problem needle")],
      prompt: [{
        id: "problem-layout",
        type: "layoutSection",
        layout: { columnCount: 2 },
        children: [
          {
            id: "problem-layout-section",
            type: "section",
            title: "layout needle",
          },
          {
            id: "problem-box",
            type: "boxBlock",
            styleId: "frame",
            title: [{ type: "text", text: "box needle" }],
            blocks: [{
              id: "problem-list",
              type: "list",
              listType: "bullet",
              items: [{
                id: "problem-item",
                type: "listItem",
                children: [{ type: "text", text: "list needle" }],
                nested: [{
                  id: "problem-nested-list",
                  type: "list",
                  listType: "bullet",
                  items: [{
                    id: "problem-nested-item",
                    type: "listItem",
                    children: [{ type: "text", text: "nested needle" }],
                  }],
                }],
              }],
            }],
          },
        ],
      }],
      hints: [],
      solution: [],
    },
    {
      id: "top-layout",
      type: "layoutSection",
      layout: { columnCount: 2 },
      children: [paragraph("top-layout-paragraph", "top layout needle")],
    },
    {
      id: "top-box",
      type: "boxBlock",
      styleId: "frame",
      title: [{ type: "text", text: "top box needle" }],
      blocks: [paragraph("top-box-paragraph", "box body needle")],
    },
    {
      id: "top-list",
      type: "list",
      listType: "bullet",
      items: [{
        id: "top-list-item",
        type: "listItem",
        children: [{
          id: "top-list-math",
          type: "mathInline",
          tex: "needle_tex",
          display: "inline",
        }],
      }],
    },
  ];
}

function paragraph(
  id: string,
  text: string,
): Extract<SigmaBlock, { type: "paragraph" }> {
  return {
    id,
    type: "paragraph",
    children: [{ type: "text", text }],
  };
}

describe("document search model", () => {
  it("finds text through top-level, problem, layout, box, and nested list blocks, in the order of the paper", () => {
    expect(found("needle")).toEqual([
      "top-section", "problem-lead", "problem-layout-section", "problem-box", "problem-item", "problem-nested-item",
      "top-layout-paragraph", "top-box", "top-box-paragraph", "top-list-item",
    ]);
    expect(found("top needle")).toEqual(["top-section"]);
    expect(found("nested needle")).toEqual(["problem-nested-item"]);
  });

  it("includes inline math TeX in the text it looks through", () => {
    expect(found("needle_tex")).toEqual(["top-list-item"]);
  });

  it("leaves out blocks the page does not show, with everything inside them", () => {
    // 紙面から畳んだブロック (適用後だけを見せている提案の変更前など) は、見えないので探さない。
    expect(found("needle", new Set(["top-box", "top-section"]))).toEqual([
      "problem-lead", "problem-layout-section", "problem-box", "problem-item", "problem-nested-item", "top-layout-paragraph", "top-list-item",
    ]);
    expect(found("needle", new Set())).toHaveLength(10);
  });

  it("finds nothing for an empty or missing query", () => {
    expect(found("")).toEqual([]);
    expect(found("missing")).toEqual([]);
  });
});
