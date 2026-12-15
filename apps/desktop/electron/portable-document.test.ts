import { renameSync } from "node:fs";
import { mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { futureFigureDocument } from "../tests/helpers/future-figure";
import * as locks from "./file-lock-native";
import * as cliSpawn from "./cli-spawn";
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

it("never replaces unknown figures when the original is selected for Save As", async () => {
  const raw = JSON.stringify(futureFigureDocument());
  await writeFile(file, raw);
  await expect(exportPortableDocument(file, "copy")).rejects.toThrow(/図|figure/);
  expect(await readFile(file, "utf8")).toBe(raw);
  const copy = path.join(directory, "copy.sigma");
  await exportPortableDocument(copy, "copy");
  expect(await readFile(copy, "utf8")).toBe("copy");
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

it("rejects an identical replacement during desktop export without locks", async () => {
  const replacement = path.join(directory, "sync.sigma");
  await writeFile(replacement, "initial");
  vi.spyOn(locks, "tryLockFileDescriptor").mockImplementationOnce(unsupported);
  const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const handle = await real.open(...args);
    // Replace after the writer checked the original's link count.
    const info = await handle.stat({ bigint: true });
    vi.spyOn(handle, "stat").mockImplementationOnce(async () => {
      renameSync(replacement, file);
      return info;
    });
    return handle;
  });
  await expect(exportPortableDocument(file, "must not be written")).rejects.toThrow();
  expect(String(await readFile(file))).toBe("initial");
  expect(await readdir(directory)).toEqual(["sample.sigma"]);
});

it("checks interruption immediately before replacing an existing document", async () => {
  const controller = new AbortController();
  vi.mocked(attributes.listAttrs).mockImplementationOnce(async () => {
    controller.abort(new Error("stopped"));
    return [];
  });
  await expect(publishPortableDocument(file, "new", Buffer.from("initial"), false, controller.signal)).rejects.toThrow("stopped");
  expect(String(await readFile(file))).toBe("initial");
  expect(await readdir(directory)).toEqual(["sample.sigma"]);
});

it.skipIf(process.platform !== "darwin")("stops the metadata copier and waits for it to close", async () => {
  const controller = new AbortController();
  const launch = cliSpawn.spawnCliProcess;
  let closed = false;
  vi.spyOn(cliSpawn, "spawnCliProcess").mockImplementationOnce((bin, _args, options) => {
    expect(bin).toBe("/bin/cp");
    const child = launch("/bin/sleep", ["10"], options);
    child.once("close", () => { closed = true; });
    child.once("spawn", () => controller.abort(new Error("stopped")));
    return child;
  });
  await expect(publishPortableDocument(file, "new", Buffer.from("initial"), false, controller.signal)).rejects.toThrow("stopped");
  expect(closed).toBe(true);
  expect(String(await readFile(file))).toBe("initial");
  expect(await readdir(directory)).toEqual(["sample.sigma"]);
});

it("does not remove the public name when creation without hard links is interrupted", async () => {
  const controller = new AbortController();
  const dest = path.join(directory, "new.sigma");
  const { link } = await import("node:fs/promises");
  const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(link).mockImplementationOnce(unsupported);
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const handle = await real.open(...args);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await sync();
      controller.abort(new Error("stopped"));
    };
    return handle;
  });
  await expect(publishPortableDocument(dest, "new", undefined, false, controller.signal)).rejects.toThrow("stopped");
  expect((await readdir(directory)).sort()).toEqual(["new.sigma", "sample.sigma"]);
  expect(String(await readFile(dest))).toBe("new");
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
