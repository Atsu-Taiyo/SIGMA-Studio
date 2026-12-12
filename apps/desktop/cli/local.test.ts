import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImportSources, publishPortableDocument } from "../electron/portable-document";
import { runSigma } from "./sigma";
import { readSkill } from "./skill";
import { reservedBlocks } from "./pdf-export";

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

it("accepts the bundled skill's first problem on a new document", async () => {
  const start = (await readSkill()).split("## 手元の .sigma")[0];
  const args = (command: string) => start.split("node sigma.cjs local " + command + " ")[1].split("`")[0]
    .split(" ").map(value => /^(lesson.sigma|input.json)$/.test(value) ? path.join(directory, value) : value);
  const created = await local("create", ...args("create"));
  const expectedRevision = (created!.output as { data: { file: { revision: number } } }).data.file.revision;
  const input = JSON.parse(start.split("```json")[1].split("```")[0]);
  await writeFile(path.join(directory, "input.json"), JSON.stringify({ ...input, expectedRevision }));
  const result = await local("call", ...args("call"));
  expect(result).toMatchObject({ output: { ok: true } });
  const saved = await readFile(path.join(directory, "lesson.sigma"), "utf8");
  expect(saved).toContain("両辺から 2");
  const doc = JSON.parse(saved);
  doc.content.push({ id: "p_extra", type: "paragraph", children: [{ type: "text", text: "" }] });
  expect(reservedBlocks(doc)).toEqual([doc.content[0].id, doc.content[2].id]);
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
  doc.content = [{ type: "paragraph", id: "p1", children: [{ type: "mathInline", id: "m1", tex: "\\nCr{5}{2}", display: "inline" }] }];
  for (const value of ["{", "{}", JSON.stringify(doc)]) {
    await writeFile(file, value);
    expect(await local("check", file)).toMatchObject({ exitCode: 1, output: { data: { issues: expect.any(Array) } } });
    expect(await readFile(file, "utf8")).toBe(value);
  }
});

it("reports local persistence and validates a raster attachment before writing it", async () => {
  const tools = await local("tools", "edit_text");
  expect(tools).toMatchObject({ output: { nextAction: expect.stringContaining("local call") } });
  expect((tools!.output as { tool: { inputSchema: { required: string[] } } }).tool.inputSchema.required).not.toContain("fileId");
  const png = path.join(directory, "image.png");
  const changed = await insert();
  revision = (changed!.output as { data: { revision: number } }).data.revision;
  const before = await readFile(file, "utf8");
  const targetId = JSON.parse(before).content[0].id;
  const attach = () => local("image", file, png, "--revision", String(revision), "--input", JSON.stringify({ targetId, w: 80, h: 80 }));
  await writeFile(png, "bad");
  await expect(attach()).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file, "utf8")).toBe(before);
  await writeFile(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvprgAAAABJRU5ErkJggg==", "base64"));
  expect(await attach()).toMatchObject({ output: { ok: true } });
  expect(await readFile(file, "utf8")).toContain("data:image/png;base64,");
});
