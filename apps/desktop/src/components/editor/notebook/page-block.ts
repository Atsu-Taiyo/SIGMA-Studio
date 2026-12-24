import { sanitizePagedClone } from "@/components/print/paged-render/page-windows";

/** The rules of the paper for its text are bound to these: how high a line is, where it breaks, how far a list stands in. */
const TEXT = "ProseMirror text-flow-editor";

/** A block of the paper for a small picture of its page: a copy in which nothing can be edited, at the place the block was measured at. */
export function copyBlock(source: HTMLElement, { x, y, w }: { x: number; y: number; w: number }): HTMLElement {
  const copy = source.cloneNode(true) as HTMLElement;
  sanitizePagedClone(copy);
  if (copy.hasAttribute("contenteditable")) copy.setAttribute("contenteditable", "false");
  Object.assign(copy.style, { position: "absolute", left: x + "px", top: y + "px", width: w + "px", margin: "0px", transform: "none" });
  if (!source.parentElement?.matches(".text-flow-editor")) return copy;
  // The text around the block has no box of its own here: the place still counts from the page.
  const text = document.createElement("div");
  text.className = TEXT;
  text.style.display = "contents";
  text.append(copy);
  return text;
}
