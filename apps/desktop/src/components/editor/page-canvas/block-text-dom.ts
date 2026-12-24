/** Text nodes of a block, as `followText` counts them: without formulas and editor controls. */
export function textRuns(block: Element): Text[] {
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node.parentElement?.closest(".inline-math-node,[data-sigma-doc-math-inline],[contenteditable=false]") ?
        NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  const result: Text[] = [];
  while (walker.nextNode()) result.push(walker.currentNode as Text);
  return result;
}

/** Pass one `range` to read many characters: the browser keeps every range up to date with each change of the page, long after its last use. */
export function glyphRect(text: Text, index: number, range = text.ownerDocument.createRange()): DOMRect {
  range.setStart(text, index);
  range.setEnd(text, index + 1);
  return range.getBoundingClientRect();
}

/**
 * Keeps a block as it is drawn now, to lay it out again later. The copy stands in its own place in the page without being
 * seen, only while `read` reads it, so the fonts are the ones that are there by then.
 */
export function keepBlock(flow: HTMLElement, block: HTMLElement) {
  const copy = block.cloneNode(true) as HTMLElement;
  copy.style.width = getComputedStyle(block).width;
  // The open formula field lies on top of the drawn formula, and only the latter takes room.
  copy.querySelectorAll("math-field").forEach(field => field.remove());
  let outer = copy;
  for (let parent = block.parentElement; parent && parent !== flow; parent = parent.parentElement) {
    const shell = parent.cloneNode(false) as HTMLElement;
    shell.append(outer);
    outer = shell;
  }
  outer.style.position = "absolute";
  outer.style.visibility = "hidden";
  return <Result>(page: HTMLElement, read: (copy: HTMLElement) => Result): Result => {
    page.append(outer);
    try {
      return read(copy);
    } finally {
      outer.remove();
    }
  };
}
