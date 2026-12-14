import type { DocumentReference, InlineNode, MathInlineNode, TextInlineNode } from "../model";
import { referenceTargetId } from "./reference-target";

/** What a run says of how its text is presented: its formatting, and the reference it holds. */

/** The fields of a node that are its content. Every other field says how the content is presented. */
export type ContentField = "type" | "text" | "mentionUserId" | "id" | "tex" | "display" | "semanticRole" | "altText";
const CONTENT_FIELDS: ReadonlySet<string> = new Set<ContentField>([
  "type", "text", "mentionUserId", "id", "tex", "display", "semanticRole", "altText",
]);
/** The presentation a formula cannot have, and the marks it can. */
export const TEXT_ONLY_FIELDS: ReadonlySet<string> = new Set<keyof TextInlineNode>([
  "reference", "letterSpacingPx", "fontKerning", "baselineShiftPx",
]);
export const FORMULA_MARKS: ReadonlySet<string> = new Set<NonNullable<MathInlineNode["marks"]>[number]>(["underline", "boxed"]);

type Written<Node> = { [Field in keyof Node]: Field extends ContentField ? Node[Field] : Node[Field] | null };
/**
 * A run as the writer of an edit states it. A presentation field it leaves out says nothing: the text keeps
 * what it has. `null`, or an empty list of marks, takes the field off.
 */
export type WrittenInlineNode = Written<TextInlineNode> | (Written<MathInlineNode> & { reference?: null });
export type Presentation = Readonly<Record<string, unknown>>;

/** What a node says of how its content is presented, `null` included. */
export function presentationOf(node: WrittenInlineNode): Presentation {
  return Object.fromEntries(Object.entries(node).filter(([field, value]) => !CONTENT_FIELDS.has(field) && value !== undefined));
}

/** The same for two values that present text alike. Of a reference only the target counts, not its mark. */
export function presentationKey(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return [...value].sort().join(",");
  if (typeof value !== "object") return String(value);
  const { kind, id } = value as DocumentReference;
  return `${kind}:${referenceTargetId(id)}`;
}

/** Whether the two say the same of their text in every field, also in one a later version adds. */
export function isPresentedAlike(left: InlineNode, right: InlineNode): boolean {
  const ofLeft = presentationOf(left);
  const ofRight = presentationOf(right);
  return [...new Set([...Object.keys(ofLeft), ...Object.keys(ofRight)])].every((field) => (
    presentationKey(ofLeft[field]) === presentationKey(ofRight[field])
  ));
}

/** Whether two neighbouring texts are one run. */
export function isSameRun(left: TextInlineNode, right: TextInlineNode): boolean {
  return left.mentionUserId === right.mentionUserId && isPresentedAlike(left, right);
}
