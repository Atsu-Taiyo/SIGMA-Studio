import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";

let directory: string;

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-many-"));
});

afterEach(async () => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("returns every matching material beyond the library search cap", async () => {
  for (let index = 0; index < 25; index += 1) {
    const created = await runSigma(["local", "create", path.join(directory, `教材${String(index).padStart(2, "0")}.sigma`), "--title", `教材${index}`]);
    expect(created).toMatchObject({ output: { ok: true } });
  }
  const result = await runSigma(["local", "search", directory, "教材"]);
  expect(result).toMatchObject({ output: { ok: true, data: {
    count: 25,
    totalMatchingDocuments: 25,
    truncated: false,
    counts: { files: 25, matched: 25 },
  } } });
  const documents = (result!.output as { data: { documents: { relativePath: string }[] } }).data.documents;
  expect(documents).toHaveLength(25);
  expect(new Set(documents.map(document => document.relativePath)).size).toBe(25);
});
