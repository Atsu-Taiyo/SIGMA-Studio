import { mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderDocumentPreview, stagePdf, writePngPages } from "./pdf-export";
import { runSigma } from "./sigma";

let directory: string;
let pdfPath: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-pdf-publication-"));
  pdfPath = path.join(directory, "approved.pdf");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it("refuses an occupied PDF name before loading the material, even with page images requested", async () => {
  await writeFile(pdfPath, "approved");
  const load = vi.fn(async (): Promise<never> => { throw new Error("unexpected load"); });
  await expect(renderDocumentPreview({ pdfPath, pngDir: path.join(directory, "pages"), noClobber: true, locale: "ja", load }))
    .rejects.toMatchObject({ code: "ALREADY_EXISTS", nextAction: expect.stringContaining("--overwrite") });
  expect(load).not.toHaveBeenCalled();
  expect(await readFile(pdfPath, "utf8")).toBe("approved");
  expect(await readdir(directory)).toEqual(["approved.pdf"]);
});

it.skipIf(process.platform === "win32")("preserves a dangling symlink in no-clobber mode", async () => {
  await symlink("missing.pdf", pdfPath);
  const load = async (): Promise<never> => { throw new Error("unexpected load"); };
  await expect(renderDocumentPreview({ pdfPath, noClobber: true, locale: "ja", load }))
    .rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  expect(await readlink(pdfPath)).toBe("missing.pdf");
});

it("publishes only one complete PDF when two no-clobber writers have already staged their bytes", async () => {
  const contents = [Buffer.alloc(16384, 1), Buffer.alloc(32768, 2)];
  const stages = await Promise.all(contents.map(bytes => stagePdf(pdfPath, bytes, true)));
  try {
    const results = await Promise.allSettled(stages.map(stage => stage.commit()));
    const winner = results.findIndex(result => result.status === "fulfilled");
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[1 - winner]).toMatchObject({ status: "rejected", reason: { code: "ALREADY_EXISTS" } });
    expect((await readFile(pdfPath)).equals(contents[winner]!)).toBe(true);
  } finally {
    await Promise.all(stages.map(stage => stage.discard()));
  }
  const replace = await stagePdf(pdfPath, Buffer.from("replacement"));
  try { await replace.commit(); } finally { await replace.discard(); }
  expect(await readFile(pdfPath, "utf8")).toBe("replacement");
  expect(await readdir(directory)).toEqual(["approved.pdf"]);
});

it("rolls back just this run's page images if another PDF arrives before publication", async () => {
  const stage = await stagePdf(pdfPath, Buffer.from("teacher"), true);
  try {
    const pages = path.join(directory, "pages");
    await expect(writePngPages(pages, 1, async () => {
      await writeFile(pdfPath, "student");
      return Buffer.from("teacher PNG");
    }, stage.commit)).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  } finally { await stage.discard(); }
  expect(await readFile(pdfPath, "utf8")).toBe("student");
  expect(await readdir(directory)).toEqual(["approved.pdf"]);
});

it("does not silently ignore conflicting or misplaced PDF flags", async () => {
  for (const args of [
    ["pdf", "id", pdfPath, "--no-clobber", "--overwrite"],
    ["local", "preview", "lesson.sigma", "--png-dir", "pages", "--no-clobber"],
    ["local", "read", "lesson.sigma", "--overwrite"],
  ]) {
    expect(await runSigma(args)).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT" } } });
  }
});
