import { mkdir, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tryLockFileDescriptor } from "../electron/file-lock-native";
import { ImportSources } from "../electron/portable-document";
import { organizeLocal } from "./local-organize";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "sigma-organize-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const documentBytes = (title: string) => Buffer.from(JSON.stringify({
  metadata: { title },
  content: [{ id: "p1", type: "paragraph", children: [{ type: "text", text: title }] }],
  pageLayout: { overlay: { overlaySnapshot: { shapes: [{ id: "s1", type: "image" }], assets: { a1: { props: { src: "data:image/png;base64,AAAA" } } } } } },
}, null, 2) + "\n");

it("previews and copies a .sigma file byte for byte without touching the original", async () => {
  const bytes = documentBytes("二次関数");
  await writeFile(path.join(root, "lesson.sigma"), bytes);
  const preview = await organizeLocal(root, "copy", "lesson.sigma", "copy.sigma", { "dry-run": true });
  expect(preview).toMatchObject({
    action: "copy", dryRun: true, applied: false,
    entries: [{ action: "copy", kind: "file", before: "lesson.sigma", after: "copy.sigma" }],
    collisions: [], counts: { files: 1, directories: 0, total: 1 },
  });
  await expect(stat(path.join(root, "copy.sigma"))).rejects.toMatchObject({ code: "ENOENT" });

  const applied = await organizeLocal(root, "copy", "lesson.sigma", "copy.sigma", {});
  expect(applied).toMatchObject({ dryRun: false, applied: true, collisions: [] });
  expect(await readFile(path.join(root, "copy.sigma"))).toEqual(bytes);
  expect(await readFile(path.join(root, "lesson.sigma"))).toEqual(bytes);
});

it("previews and creates directories, and reports an existing destination as a collision", async () => {
  const preview = await organizeLocal(root, "mkdir", "数学", undefined, { "dry-run": true });
  expect(preview).toMatchObject({
    action: "mkdir", dryRun: true, applied: false, collisions: [],
    entries: [{ action: "mkdir", kind: "directory", before: null, after: "数学" }],
    counts: { files: 0, directories: 1, total: 1 },
  });
  await organizeLocal(root, "mkdir", "数学", undefined, {});
  expect((await stat(path.join(root, "数学"))).isDirectory()).toBe(true);
  const collision = await organizeLocal(root, "mkdir", "数学", undefined, { "dry-run": true });
  expect(collision).toMatchObject({ dryRun: true, collisions: ["数学"] });
  await expect(organizeLocal(root, "mkdir", "数学", undefined, {})).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
});

it("rejects missing roots, traversal, absolute paths, root itself and symbolic links", async () => {
  await mkdir(path.join(root, "folder"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "sigma-organize-outside-"));
  try {
    await writeFile(path.join(outside, "outside.sigma"), documentBytes("外"));
    await symlink(path.join(root, "folder"), path.join(root, "link"));
    await symlink(path.join(outside, "outside.sigma"), path.join(root, "linked.sigma"));
    await expect(organizeLocal(path.join(root, "missing"), "mkdir", "a", undefined, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const source of ["../outside.sigma", path.join(root, "outside.sigma"), ".", ""]) {
      await expect(organizeLocal(root, "delete", source, undefined, { yes: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    await expect(organizeLocal(root, "move", "linked.sigma", "moved.sigma", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(organizeLocal(root, "move", "link/outside.sigma", "moved.sigma", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(organizeLocal(root, "move", "folder", "link/inside", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(organizeLocal(root, "copy", "folder", "folder/inside", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

it("refuses non-.sigma files and mixed directory trees", async () => {
  await writeFile(path.join(root, "note.txt"), "text");
  await mkdir(path.join(root, "mixed"));
  await writeFile(path.join(root, "mixed", "ok.sigma"), documentBytes("ok"));
  await writeFile(path.join(root, "mixed", ".DS_Store"), "junk");
  await expect(organizeLocal(root, "copy", "note.txt", "copy.txt", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(organizeLocal(root, "copy", "mixed", "copied", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(organizeLocal(root, "move", "mixed", "moved", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(organizeLocal(root, "delete", "mixed", undefined, { yes: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(path.join(root, "note.txt"), "utf8")).toBe("text");
  expect(await readFile(path.join(root, "mixed", "ok.sigma"))).toEqual(documentBytes("ok"));
});

it("moves and renames files and folders, with relative before and after paths", async () => {
  await mkdir(path.join(root, "old"));
  await mkdir(path.join(root, "old", "sub"));
  const bytes = documentBytes("移動");
  await writeFile(path.join(root, "old", "lesson.sigma"), bytes);
  await writeFile(path.join(root, "old", "sub", "second.sigma"), documentBytes("二つ目"));
  const preview = await organizeLocal(root, "move", "old", "new", { "dry-run": true });
  expect(preview).toMatchObject({
    dryRun: true, applied: false, collisions: [],
    entries: [
      { before: "old", after: "new", kind: "directory" },
      { before: "old/lesson.sigma", after: "new/lesson.sigma", kind: "file" },
      { before: "old/sub", after: "new/sub", kind: "directory" },
      { before: "old/sub/second.sigma", after: "new/sub/second.sigma", kind: "file" },
    ],
    counts: { files: 2, directories: 2, total: 4 },
  });
  const moved = await organizeLocal(root, "move", "old", "new", {});
  expect(moved).toMatchObject({ dryRun: false, applied: true });
  expect(await readFile(path.join(root, "new", "lesson.sigma"))).toEqual(bytes);
  await expect(stat(path.join(root, "old"))).rejects.toMatchObject({ code: "ENOENT" });
  const renamed = await organizeLocal(root, "rename", "new/lesson.sigma", "new/renamed.sigma", {});
  expect(renamed).toMatchObject({
    applied: true,
    entries: [{ action: "rename", kind: "file", before: "new/lesson.sigma", after: "new/renamed.sigma" }],
  });
  expect(await readFile(path.join(root, "new", "renamed.sigma"))).toEqual(bytes);
});

it("previews collisions and never overwrites an existing destination", async () => {
  const source = documentBytes("元");
  const existing = documentBytes("既存");
  await writeFile(path.join(root, "source.sigma"), source);
  await writeFile(path.join(root, "target.sigma"), existing);
  const preview = await organizeLocal(root, "move", "source.sigma", "target.sigma", { "dry-run": true });
  expect(preview).toMatchObject({ dryRun: true, applied: false, collisions: ["target.sigma"] });
  await expect(organizeLocal(root, "move", "source.sigma", "target.sigma", {})).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  await expect(organizeLocal(root, "copy", "source.sigma", "target.sigma", {})).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  expect(await readFile(path.join(root, "source.sigma"))).toEqual(source);
  expect(await readFile(path.join(root, "target.sigma"))).toEqual(existing);
});

it("previews deletion unless --yes is explicit, then removes files and directories without recursive deletion", async () => {
  await mkdir(path.join(root, "trash"));
  await mkdir(path.join(root, "trash", "empty"));
  await writeFile(path.join(root, "trash", "one.sigma"), documentBytes("一"));
  const preview = await organizeLocal(root, "delete", "trash", undefined, {});
  expect(preview).toMatchObject({
    action: "delete", dryRun: true, applied: false, requiresYes: true, collisions: [],
    entries: [
      { before: "trash", after: null, kind: "directory" },
      { before: "trash/empty", after: null, kind: "directory" },
      { before: "trash/one.sigma", after: null, kind: "file" },
    ],
    counts: { files: 1, directories: 2, total: 3 },
  });
  expect((await stat(path.join(root, "trash", "one.sigma"))).isFile()).toBe(true);
  const deleted = await organizeLocal(root, "delete", "trash", undefined, { yes: true });
  expect(deleted).toMatchObject({ dryRun: false, applied: true });
  await expect(stat(path.join(root, "trash"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves files that are locked or open in a desktop window", async () => {
  const file = path.join(root, "locked.sigma");
  const bytes = documentBytes("使用中");
  await writeFile(file, bytes);
  const handle = await open(file, "r+");
  try {
    expect(tryLockFileDescriptor(handle.fd)).toBe(true);
    await expect(organizeLocal(root, "copy", "locked.sigma", "copy.sigma", {})).rejects.toMatchObject({ code: "LOCAL_CONFLICT" });
    await expect(organizeLocal(root, "delete", "locked.sigma", undefined, { yes: true })).rejects.toMatchObject({ code: "LOCAL_CONFLICT" });
  } finally {
    await handle.close();
  }
  expect(await readFile(file)).toEqual(bytes);
  await expect(stat(path.join(root, "copy.sigma"))).rejects.toMatchObject({ code: "ENOENT" });

  const sources = new ImportSources();
  try {
    await sources.read(file);
    await expect(organizeLocal(root, "delete", "locked.sigma", undefined, { yes: true })).rejects.toMatchObject({ code: "LOCAL_CONFLICT" });
  } finally {
    await sources.close();
  }
  expect(await readFile(file)).toEqual(bytes);
});
