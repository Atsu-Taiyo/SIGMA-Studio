import type { InkPin, OverlayShape, SigmaDocument } from "@/features/document";
import { bodyBlocks, isPageSection } from "@/features/document/model/page-section";
import { isNotebookVersion } from "@/features/document/model/version";
import { landingIn } from "@/features/collaboration/model/ink-commit";
import { withAssets } from "@/features/collaboration/model/shared-images";
import { sameValue } from "@/features/collaboration/model/value";
import { isInk, type InkLine } from "@/features/drawing";
import { createId } from "@/lib/id";
import { appendSheet, notebookSections } from "@/lib/notebook";
import { inkOwners, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { opened } from "../sections";
import { fromTrial } from "../trial-notes";
import type { Change } from "./session";

/** A note of one's own with what a shared material has now (another `docId`), which takes handwriting. It is never sent anywhere. */
export const ownNote = (material: SigmaDocument, title: string): SigmaDocument => withInkShapes(
  { ...material, version: isNotebookVersion(material.version) ? material.version : "2.1", docId: createId("doc"), metadata: { ...material.metadata, title } }, inkShapes(material));

/**
 * The note beside a shared material which takes what the material cannot hold yet: handwriting, and papers of version 2.1.
 *
 * The first time it is the material as it was written to, with the writing. After that, what was written is
 * added to it: new or changed figures replace theirs by id, and the paper follows the last choice.
 */
export function draftWith(draft: SigmaDocument | undefined, { before, after }: Change, title: string): SigmaDocument {
  if (!draft) return ownNote(after, title);
  const old = new Map(inkShapes(before).map(shape => [shape.id, JSON.stringify(shape)]));
  const written = inkShapes(after).filter(shape => old.get(shape.id) !== JSON.stringify(shape));
  const ids = new Set(written.map(shape => shape.id));
  const shapes = [...inkShapes(draft).filter(shape => !ids.has(shape.id)), ...written];
  const { overlay: _after, ...paper } = after.pageLayout ?? {};
  const { overlay: _before, ...was } = before.pageLayout ?? {};
  const layout = JSON.stringify(paper) === JSON.stringify(was) || !draft.pageLayout ? draft.pageLayout : { ...draft.pageLayout, ...paper, overlay: draft.pageLayout.overlay };
  return withInkShapes({ ...draft, ...(layout ? { pageLayout: layout } : {}) }, shapes);
}

export interface DraftKeeper {
  /** Adds what the material did not take to the draft. Resolves true once it is in the file. */
  keep(change: Change): Promise<boolean>;
  /** Resolves true once all of it is in the file. */
  saved(): Promise<boolean>;
}

/**
 * The material with the writing of the draft beside it. Strokes and figures go where they were put; strokes whose place is not in
 * the material, as those on a page which was added in the draft, go on pages of their own at the end. Text is not taken.
 */
export function withDraft(material: SigmaDocument, draft: SigmaDocument): SigmaDocument {
  let next = opened(material);
  const known = new Set(inkShapes(next).map(shape => shape.id));
  const added = inkShapes(draft).filter(shape => !known.has(shape.id));
  // A figure hangs on its text or on another figure, or lies in a group. Without them it would be somewhere else.
  const { sectionOfNode: nodes } = inkOwners({ content: [{ type: "pageSection", id: "whole" }, ...next.content] }), figures = new Set(known);
  for (const shape of added) {
    if (isInk(shape)) continue;
    const { anchor, parentId } = shape, holder = anchor?.type === "block" ? nodes.has(anchor.blockId) : anchor?.type !== "shape" || figures.has(anchor.shapeId);
    if (holder && (!parentId || figures.has(parentId))) figures.add(shape.id);
  }
  const lands = landingIn(withInkShapes(next, [...inkShapes(next), ...added.filter(shape => !isInk(shape) && figures.has(shape.id))]));
  const stays = (shape: OverlayShape) => isInk(shape) ? lands(shape.props.ink.pin ?? { type: "free" }) : figures.has(shape.id);
  next = withInkShapes(next, [...inkShapes(next), ...added.filter(stays)]);
  // In the order of the pages which they were on.
  const { sectionOfNode } = inkOwners(draft), pages = notebookSections(draft).map(({ id }) => id), elsewhere = new Map<number, InkLine[]>();
  for (const line of added.filter(isInk)) {
    if (stays(line)) continue;
    const { pin } = line.props.ink, sheet = pin?.type === "sheet" ? pin.sectionId : pin?.type === "text" ? sectionOfNode.get(pin.blockId) : undefined;
    const page = pages.indexOf(sheet ?? "") + (pin?.type === "sheet" ? Math.min(pin.leaf, 999) / 1000 : 0);
    elsewhere.set(page, [...elsewhere.get(page) ?? [], line]);
  }
  for (const [, lines] of [...elsewhere].sort(([a], [b]) => a - b)) {
    next = appendSheet(next);
    const sheet = notebookSections(next).at(-1)?.id;
    next = withInkShapes(next, [...inkShapes(next), ...lines.map(line => onSheet(line, sheet))]);
  }
  return next;
}
/** As far from the corner of the paper as it was from what it was put on. A board has no papers. */
function onSheet(line: InkLine, sectionId?: string): InkLine {
  const { ink } = line.props, { dx, dy } = ink.pin && "dx" in ink.pin ? ink.pin : { dx: 0, dy: 0 };
  const pin: InkPin = sectionId ? { type: "sheet", sectionId, leaf: 0, dx, dy } : { type: "free" };
  return { ...line, parentId: undefined, props: { ...line.props, ink: { ...ink, pin } } };
}

/** Whether the material has everything of the draft. A draft can be edited like any note: with other text it is one. */
export function hasAllOf(material: SigmaDocument, draft: SigmaDocument): boolean {
  const shapes = new Map(inkShapes(material).map(shape => [shape.id, shape])), blocks = new Map(bodyBlocks(material.content).map(block => [block.id, block]));
  // The draft has its images inside, and the material names them.
  const drawn = (shape?: OverlayShape) => shape?.type === "image" ? { ...shape, props: { ...shape.props, src: "" } } : shape;
  const papers = ({ content, pageLayout }: SigmaDocument) => [pageLayout?.background ?? "none", ...content.map(block => isPageSection(block) ? block.background : undefined)];
  const have = new Set([undefined, ...papers(material)]);
  return inkShapes(draft).every(shape => isInk(shape) ? shapes.has(shape.id) : sameValue(drawn(shapes.get(shape.id)), drawn(shape)))
    && bodyBlocks(draft.content).every(block => sameValue(blocks.get(block.id), block))
    && papers(draft).every(paper => have.has(paper))
    && (draft.comments ?? []).every(({ id }) => material.comments?.some(comment => comment.id === id));
}

/** The draft as its file has it, also from an earlier version of the app. */
export const readDraft = (text: string) => fromTrial(JSON.parse(text)) as SigmaDocument;

/** Where the draft of one material is kept. `asset` has the images which the material only names. */
export interface DraftFile {
  read(): Promise<string | null>;
  write(json: string): Promise<void>;
  asset(id: string): Promise<string>;
}
/** Writes in order, so that a later stroke never lands before an earlier one. What comes together is written once. */
export function draftKeeper(file: DraftFile, title: string): DraftKeeper {
  let changes: Change[] = [], tail = Promise.resolve(true), next: Promise<boolean> | undefined;
  const run = async () => {
    const now = changes;
    changes = []; next = undefined;
    try {
      const text = await file.read();
      const draft = now.reduce<SigmaDocument | undefined>((draft, change) => draftWith(draft, change, title), text ? readDraft(text) : undefined);
      await file.write(JSON.stringify(await withAssets(draft!, file.asset)));
      return true;
    } catch { return false; }
  };
  return {
    keep(change) {
      changes.push(change);
      return next ??= tail = tail.then(run);
    },
    saved: () => tail,
  };
}
