import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";

let root: string;
let file: string;
const local = (...args: string[]) => runSigma(["local", ...args]);

async function createShapedDocument() {
  const created = await local("create", file, "--title", "整理");
  expect(created).toMatchObject({ output: { ok: true } });
  const inspected = await local("read", file, "--full");
  const revision = Number(/"revision":(\d+)/.exec(JSON.stringify(inspected!.output))![1]);
  const document = JSON.parse(await readFile(file, "utf8"));
  const inserted = await local("call", file, "insert_shape", "--input", JSON.stringify({
    expectedRevision: revision, targetId: document.content[0].id, kind: "text", text: "整理の印", x: 100, y: 100,
  }), "--yes");
  expect(inserted?.output).toMatchObject({ ok: true });
  const shaped = JSON.parse(await readFile(file, "utf8"));
  expect(shaped.pageLayout.overlay.overlaySnapshot.shapes.length).toBeGreaterThan(0);
}

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  root = await mkdtemp(path.join(os.tmpdir(), "sigma-organize-cli-"));
  file = path.join(root, "教材.sigma");
  await createShapedDocument();
});

afterEach(async () => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("routes mkdir, copy, move and rename through runSigma and reads the organized .sigma", async () => {
  const original = await readFile(file);
  expect(await local("organize", root, "mkdir", "lessons", "--dry-run")).toMatchObject({
    output: { ok: true, data: {
      action: "mkdir", dryRun: true, applied: false,
      entries: [{ action: "mkdir", kind: "directory", before: null, after: "lessons" }],
    } },
  });
  await expect(stat(path.join(root, "lessons"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await local("organize", root, "mkdir", "lessons")).toMatchObject({
    output: { ok: true, data: { action: "mkdir", dryRun: false, applied: true } },
  });
  expect((await stat(path.join(root, "lessons"))).isDirectory()).toBe(true);

  const copy = path.join(root, "lessons", "写し.sigma");
  expect(await local("organize", root, "copy", "教材.sigma", "lessons/写し.sigma", "--dry-run")).toMatchObject({
    output: { ok: true, data: {
      action: "copy", dryRun: true, applied: false, collisions: [],
      entries: [{ action: "copy", kind: "file", before: "教材.sigma", after: "lessons/写し.sigma" }],
    } },
  });
  await expect(stat(copy)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(file)).toEqual(original);

  expect(await local("organize", root, "copy", "教材.sigma", "lessons/写し.sigma")).toMatchObject({
    output: { ok: true, data: { action: "copy", dryRun: false, applied: true } },
  });
  expect(await readFile(copy)).toEqual(original);
  expect(await readFile(file)).toEqual(original);
  const copiedRead = await local("read", copy, "--full");
  expect(copiedRead?.output).toMatchObject({ ok: true });
  expect(JSON.stringify(copiedRead?.output)).toContain("整理の印");

  const moved = path.join(root, "lessons", "移動.sigma");
  expect(await local("organize", root, "move", "lessons/写し.sigma", "lessons/移動.sigma")).toMatchObject({
    output: { ok: true, data: {
      action: "move", dryRun: false, applied: true,
      entries: [{ action: "move", kind: "file", before: "lessons/写し.sigma", after: "lessons/移動.sigma" }],
    } },
  });
  await expect(stat(copy)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(moved)).toEqual(original);
  const movedRead = await local("read", moved, "--full");
  expect(movedRead?.output).toMatchObject({ ok: true });
  expect(JSON.stringify(movedRead?.output)).toContain("整理の印");

  const renamed = path.join(root, "lessons", "改名.sigma");
  expect(await local("organize", root, "rename", "lessons/移動.sigma", "lessons/改名.sigma")).toMatchObject({
    output: { ok: true, data: { action: "rename", dryRun: false, applied: true } },
  });
  expect(await readFile(renamed)).toEqual(original);
  expect(await readFile(file)).toEqual(original);

  expect(await local("list", root, "--recursive")).toMatchObject({ output: { ok: true, data: { count: 2 } } });
  expect(await local("search", root, "整理", "--recursive")).toMatchObject({ output: { ok: true, data: { count: expect.any(Number) } } });
});

it("requires --yes for delete and preserves bytes during dry-run and confirmation", async () => {
  const original = await readFile(file);
  expect(await local("organize", root, "delete", "教材.sigma")).toMatchObject({
    output: { ok: true, data: {
      action: "delete", dryRun: true, applied: false, requiresYes: true,
      entries: [{ action: "delete", kind: "file", before: "教材.sigma", after: null }],
      counts: { files: 1, directories: 0, total: 1 },
    } },
  });
  expect(await readFile(file)).toEqual(original);

  expect(await local("organize", root, "delete", "教材.sigma", "--dry-run", "--yes")).toMatchObject({
    output: { ok: true, data: { action: "delete", dryRun: true, applied: false } },
  });
  expect(await readFile(file)).toEqual(original);

  expect(await local("organize", root, "delete", "教材.sigma", "--yes")).toMatchObject({
    output: { ok: true, data: { action: "delete", dryRun: false, applied: true } },
  });
  await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects extraneous flags and extra arguments without changing the file", async () => {
  const original = await readFile(file);
  for (const args of [
    ["copy", "教材.sigma", "写し.sigma", "--recursive"],
    ["copy", "教材.sigma", "写し.sigma", "--scope", "all"],
    ["delete", "教材.sigma", "--allow-loss"],
    ["delete", "教材.sigma", "--revision", "1"],
    ["delete", "教材.sigma", "--output-profile", "teacher"],
  ]) {
    await expect(local("organize", root, ...args)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  }
  await expect(local("organize", root, "copy", "教材.sigma", "写し.sigma", "extra")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(stat(path.join(root, "写し.sigma"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(file)).toEqual(original);
});
