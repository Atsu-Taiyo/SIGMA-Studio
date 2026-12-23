import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";

/** The CLI and the local MCP tools read, edit and write SigmaDoc 2.1 without dropping what 2.1 adds. */
const fixture = new URL("../tests/fixtures/sigmadoc-2.1/ipad-note.sigma", import.meta.url);
let directory: string;
const local = (...args: string[]) => runSigma(["local", ...args]);
const revisionOf = async (file: string) =>
  ((await local("read", file))!.output as { data: { file: { revision: number } } }).data.file.revision;
const append = async (file: string, markdown: string) => local("call", file, "insert_content", "--input", JSON.stringify({
  expectedRevision: await revisionOf(file), targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown },
}));
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-21-test-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

it("edits an iPad note through the MCP tools and keeps its sections and ink", async () => {
  const file = path.join(directory, "ノート.sigma");
  await copyFile(fixture, file);
  const before = await readJson(file);
  expect(await local("check", file)).toMatchObject({ output: { ok: true } });
  expect(await append(file, "PC から追記 $x^2$")).toMatchObject({ output: { ok: true } });
  const after = await readJson(file);
  expect(JSON.stringify(after.content)).toContain("PC から追記");
  expect(after.version).toBe("2.1");
  const starts = (doc: { content: { type: string }[] }) => doc.content.filter((block) => block.type === "pageSection");
  expect(starts(after)).toEqual(starts(before));
  expect(after.pageLayout.background).toBe("lines");
  expect(after.pageLayout.overlay.overlaySnapshot.shapes).toEqual(before.pageLayout.overlay.overlaySnapshot.shapes);
  expect(after.ink).toEqual(before.ink);
});

it.each(["2.1", "2.2"])("saves %s template notes as 2.2 with ink intact", async version => {
  const file = path.join(directory, "用紙.sigma");
  const note = await readJson(fileURLPath(fixture));
  note.version = version;
  note.pageLayout.background = "staff";
  await writeFile(file, JSON.stringify(note));
  expect(await append(file, "追記")).toMatchObject({ output: { ok: true } });
  expect(await readJson(file)).toMatchObject({ version: "2.2", pageLayout: { background: "staff" }, ink: note.ink });
});

it("keeps a material it creates and edits at 2.0", async () => {
  const file = path.join(directory, "教材.sigma");
  await local("create", file, "--title", "検査");
  expect((await readJson(file)).version).toBe("2.0");
  expect(await append(file, "追記")).toMatchObject({ output: { ok: true } });
  expect((await readJson(file)).version).toBe("2.0");
});

it("says a newer app is needed for a later version, and leaves the file as it is", async () => {
  const file = path.join(directory, "新しい版.sigma");
  const bytes = JSON.stringify({ ...(await readJson(fileURLPath(fixture))), version: "2.3" });
  await writeFile(file, bytes);
  await expect(local("check", file)).rejects.toMatchObject({ code: "DOCUMENT_UNSUPPORTED", message: expect.stringContaining("新しい版") });
  await expect(append(file, "追記")).rejects.toMatchObject({ code: "DOCUMENT_UNSUPPORTED" });
  expect(await readFile(file, "utf8")).toBe(bytes);
});

function fileURLPath(url: URL): string {
  return decodeURIComponent(url.pathname);
}
