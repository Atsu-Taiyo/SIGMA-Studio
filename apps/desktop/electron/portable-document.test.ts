import { mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as locks from "./file-lock-native";
import { exportPortableDocument, ImportSources, publishPortableDocument } from "./portable-document";
import * as attributes from "fs-native-extensions";
vi.mock("fs-native-extensions", { spy: true });

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), link: vi.fn(fs.link) };
});

let directory: string;
let file: string;
const unsupported = () => { throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" }); };

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-portable-"));
  file = path.join(directory, "sample.sigma");
  await writeFile(file, "initial");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await rm(directory, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")("releases every imported source even with more than 256 documents", async () => {
  const sources = new ImportSources();
  try {
    for (let i = 0; i < 260; i++) {
      const name = path.join(directory, i + ".sigma");
      await writeFile(name, "data");
      expect(String(await sources.read(name))).toBe("data");
      const handle = await vi.mocked(open).mock.results.at(-1)!.value;
      expect(handle.fd).toBe(-1);
    }
    await expect(sources.read(path.join(directory, "absent.sigma"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await sources.close();
  }
}, 30000);

it.skipIf(process.platform === "win32")("imports on a volume with no locks and distinguishes a busy writer", async () => {
  const lock = vi.spyOn(locks, "tryLockFileDescriptor").mockImplementationOnce(unsupported).mockReturnValueOnce(false);
  const sources = new ImportSources();
  try {
    expect(String(await sources.read(file))).toBe("initial");
    await expect(sources.read(file)).rejects.toThrow();
    expect(lock).toHaveBeenCalledTimes(2);
  } finally {
    await sources.close();
  }
});

it("creates without replacing an existing file when hard links are unavailable", async () => {
  const { link } = await import("node:fs/promises");
  vi.mocked(link).mockImplementationOnce(unsupported).mockImplementationOnce(unsupported);
  const target = path.join(directory, "new.sigma");
  await publishPortableDocument(target, "created");
  expect(String(await readFile(target))).toBe("created");
  await expect(publishPortableDocument(file, "collision")).rejects.toMatchObject({ code: "EEXIST" });
  expect(String(await readFile(file))).toBe("initial");
  expect(await readdir(directory)).toHaveLength(2);
});

it("allows only the desktop to export without locks", async () => {
  vi.spyOn(locks, "tryLockFileDescriptor").mockImplementation(unsupported);
  await expect(publishPortableDocument(file, "cli", Buffer.from("initial"))).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(String(await readFile(file))).toBe("initial");
  await exportPortableDocument(file, "app");
  expect(String(await readFile(file))).toBe("app");
});

it("keeps the original intact if attributes cannot be copied", async () => {
  vi.mocked(attributes.listAttrs).mockRejectedValueOnce(new Error("attributes"));
  await expect(publishPortableDocument(file, "new", Buffer.from("initial"))).rejects.toThrow("attributes");
  expect(String(await readFile(file))).toBe("initial");
  expect(await readdir(directory)).toEqual(["sample.sigma"]);
});

it("prevents overlapping exports from replacing the first save", async () => {
  const results = await Promise.allSettled([
    publishPortableDocument(file, "cli", Buffer.from("initial")),
    publishPortableDocument(file, "app", Buffer.from("initial"), true),
  ]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(String(await readFile(file))).toBe(results[0].status === "fulfilled" ? "cli" : "app");
});
