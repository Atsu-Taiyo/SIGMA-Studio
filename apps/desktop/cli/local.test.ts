import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImportSources, publishPortableDocument } from "../electron/portable-document";
import { runSigma } from "./sigma";

let directory: string;
let file: string;
let revision: number;
const local = (...args: string[]) => runSigma(["local", ...args]);
const insert = (...flags: string[]) => local("call", file, "insert_content", "--input", JSON.stringify({
  expectedRevision: revision, targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown: "追記 $x^2$" },
}), ...flags);

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-test-"));
  file = path.join(directory, "教材.sigma");
  const result = await local("create", file, "--title", "検査");
  revision = (result!.output as { data: { file: { revision: number } } }).data.file.revision;
});
afterEach(async () => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("runs the public MCP tools offline, writes once, reloads and refuses stale edits", async () => {
  expect(await local("tools", "insert_graph3d")).toMatchObject({ output: { tool: { name: "insert_graph3d" } } });
  const before = await readFile(file, "utf8");
  expect(await insert("--dry-run")).toMatchObject({ output: { ok: true, data: { draft: expect.any(Object) } } });
  expect(await readFile(file, "utf8")).toBe(before);
  expect(await insert()).toMatchObject({ output: { ok: true, data: { revision: expect.any(Number) } } });
  const saved = await readFile(file, "utf8");
  expect(saved).toContain("追記");
  expect(JSON.stringify(await local("read", file, "--full"))).toContain("追記");
  expect(await local("check", file)).toMatchObject({ output: { ok: true } });
  expect(await insert()).toMatchObject({ exitCode: 1, output: { error: { code: "REVISION_MISMATCH" } } });
  expect(await readFile(file, "utf8")).toBe(saved);
});

it("refuses replacement, changed bytes and symbolic links and cleans its stage", async () => {
  const before = await readFile(file);
  await expect(local("create", file)).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  await expect(publishPortableDocument(file, "x", Buffer.from("old"))).rejects.toThrow();
  await symlink(file, path.join(directory, "link.sigma"));
  await expect(local("read", path.join(directory, "link.sigma"))).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file)).toEqual(before);
  expect(await readdir(directory)).toHaveLength(2);
});

it.skipIf(process.platform === "win32")("protects a source imported by an open desktop window", async () => {
  const sources = new ImportSources();
  const bytes = await sources.read(file);
  try {
    expect(await insert()).toMatchObject({ exitCode: 1, output: { error: { code: "LOCAL_CONFLICT" } } });
    expect(await readFile(file)).toEqual(bytes);
  } finally {
    await sources.close();
  }
  expect(await insert()).toMatchObject({ output: { ok: true } });
});

it("returns issues for invalid JSON, schema and undrawable TeX", async () => {
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.content[0].children = [{ type: "math", id: "m1", tex: "\\nCr{5}{2}" }];
  for (const value of ["{", "{}", JSON.stringify(doc)]) {
    await writeFile(file, value);
    expect(await local("check", file)).toMatchObject({ exitCode: 1, output: { data: { issues: expect.any(Array) } } });
    expect(await readFile(file, "utf8")).toBe(value);
  }
});
