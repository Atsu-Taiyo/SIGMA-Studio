import { copyFile, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { localCreationTime } from "./local-created-at";
import { runSigma } from "./sigma";

let directory: string;
const first = "2026-01-02T03:04:05.006Z";
const unknown = { createdAt: new Date(0).toISOString(), createdAtSource: "unknown" };

async function info(...args: string[]) {
  const result = await runSigma(["local", ...args]);
  expect(result?.output).toMatchObject({ ok: true, data: { file: { revision: expect.any(Number) } } });
  return (result!.output as { data: { file: {
    revision: number; fileId: string; docId: string; createdAt: string; createdAtSource: string; updatedAt: string;
  } } }).data.file;
}

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-time-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(first));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it("keeps the original instant through separate reads, a layout change and a problem edit", async () => {
  const file = path.join(directory, "lesson.sigma");
  const original = await info("create", file);
  expect(original).toMatchObject({ createdAtSource: "local-id", createdAt: first, updatedAt: first });
  expect(await info("read", file, "--full")).toMatchObject(original);
  let previous = original;
  const edits = [
    ["update_page_layout", { orientation: "landscape" }, "2026-01-02T03:04:10.007Z"],
    ["edit_problem", { edit: { action: "create", targetId: "END_OF_DOCUMENT", prompt: ["問"], solution: ["解"] } }, "2026-01-02T03:04:17.008Z"],
  ] as const;
  for (const [tool, input, updatedAt] of edits) {
    vi.setSystemTime(new Date(updatedAt));
    const next = await info("call", file, tool, "--input", JSON.stringify({ ...input, expectedRevision: previous.revision }));
    expect(next).toMatchObject({ docId: original.docId, createdAtSource: "local-id", createdAt: first, updatedAt });
    expect(next.revision).not.toBe(previous.revision);
    expect(await info("read", file, "--full")).toMatchObject(next);
    previous = next;
  }
});

it("identifies one document across paths but distinguishes two creations at the same millisecond", async () => {
  const local = (name: string) => path.join(directory, name + ".sigma");
  const source = local("source"), moved = local("moved"), copy = local("copy"), imported = local("imported");
  const { docId, revision, fileId } = await info("create", source);
  expect((await info("create", local("other"))).docId).not.toBe(docId);
  vi.setSystemTime(new Date("2026-02-12T00:24:59.001Z"));
  await rename(source, moved);
  await copyFile(moved, copy);
  await info("create", imported, "--input-file", moved);
  for (const file of [moved, copy, imported]) {
    const metadata = await info("read", file, "--full");
    expect(metadata).toMatchObject({ docId, createdAt: first, updatedAt: first, createdAtSource: "local-id" });
    expect(metadata.fileId).not.toBe(fileId);
    expect(metadata.revision).not.toBe(revision);
  }
});

it("never converts an old file's modification, import or filesystem date into a creation date", async () => {
  const file = path.join(directory, "old.sigma");
  const document = createBlankDocument("旧教材");
  document.metadata.source = { importedAt: "2025-02-01T00:00:00.000Z" };
  const original = JSON.stringify(document);
  await writeFile(file, original);
  const old = await info("read", file, "--full");
  expect(old).toMatchObject({ ...unknown, docId: document.docId, updatedAt: first });
  expect(await readFile(file, "utf8")).toBe(original);
  const copy = path.join(directory, "imported.sigma");
  expect(await info("create", copy, "--input-file", file)).toMatchObject({ ...unknown, docId: document.docId });
  vi.setSystemTime(new Date("2026-02-12T00:24:59.001Z"));
  await info("call", file, "update_page_layout", "--input", JSON.stringify({ orientation: "landscape", expectedRevision: old.revision }));
  expect(await info("read", file)).toMatchObject({ ...unknown, docId: document.docId, updatedAt: "2026-02-12T00:24:59.001Z" });
});

it("recognizes only the reserved local namespace, version and variant", () => {
  // RFC 9562 Appendix A.6 test vector, in the out-of-band local namespace.
  const id = "017f22e2-79b0-7cc3-98c4-dc0c0c07398f";
  expect(localCreationTime("doc_local_" + id)).toEqual({ createdAt: "2022-02-22T19:22:22.000Z", createdAtSource: "local-id" });
  for (const foreign of ["doc_" + id, "doc_local_" + id.replace("-7cc3", "-4cc3"),
    "doc_local_" + id.replace("-98c4", "-08c4"), "doc_local_" + id + "x"]) {
    expect(localCreationTime(foreign)).toEqual(unknown);
  }
});
