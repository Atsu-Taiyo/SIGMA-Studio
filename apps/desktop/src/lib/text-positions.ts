import type { SigmaBlock } from "@/features/document";
import { collectBlocksById } from "@/lib/document-tree";

/** A caret position: UTF-16 text units of the block's own text, without formulas and hard breaks (as DOM text nodes count). */
export interface TextPosition { blockId: string; offset: number }
/** `removed`: the character itself is gone, and the position is where it was. */
export interface FollowedPosition extends TextPosition { removed?: true }

interface Leaf { id: string; text: string; source: object }

export function ownText(block: object | undefined): string | undefined {
  if (!block || !("children" in block) || !Array.isArray(block.children)) return;
  // A layout section holds blocks, not inline nodes.
  if (block.children.some(node => "id" in node && node.type !== "mathInline")) return;
  return block.children.map(node => node.type === "text" ? String(node.text).replaceAll("\n", "") : "").join("");
}

function leaves(content: readonly SigmaBlock[]): Leaf[] {
  const result: Leaf[] = [];
  for (const [id, block] of collectBlocksById(content)) {
    const text = ownText(block);
    if (text !== undefined) result.push({ id, text, source: block });
  }
  return result;
}

/** The single replaced range of two strings. */
function change(a: string, b: string) {
  let start = 0, tail = 0;
  const length = Math.min(a.length, b.length);
  while (start < length && a[start] === b[start]) start++;
  while (tail < length - start && a[a.length-tail-1] === b[b.length-tail-1]) tail++;
  return { start, oldEnd: a.length - tail, newEnd: b.length - tail };
}
function through(edit: ReturnType<typeof change>, offset: number): { at: number; removed?: true } {
  if (offset < edit.start) return { at: offset };
  // An insertion pushes the character that followed the caret.
  if (offset >= edit.oldEnd) return { at: offset + edit.newEnd - edit.oldEnd };
  return { at: Math.min(edit.newEnd, offset), removed: true };
}

const PARAGRAPH = "\u2029";

/**
 * Where a character went when the body changed: along its paragraph when text is typed before it, into the new
 * paragraph when its paragraph is split, into the previous one when they are joined. A position in deleted
 * text settles where the deletion happened. Undefined only if no text is left to hold it.
 */
export function followText(before: readonly SigmaBlock[], after: readonly SigmaBlock[]) {
  const was = leaves(before), now = leaves(after);
  const current = new Map(now.map(leaf => [leaf.id, leaf]));
  const previous = new Map(was.map(leaf => [leaf.id, leaf]));
  // Blocks which kept their text stay out of the comparison, so a reordered block carries its marks along.
  const touched = was.filter(leaf => current.get(leaf.id)?.text !== leaf.text);
  const fresh = now.filter(leaf => previous.get(leaf.id)?.text !== leaf.text);
  const sameBlocks = touched.length === fresh.length && touched.every((leaf, i) => leaf.id === fresh[i].id);
  const starts = (list: Leaf[]) => {
    let at = 0;
    return new Map(list.map(leaf => { const start = at; at += leaf.text.length + 1; return [leaf.id, start]; }));
  };
  const from = starts(touched), to = [...starts(fresh)];
  const whole = sameBlocks ? undefined
    : change(touched.map(l => l.text).join(PARAGRAPH), fresh.map(l => l.text).join(PARAGRAPH));

  return ({ blockId, offset }: TextPosition): FollowedPosition | undefined => {
    const old = previous.get(blockId), same = current.get(blockId);
    if (!old || same?.text === old.text) return same || !old ? { blockId, offset } : undefined;
    if (!whole) {
      const { at, ...rest } = through(change(old.text, same!.text), offset);
      return { blockId, offset: at, ...rest };
    }
    if (fresh.length) {
      const { at, ...rest } = through(whole, from.get(blockId)! + offset);
      const [id, start] = to.findLast(([, start]) => start <= at)!;
      return { blockId: id, offset: Math.min(at - start, current.get(id)!.text.length), ...rest };
    }
    // Whole paragraphs were removed: what followed them moves up into their place.
    const index = was.indexOf(old);
    const next = was.slice(index+1).find(leaf => current.has(leaf.id));
    if (next) return { blockId: next.id, offset: 0, removed: true };
    const last = was.slice(0, index).findLast(leaf => current.has(leaf.id));
    return last && { blockId: last.id, offset: current.get(last.id)!.text.length, removed: true };
  };
}
