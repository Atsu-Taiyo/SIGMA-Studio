import type { BoxBlockNode, InlineNode, MathInlineNode, SigmaBlock, TextInlineNode } from "@/features/document";

// A logical line ends at a paragraph boundary or an authored hard break, not a soft
// wrap (which depends on paper width). The last visible *text* run supplies the face.
type Font = Pick<TextInlineNode, "fontFamily" | "fontSize">;
interface Line { lastText?: TextInlineNode; formulas: MathInlineNode[] }
const lineCache = new WeakMap<readonly InlineNode[], readonly Line[]>();
function lines(children: readonly InlineNode[]): readonly Line[] {
  const cached = lineCache.get(children);
  if (cached) return cached;
  const result: Line[] = [];
  let line: Line = { formulas: [] };
  for (const child of children) {
    if (child.type === "mathInline") { line.formulas.push(child); continue; }
    const pieces = child.text.split(/\r\n|[\r\n]/u);
    for (let i = 0; i < pieces.length; i++) {
      if (i) { result.push(line); line = { formulas: [] }; }
      if (pieces[i].trim()) line.lastText = child;
    }
  }
  result.push(line);
  lineCache.set(children, result);
  return result;
}

/** Resolve only missing font axes. This presentation index is never a document patch. */
export function mathLineFonts(
  blocks: readonly SigmaBlock[],
  boxBodyFamily: (box: BoxBlockNode) => string | undefined = box => box.frame?.bodyFontFamily,
): Map<string, Font> {
  const result = new Map<string, Font>();
  function scan(children: readonly InlineNode[], previous?: Font, containerFamily?: string): Font | undefined {
    for (const line of lines(children)) {
      if (line.lastText) { previous = line.lastText; continue; }
      if (!previous) continue;
      for (const math of line.formulas) {
        const fontSize = math.fontSize === undefined ? previous.fontSize : undefined;
        const fontFamily = math.fontFamily === undefined ? previous.fontFamily ?? containerFamily : undefined;
        if (fontFamily || fontSize) result.set(math.id, { fontSize, fontFamily });
      }
    }
    return previous;
  }
  function visit(siblings: readonly SigmaBlock[], previous?: Font, containerFamily?: string, starts?: ReadonlySet<string>) {
    for (const block of siblings) {
      if (block.pagination?.break || starts?.has(block.id)) previous = undefined;
      if (block.type === "paragraph") { previous = scan(block.children, previous, containerFamily); continue; }
      previous = undefined; // No font escapes a container, heading, code block or divider.
      if (block.type === "boxBlock") visit(block.blocks, undefined, boxBodyFamily(block) ?? containerFamily);
      if (block.type === "quote") visit(block.blocks, undefined, containerFamily);
      if (block.type === "layoutSection") visit(block.children, undefined, containerFamily, new Set(block.layout.columnStartIds));
      if (block.type === "problem") for (const area of [block.lead, block.prompt, block.solution, block.hints]) visit(area, undefined, block.fontFamily ?? containerFamily);
      if (block.type === "list") for (const item of block.items) {
        visit(item.continuations ?? [], scan(item.children, undefined, containerFamily), containerFamily);
        visit(item.nested ?? [], undefined, containerFamily);
      }
    }
  }
  visit(blocks);
  return result;
}
