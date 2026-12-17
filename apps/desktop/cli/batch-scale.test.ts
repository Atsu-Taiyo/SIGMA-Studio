import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentReference, InlineNode, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { planBatch } from "./batch-plan";
import { applyCliDraftToDocument, CliDraftFileSchema } from "./draft";
import type { SharedLibrary } from "./shared-library";

const REVISION = 12;
const BOOK_A_PROBLEMS = 120;
const BOOK_B_PROBLEMS = 140;
const SCALE_EDITS_PER_BOOK = 100;
const SCALE_EDIT_START_INDEX = 2;
const IRON_RULE_A: DocumentReference = { kind: "document", id: "catalog_11111111-1111-4111-8111-111111111111" };
const IRON_RULE_B: DocumentReference = { kind: "document", id: "catalog_22222222-2222-4222-8222-222222222222" };
const POLICY_TEXT = "方針: まず因数分解して符号を調べる。";
const SOLUTION_TEXT = "(x-1)(x+1)>0 より x<-1, 1<x";
const NEW_PADDING = { top: 18, right: 14, bottom: 18, left: 14 };

type Problem = Extract<SigmaDocument["content"][number], { type: "problem" }>;

interface BookFixture {
  fileId: string;
  prefix: string;
  document: SigmaDocument;
  manualId: string;
  untouchedManualId: string;
  policyProblemId: string;
  paddingProblemId: string;
}

const fetchSpy = vi.fn(() => {
  throw new Error("network disabled");
});
let directory: string;

beforeEach(async () => {
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-batch-scale-"));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
  expect(fetchSpy).not.toHaveBeenCalled();
});

const text = (value: string, reference?: DocumentReference): InlineNode => ({
  type: "text",
  text: value,
  ...(reference ? { reference } : {}),
});

const math = (id: string, tex: string): InlineNode => ({
  type: "mathInline",
  id,
  tex,
  display: "inline",
  semanticRole: "expression",
});

function paragraph(id: string, children: InlineNode[]) {
  return { type: "paragraph" as const, id, children };
}

function inlineText(children: InlineNode[]): string {
  return children.map((child) => child.type === "text" ? child.text : `$${child.tex}$`).join("");
}

function referencesIn(children: InlineNode[]): DocumentReference[] {
  return children.flatMap((child) => child.type === "text" && child.reference ? [child.reference] : []);
}

function mathProblem(index: number, prefix: string): Problem {
  const id = `${prefix}_problem_${index}`;
  return {
    type: "problem",
    id,
    tags: ["math"],
    lead: [],
    prompt: [paragraph(`${id}_prompt`, [
      text(`第${index}問: `),
      math(`${id}_math`, `x^2-${index}=0`),
      text(" を解け。"),
    ])],
    solution: [paragraph(`${id}_solution`, [text(`x = \\pm\\sqrt{${index}}`)])],
    hints: [],
    frame: { enabled: true },
    areaLayout: { prompt: { paddingPx: { top: 4, right: 6, bottom: 4, left: 6 } } },
  };
}

function graphShape(id: string, x: number) {
  return {
    id,
    type: "graph2dShape",
    x,
    y: 80,
    props: {
      w: 360,
      h: 240,
      boundsMode: "plot",
      spec: {
        kind: "cartesian",
        title: "",
        width: 450,
        height: 300,
        viewBox: { xMin: "-5", xMax: "5", yMin: "-5", yMax: "5" },
        axes: { grid: false },
        curves: [],
      },
    },
  };
}

function makeBook(fileId: string, prefix: string, problemCount: number): BookFixture {
  const manualId = `${prefix}_manual`;
  const untouchedManualId = `${prefix}_manual_untouched`;
  const policyProblemId = `${prefix}_problem_policy`;
  const paddingProblemId = `${prefix}_problem_1`;
  const policyProblem: Problem = {
    type: "problem",
    id: policyProblemId,
    tags: ["math"],
    lead: [],
    prompt: [paragraph(`${policyProblemId}_prompt`, [
      text("次の不等式を解け。 "),
      math(`${policyProblemId}_math`, "x^2-1>0"),
    ])],
    solution: [
      paragraph(`${policyProblemId}_policy`, [text(POLICY_TEXT)]),
      paragraph(`${policyProblemId}_solution`, [text(SOLUTION_TEXT)]),
    ],
    hints: [],
    areaLayout: { prompt: { paddingPx: { top: 4, right: 6, bottom: 4, left: 6 } } },
  };
  const problems = [
    policyProblem,
    ...Array.from({ length: problemCount - 1 }, (_, index) => mathProblem(index + 1, prefix)),
  ];
  const blank = createBlankDocument(`教材 ${prefix}`);
  const document = parseSigmaDocument({
    ...blank,
    content: [
      paragraph(manualId, [
        text("手書きの補足: "),
        text("鉄則1", IRON_RULE_A),
        text(" と "),
        text("鉄則2", IRON_RULE_B),
        text(" を参照する。"),
      ]),
      paragraph(untouchedManualId, [
        text("この段落は変更しない。"),
        text("鉄則1", IRON_RULE_A),
      ]),
      ...problems,
    ],
    pageLayout: {
      ...blank.pageLayout!,
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {},
          shapes: [
            graphShape(`${prefix}_figure_1`, 40),
            graphShape(`${prefix}_figure_2`, 420),
          ],
        },
      },
    },
  });
  return { fileId, prefix, document, manualId, untouchedManualId, policyProblemId, paddingProblemId };
}

function problemById(document: SigmaDocument, id: string): Problem {
  const block = document.content.find((item): item is Problem => item.type === "problem" && item.id === id);
  if (!block) throw new Error(`missing problem: ${id}`);
  return block;
}

function problemIds(document: SigmaDocument): string[] {
  return document.content.filter((item): item is Problem => item.type === "problem").map((item) => item.id);
}

function manualById(document: SigmaDocument, id: string) {
  const block = document.content.find((item) => item.id === id);
  if (!block || block.type !== "paragraph") throw new Error(`missing manual paragraph: ${id}`);
  return block;
}

function areaText(blocks: Problem["solution"]): string {
  return blocks.map((block) => block.type === "paragraph" ? inlineText(block.children) : "").join("\n");
}

function policyMoveOperation(book: BookFixture) {
  const problem = problemById(book.document, book.policyProblemId);
  const [policy, solution] = problem.solution;
  if (!policy || !solution) throw new Error("policy problem needs a policy and a solution paragraph");
  return {
    tool: "edit_problem",
    input: {
      edit: {
        action: "update",
        targetId: book.policyProblemId,
        hints: [policy],
        solution: [solution],
      },
    },
  };
}

function unsetReferenceOperation(book: BookFixture) {
  return {
    tool: "edit_text",
    input: {
      edit: {
        action: "patch",
        operations: [{
          op: "format_inline",
          target: { type: "text", blockId: book.manualId, text: "鉄則1" },
          style: { reference: null },
        }],
      },
    },
  };
}

function changePaddingOperation(book: BookFixture) {
  const problem = problemById(book.document, book.paddingProblemId);
  return {
    tool: "edit_text",
    input: {
      edit: {
        action: "replace_structure",
        targetId: problem.id,
        block: {
          ...problem,
          areaLayout: {
            ...problem.areaLayout,
            prompt: {
              ...problem.areaLayout?.prompt,
              paddingPx: NEW_PADDING,
            },
          },
        },
      },
    },
  };
}

function scaleHintText(index: number): string {
  return `ヒント: 第${index}問は平方根の定義を確認する。`;
}

function scaleHintBlock(problemId: string, index: number) {
  return paragraph(`${problemId}_hint`, [text(scaleHintText(index))]);
}

function scaleHintOperations(book: BookFixture) {
  return Array.from({ length: SCALE_EDITS_PER_BOOK }, (_, offset) => {
    const index = SCALE_EDIT_START_INDEX + offset;
    const problemId = `${book.prefix}_problem_${index}`;
    return {
      tool: "edit_problem",
      input: {
        edit: {
          action: "update",
          targetId: problemId,
          hints: [scaleHintBlock(problemId, index)],
        },
      },
    };
  });
}

function scaleEditedProblemIds(book: BookFixture): string[] {
  return Array.from({ length: SCALE_EDITS_PER_BOOK }, (_, offset) =>
    `${book.prefix}_problem_${SCALE_EDIT_START_INDEX + offset}`);
}

function fakeLibrary(documents: Map<string, SigmaDocument>): SharedLibrary {
  return {
    run: async <T>(callback: () => Promise<T>): Promise<T> => callback(),
    node: async (fileId: string) => ({
      id: `node_${fileId}`,
      kind: "document",
      sharedDocumentId: fileId,
      capabilities: { read: true, editDocument: true },
    }),
    snapshot: async (fileId: string) => {
      const document = documents.get(fileId);
      if (!document) throw new Error(`unknown document: ${fileId}`);
      return { document, epoch: 1, revision: REVISION, role: "editor" };
    },
  } as unknown as SharedLibrary;
}

it("plans hundreds of math problems across books, rejects an invalid document atomically, and replays approved drafts through JSON", async () => {
  const bookA = makeBook("a1111111-1111-4111-8111-111111111111", "book_a", BOOK_A_PROBLEMS);
  const bookB = makeBook("b2222222-2222-4222-8222-222222222222", "book_b", BOOK_B_PROBLEMS);
  const scaleIdsA = scaleEditedProblemIds(bookA);
  const scaleIdsB = scaleEditedProblemIds(bookB);
  const invalidDocument = parseSigmaDocument({
    ...createBlankDocument("invalid"),
    content: [paragraph("invalid_manual", [text("計画に含めない本文")])],
  });
  const invalidId = "c3333333-3333-4333-8333-333333333333";

  // Even after a valid operation, one invalid operation must reject the whole document.
  const invalidOperations = [
    { tool: "edit_text", input: { edit: { action: "update", blockId: "invalid_manual", text: "部分的に適用されてはいけない" } } },
    { tool: "edit_problem", input: { edit: { action: "update", targetId: "missing_problem", hints: ["x"] } } },
  ];

  const outputDir = path.join(directory, "plan");
  const library = fakeLibrary(new Map([
    [bookA.fileId, bookA.document],
    [bookB.fileId, bookB.document],
    [invalidId, invalidDocument],
  ]));
  const plan = await planBatch(library, {
    documents: [
      {
        fileId: bookA.fileId,
        expectedRevision: REVISION,
        operations: [
          policyMoveOperation(bookA),
          unsetReferenceOperation(bookA),
          changePaddingOperation(bookA),
          ...scaleHintOperations(bookA),
        ],
      },
      {
        fileId: bookB.fileId,
        expectedRevision: REVISION,
        operations: [
          policyMoveOperation(bookB),
          ...scaleHintOperations(bookB),
        ],
      },
      {
        fileId: invalidId,
        expectedRevision: REVISION,
        operations: invalidOperations,
      },
    ],
  }, outputDir);

  expect(plan.excluded).toEqual([
    expect.objectContaining({ fileId: invalidId, reason: "INVALID_OPERATION" }),
  ]);
  expect(plan.status).toEqual({
    [bookA.fileId]: "planned",
    [bookB.fileId]: "planned",
    [invalidId]: "excluded",
  });
  expect(plan.targets.map((target) => target.fileId)).toEqual([bookA.fileId, bookB.fileId]);
  expect(plan.diff.map((item) => item.fileId)).toEqual([bookA.fileId, bookB.fileId]);

  const manifest = JSON.parse(await readFile(plan.manifestFile, "utf8")) as {
    documents: Array<{ fileId: string; baseRevision: number; beforeHash: string; afterHash: string; draftFile: string }>;
    excluded: unknown[];
  };
  expect(manifest.documents.map((entry) => entry.fileId)).toEqual([bookA.fileId, bookB.fileId]);
  expect((await readdir(outputDir)).filter((name) => name.startsWith("draft-"))).toHaveLength(2);
  // The invalid document is only recorded as excluded (with its reason), never planned or drafted.
  expect(JSON.stringify(manifest.documents)).not.toContain(invalidId);
  expect(manifest.excluded).toEqual([expect.objectContaining({ fileId: invalidId, reason: "INVALID_OPERATION" })]);
  expect(JSON.stringify(manifest.excluded)).not.toContain("draftFile");

  const originals = new Map<string, SigmaDocument>([
    [bookA.fileId, bookA.document],
    [bookB.fileId, bookB.document],
  ]);
  const applied = new Map<string, SigmaDocument>();
  for (const entry of manifest.documents) {
    const before = originals.get(entry.fileId);
    if (!before) throw new Error(`missing original document: ${entry.fileId}`);
    expect(entry.baseRevision).toBe(REVISION);
    expect(sigmaDocumentContentFingerprint(before)).toBe(entry.beforeHash);
    const draft = CliDraftFileSchema.parse(JSON.parse(await readFile(entry.draftFile, "utf8")));
    expect(draft.fileId).toBe(entry.fileId);
    expect(draft.baseRevision).toBe(REVISION);
    const replayed = applyCliDraftToDocument(before, draft.draft);
    const reread = parseSigmaDocument(JSON.parse(JSON.stringify(replayed)));
    expect(sigmaDocumentContentFingerprint(reread)).toBe(entry.afterHash);
    applied.set(entry.fileId, reread);
  }

  const afterA = applied.get(bookA.fileId);
  const afterB = applied.get(bookB.fileId);
  if (!afterA || !afterB) throw new Error("missing applied documents");

  expect(problemIds(bookA.document)).toHaveLength(BOOK_A_PROBLEMS);
  expect(problemIds(bookB.document)).toHaveLength(BOOK_B_PROBLEMS);
  expect(problemIds(bookA.document).length + problemIds(bookB.document).length).toBeGreaterThan(200);
  expect(problemIds(afterA)).toEqual(problemIds(bookA.document));
  expect(problemIds(afterB)).toEqual(problemIds(bookB.document));

  const lastA = problemIds(bookA.document).at(-1);
  if (!lastA) throw new Error("book A needs problems");
  expect(problemById(afterA, lastA)).toEqual(problemById(bookA.document, lastA));

  expect(scaleIdsA).toHaveLength(SCALE_EDITS_PER_BOOK);
  expect(scaleIdsB).toHaveLength(SCALE_EDITS_PER_BOOK);
  expect(scaleIdsA.length + scaleIdsB.length).toBe(SCALE_EDITS_PER_BOOK * 2);

  for (const [after, before, scaleIds] of [
    [afterA, bookA, scaleIdsA],
    [afterB, bookB, scaleIdsB],
  ] as const) {
    for (const problemId of scaleIds) {
      const index = Number(problemId.slice(problemId.lastIndexOf("_") + 1));
      const beforeProblem = problemById(before.document, problemId);
      const afterProblem = problemById(after, problemId);
      expect({ ...afterProblem, hints: beforeProblem.hints }).toEqual(beforeProblem);
      expect(afterProblem.hints).toHaveLength(1);
      expect(areaText(afterProblem.hints)).toBe(scaleHintText(index));
      const promptMath = afterProblem.prompt.flatMap((block) =>
        block.type === "paragraph"
          ? block.children.filter((child) => child.type === "mathInline")
          : []);
      expect(promptMath).toHaveLength(1);
      expect(promptMath[0]).toMatchObject({
        type: "mathInline",
        id: `${problemId}_math`,
        tex: `x^2-${index}=0`,
        display: "inline",
        semanticRole: "expression",
      });
    }
  }

  const changedA = new Set([bookA.policyProblemId, bookA.paddingProblemId, ...scaleIdsA]);
  const changedB = new Set([bookB.policyProblemId, ...scaleIdsB]);
  for (const [after, before, changed] of [
    [afterA, bookA, changedA],
    [afterB, bookB, changedB],
  ] as const) {
    for (const problemId of problemIds(before.document)) {
      if (changed.has(problemId)) continue;
      expect(problemById(after, problemId)).toEqual(problemById(before.document, problemId));
    }
  }

  const beforeManualA = manualById(bookA.document, bookA.manualId);
  const afterManualA = manualById(afterA, bookA.manualId);
  expect(inlineText(afterManualA.children)).toBe(inlineText(beforeManualA.children));
  expect(referencesIn(beforeManualA.children)).toEqual([IRON_RULE_A, IRON_RULE_B]);
  expect(referencesIn(afterManualA.children)).toEqual([IRON_RULE_B]);
  expect(manualById(afterA, bookA.untouchedManualId)).toEqual(manualById(bookA.document, bookA.untouchedManualId));
  expect(manualById(afterB, bookB.manualId)).toEqual(manualById(bookB.document, bookB.manualId));

  expect(bookA.document.pageLayout?.overlay?.overlaySnapshot?.shapes).toHaveLength(2);
  expect(bookB.document.pageLayout?.overlay?.overlaySnapshot?.shapes).toHaveLength(2);
  expect(afterA.pageLayout?.overlay?.overlaySnapshot).toEqual(bookA.document.pageLayout?.overlay?.overlaySnapshot);
  expect(afterB.pageLayout?.overlay?.overlaySnapshot).toEqual(bookB.document.pageLayout?.overlay?.overlaySnapshot);

  for (const [after, before, problemId] of [
    [afterA, bookA, bookA.policyProblemId],
    [afterB, bookB, bookB.policyProblemId],
  ] as const) {
    const moved = problemById(after, problemId);
    expect(areaText(moved.hints)).toContain(POLICY_TEXT);
    expect(areaText(moved.solution)).not.toContain(POLICY_TEXT);
    expect(areaText(moved.solution)).toContain(SOLUTION_TEXT);
    expect(moved.prompt).toEqual(problemById(before.document, problemId).prompt);
    expect(problemById(before.document, problemId).solution).toHaveLength(2);
  }

  const padded = problemById(afterA, bookA.paddingProblemId);
  const beforePadded = problemById(bookA.document, bookA.paddingProblemId);
  expect(padded.id).toBe(beforePadded.id);
  expect(padded.areaLayout?.prompt?.paddingPx).toEqual(NEW_PADDING);
  expect(padded.prompt).toEqual(beforePadded.prompt);
  expect(padded.solution).toEqual(beforePadded.solution);
}, 60_000);
