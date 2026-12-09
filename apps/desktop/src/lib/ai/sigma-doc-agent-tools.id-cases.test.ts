import { describe, expect, it } from "vitest";

import { separateInsertedIds } from "@/features/collaboration/model/inserted-ids";
import { collectIds } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { blockToReferenceText } from "@/lib/ai/ai-edit-reference";
import { commitSigmaDocMutation, createSigmaDocAgentSession, executeSigmaDocAgentDraftTool, type SigmaDocAgentDraftToolName } from "@/lib/ai/sigma-doc-agent-tools";
import { findBlock } from "@/lib/document-tree";
import { getDocumentIssues, parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaCommentAnchor, SigmaDocument } from "@/types/sigma-doc";

/**
 * Where the ids of what the AI writes go (MISS R29), as one table: every repro of the reviews of #591
 * and every case of the tables before it, each with its input, the id each place must hold, and where
 * what comments and figures point at lands. The table grows with each review; a row whose expectation
 * a review changed says why (`why`).
 *
 * The file uses only the tools' entry points, so the same rows run against an earlier implementation.
 */

/** An id the document did not hold before the call. */
const NEW = "(new)";
/** What an anchor points at is no longer in the document: the comment or figure points at nothing. */
const GONE = "(gone)";

interface IdCase {
  /** `R1`–`R10`: the review of #591 that found it, or whose fix did; `T52`, `T20`, `T24`, `T14`: the table it came from. */
  key: string;
  name: string;
  document: SigmaDocument;
  selectedId: string;
  /** A tool call, or (`mutation`) the operation a tool builds from its own arguments and commits, as `update_shape` does. */
  calls: ({ tool: SigmaDocAgentDraftToolName; args: Record<string, unknown> } | { mutation: Record<string, unknown> })[];
  /**
   * The id each place must hold, or `NEW`. A place is a path from a block's id (`box/blocks/1`), with
   * `$n` for a block's n-th formula, `@shape/<id>` for a shape and `@created/<n>` for the shape call n made.
   */
  ids: [place: string, id: string][];
  /** The ids that must leave the document. Every other id it held must stay. */
  gone?: string[];
  /** A reference in the result, and the place whose id it must name. */
  refs?: [reference: string, place: string][];
  /** Where what a comment or a figure points at lands, or `GONE`. What an anchor points at never changes. */
  anchors?: [owner: string, place: string][];
  /** The place of the block or the figure that a comment on a formula must name as what holds the formula. */
  holders?: [owner: string, place: string][];
  /** A figure the call inserts holds ids every AI figure starts alike; the shared document separates them. */
  figures?: boolean;
  /** The ids the document held more than once that the edit leaves held once. Every other id is held as often as before. */
  once?: string[];
  /** Why the expectation is what it is, when a review changed it. */
  why?: string;
}

const at = "2026-12-01T00:00:00.000Z";
const text = (value: string) => ({ type: "text" as const, text: value });
const math = (id: string, tex: string) => ({ type: "mathInline" as const, id, tex, display: "inline" as const });
const paragraph = (id: string, children: unknown[]) => ({ type: "paragraph", id, children });
const line = (id: string, value: string) => paragraph(id, [text(value)]);
const heading = (id: string, value: string) => ({ type: "heading", id, level: 3, children: [text(value)] });
const listItem = (id: string, value: string) => ({ type: "listItem", id, children: [text(value)] });
const list = (id: string, items: unknown[]) => ({ type: "list", id, listType: "bullet", items });
const box = (id: string, title: string, blocks: unknown[]) => ({ type: "boxBlock", id, styleId: "fancybox", title: [text(title)], blocks });
const columns = (id: string, children: unknown[], columnStartIds: string[]) => ({ type: "layoutSection", id, layout: { columnCount: 2, columnStartIds }, children });
const problem = (id: string, areas: Partial<Record<"lead" | "prompt" | "hints" | "solution", unknown[]>>) => ({
  type: "problem", id, tags: [], lead: [], prompt: [], hints: [], solution: [], ...areas,
});
const thread = (id: string, anchor: SigmaCommentAnchor) => ({ id, anchor, createdAt: at, messages: [{ id: `${id}_message`, body: [text("確認")], createdAt: at }] });
const onBlock = (blockId: string) => thread(`on_${blockId}`, { type: "block", blockId });
const onFormula = (blockId: string, mathInlineId: string, tex: string) => thread(`on_${mathInlineId}`, { type: "inlineMath", blockId, mathInlineId, tex });
const figureOn = (id: string, blockId: string) => ({
  id, type: "text", x: 0, y: 0, rotation: 0, anchor: { type: "block", blockId, dy: 0 },
  props: { w: 80, h: 20, color: "#111111", size: "m", blocks: [line(`${id}_p`, "注")] },
});
const clone = <T>(value: T): T => structuredClone(value);

/** Every row's ground: a formula in the body, in the header, in a later page's footer and in a text shape. */
const documentOf = (content: unknown[] = [], comments: unknown[] = [], shapes: unknown[] = []): SigmaDocument => parseSigmaDocument({
  version: "2.0",
  docId: "doc_id_cases",
  metadata: { title: "ID cases" },
  content: [
    paragraph("p_source", [text("元の式 "), math("m_body", "a^2")]),
    paragraph("p_target", [text("前の文 "), math("m_own", "b"), text(" 後の文")]),
    ...content,
  ],
  outputProfiles: {
    student: { showSolutions: false, showHints: false },
    teacher: { showSolutions: true, showHints: true },
    answerBook: { onlySolutions: true, includeAnswers: true },
  },
  comments,
  pageLayout: {
    header: { enabled: true, blocks: [paragraph("header_p", [math("m_header", "h")])] },
    footer: { enabled: true, pageContents: [{ page: 2, blocks: [paragraph("footer_p", [math("m_footer", "f")])] }] },
    overlay: {
      overlaySnapshot: {
        version: 1,
        assets: {},
        shapes: [
          {
            id: "text_shape", type: "text", x: 0, y: 0, rotation: 0,
            props: { w: 80, h: 20, color: "#111111", size: "m", blocks: [paragraph("shape_p", [math("m_shape", "s")])] },
          },
          ...shapes,
        ],
      },
    },
  },
});

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const idOf = (value: unknown) => (isRecord(value) && typeof value.id === "string" ? value.id : undefined);
const idsIn = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(idsIn);
  if (!isRecord(value)) return [];
  return [...(typeof value.id === "string" ? [value.id] : []), ...Object.values(value).flatMap(idsIn)];
};
/** What the shared document refuses (`DUPLICATE_ID`): an id held by two values anywhere in the document. */
const repeatedIds = (value: unknown) => idsIn(value).filter((id, index, ids) => ids.indexOf(id) !== index);
/** The id of each item in `value` and its descendants, by place under `path`. */
const placesIn = (value: unknown, path: string): [string, string][] => {
  if (Array.isArray(value)) return value.flatMap((child, index) => placesIn(child, `${path}/${index}`));
  if (!isRecord(value)) return [];
  return [
    ...(typeof value.id === "string" ? [[path, value.id] as [string, string]] : []),
    ...Object.entries(value).flatMap(([key, child]) => placesIn(child, `${path}/${key}`)),
  ];
};
const fresh = (places: [string, string][]): [string, string][] => places.map(([place]) => [place, NEW]);
const shapesOf = (document: SigmaDocument) => (document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []) as unknown as Record<string, unknown>[];

function valueAt(document: SigmaDocument, place: string, created: string[]): unknown {
  const [root, ...keys] = place.split("/");
  const shapeId = root === "@shape" ? keys.shift() : root === "@created" ? created[Number(keys.shift())] : undefined;
  let node: unknown = shapeId !== undefined ? shapesOf(document).find((shape) => shape.id === shapeId) : findBlock(document, root!);
  for (const key of keys) {
    if (key.startsWith("$")) {
      const children = isRecord(node) && Array.isArray(node.children) ? node.children : [];
      node = children.filter((child) => isRecord(child) && child.type === "mathInline")[Number(key.slice(1))];
    } else {
      node = isRecord(node) || Array.isArray(node) ? (node as Record<string, unknown>)[key] : undefined;
    }
  }
  return node;
}

/** Every comment's and figure's anchor, by the comment's or the shape's id. */
function anchorsOf(document: SigmaDocument): Map<string, unknown> {
  const anchors = new Map<string, unknown>();
  for (const comment of document.comments ?? []) anchors.set(comment.id, comment.anchor);
  for (const shape of shapesOf(document)) if (shape.anchor) anchors.set(String(shape.id), shape.anchor);
  return anchors;
}

/**
 * The anchors on an item inside a block or a figure (a formula): the field that names the item, and the
 * field that names what holds it. Only the second follows an edit; the item is what the anchor points at.
 */
const HELD_ITEMS: Record<string, [item: string, holder: "blockId" | "shapeId"]> = {
  inlineMath: ["mathInlineId", "blockId"],
  overlayMath: ["mathInlineId", "shapeId"],
};
/** An anchor without the field that names what holds its item. */
const withoutHolder = (anchor: unknown): unknown => {
  const holder = isRecord(anchor) ? HELD_ITEMS[String(anchor.type)]?.[1] : undefined;
  return holder ? Object.fromEntries(Object.entries(anchor as Record<string, unknown>).filter(([field]) => field !== holder)) : anchor;
};
/** The ids of the items directly in `value`: not inside another value with an id in it. */
const idsDirectlyIn = (value: unknown): string[] => {
  const idsOf = (child: unknown): string[] => (
    Array.isArray(child) ? child.flatMap(idsOf) : isRecord(child) ? (typeof child.id === "string" ? [child.id] : idsDirectlyIn(child)) : []
  );
  return isRecord(value) ? Object.entries(value).flatMap(([key, child]) => (key === "id" ? [] : idsOf(child))) : [];
};

/** The ids of what an anchor's holder field names holds: directly in a block, anywhere in a figure. */
const heldBy = (document: SigmaDocument, holderField: "blockId" | "shapeId", holder: unknown): string[] => (holderField === "shapeId"
  ? idsIn(shapesOf(document).find((shape) => shape.id === holder))
  : idsDirectlyIn(findBlock(document, String(holder))));
/** Everything an anchor's holder field can name: the figures, or the items of the body. */
const holdersIn = (document: SigmaDocument, holderField: "blockId" | "shapeId"): string[] => (holderField === "shapeId"
  ? shapesOf(document).map((shape) => String(shape.id))
  : idsIn(document.content));

/** The id an anchor points at. */
function anchorTarget(anchor: unknown): string | undefined {
  if (!isRecord(anchor)) return undefined;
  const start = isRecord(anchor.start) ? anchor.start : {};
  const shapeIds = Array.isArray(anchor.shapeIds) ? anchor.shapeIds : [];
  return [anchor.mathInlineId, anchor.blockId, start.blockId, shapeIds[0], anchor.shapeId].find((id): id is string => typeof id === "string");
}

function layoutSectionsIn(value: unknown): { id: string; layout: { columnStartIds: string[] }; children: { id: string }[] }[] {
  if (Array.isArray(value)) return value.flatMap(layoutSectionsIn);
  if (!isRecord(value)) return [];
  const own = value.type === "layoutSection" ? [value as never] : [];
  return [...own, ...Object.values(value).flatMap(layoutSectionsIn)];
}

function expectCase(row: IdCase) {
  const session = createSigmaDocAgentSession({ document: clone(row.document), selectedId: row.selectedId });
  const idsBefore = new Set(idsIn(row.document));
  const anchorsBefore = anchorsOf(row.document);

  const steps: [before: SigmaDocument, after: SigmaDocument][] = [];
  const results = row.calls.map((call) => {
    const before = session.draftDocument;
    const result = "mutation" in call ? commitSigmaDocMutation(session, clone(call.mutation)) : executeSigmaDocAgentDraftTool(session, call.tool, clone(call.args));
    steps.push([before, session.draftDocument]);
    return result;
  });

  results.forEach((result, index) => expect(result.ok, `call ${index}: ${result.message}`).toBe(true));
  const after = session.draftDocument;
  const created = results.map((result) => result.changedIds.find((id) => shapesOf(after).some((shape) => shape.id === id)) ?? "");
  const idsAfter = new Set(idsIn(after));
  for (const [place, id] of row.ids) {
    const found = idOf(valueAt(after, place, created));
    if (id === NEW) {
      expect(found, `${place} holds an item`).toBeDefined();
      expect(idsBefore.has(found!), `${place} holds ${found}, an id the document held`).toBe(false);
    } else {
      expect(found, place).toBe(id);
    }
  }
  const gone = new Set(row.gone ?? []);
  for (const id of idsBefore) {
    expect(idsAfter.has(id), gone.has(id) ? `${id} leaves` : `${id} stays`).toBe(!gone.has(id));
  }
  for (const [reference, place] of row.refs ?? []) {
    expect(valueAt(after, reference, created), reference).toBe(idOf(valueAt(after, place, created)));
  }
  // What an anchor points at never changes: an id stays with its item, so what points at it needs
  // nothing. Only the field that names what holds a formula follows the formula, and only where a call
  // says where it went: what the anchor named holds the formula no longer, and something that did not
  // hold it before the call does. Otherwise the anchor names what it named.
  const anchorsAfter = anchorsOf(after);
  for (const [owner, anchor] of anchorsBefore) expect(withoutHolder(anchorsAfter.get(owner)), `${owner}'s anchor`).toEqual(withoutHolder(anchor));
  steps.forEach(([from, to], index) => {
    const named = anchorsOf(from);
    for (const [owner, anchor] of anchorsOf(to)) {
      const [itemField, holderField] = (isRecord(anchor) ? HELD_ITEMS[String(anchor.type)] : undefined) ?? [];
      const item = isRecord(anchor) && itemField ? anchor[itemField] : undefined;
      if (!isRecord(anchor) || !holderField || typeof item !== "string" || !named.has(owner)) continue;
      const was = (named.get(owner) as Record<string, unknown>)[holderField];
      const holds = (document: SigmaDocument, holder: unknown) => heldBy(document, holderField, holder).includes(item);
      const took = holdersIn(to, holderField).filter((holder) => holds(to, holder) && !holds(from, holder));
      if (holds(to, was) || took.length === 0) expect(anchor[holderField], `call ${index}: ${owner} stays with ${String(was)}`).toBe(was);
      else expect(took, `call ${index}: ${owner} names what took ${item} in the call`).toContain(anchor[holderField]);
    }
  });
  for (const [owner, place] of row.holders ?? []) {
    const anchor = anchorsAfter.get(owner) as Record<string, unknown> | undefined;
    expect(anchor?.[HELD_ITEMS[String(anchor?.type)]![1]], `what holds ${owner}'s formula`).toBe(idOf(valueAt(after, place, created)));
  }
  // The app makes no proposal of a document its own check finds fault with. A comment the row leaves
  // pointing at nothing is such a fault, so the check is for the rows that leave none.
  if (!(row.anchors ?? []).some(([, place]) => place === GONE)) expect(getDocumentIssues(after), "the document's own check").toEqual([]);
  for (const [owner, place] of row.anchors ?? []) {
    const target = anchorTarget(anchorsBefore.get(owner));
    expect(target, `${owner} points at something`).toBeDefined();
    if (place === GONE) expect(idsAfter.has(target!), `${owner} → ${target} is gone`).toBe(false);
    else expect(idOf(valueAt(after, place, created)), `${owner} → ${place}`).toBe(target);
  }
  // A layout section starts its columns at children of its own.
  for (const section of layoutSectionsIn(after.content)) {
    for (const id of section.layout.columnStartIds) expect(section.children.map((child) => child.id), `${section.id} starts a column at ${id}`).toContain(id);
  }
  if (row.figures) {
    const before = row.document as unknown as ObjectValue;
    expect(repeatedIds(separateInsertedIds(before, after as unknown as ObjectValue, () => false, collectIds(before)))).toEqual([]);
  } else {
    expect(repeatedIds(after)).toEqual(repeatedIds(row.document).filter((id) => !row.once?.includes(id)));
  }
}

const replaceBlock = (block: Record<string, unknown>): IdCase["calls"][number] => ({ tool: "draft_replace_block", args: { targetId: String(block.id), block } });

/**
 * Why a block written with its id under another type keeps the id (the rule after review 8): it is still
 * the block the comments and figures on it point at. Reviews 4 to 8 gave it a new id, which left them
 * pointing at nothing, and the app makes no proposal of such a document; main keeps the id.
 */
const RETYPED = "After review 8: a block the AI wrote with its id under another type keeps the id, as long as no item of the original's type was written with it.";

// The reviews of #591, in order.

const reviewRows: IdCase[] = [
  {
    key: "R1-1",
    name: "replace_text: a formula copied with its id ahead of the commented original — the original keeps the id and the comment, the copy takes a new one",
    document: documentOf([], [onFormula("p_target", "m_own", "b")]),
    selectedId: "p_target",
    calls: [{ tool: "draft_replace_inline_text", args: { targetId: "p_target", from: 0, to: 2, quote: "前の", replacement: [{ type: "math", id: "m_own", tex: "b" }] } }],
    ids: [["p_target/$0", NEW], ["p_target/$1", "m_own"]],
    anchors: [["on_m_own", "p_target/$1"]],
  },
  {
    key: "R1-2",
    name: "update_problem_content: only the lead and the hints, written with the prompt's and the solution's ids — the areas left as they were keep theirs",
    document: documentOf(
      [problem("q", { prompt: [paragraph("q_prompt", [text("問題文 "), math("q_prompt_m", "x")])], solution: [paragraph("q_solution", [text("解答 "), math("q_solution_m", "y")])] })],
      [onBlock("q_prompt")],
    ),
    selectedId: "q_prompt",
    calls: [{
      tool: "draft_update_problem_content",
      args: { targetId: "q", lead: [{ type: "paragraph", id: "q_prompt", runs: ["導入 ", { type: "math", id: "q_prompt_m", tex: "x" }] }], hints: [{ type: "paragraph", id: "q_solution", text: "ヒント" }] },
    }],
    ids: [["q/prompt/0", "q_prompt"], ["q/prompt/0/$0", "q_prompt_m"], ["q/solution/0", "q_solution"], ["q/lead/0", NEW], ["q/lead/0/$0", NEW], ["q/hints/0", NEW]],
    anchors: [["on_q_prompt", "q/prompt/0"]],
  },
  ...[
    { key: "R2-1", children: [text("前の文 "), math("m_own", "b"), text(" と "), math("m_own", "c"), text(" 後の文")], b: 0, c: 1 },
    { key: "R2-2", children: [math("m_own", "c"), text(" と、前の文 "), math("m_own", "b"), text(" 後の文")], b: 1, c: 0 },
  ].map(({ key, children, b, c }): IdCase => ({
    key,
    name: `replace_block: formulas b and c both written with b's id (${b < c ? "b first" : "c first"}) — b keeps the id and the comment, c takes a new one`,
    document: documentOf([], [onFormula("p_target", "m_own", "b")]),
    selectedId: "p_target",
    calls: [replaceBlock(paragraph("p_target", children))],
    ids: [[`p_target/$${b}`, "m_own"], [`p_target/$${c}`, NEW]],
    anchors: [["on_m_own", `p_target/$${b}`]],
  })),
  ...[
    { key: "R2-3", paragraphId: "box_p_rewritten" },
    { key: "R2-4", paragraphId: "box_p" },
  ].map(({ key, paragraphId }): IdCase => ({
    key,
    name: `replace_block: a new formula written with the paragraph's id box_p, the paragraph written as ${paragraphId} — the formula never takes box_p`,
    document: documentOf([box("box", "枠", [paragraph("box_p", [text("枠の文 "), math("box_m", "u")])])], [onBlock("box_p")]),
    selectedId: "box",
    calls: [replaceBlock(box("box", "枠", [paragraph(paragraphId, [text("書き直した枠の文 "), math("box_p", "c")])]))],
    ids: [["box/blocks/0", paragraphId === "box_p" ? "box_p" : NEW], ["box/blocks/0/$0", NEW]],
    gone: paragraphId === "box_p" ? ["box_m"] : ["box_p", "box_m"],
    anchors: [["on_box_p", paragraphId === "box_p" ? "box/blocks/0" : GONE]],
  })),
  ...[
    { key: "R3-1", replacement: "残す式 $x$ は正です。", keeps: "m_keep", drops: "m_delete" },
    { key: "R3-2", replacement: "削除する式 $x$。", keeps: "m_delete", drops: "m_keep" },
  ].map(({ key, replacement, keeps, drops }): IdCase => {
    const document = documentOf(
      [paragraph("p_two", [text("前置き。削除する式 "), math("m_delete", "x"), text("。残す式 "), math("m_keep", "x"), text(" は正です。")])],
      [onFormula("p_two", "m_delete", "x"), onFormula("p_two", "m_keep", "x")],
    );
    const quote = "削除する式 $x$。残す式 $x$ は正です。";
    const from = blockToReferenceText(findBlock(document, "p_two") as Parameters<typeof blockToReferenceText>[0]).indexOf(quote);
    return {
      key,
      name: `replace_text: of two formulas with the same TeX, the replacement keeps the ${keeps === "m_keep" ? "later" : "earlier"} — it keeps its id and comment`,
      document,
      selectedId: "p_two",
      calls: [{ tool: "draft_replace_inline_text", args: { targetId: "p_two", from, to: from + quote.length, quote, replacement } }],
      ids: [["p_two/$0", keeps]],
      gone: [drops],
      anchors: [[`on_${keeps}`, "p_two/$0"], [`on_${drops}`, GONE]],
    };
  }),
  {
    key: "R3-3",
    name: "replace_block: a copy written with its id right after the paragraph that starts the right column — the start and the column stay with the original",
    document: documentOf([columns("cols", [line("cols_left", "左の文"), line("cols_right", "右の文"), line("cols_tail", "右の続き")], ["cols_left", "cols_right"])]),
    selectedId: "cols",
    calls: [replaceBlock(columns("cols", [line("cols_left", "左の文"), line("cols_right", "右の文"), line("cols_right", "右の文"), line("cols_tail", "右の続き")], ["cols_left", "cols_right"]))],
    ids: [["cols/children/1", "cols_right"], ["cols/children/2", NEW]],
    refs: [["cols/layout/columnStartIds/1", "cols/children/1"]],
  },
  ...[
    { key: "R4-1", rest: false, edited: 0 },
    { key: "R4-2", rest: true, edited: 0 },
    { key: "R4-3", rest: true, edited: 1 },
  ].map(({ key, rest, edited }): IdCase => {
    const prompt: [string, string][] = [["q_same_p", "同じ文で始まる。"], ...(rest ? [["q_same_px", "問い"] as [string, string]] : [])];
    const solution: [string, string][] = [["q_same_s", "同じ文で始まる。"], ...(rest ? [["q_same_sx", "答え"] as [string, string]] : [])];
    const args = (lines: [string, string][], change?: number) => lines.map(([id, value], index) => ({ type: "paragraph", id, text: index === change ? `${value}そして直した。` : value }));
    return {
      key,
      name: `update_problem_content: the prompt and the solution start with the same sentence (${rest ? "a paragraph after it" : "one paragraph each"}), only the prompt's paragraph ${edited} changes — each area keeps its ids and comment`,
      document: documentOf(
        [problem("q_same", { prompt: prompt.map(([id, value]) => line(id, value)), solution: solution.map(([id, value]) => line(id, value)) })],
        [onBlock("q_same_p"), onBlock("q_same_s")],
      ),
      selectedId: "q_same_p",
      calls: [{ tool: "draft_update_problem_content", args: { targetId: "q_same", prompt: args(prompt, edited), solution: args(solution) } }],
      ids: [...prompt.map(([id], index): [string, string] => [`q_same/prompt/${index}`, id]), ...solution.map(([id], index): [string, string] => [`q_same/solution/${index}`, id])],
      anchors: [["on_q_same_p", "q_same/prompt/0"], ["on_q_same_s", "q_same/solution/0"]],
    };
  }),
  {
    key: "R4-4",
    name: "replace_block: the paragraph that starts the right column turned into a heading — the heading keeps the paragraph's id, starts the column, and the comment stays on it",
    document: documentOf([columns("cols", [line("cols_left", "左の文"), line("cols_right", "右の文"), line("cols_tail", "右の続き")], ["cols_left", "cols_right"])], [onBlock("cols_right")]),
    selectedId: "cols",
    calls: [replaceBlock(columns("cols", [line("cols_left", "左の文"), heading("cols_right", "右の文"), line("cols_tail", "右の続き")], ["cols_left", "cols_right"]))],
    ids: [["cols/children/0", "cols_left"], ["cols/children/1", "cols_right"], ["cols/children/2", "cols_tail"]],
    refs: [["cols/layout/columnStartIds/1", "cols/children/1"]],
    anchors: [["on_cols_right", "cols/children/1"]],
    why: `${RETYPED} Review 4 found the column start left naming an id that was gone; the heading now holds that id, so the start needs no change.`,
  },
];

// The review of head afbcd137: a paragraph moved across areas, an id copied away from what stays, and a
// copied section's column starts.

const moveDocument = () => documentOf(
  [problem("q_move", { prompt: [line("q_move_p", "問いの文")], hints: [line("q_move_h", "ヒントの文")], solution: [line("q_move_s", "答えの文")] })],
  [onBlock("q_move_h")],
  [figureOn("fig_h", "q_move_h")],
);
const radiusDocument = () => documentOf(
  [box("ex", "例", [line("ex_intro", "次の例を見よ。"), line("ex_r3", "半径3の円の面積は9πである。"), line("ex_outro", "以上が例である。")])],
  [onBlock("ex_r3")],
  [figureOn("fig_r3", "ex_r3")],
);
const radius3 = (id: string) => line(id, "半径3の円の面積は9πである。");
const radius4Of = (id: string) => line(id, "半径4の円の面積は16πである。");
const radius4 = radius4Of("ex_r3");
const wrappedColumns = (id: string, start: unknown) => columns(id, [line("wl", "左の文"), start, line("wt", "右の続き")], ["wl", "wr"]);
const wrapDocument = () => documentOf([box("wrap", "囲み", [wrappedColumns("wcols", line("wr", "右の文"))])], [onBlock("wr")]);
const wrappedOriginal: [string, string][] = [["wrap/blocks/0", "wcols"], ["wrap/blocks/0/children/0", "wl"], ["wrap/blocks/0/children/1", "wr"], ["wrap/blocks/0/children/2", "wt"]];
const wrappedCopy: [string, string][] = fresh([["wrap/blocks/1", ""], ["wrap/blocks/1/children/0", ""], ["wrap/blocks/1/children/1", ""], ["wrap/blocks/1/children/2", ""]]);
const wrappedStarts: [string, string][] = [
  ["wrap/blocks/0/layout/columnStartIds/0", "wrap/blocks/0/children/0"],
  ["wrap/blocks/0/layout/columnStartIds/1", "wrap/blocks/0/children/1"],
  ["wrap/blocks/1/layout/columnStartIds/0", "wrap/blocks/1/children/0"],
  ["wrap/blocks/1/layout/columnStartIds/1", "wrap/blocks/1/children/1"],
];

const lastReviewRows: IdCase[] = [
  {
    key: "R5-1",
    name: "replace_block: the problem rewritten with the hint's paragraph moved to the solution — it keeps its id, and the comment and figure follow it",
    document: moveDocument(),
    selectedId: "q_move",
    calls: [replaceBlock(problem("q_move", { prompt: [line("q_move_p", "問いの文")], solution: [line("q_move_s", "答えの文"), line("q_move_h", "ヒントの文")] }))],
    ids: [["q_move/prompt/0", "q_move_p"], ["q_move/solution/0", "q_move_s"], ["q_move/solution/1", "q_move_h"]],
    anchors: [["on_q_move_h", "q_move/solution/1"], ["fig_h", "q_move/solution/1"]],
  },
  {
    key: "R5-2",
    name: "update_problem_content: the hints emptied and the hint's paragraph written into the solution — it keeps its id, and the comment and figure follow it",
    document: moveDocument(),
    selectedId: "q_move",
    calls: [{
      tool: "draft_update_problem_content",
      args: { targetId: "q_move", hints: [], solution: [{ type: "paragraph", id: "q_move_s", text: "答えの文" }, { type: "paragraph", id: "q_move_h", text: "ヒントの文" }] },
    }],
    ids: [["q_move/solution/0", "q_move_s"], ["q_move/solution/1", "q_move_h"]],
    anchors: [["on_q_move_h", "q_move/solution/1"], ["fig_h", "q_move/solution/1"]],
  },
  {
    key: "R5-3",
    name: "replace_block: the hint's paragraph moved to the solution and rewritten there — it keeps its id, and the comment and figure follow it",
    document: moveDocument(),
    selectedId: "q_move",
    calls: [replaceBlock(problem("q_move", { prompt: [line("q_move_p", "問いの文")], solution: [line("q_move_s", "答えの文"), line("q_move_h", "解答に移して直したヒントの文")] }))],
    ids: [["q_move/solution/1", "q_move_h"]],
    anchors: [["on_q_move_h", "q_move/solution/1"], ["fig_h", "q_move/solution/1"]],
  },
  {
    key: "R5-4",
    name: "replace_block: the hint left where it was under a new id, and a copy written with its id in the solution — the copy, the only item written with the id, keeps it with the comment and figure, and the hint takes a new one",
    document: moveDocument(),
    selectedId: "q_move",
    calls: [replaceBlock(problem("q_move", {
      prompt: [line("q_move_p", "問いの文")],
      hints: [line("q_move_h_left", "ヒントの文")],
      solution: [line("q_move_s", "答えの文"), line("q_move_h", "ヒントの文")],
    }))],
    ids: [["q_move/hints/0", NEW], ["q_move/solution/1", "q_move_h"]],
    anchors: [["on_q_move_h", "q_move/solution/1"], ["fig_h", "q_move/solution/1"]],
    why: "Review 7: an item written with a new id says it is a new item and is no candidate of an original's id, so the one written with the id is its only candidate (as in R7-1). R7-2 is this form with the hint written without an id.",
  },
  {
    key: "R5-13",
    name: "replace_block: the hint's paragraph moved to the solution and rewritten there, and its old text copied into the prompt — away from its place, the one written with its id keeps it, and the comment and figure follow it",
    document: moveDocument(),
    selectedId: "q_move",
    calls: [replaceBlock(problem("q_move", {
      prompt: [line("q_move_p", "問いの文"), line("q_move_quote", "ヒントの文")],
      solution: [line("q_move_s", "答えの文"), line("q_move_h", "解答に移して直したヒントの文")],
    }))],
    ids: [["q_move/prompt/1", NEW], ["q_move/solution/1", "q_move_h"]],
    anchors: [["on_q_move_h", "q_move/solution/1"], ["fig_h", "q_move/solution/1"]],
  },
  ...[
    { key: "R5-5", where: "at the end of the box", blocks: [line("ex_intro", "次の例を見よ。"), radius3("ex_r3_left"), line("ex_outro", "以上が例である。"), radius4], r3: 1, r4: 3 },
    { key: "R5-6", where: "right after it", blocks: [line("ex_intro", "次の例を見よ。"), radius3("ex_r3_left"), radius4, line("ex_outro", "以上が例である。")], r3: 1, r4: 2 },
    { key: "R5-7", where: "at the start of the box", blocks: [radius4, line("ex_intro", "次の例を見よ。"), radius3("ex_r3_left"), line("ex_outro", "以上が例である。")], r3: 2, r4: 0 },
    { key: "R5-8", where: "at the end, the example written with its own id too", blocks: [line("ex_intro", "次の例を見よ。"), radius3("ex_r3"), line("ex_outro", "以上が例である。"), radius4], r3: 1, r4: 3 },
  ].map(({ key, where, blocks, r3, r4 }): IdCase => {
    // The radius-3 example written under a new id (R5-5 to R5-7) is a new item; written with its own id
    // too (R5-8), it is the one at its place with the same content.
    const kept = key === "R5-8" ? r3 : r4;
    return {
      key,
      name: key === "R5-8"
        ? `replace_block: the radius-3 example left where it was, a radius-4 example written with its id ${where} — the radius-3 example keeps its id, comment and figure`
        : `replace_block: the radius-3 example left where it was under a new id, a radius-4 example written with its id ${where} — the radius-4 example, the only one written with the id, keeps it with the comment and figure`,
      document: radiusDocument(),
      selectedId: "ex",
      calls: [replaceBlock(box("ex", "例", blocks))],
      ids: [[`ex/blocks/${kept}`, "ex_r3"], [`ex/blocks/${kept === r3 ? r4 : r3}`, NEW]],
      anchors: [["on_ex_r3", `ex/blocks/${kept}`], ["fig_r3", `ex/blocks/${kept}`]],
      why: key === "R5-8" ? undefined : "Review 7: an item written with a new id says it is a new item and is no candidate of an original's id, so the one written with the id is its only candidate (as in R7-1). R7-3 is this form with the example written without an id.",
    };
  }),
  ...[
    { key: "R5-9", what: "copied with the section's id, its right start rewritten", copy: wrappedColumns("wcols", line("wr", "右の文を直した")) },
    { key: "R5-10", what: "copied under a new id, its right start rewritten", copy: wrappedColumns("wcols_copy", line("wr", "右の文を直した")) },
    { key: "R5-11", what: "copied with the section's id, its right start turned into a heading", copy: wrappedColumns("wcols", heading("wr", "右の文")) },
    { key: "R5-12", what: "copied as it is", copy: wrappedColumns("wcols", line("wr", "右の文")) },
  ].map(({ key, what, copy }): IdCase => ({
    key,
    name: `replace_block: a two-column section in a box ${what} — the copy's column starts name the copy's own children`,
    document: wrapDocument(),
    selectedId: "wrap",
    calls: [replaceBlock(box("wrap", "囲み", [wrappedColumns("wcols", line("wr", "右の文")), copy]))],
    ids: [...wrappedOriginal, ...wrappedCopy],
    refs: wrappedStarts,
    anchors: [["on_wr", "wrap/blocks/0/children/1"]],
  })),
];

// The review of head f01a5d52: a box moved with a quote of its paragraph left behind, an example added
// at the start of an untitled box, and two paragraphs with the same text in different marks swapped.

const marked = (id: string, mark: "bold" | "italic") => paragraph(id, [{ type: "text", text: "定義を確認する。", marks: [mark] }]);
const untitled = (blocks: unknown[]) => ({ ...box("ex_plain", "", blocks), title: [] });
const notes = (blocks: unknown[]) => box("notes", "注意", [line("notes_intro", "導入の文"), blocks[0], line("notes_mid", "中間の文"), blocks[1], line("notes_outro", "締めの文")]);

const reviewSixRows: IdCase[] = [
  {
    key: "R6-1",
    name: "replace_block: a box moved from the hint to the solution with its paragraph rewritten, a quote of the paragraph left in the hint — the box and its paragraph keep their ids, and the comment and figure follow the paragraph",
    document: documentOf(
      [problem("q_box", { prompt: [line("q_box_p", "問いの文")], hints: [box("b_moved", "注意", [radius3("p_radius")])], solution: [line("q_box_s", "答えの文")] })],
      [onBlock("p_radius")],
      [figureOn("fig_radius", "p_radius")],
    ),
    selectedId: "q_box",
    calls: [replaceBlock(problem("q_box", {
      prompt: [line("q_box_p", "問いの文")],
      hints: [radius3("p_radius")],
      solution: [line("q_box_s", "答えの文"), box("b_moved", "注意", [radius4Of("p_radius")])],
    }))],
    ids: [["q_box/solution/1", "b_moved"], ["q_box/solution/1/blocks/0", "p_radius"], ["q_box/hints/0", NEW]],
    anchors: [["on_p_radius", "q_box/solution/1/blocks/0"], ["fig_radius", "q_box/solution/1/blocks/0"]],
  },
  {
    key: "R6-2",
    name: "replace_block: a radius-4 example written with the radius-3 example's id at the start of an untitled box, the text around the radius-3 example rewritten — the radius-3 example keeps its id, comment and figure",
    document: documentOf(
      [untitled([line("plain_intro", "次の例を見よ。"), radius3("p_radius"), line("plain_outro", "以上が例である。")])],
      [onBlock("p_radius")],
      [figureOn("fig_radius", "p_radius")],
    ),
    selectedId: "ex_plain",
    calls: [replaceBlock(untitled([radius4Of("p_radius"), line("plain_intro", "もう1つの例を見よ。"), radius3("p_radius"), line("plain_outro", "以上の2つが例である。")]))],
    ids: [["ex_plain/blocks/0", NEW], ["ex_plain/blocks/1", "plain_intro"], ["ex_plain/blocks/2", "p_radius"], ["ex_plain/blocks/3", "plain_outro"]],
    anchors: [["on_p_radius", "ex_plain/blocks/2"], ["fig_radius", "ex_plain/blocks/2"]],
  },
  {
    key: "R6-3",
    name: "replace_block: two paragraphs with the same text, one bold and one italic, swapped with their ids — each keeps its id, and the comments and figure follow the marks",
    document: documentOf([notes([marked("p_bold", "bold"), marked("p_italic", "italic")])], [onBlock("p_bold"), onBlock("p_italic")], [figureOn("fig_bold", "p_bold")]),
    selectedId: "notes",
    calls: [replaceBlock(notes([marked("p_italic", "italic"), marked("p_bold", "bold")]))],
    ids: [["notes/blocks/1", "p_italic"], ["notes/blocks/3", "p_bold"]],
    anchors: [["on_p_bold", "notes/blocks/3"], ["fig_bold", "notes/blocks/3"], ["on_p_italic", "notes/blocks/1"]],
  },
  {
    key: "R6-4",
    name: "replace_block: two paragraphs with the same text, both written with the second's id — the second keeps it at its place, and the first, written with an id it did not keep, takes a new one",
    document: documentOf([notes([line("twin_first", "定義を確認する。"), line("twin_second", "定義を確認する。")])], [onBlock("twin_first"), onBlock("twin_second")]),
    selectedId: "notes",
    calls: [replaceBlock(notes([line("twin_second", "定義を確認する。"), line("twin_second", "定義を確認する。")]))],
    ids: [["notes/blocks/1", NEW], ["notes/blocks/3", "twin_second"]],
    gone: ["twin_first"],
    anchors: [["on_twin_first", GONE], ["on_twin_second", "notes/blocks/3"]],
    why: "Review 7: an item written with an id is a candidate of that id only, so the first, written with the second's id, is no candidate of its own (review 6 had made it one once it lost the second's).",
  },
];

// The review of head e3f7322e: a quote left at the original's place under a new id, while the original
// moves to the solution with its id.

const hintBox = (middle: unknown) => box("b_hint", "ヒント", [line("b_hint_lead", "次を使う。"), middle, line("b_hint_tail", "以上を使う。")]);

const reviewSevenRows: IdCase[] = [
  {
    key: "R7-1",
    name: "replace_block: a quote of the hint's paragraph left at its place under a new id, the paragraph written with its id at the end of the solution — the solution's paragraph keeps the id, comment and figure, the quote takes a new one",
    document: documentOf(
      [problem("q_r7", { prompt: [line("q_r7_p", "円の面積を求めよ。")], hints: [hintBox(line("p_move", "半径は3である。"))], solution: [line("q_r7_s", "面積を求める。")] })],
      [onBlock("p_move")],
      [figureOn("fig_move", "p_move")],
    ),
    selectedId: "q_r7",
    calls: [replaceBlock(problem("q_r7", {
      prompt: [line("q_r7_p", "円の面積を求めよ。")],
      hints: [hintBox(line("p_quote", "半径は3である。"))],
      solution: [line("q_r7_s", "面積を求める。"), line("p_move", "半径は3である。したがって面積は9πである。")],
    }))],
    ids: [["q_r7/hints/0", "b_hint"], ["q_r7/hints/0/blocks/1", NEW], ["q_r7/solution/1", "p_move"]],
    anchors: [["on_p_move", "q_r7/solution/1"], ["fig_move", "q_r7/solution/1"]],
  },
  {
    key: "R7-2",
    name: "update_problem_content: the hint left where it was without an id, and a copy written with its id in the solution — the hint keeps its id, comment and figure, the copy takes a new one",
    document: moveDocument(),
    selectedId: "q_move",
    calls: [{
      tool: "draft_update_problem_content",
      args: {
        targetId: "q_move",
        hints: [{ type: "paragraph", text: "ヒントの文" }],
        solution: [{ type: "paragraph", id: "q_move_s", text: "答えの文" }, { type: "paragraph", id: "q_move_h", text: "ヒントの文" }],
      },
    }],
    ids: [["q_move/hints/0", "q_move_h"], ["q_move/solution/0", "q_move_s"], ["q_move/solution/1", NEW]],
    anchors: [["on_q_move_h", "q_move/hints/0"], ["fig_h", "q_move/hints/0"]],
    why: "R5-4 written as review 5 put it, without an id: an item written without one is a candidate of each original with the same content.",
  },
  {
    key: "R7-3",
    name: "update_problem_content: the radius-3 example left where it was without an id, a radius-4 example written with its id at the end — the radius-3 example keeps its id, comment and figure",
    document: documentOf(
      [problem("q_ex", { solution: [line("ex_intro", "次の例を見よ。"), radius3("ex_r3"), line("ex_outro", "以上が例である。")] })],
      [onBlock("ex_r3")],
      [figureOn("fig_r3", "ex_r3")],
    ),
    selectedId: "q_ex",
    calls: [{
      tool: "draft_update_problem_content",
      args: {
        targetId: "q_ex",
        solution: [
          { type: "paragraph", id: "ex_intro", text: "次の例を見よ。" },
          { type: "paragraph", text: "半径3の円の面積は9πである。" },
          { type: "paragraph", id: "ex_outro", text: "以上が例である。" },
          { type: "paragraph", id: "ex_r3", text: "半径4の円の面積は16πである。" },
        ],
      },
    }],
    ids: [["q_ex/solution/1", "ex_r3"], ["q_ex/solution/3", NEW]],
    anchors: [["on_ex_r3", "q_ex/solution/1"], ["fig_r3", "q_ex/solution/1"]],
    why: "R5-5 written as review 5 put it, without an id (a problem's area, since no rewrite of a box takes a block without one).",
  },
];

// The review of head 65846a6d: a commented formula that keeps its id while what holds it changes. The
// comment names the formula and the block that holds it, and the block is read from the result.

const reviewFormula = () => math("m_review", "x^2");
const formulaLine = (id: string) => paragraph(id, [text("公式 "), reviewFormula()]);
const formulaHeading = (id: string) => ({ type: "heading", id, level: 3, children: [text("公式 "), reviewFormula()] });
const onReviewFormula = (blockId: string) => onFormula(blockId, "m_review", "x^2");
/** A problem whose solution holds the review box, another box and a closing paragraph. */
const reviewProblem = (review: unknown[], other: unknown[], rest: unknown[]) => problem("q_review", {
  prompt: [line("q_review_p", "次を復習せよ。")],
  solution: [box("box_review", "復習", review), box("box_other", "別の囲み", other), ...rest],
});
const reviewProblemDocument = () => documentOf(
  [reviewProblem([formulaLine("p_formula"), line("p_rest", "残りの文")], [line("p_other", "別の文")], [line("s_tail", "解答の続き")])],
  [onReviewFormula("p_formula")],
);
const titled = (title: unknown[], blocks: unknown[]) => ({ type: "boxBlock", id: "box_title", styleId: "fancybox", title, blocks });

const reviewEightRows: IdCase[] = [
  ...[
    { key: "R8-1", from: "paragraph", to: "heading", original: formulaLine("p_formula"), written: formulaHeading("p_formula") },
    { key: "R8-2", from: "heading", to: "paragraph", original: formulaHeading("p_formula"), written: formulaLine("p_formula") },
  ].map(({ key, from, to, original, written }): IdCase => ({
    key,
    name: `replace_block: a box's ${from} turned into a ${to}, its commented formula written as it was — both keep their ids, and the comment names the ${to} as what holds the formula`,
    document: documentOf([box("box_review", "復習", [original])], [onReviewFormula("p_formula")]),
    selectedId: "box_review",
    calls: [replaceBlock(box("box_review", "復習", [written]))],
    ids: [["box_review/blocks/0", "p_formula"], ["box_review/blocks/0/$0", "m_review"]],
    anchors: [["on_m_review", "box_review/blocks/0/$0"]],
    holders: [["on_m_review", "box_review/blocks/0"]],
    why: `${RETYPED} Review 8 expected the ${to} under a new id, with the comment renamed to it; the comment names the block that holds the formula either way.`,
  })),
  ...[
    { key: "R8-3", where: "out of the box", as: "as it is", review: [line("p_rest", "残りの文")], other: [line("p_other", "別の文")], rest: [formulaLine("p_formula"), line("s_tail", "解答の続き")], place: "q_review/solution/2" },
    { key: "R8-4", where: "out of the box", as: "as a heading", review: [line("p_rest", "残りの文")], other: [line("p_other", "別の文")], rest: [formulaHeading("p_formula"), line("s_tail", "解答の続き")], place: "q_review/solution/2" },
    { key: "R8-5", where: "to another box", as: "as it is", review: [line("p_rest", "残りの文")], other: [line("p_other", "別の文"), formulaLine("p_formula")], rest: [line("s_tail", "解答の続き")], place: "q_review/solution/1/blocks/1" },
    { key: "R8-6", where: "to another box", as: "as a heading", review: [line("p_rest", "残りの文")], other: [line("p_other", "別の文"), formulaHeading("p_formula")], rest: [line("s_tail", "解答の続き")], place: "q_review/solution/1/blocks/1" },
  ].map(({ key, where, as, review, other, rest, place }): IdCase => {
    const retyped = as === "as a heading";
    return {
      key,
      name: `replace_block: the paragraph that holds a commented formula moved ${where}, ${as} — both keep their ids, and the comment names the ${retyped ? "heading" : "paragraph"} as what holds the formula`,
      document: reviewProblemDocument(),
      selectedId: "q_review",
      calls: [replaceBlock(reviewProblem(review, other, rest))],
      ids: [[place, "p_formula"], [`${place}/$0`, "m_review"], ["q_review/solution/0", "box_review"], ["q_review/solution/1", "box_other"]],
      anchors: [["on_m_review", `${place}/$0`]],
      holders: [["on_m_review", place]],
      why: retyped ? RETYPED : undefined,
    };
  }),
  {
    key: "R8-7",
    name: "replace_block: a commented formula written into the paragraph after the box, its own paragraph left with the text alone — the formula keeps its id, and the comment names the paragraph after the box",
    document: reviewProblemDocument(),
    selectedId: "q_review",
    calls: [replaceBlock(reviewProblem(
      [line("p_formula", "公式 "), line("p_rest", "残りの文")],
      [line("p_other", "別の文")],
      [paragraph("s_tail", [text("解答の続き "), reviewFormula()])],
    ))],
    ids: [["q_review/solution/0/blocks/0", "p_formula"], ["q_review/solution/2", "s_tail"], ["q_review/solution/2/$0", "m_review"]],
    anchors: [["on_m_review", "q_review/solution/2/$0"]],
    holders: [["on_m_review", "q_review/solution/2"]],
  },
  {
    key: "R8-8",
    name: "replace_block: a commented formula written into a paragraph of another box, its own paragraph removed — the formula keeps its id, and the comment names the other box's paragraph",
    document: reviewProblemDocument(),
    selectedId: "q_review",
    calls: [replaceBlock(reviewProblem(
      [line("p_rest", "残りの文")],
      [paragraph("p_other", [text("別の文 "), reviewFormula()])],
      [line("s_tail", "解答の続き")],
    ))],
    ids: [["q_review/solution/1/blocks/0", "p_other"], ["q_review/solution/1/blocks/0/$0", "m_review"]],
    gone: ["p_formula"],
    anchors: [["on_m_review", "q_review/solution/1/blocks/0/$0"]],
    holders: [["on_m_review", "q_review/solution/1/blocks/0"]],
  },
  {
    key: "R8-9",
    name: "replace_block: a commented formula moved from a box's title into its paragraph — the formula keeps its id, and the comment names the paragraph, no longer the box",
    document: documentOf([titled([text("復習 "), reviewFormula()], [line("p_body", "本文")])], [onReviewFormula("box_title")]),
    selectedId: "box_title",
    calls: [replaceBlock(titled([text("復習")], [paragraph("p_body", [text("本文 "), reviewFormula()])]))],
    ids: [["box_title", "box_title"], ["box_title/blocks/0", "p_body"], ["box_title/blocks/0/$0", "m_review"]],
    anchors: [["on_m_review", "box_title/blocks/0/$0"]],
    holders: [["on_m_review", "box_title/blocks/0"]],
  },
  {
    key: "R8-10",
    name: "update_problem_content: the solution's paragraph turned into a heading, its commented formula written as it was — both keep their ids, and the comment names the heading as what holds the formula",
    document: documentOf([problem("q_note", { solution: [formulaLine("p_formula"), line("s_tail", "解答の続き")] })], [onReviewFormula("p_formula")]),
    selectedId: "q_note",
    calls: [{
      tool: "draft_update_problem_content",
      args: {
        targetId: "q_note",
        solution: [
          { type: "heading", id: "p_formula", level: 3, runs: ["公式 ", { type: "math", id: "m_review", tex: "x^2" }] },
          { type: "paragraph", id: "s_tail", text: "解答の続き" },
        ],
      },
    }],
    ids: [["q_note/solution/0", "p_formula"], ["q_note/solution/0/$0", "m_review"], ["q_note/solution/1", "s_tail"]],
    anchors: [["on_m_review", "q_note/solution/0/$0"]],
    holders: [["on_m_review", "q_note/solution/0"]],
    why: RETYPED,
  },
];

// Found while fixing review 8: a comment and a figure on a block itself, and the write turns the block
// into another type. Where a block that is gone went cannot be read from the result, so the block keeps
// its id (`RETYPED`): between any two types an anchor names as a block, never to or from a formula.

const note = (blocks: unknown[]) => box("box_note", "まとめ", [line("note_lead", "前の文"), ...blocks, line("note_tail", "後の文")]);
const noteDocument = (original: unknown) => documentOf([note([original])], [onBlock("p_block")], [figureOn("fig_block", "p_block")]);
const noteLine = () => line("p_block", "大事な文");

const retypedRows: IdCase[] = [
  ...[
    { key: "R8-11", from: "paragraph", to: "a heading", original: noteLine(), written: heading("p_block", "大事な文"), place: "box_note/blocks/1" },
    { key: "R8-12", from: "heading", to: "a paragraph", original: heading("p_block", "大事な文"), written: noteLine(), place: "box_note/blocks/1" },
    { key: "R8-13", from: "paragraph", to: "an item of a new list", original: noteLine(), written: list("l_new", [listItem("p_block", "大事な文")]), place: "box_note/blocks/1/items/0" },
    { key: "R8-14", from: "paragraph", to: "a list", original: noteLine(), written: list("p_block", [listItem("li_new", "大事な文")]), place: "box_note/blocks/1" },
    { key: "R8-15", from: "paragraph", to: "a box", original: noteLine(), written: box("p_block", "大事", [line("p_inner", "大事な文")]), place: "box_note/blocks/1" },
    { key: "R8-16", from: "paragraph", to: "a quote", original: noteLine(), written: { type: "quote", id: "p_block", blocks: [line("p_inner", "大事な文")] }, place: "box_note/blocks/1" },
    { key: "R8-17", from: "paragraph", to: "a code block", original: noteLine(), written: { type: "codeBlock", id: "p_block", children: [text("大事な文")] }, place: "box_note/blocks/1" },
    { key: "R8-18", from: "paragraph", to: "a divider", original: noteLine(), written: { type: "divider", id: "p_block" }, place: "box_note/blocks/1" },
    { key: "R8-19", from: "list item", to: "a paragraph", original: list("l_old", [listItem("p_block", "大事な文")]), written: noteLine(), place: "box_note/blocks/1", gone: ["l_old"] },
  ].map(({ key, from, to, original, written, place, gone }): IdCase => ({
    key,
    name: `replace_block: a box's ${from} with a comment and a figure on it turned into ${to} — it keeps its id, and both stay on it`,
    document: noteDocument(original),
    selectedId: "box_note",
    calls: [replaceBlock(note([written]))],
    ids: [["box_note/blocks/0", "note_lead"], [place, "p_block"], ["box_note/blocks/2", "note_tail"]],
    gone,
    anchors: [["on_p_block", place], ["fig_block", place]],
    why: RETYPED,
  })),
  {
    key: "R8-20",
    name: "update_problem_content: the solution's paragraph with a comment and a figure on it turned into a heading — it keeps its id, and both stay on it",
    document: documentOf([problem("q_note", { solution: [noteLine(), line("s_tail", "解答の続き")] })], [onBlock("p_block")], [figureOn("fig_block", "p_block")]),
    selectedId: "q_note",
    calls: [{
      tool: "draft_update_problem_content",
      args: { targetId: "q_note", solution: [{ type: "heading", id: "p_block", level: 3, text: "大事な文" }, { type: "paragraph", id: "s_tail", text: "解答の続き" }] },
    }],
    ids: [["q_note/solution/0", "p_block"], ["q_note/solution/1", "s_tail"]],
    anchors: [["on_p_block", "q_note/solution/0"], ["fig_block", "q_note/solution/0"]],
    why: RETYPED,
  },
  {
    key: "R8-21",
    name: "replace_block: two headings written with the paragraph's id, no paragraph with it — the first keeps the id, the comment and the figure, the second takes a new id",
    document: noteDocument(noteLine()),
    selectedId: "box_note",
    calls: [replaceBlock(note([heading("p_block", "大事な文"), heading("p_block", "大事な文")]))],
    ids: [["box_note/blocks/1", "p_block"], ["box_note/blocks/2", NEW], ["box_note/blocks/3", "note_tail"]],
    anchors: [["on_p_block", "box_note/blocks/1"], ["fig_block", "box_note/blocks/1"]],
    why: `${RETYPED} Among several of another type, one takes the id, as among copies of the same type.`,
  },
  {
    key: "R8-22",
    name: "replace_block: a heading written with the paragraph's id ahead of the paragraph, itself edited and written with it — the paragraph keeps its id, the comment and the figure, the heading takes a new id",
    document: noteDocument(noteLine()),
    selectedId: "box_note",
    calls: [replaceBlock(note([heading("p_block", "大事な文"), line("p_block", "大事な文を直した")]))],
    ids: [["box_note/blocks/1", NEW], ["box_note/blocks/2", "p_block"], ["box_note/blocks/3", "note_tail"]],
    anchors: [["on_p_block", "box_note/blocks/2"], ["fig_block", "box_note/blocks/2"]],
  },
  {
    key: "R8-23",
    name: "replace_block: a paragraph written with the id of a commented formula, the formula not written — the paragraph takes a new id, and the formula's id goes with the formula",
    document: documentOf([note([paragraph("p_block", [text("大事な文 "), math("m_block", "y")])])], [onFormula("p_block", "m_block", "y")]),
    selectedId: "box_note",
    calls: [replaceBlock(note([line("m_block", "大事な文")]))],
    ids: [["box_note/blocks/1", NEW]],
    gone: ["p_block", "m_block"],
    anchors: [["on_m_block", GONE]],
  },
  {
    key: "R8-24",
    name: "update_problem_content: the solution's commented paragraph written as a heading with the same text and no id — the heading takes a new id, since what is written without an id is matched by type and content",
    document: documentOf([problem("q_note", { solution: [noteLine(), line("s_tail", "解答の続き")] })], [onBlock("p_block")]),
    selectedId: "q_note",
    calls: [{
      tool: "draft_update_problem_content",
      args: { targetId: "q_note", solution: [{ type: "heading", level: 3, text: "大事な文" }, { type: "paragraph", id: "s_tail", text: "解答の続き" }] },
    }],
    ids: [["q_note/solution/0", NEW], ["q_note/solution/1", "s_tail"]],
    gone: ["p_block"],
    anchors: [["on_p_block", GONE]],
  },
];

// The review of head 9841ac46: two forms where what a comment points at moved though the edit gave no
// reason. Of several items written with a block's id under another type, the one comparison picks the
// one that holds what the block held, before the one that reads first. And an anchor on a formula goes
// on naming what holds it for as long as that does: a document from before ids were told apart may hold
// one formula id in two figures.

const promoteDocument = (original: unknown) => documentOf([note([original])], [onBlock("p_promote")], [figureOn("fig_promote", "p_promote")]);
const formulaShape = (id: string) => ({
  id, type: "text", x: 0, y: 0, rotation: 0,
  props: { w: 80, h: 20, color: "#111111", size: "m", blocks: [paragraph(`${id}_p`, [math("m_overlay_same", "k")])] },
});

const reviewNineRows: IdCase[] = [
  ...[
    {
      key: "R9-1", form: "a new heading written ahead of it with the same id", keeps: 1,
      original: line("p_promote", "二次方程式の解の公式"),
      written: [heading("p_promote", "復習のポイント"), heading("p_promote", "二次方程式の解の公式")],
    },
    {
      key: "R9-2", form: "a new heading written after it with the same id", keeps: 0,
      original: line("p_promote", "二次方程式の解の公式"),
      written: [heading("p_promote", "二次方程式の解の公式"), heading("p_promote", "復習のポイント")],
    },
    {
      key: "R9-3", form: "the same text in plain written ahead of it with the same id", keeps: 1,
      original: paragraph("p_promote", [{ type: "text", text: "二次方程式の解の公式", marks: ["bold"] }]),
      written: [heading("p_promote", "二次方程式の解の公式"), { type: "heading", id: "p_promote", level: 3, children: [{ type: "text", text: "二次方程式の解の公式", marks: ["bold"] }] }],
    },
    {
      key: "R9-4", form: "a new box written ahead of it with the same id", keeps: 1,
      original: line("p_promote", "二次方程式の解の公式"),
      written: [box("p_promote", "復習のポイント", [line("p_point", "解の公式を確かめる")]), heading("p_promote", "二次方程式の解の公式")],
    },
  ].map(({ key, form, keeps, original, written }): IdCase => ({
    key,
    name: `replace_block: a box's paragraph with a comment and a figure on it turned into a heading, ${form} — the heading that holds what the paragraph held keeps the id, the comment and the figure`,
    document: promoteDocument(original),
    selectedId: "box_note",
    calls: [replaceBlock(note(written))],
    ids: [["box_note/blocks/0", "note_lead"], [`box_note/blocks/${1 + keeps}`, "p_promote"], [`box_note/blocks/${2 - keeps}`, NEW], ["box_note/blocks/3", "note_tail"]],
    anchors: [["on_p_promote", `box_note/blocks/${1 + keeps}`], ["fig_promote", `box_note/blocks/${1 + keeps}`]],
  })),
  {
    key: "R9-5",
    name: "replace_block: a box's paragraph with a comment and a figure on it turned into an item of a new list, a new item written ahead of it with the same id — the item that holds what the paragraph held keeps the id, the comment and the figure",
    document: promoteDocument(line("p_promote", "二次方程式の解の公式")),
    selectedId: "box_note",
    calls: [replaceBlock(note([list("l_new", [listItem("p_promote", "復習のポイント"), listItem("p_promote", "二次方程式の解の公式")])]))],
    ids: [["box_note/blocks/1/items/0", NEW], ["box_note/blocks/1/items/1", "p_promote"], ["box_note/blocks/2", "note_tail"]],
    anchors: [["on_p_promote", "box_note/blocks/1/items/1"], ["fig_promote", "box_note/blocks/1/items/1"]],
  },
  {
    key: "R9-6",
    name: "update_problem_content: the solution's paragraph with a comment and a figure on it written as a heading with its id, and the same paragraph after it with no id — the heading keeps the id, the comment and the figure",
    document: documentOf([problem("q_note", { solution: [noteLine(), line("s_tail", "解答の続き")] })], [onBlock("p_block")], [figureOn("fig_block", "p_block")]),
    selectedId: "q_note",
    calls: [{
      tool: "draft_update_problem_content",
      args: { targetId: "q_note", solution: [{ type: "heading", id: "p_block", level: 3, text: "大事な文" }, { type: "paragraph", text: "大事な文" }, { type: "paragraph", id: "s_tail", text: "解答の続き" }] },
    }],
    ids: [["q_note/solution/0", "p_block"], ["q_note/solution/1", NEW], ["q_note/solution/2", "s_tail"]],
    anchors: [["on_p_block", "q_note/solution/0"], ["fig_block", "q_note/solution/0"]],
    why: "Both hold what the paragraph held, and the heading names its id: the same step (c) that decides between a paragraph written with the id and the same paragraph written with none. Before the heading's text counted as the same content, the paragraph with no id kept the id.",
  },
  ...[
    { key: "R9-7", named: "s_original", which: "first" },
    { key: "R9-8", named: "s_copy", which: "second" },
  ].map(({ key, named, which }): IdCase => ({
    key,
    name: `replace_block: a paragraph of the body, in a document whose two figures hold a formula under one id, with a comment on the ${which} figure's — the comment stays with the ${which} figure`,
    document: documentOf([], [thread("on_overlay", { type: "overlayMath", shapeId: named, mathInlineId: "m_overlay_same", tex: "k" })], [formulaShape("s_original"), formulaShape("s_copy")]),
    selectedId: "p_target",
    calls: [replaceBlock(paragraph("p_target", [text("書き直した文 "), math("m_own", "b")]))],
    ids: [["p_target", "p_target"], ["p_target/$0", "m_own"], ["@shape/s_original/props/blocks/0/$0", "m_overlay_same"], ["@shape/s_copy/props/blocks/0/$0", "m_overlay_same"]],
    anchors: [["on_overlay", `@shape/${named}/props/blocks/0/$0`]],
    holders: [["on_overlay", `@shape/${named}`]],
  })),
];

const reviewTenRows: IdCase[] = [
  {
    key: "R10-1",
    name: "update_shape: the formula of a figure rewritten, in a document whose two figures hold a formula under one id, with a comment on the rewritten figure's — the comment stays with that figure, and the other figure is as it was",
    document: documentOf([], [thread("on_overlay", { type: "overlayMath", shapeId: "s_original", mathInlineId: "m_overlay_same", tex: "k" })], [formulaShape("s_original"), formulaShape("s_copy")]),
    selectedId: "p_target",
    // What `update_shape` commits for `{ shapeId: "s_original", tex: "y^2" }`: the figure's blocks, written anew.
    calls: [{ mutation: { operation: "updateOverlayShape", summary: "図形を更新しました。", shapeId: "s_original", patch: { props: { blocks: [paragraph("p_rewritten", [math("m_rewritten", "y^2")])] } } } }],
    ids: [
      ["@shape/s_original/props/blocks/0", "p_rewritten"], ["@shape/s_original/props/blocks/0/$0", "m_rewritten"],
      ["@shape/s_copy/props/blocks/0", "s_copy_p"], ["@shape/s_copy/props/blocks/0/$0", "m_overlay_same"],
    ],
    gone: ["s_original_p"],
    once: ["m_overlay_same"],
    holders: [["on_overlay", "@shape/s_original"]],
    why: "Review 10: the other figure held the formula before the call, so nothing of the call says the comment is its. Review 9 read the holder from the result alone and gave the comment to the other figure; main leaves it.",
  },
];

// The table of review 2 (52 cases, two of which are R2 above): each kind of item between two neighbours
// in a container, with a comment on it, copied, kept alone, or written over by another type.

const tableDocument = (extraComments: unknown[] = []) => documentOf(
  [
    box("box", "枠", [heading("box_before", "前の見出し"), paragraph("box_p", [text("枠の文 "), math("box_m", "u")]), heading("box_after", "後の見出し")]),
    box("outer", "外", [line("outer_before", "前の段落"), box("inner", "内", [line("inner_p", "内の文")]), line("outer_after", "後の段落")]),
    list("list", [listItem("li_before", "前の項目"), listItem("li", "項目"), listItem("li_after", "後の項目")]),
  ],
  [onFormula("p_target", "m_own", "b"), onBlock("box_p"), onBlock("inner"), onBlock("li"), ...extraComments],
);
interface Kind {
  /** The container's id and the key that holds the items. */
  root: string;
  area: string;
  original: Record<string, unknown>;
  changed: Record<string, unknown>;
  neighbours: [unknown, unknown];
  write: (items: unknown[]) => Record<string, unknown>;
  comment: string;
}
const kinds: Record<string, Kind> = {
  formula: {
    root: "p_target", area: "children", original: math("m_own", "b"), changed: math("m_own", "c"),
    neighbours: [text("前の文 "), text(" 後の文")], write: (children) => paragraph("p_target", children), comment: "on_m_own",
  },
  paragraph: {
    root: "box", area: "blocks", original: paragraph("box_p", [text("枠の文 "), math("box_m", "u")]), changed: line("box_p", "別の文"),
    neighbours: [heading("box_before", "前の見出し"), heading("box_after", "後の見出し")], write: (blocks) => box("box", "枠", blocks), comment: "on_box_p",
  },
  box: {
    root: "outer", area: "blocks", original: box("inner", "内", [line("inner_p", "内の文")]), changed: box("inner", "内", [line("inner_p", "別の文")]),
    neighbours: [line("outer_before", "前の段落"), line("outer_after", "後の段落")], write: (blocks) => box("outer", "外", blocks), comment: "on_inner",
  },
  listItem: {
    root: "list", area: "items", original: listItem("li", "項目"), changed: listItem("li", "別の項目"),
    neighbours: [listItem("li_before", "前の項目"), listItem("li_after", "後の項目")], write: (items) => list("list", items), comment: "on_li",
  },
};
/** `kind`'s container written as `before`, the neighbours around `item`, then `after`. */
const tableRow = (key: string, name: string, kind: Kind, parts: { before: unknown[]; item: Record<string, unknown>; after: unknown[] }, gone?: string[]): IdCase => {
  const [lead, tail] = kind.neighbours;
  const placeOf = (index: number) => `${kind.root}/${kind.area}/${index}`;
  const itemAt = parts.before.length + 1;
  return {
    key,
    name,
    document: tableDocument(),
    selectedId: kind.root,
    calls: [replaceBlock(kind.write([...parts.before, lead, parts.item, tail, ...parts.after]))],
    ids: [
      ...placesIn(parts.item, placeOf(itemAt)),
      ...placesIn(lead, placeOf(itemAt - 1)),
      ...placesIn(tail, placeOf(itemAt + 1)),
      ...parts.before.flatMap((copy, index) => fresh(placesIn(copy, placeOf(index)))),
      ...parts.after.flatMap((copy, index) => fresh(placesIn(copy, placeOf(itemAt + 2 + index)))),
    ],
    gone,
    anchors: [[kind.comment, placeOf(itemAt)]],
  };
};
let tableIndex = 0;
const tableKey = () => `T52-${String((tableIndex += 1)).padStart(2, "0")}`;
const table52Rows: IdCase[] = [
  ...Object.entries(kinds).flatMap(([kindName, kind]) => (["before", "after"] as const).flatMap((position) => (["same", "changed"] as const).flatMap((content) => [1, 2].map((copies) => {
    const written = Array.from({ length: copies }, () => clone(content === "same" ? kind.original : kind.changed));
    return tableRow(
      tableKey(),
      `${kindName}: ${copies} copy/copies ${position} the original, content ${content} — the original keeps its ids and comment, the copies take new ones`,
      kind,
      { before: position === "before" ? written : [], item: clone(kind.original), after: position === "after" ? written : [] },
    );
  })))),
  ...Object.entries(kinds).flatMap(([kindName, kind]) => (["same", "changed"] as const).map((content) => {
    const item = clone(content === "same" ? kind.original : kind.changed);
    const left = idsIn(kind.original).filter((id) => !idsIn(item).includes(id));
    return tableRow(tableKey(), `${kindName}: the only item that names the id, content ${content} — it keeps the id`, kind, { before: [], item, after: [] }, left);
  })),
  ...[
    { name: "a formula naming a paragraph's id", kind: kinds.paragraph!, extra: paragraph("p_new", [text("新しい文 "), math("box_p", "c")]) },
    { name: "a paragraph naming a formula's id", kind: kinds.paragraph!, extra: line("box_m", "新しい文") },
    { name: "a box naming a paragraph's id", kind: kinds.paragraph!, extra: box("box_p", "新しい枠", [line("p_new", "新しい文")]) },
    { name: "a formula naming a list item's id", kind: kinds.listItem!, extra: { type: "listItem", id: "li_new", children: [math("li", "c")] } },
  ].map(({ name, kind, extra }) => tableRow(tableKey(), `type: ${name} takes a new id, and the original keeps its own`, kind, { before: [], item: clone(kind.original), after: [extra] })),
  ...(["arrow", "table", "graph"] as const).flatMap((figure) => [1, 2].map((count): IdCase => {
    const args = figure === "arrow"
      ? { targetId: "p_target", id: "text_shape", kind: "arrow", start: { x: 30, y: 140 }, end: { x: 180, y: 140 } }
      : figure === "table" ? { targetId: "p_target", id: "text_shape", cells: [["1"]] } : { targetId: "p_target", id: "text_shape", curves: [{ expr: "x" }] };
    const tool = figure === "arrow" ? "draft_insert_shape" : figure === "table" ? "draft_insert_table" : "draft_insert_graph";
    return {
      key: tableKey(),
      name: `figures: ${count} ${figure}(s) written with an existing shape's id take new ids, and the shape keeps its id and comment`,
      document: tableDocument([thread("on_shape", { type: "overlayShape", shapeIds: ["text_shape"] })]),
      selectedId: "p_target",
      calls: Array.from({ length: count }, () => ({ tool, args })),
      ids: [["@shape/text_shape", "text_shape"], ...Array.from({ length: count }, (_, index): [string, string] => [`@created/${index}`, NEW])],
      anchors: [["on_shape", "@shape/text_shape"]],
      figures: true,
    };
  })),
];

// The table of review 3 (20 cases): copies of an item something points at, before or after it.

interface Pointed {
  root: string;
  area: string;
  container: (items: unknown[]) => Record<string, unknown>;
  neighbours: [unknown, unknown];
  original: Record<string, unknown>;
  comments: unknown[];
  shapes?: unknown[];
  owner?: string;
  starts?: boolean;
}
const pointed: Record<string, Pointed> = {
  "a column start": {
    root: "ref_cols", area: "children", container: (children) => columns("ref_cols", children, ["ref_cols_left", "ref_cols_right"]),
    neighbours: [line("ref_cols_left", "左の文"), line("ref_cols_tail", "右の続き")], original: line("ref_cols_right", "右の文"), comments: [], starts: true,
  },
  "a comment on a block": {
    root: "ref_box", area: "blocks", container: (blocks) => box("ref_box", "枠", blocks),
    neighbours: [heading("ref_box_lead", "前の見出し"), heading("ref_box_tail", "後の見出し")], original: line("ref_box_p", "指す文"),
    comments: [onBlock("ref_box_p")], owner: "on_ref_box_p",
  },
  "a comment on a formula": {
    root: "ref_math", area: "children", container: (children) => paragraph("ref_math", children),
    neighbours: [text("前の文 "), text(" 後の文")], original: math("ref_math_m", "q"),
    comments: [onFormula("ref_math", "ref_math_m", "q")], owner: "on_ref_math_m",
  },
  "a comment on a text range": {
    root: "ref_range", area: "blocks", container: (blocks) => box("ref_range", "枠", blocks),
    neighbours: [heading("ref_range_lead", "前の見出し"), heading("ref_range_tail", "後の見出し")], original: paragraph("ref_range_p", [text("範囲の文 "), math("ref_range_m", "r")]),
    comments: [thread("on_ref_range", { type: "textRange", start: { blockId: "ref_range_p", offset: 0 }, end: { blockId: "ref_range_p", offset: 4 }, quote: "範囲の文", mathInlineIds: ["ref_range_m"] })],
    owner: "on_ref_range",
  },
  "a figure anchored to a block": {
    root: "ref_anchor", area: "blocks", container: (blocks) => box("ref_anchor", "枠", blocks),
    neighbours: [heading("ref_anchor_lead", "前の見出し"), heading("ref_anchor_tail", "後の見出し")], original: line("ref_anchor_p", "図の付く文"),
    comments: [], shapes: [figureOn("ref_anchor_shape", "ref_anchor_p")], owner: "ref_anchor_shape",
  },
};
let pointedIndex = 0;
const table20Rows: IdCase[] = Object.entries(pointed).flatMap(([kindName, kind]) => (["before", "after"] as const).flatMap((position) => [1, 2].map((copies): IdCase => {
  const [lead, tail] = kind.neighbours;
  const written = Array.from({ length: copies }, () => clone(kind.original));
  const before = position === "before" ? written : [];
  const placeOf = (index: number) => `${kind.root}/${kind.area}/${index}`;
  const itemAt = before.length + 1;
  return {
    key: `T20-${String((pointedIndex += 1)).padStart(2, "0")}`,
    name: `${kindName}: ${copies} copy/copies ${position} the item it points at — it still points at the original, never at a copy`,
    document: documentOf([kind.container([lead, kind.original, tail])], kind.comments, kind.shapes),
    selectedId: kind.root,
    calls: [replaceBlock(kind.container([...before, lead, clone(kind.original), tail, ...(position === "after" ? written : [])]))],
    ids: [
      ...placesIn(kind.original, placeOf(itemAt)),
      ...placesIn(lead, placeOf(itemAt - 1)),
      ...placesIn(tail, placeOf(itemAt + 1)),
      ...written.flatMap((copy, index) => fresh(placesIn(copy, placeOf(position === "before" ? index : itemAt + 2 + index)))),
    ],
    refs: kind.starts ? [[`${kind.root}/layout/columnStartIds/0`, placeOf(itemAt - 1)], [`${kind.root}/layout/columnStartIds/1`, placeOf(itemAt)]] : undefined,
    anchors: kind.owner ? [[kind.owner, placeOf(itemAt)]] : undefined,
  };
})));

// The table of review 3 (24 cases): two items with the same content, of which the write keeps one.

interface Pair {
  root: string;
  area: string;
  container: (items: unknown[]) => Record<string, unknown>;
  neighbours: [unknown, unknown, unknown];
  named: (name: "first" | "second" | "new") => Record<string, unknown>;
  anchor: (id: string) => SigmaCommentAnchor;
}
const pairs: Record<string, Pair> = {
  formula: {
    root: "pair_p", area: "children", container: (children) => paragraph("pair_p", children),
    neighbours: [text("前の文 "), text(" 間の文 "), text(" 後の文")], named: (name) => math(`pair_m_${name}`, "x"),
    anchor: (id) => ({ type: "inlineMath", blockId: "pair_p", mathInlineId: id, tex: "x" }),
  },
  paragraph: {
    root: "pair_box", area: "blocks", container: (blocks) => box("pair_box", "枠", blocks),
    neighbours: [heading("pair_lead", "前の見出し"), heading("pair_mid", "間の見出し"), heading("pair_tail", "後の見出し")],
    named: (name) => paragraph(`pair_p_${name}`, [text("同じ文 "), math(`pair_p_${name}_m`, "y")]), anchor: (id) => ({ type: "block", blockId: id }),
  },
  listItem: {
    root: "pair_list", area: "items", container: (items) => list("pair_list", items),
    neighbours: [listItem("pair_li_lead", "前の項目"), listItem("pair_li_mid", "間の項目"), listItem("pair_li_tail", "後の項目")],
    named: (name) => listItem(`pair_li_${name}`, "同じ項目"), anchor: (id) => ({ type: "block", blockId: id }),
  },
  box: {
    root: "pair_outer", area: "blocks", container: (blocks) => box("pair_outer", "外", blocks),
    neighbours: [line("pair_outer_lead", "前の段落"), line("pair_outer_mid", "間の段落"), line("pair_outer_tail", "後の段落")],
    named: (name) => box(`pair_inner_${name}`, "内", [line(`pair_inner_${name}_p`, "内の文")]), anchor: (id) => ({ type: "block", blockId: id }),
  },
};
let pairIndex = 0;
const table24Rows: IdCase[] = Object.entries(pairs).flatMap(([kindName, pair]) => (["first", "second"] as const).flatMap((keep) => (["new", "first", "second"] as const).map((name): IdCase => {
  const [lead, mid, tail] = pair.neighbours;
  const first = pair.named("first");
  const second = pair.named("second");
  const writtenAt = keep === "first" ? 1 : 2;
  const placeOf = (index: number) => `${pair.root}/${pair.area}/${index}`;
  const other = name !== "new" && name !== keep;
  // The written item keeps the ids of the one whose id it names; written with a new id, it is a new item.
  const holder = name === "new" ? undefined : name;
  const held = holder === "first" ? first : holder === "second" ? second : undefined;
  const written = pair.named(name);
  return {
    key: `T24-${String((pairIndex += 1)).padStart(2, "0")}`,
    name: `${kindName}: two with the same content, the write keeps the ${keep}, written with the id of ${name} — ${holder ? `the ${holder} keeps its ids and comment` : "it takes new ids, and neither keeps its own"}`,
    document: documentOf([pair.container([lead, first, mid, second, tail])], [thread("on_first", pair.anchor(String(first.id))), thread("on_second", pair.anchor(String(second.id)))]),
    selectedId: pair.root,
    calls: [replaceBlock(pair.container(keep === "first" ? [lead, written, mid, tail] : [lead, mid, written, tail]))],
    ids: held ? placesIn(held, placeOf(writtenAt)) : fresh(placesIn(written, placeOf(writtenAt))),
    gone: [first, second].filter((item) => item !== held).flatMap(idsIn),
    anchors: [["on_first", holder === "first" ? placeOf(writtenAt) : GONE], ["on_second", holder === "second" ? placeOf(writtenAt) : GONE]],
    why: other
      ? "The item is the only candidate of the one whose id it names, and no candidate of the one at its place, since it keeps another original's id; with the same content in the same container, the id the AI wrote is the one thing that tells them apart (review 6, as before round 6; round 6 had put the place first)."
      : name === "new"
        ? "Review 7: written with a new id, the item is a new one and a candidate of neither original, so neither keeps its id or comment (review 3 had let it take the one at its place by content). The form written without an id is R3-1 and R3-2 (formulas) and R7-3 (paragraphs)."
        : undefined,
  };
})));

// The table of review 4 (14 cases, four of which are R4 above): the same text in several areas of a
// problem, and the column start in the same write.

const sameStartAreas: Record<"prompt" | "solution" | "hints", [string, string][]> = {
  prompt: [["q_same_p", "同じ文で始まる。"], ["q_same_px", "問い"]],
  solution: [["q_same_s", "同じ文で始まる。"], ["q_same_sx", "答え"]],
  hints: [["q_same_h", "同じ文で始まる。"]],
};
let areaIndex = 0;
const table14Rows: IdCase[] = [
  ...(["prompt", "solution", "hints"] as const).flatMap((edited) => [true, false].map((named): IdCase => {
    const areas = ["prompt", "solution", "hints"] as const;
    // Not written: the paragraphs carry no id (review 7 tells a new id, which says the item is new, apart).
    const args = (area: (typeof areas)[number]) => sameStartAreas[area].map(([id, value], index) => ({
      type: "paragraph",
      ...(named ? { id } : {}),
      text: area === edited && index === 0 ? `${value}そして直した。` : value,
    }));
    const lost = !named ? sameStartAreas[edited][0]![0] : undefined;
    return {
      key: `T14-${String((areaIndex += 1)).padStart(2, "0")}`,
      name: `update_problem_content: the same text in the prompt, the solution and a hint, the ${edited} changed, ids written: ${named} — no area takes another's id`,
      document: documentOf(
        [problem("q_same", Object.fromEntries(areas.map((area) => [area, sameStartAreas[area].map(([id, value]) => line(id, value))])))],
        [onBlock("q_same_p"), onBlock("q_same_s"), onBlock("q_same_h")],
      ),
      selectedId: "q_same",
      calls: [{ tool: "draft_update_problem_content", args: { targetId: "q_same", prompt: args("prompt"), solution: args("solution"), hints: args("hints") } }],
      ids: areas.flatMap((area) => sameStartAreas[area].map(([id], index): [string, string] => [`q_same/${area}/${index}`, id === lost ? NEW : id])),
      gone: lost ? [lost] : undefined,
      anchors: areas.map((area): [string, string] => [`on_${sameStartAreas[area][0]![0]}`, sameStartAreas[area][0]![0] === lost ? GONE : `q_same/${area}/0`]),
    };
  })),
  ...(["kept", "edited", "turned into a heading"] as const).flatMap((change) => [true, false].map((named): IdCase => {
    const id = named ? "cols_right" : "cols_new_start";
    const start = change === "turned into a heading" ? heading(id, "右の文") : line(id, change === "edited" ? "右の文を直した" : "右の文");
    const keeps = named;
    return {
      key: `T14-${String((areaIndex += 1)).padStart(2, "0")}`,
      name: `replace_block: the column start ${change}, written with ${named ? "its own id" : "a new id"} and named so in the column starts — the start follows what was written`,
      document: documentOf([columns("cols", [line("cols_left", "左の文"), line("cols_right", "右の文"), line("cols_tail", "右の続き")], ["cols_left", "cols_right"])], [onBlock("cols_right")]),
      selectedId: "cols",
      calls: [replaceBlock(columns("cols", [line("cols_left", "左の文"), start, line("cols_tail", "右の続き")], ["cols_left", id]))],
      ids: [["cols/children/0", "cols_left"], ["cols/children/1", keeps ? "cols_right" : NEW], ["cols/children/2", "cols_tail"]],
      gone: keeps ? undefined : ["cols_right"],
      refs: [["cols/layout/columnStartIds/0", "cols/children/0"], ["cols/layout/columnStartIds/1", "cols/children/1"]],
      anchors: [["on_cols_right", keeps ? "cols/children/1" : GONE]],
      why: change === "kept" && !named
        ? "Review 7: the start written with a new id is a new item, so the original start's id and comment are gone, and the column starts name the new id (review 4 had let it take the original's id by content)."
        : change === "turned into a heading" && named ? RETYPED : undefined,
    };
  })),
];

const ID_CASES: IdCase[] = [...reviewRows, ...lastReviewRows, ...reviewSixRows, ...reviewSevenRows, ...reviewEightRows, ...retypedRows, ...reviewNineRows, ...reviewTenRows, ...table52Rows, ...table20Rows, ...table24Rows, ...table14Rows];

describe("where the ids of what the AI writes go", () => {
  it("lists each row once", () => {
    expect(new Set(ID_CASES.map(({ key }) => key)).size).toBe(ID_CASES.length);
  });

  it.each(ID_CASES.map((row) => [`${row.key}: ${row.name}`, row] as const))("%s", (_, row) => {
    expectCase(row);
  });
});
