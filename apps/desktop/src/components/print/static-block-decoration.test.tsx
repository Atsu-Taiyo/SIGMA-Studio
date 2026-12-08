import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SigmaBlock } from "@/features/document";

import { PrintBlock } from "./print-static-blocks";
import { StaticBlockDecorationProvider, type StaticBlockDecorator } from "./static-block-decoration";

const blocks: SigmaBlock[] = [
  { type: "paragraph", id: "p_before", children: [{ type: "text", text: "BEFORE_HOST" }] },
  { type: "paragraph", id: "p_slot", children: [{ type: "text", text: " " }] },
  {
    type: "boxBlock",
    id: "box_after",
    blocks: [{ type: "paragraph", id: "box_inner", children: [{ type: "text", text: "BOX_INNER" }] }],
  } as SigmaBlock,
];

function render(decorate?: StaticBlockDecorator) {
  const body = blocks.map((block) => (
    <PrintBlock key={block.id} unit={{ type: "block", id: block.id, block }} columnGapMm={0} />
  ));
  return renderToStaticMarkup(
    decorate ? <StaticBlockDecorationProvider decorate={decorate}>{body}</StaticBlockDecorationProvider> : <>{body}</>,
  );
}

describe("static block decoration", () => {
  it("leaves the printed blocks untouched without a provider", () => {
    const plain = render();
    expect(plain).toContain("BEFORE_HOST");
    expect(plain).toContain('data-sigma-doc-id="p_slot"');
    expect(plain).toContain("BOX_INNER");
    // Provider があっても、何も返さない装飾なら紙面と同じ HTML になる。
    expect(render(() => undefined)).toBe(plain);
  });

  it("inserts before, after, or in place of a block that the decorator names", () => {
    const html = render((blockId) => {
      if (blockId === "p_before") return { before: <i>MARK_BEFORE</i> };
      if (blockId === "p_slot") return { replace: true, after: <i>MARK_SLOT</i> };
      if (blockId === "box_after") return { after: <i>MARK_BOX</i> };
      return undefined;
    });

    expect(html.indexOf("MARK_BEFORE")).toBeLessThan(html.indexOf("BEFORE_HOST"));
    expect(html).not.toContain('data-sigma-doc-id="p_slot"');
    expect(html).toContain("MARK_SLOT");
    expect(html.indexOf("BOX_INNER")).toBeLessThan(html.indexOf("MARK_BOX"));
  });
});
