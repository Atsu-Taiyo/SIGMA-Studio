import { expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { comparisonReport, pageDifference, pairPages, type PageTargets } from "./preview-diff";
import { runSigma } from "./sigma";

const box = { left: 20, top: 40, width: 60, height: 50 };
const targets = (...ids: string[]): PageTargets => ids.map(id => ({ id, ...box, problem: id.startsWith("problem") }));

it("aligns inserted and deleted sheets by stable problem/block IDs, excluding repeated running heads", () => {
  const pages = [
    targets("header", "problem-a", "a"),
    targets("header", "problem-b", "b"),
    targets("header", "problem-b", "b-continuation"),
    targets("header", "problem-c", "c"),
  ];
  const shorter = [pages[0], pages[1], pages[3]];
  const pairs = [
    { beforePage: 1, afterPage: 1 }, { beforePage: 2, afterPage: 2 },
    { beforePage: null, afterPage: 3 }, { beforePage: 3, afterPage: 4 },
  ];
  expect(pairPages(shorter, pages)).toEqual(pairs);
  expect(pairPages(pages, shorter)).toEqual(pairs.map(({ beforePage, afterPage }) => ({ beforePage: afterPage, afterPage: beforePage })));
  expect(pairPages([[], []], [[], [], []])).toEqual([...pairs.slice(0, 2), pairs[2]]);
});

it("limits IDs to intersecting targets on both sides and does not attach an image to unchanged pages", () => {
  const pair = { beforePage: 1, afterPage: 1 };
  const labels = [...targets("problem", "graph", "graph"), { ...targets("other")[0], left: 80 }];
  expect(pageDifference(pair, [box], labels, "image")).toEqual({
    ...pair, kind: "modified", regions: [{ ...box, targetIds: ["problem", "graph"] }], image: "image",
  });
  expect(pageDifference(pair, [], labels, "image")).toEqual({ ...pair, kind: "unchanged", regions: [] });
});

it("reports real revisions, changed conditions and stale draft rebasing without inventing a saved revision", () => {
  const document = createBlankDocument("教材");
  const after = structuredClone(document);
  after.outputProfiles.teacher = { showSolutions: !document.outputProfiles.teacher.showSolutions };
  const paper = { pageCount: 1, pageWidthMm: 210, pageHeightMm: 297 };
  const report = comparisonReport({ document, revision: 10, draftBaseRevision: 9 }, after, "teacher", paper,
    { ...paper, pageWidthMm: 182 }, true, []);
  expect(report.before).toEqual({ revision: 10, ...paper });
  expect(report.after).toEqual({ draftBaseRevision: 9, ...paper, pageWidthMm: 182 });
  expect(report.warnings).toEqual(["用紙寸法", "フォント", "表示設定", "現在の共有教材"].map(term => expect.stringContaining(term)));
  expect(comparisonReport({ document, revision: 2, afterRevision: 3 }, document, "student", paper, paper, false, []))
    .toMatchObject({ before: { revision: 2 }, after: { revision: 3 }, outputProfile: "student", warnings: [] });
});

it("rejects ambiguous comparisons before opening a material or attempting a shared edit", async () => {
  for (const args of [
    ["local", "preview", "a.sigma", "--compare-with", "base", "--png-dir", "diff"],
    ["local", "preview", "a.sigma", "--compare-with", "b.sigma", "--png-dir", "diff", "--compare-dir", "pages"],
    ["local", "preview", "a.sigma", "--compare-with", "b.sigma", "--png-dir", "diff", "--flow-width", "360"],
    ["preview", "draft.json", "--compare-with", "before.sigma", "--png-dir", "diff"],
    ["preview", "draft.json", "--compare-with", "base", "--pdf", "after.pdf"],
    ["call", "insert_content", "--compare-with", "base", "--png-dir", "diff"],
  ]) expect(await runSigma(args)).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT" } } });
});
