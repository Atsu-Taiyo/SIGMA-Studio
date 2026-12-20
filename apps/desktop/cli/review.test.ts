import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { nextReviewRound, reviewBaseline, saveReviewRound, sheetGrid } from "./review";
import { runSigma } from "./sigma";

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), "sigma-review-")); });
afterEach(() => rm(directory, { recursive: true, force: true }));

it("compares each round with the last one that finished", async () => {
  const root = path.join(directory, "review");
  const document = createBlankDocument("教材");
  const first = await nextReviewRound(root, document.docId, "教材");
  expect(first).toEqual({ round: 1, directory: path.join(root, "round-1") });
  expect(reviewBaseline(first, 5)).toBeUndefined();
  await saveReviewRound(first, document, 5, "教材");
  expect((await stat(path.join(first.directory, "material.json"))).mode & 0o777).toBe(0o600);
  // A round that failed left images but no material.
  await mkdir(path.join(root, "round-2"));
  const third = await nextReviewRound(root, document.docId, "教材");
  expect(third).toMatchObject({ round: 3, previous: { round: 1, revision: 5 } });
  expect(reviewBaseline(third, 9)).toMatchObject({ revision: 5, afterRevision: 9, document: { docId: document.docId } });
  // A script that creates the file again each time keeps its title, not its ID.
  expect(await nextReviewRound(root, "made again", "教材")).toMatchObject({ round: 3, previous: { round: 1, recreated: true } });
  await expect(nextReviewRound(root, "another", "別の教材")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await writeFile(path.join(first.directory, "material.json"), "{");
  await expect(nextReviewRound(root, document.docId, "教材")).rejects.toMatchObject({ code: "INVALID_INPUT" });
});

it("does not mix its rounds into a folder holding something else", async () => {
  await writeFile(path.join(directory, "page-1.png"), "");
  await expect(nextReviewRound(directory, "doc")).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
});

it("refuses a command that is not a review, or one combined with another output", async () => {
  const review = ["--review", path.join(directory, "review")];
  for (const args of [
    ["local", "check", "a.sigma", ...review], ["pdf", "file", "a.pdf", ...review],
    ["local", "preview", "a.sigma", ...review, "--png-dir", "pages"], ["preview", "draft.json", ...review, "--inspect"],
    ["local", "preview", "a.sigma", ...review, "--compare-with", "b.sigma"], ["local", "preview", "a.sigma", "--review", " "],
  ]) expect(await runSigma(args), args.join(" ")).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT" } } });
});

it("keeps every page of a long material on the sheet", () => {
  expect([1, 4, 5, 13].map(count => sheetGrid(count).columns)).toEqual([1, 4, 4, 6]);
});
