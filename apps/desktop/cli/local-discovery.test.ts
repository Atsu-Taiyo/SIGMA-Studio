import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { futureFigureDocument } from "../tests/helpers/future-figure";
import { runSigma } from "./sigma";

interface FileEntry {
  relativePath: string;
  readPath: string;
  fileId: string;
  title: string;
  revision: number;
  updatedAt: string;
}

interface SearchMatch {
  blockId: string;
  blockType: string;
  areaPath: string;
  field: string;
  excerpt: string;
}

interface SearchDocument extends FileEntry {
  score: number;
  matches: SearchMatch[];
}

interface DiscoveryData {
  directory: string;
  recursive: boolean;
  count: number;
  files?: FileEntry[];
  documents?: SearchDocument[];
  totalMatchingDocuments?: number;
  truncated?: boolean;
  counts: Record<string, number>;
  skipped: Array<{ relativePath: string; reason: string; message?: string }>;
}

type CliResult = Awaited<ReturnType<typeof runSigma>>;
const runSigmaCli = (...args: string[]) => runSigma(args);
const local = (...args: string[]) => runSigmaCli("local", ...args);
const discovery = (result: CliResult) => (result?.output as { ok: boolean; data: DiscoveryData }).data;

let directory: string;

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-discovery-"));
});

afterEach(async () => {
  expect(vi.mocked(fetch).mock.calls).toHaveLength(0);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

async function createDocument(filePath: string, title: string, body?: string) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const created = await local("create", filePath, "--title", title);
  let revision = (created?.output as { data: { file: { revision: number } } }).data.file.revision;
  if (body !== undefined) {
    const inserted = await local("call", filePath, "insert_content", "--input", JSON.stringify({
      expectedRevision: revision, targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown: body },
    }));
    expect(inserted?.output).toMatchObject({ ok: true });
    revision = (inserted?.output as { data: { revision: number } }).data.revision;
  }
  return revision;
}

async function addProblem(filePath: string, prompt: string, solution: string) {
  const read = await local("read", filePath);
  const revision = (read?.output as { data: { file: { revision: number } } }).data.file.revision;
  const result = await local("call", filePath, "edit_problem", "--input", JSON.stringify({
    expectedRevision: revision,
    edit: { action: "create", targetId: "END_OF_DOCUMENT", prompt: [prompt], solution: [solution] },
  }));
  expect(result?.output).toMatchObject({ ok: true });
}

it("lists and searches nested files with identical names using relative and read paths", async () => {
  await createDocument(path.join(directory, "a.sigma"), "上", "共通の検索語 上本文");
  await createDocument(path.join(directory, "nested", "a.sigma"), "下", "共通の検索語 下本文");
  await createDocument(path.join(directory, "nested", "deep", "b.sigma"), "深い", "深い本文");

  const flat = discovery(await local("list", directory));
  expect(flat).toMatchObject({ recursive: false, count: 1, counts: { files: 1, skipped: 0 } });
  expect(flat.files?.map(file => file.relativePath)).toEqual(["a.sigma"]);
  expect(flat.files?.[0]?.readPath).toBe(path.join(directory, "a.sigma"));
  expect(await local("read", flat.files![0]!.readPath)).toMatchObject({ output: { ok: true } });

  const recursive = discovery(await local("list", directory, "--recursive"));
  expect(recursive).toMatchObject({ recursive: true, count: 3, counts: { files: 3, skipped: 0 } });
  expect(recursive.files?.map(file => file.relativePath)).toEqual(["a.sigma", "nested/a.sigma", "nested/deep/b.sigma"]);
  expect(recursive.files?.map(file => file.title)).toEqual(["上", "下", "深い"]);

  const flatSearch = discovery(await local("search", directory, "共通の検索語"));
  expect(flatSearch.count).toBe(1);
  expect(flatSearch.documents?.map(document => document.relativePath)).toEqual(["a.sigma"]);
  expect(flatSearch.documents?.[0]?.matches[0]?.excerpt).toContain("共通の検索語");

  const recursiveSearch = discovery(await local("search", directory, "共通の検索語", "--recursive"));
  expect(recursiveSearch.count).toBe(2);
  expect(recursiveSearch.documents?.map(document => document.relativePath).sort()).toEqual(["a.sigma", "nested/a.sigma"]);
  expect(recursiveSearch.documents?.every(document => document.readPath.startsWith(directory))).toBe(true);

  const deepSearch = discovery(await local("search", directory, "深い", "--recursive"));
  expect(deepSearch.documents?.map(document => document.relativePath)).toEqual(["nested/deep/b.sigma"]);
}, 30000);

it("searches titles, body and problems with single-file parity", async () => {
  const file = path.join(directory, "lesson.sigma");
  await createDocument(file, "二次関数の教材", "放物線の頂点を求める。");
  await addProblem(file, "問題文キーワード", "頂点は原点です。");

  const listed = discovery(await local("list", directory));
  const read = await local("read", file);
  expect(listed.files?.[0]).toMatchObject((read?.output as { data: { file: FileEntry } }).data.file);

  const direct = await local("call", file, "search_document", "--input", JSON.stringify({ query: "放物線" }));
  const directMatch = (direct?.output as { data: { matches: SearchMatch[] } }).data.matches[0]!;
  const parity = discovery(await local("search", directory, "放物線"));
  const matched = parity.documents?.[0]?.matches[0];
  expect({
    blockId: matched?.blockId, blockType: matched?.blockType, areaPath: matched?.areaPath,
    field: matched?.field, excerpt: matched?.excerpt,
  }).toEqual({
    blockId: directMatch.blockId, blockType: directMatch.blockType, areaPath: directMatch.areaPath,
    field: directMatch.field, excerpt: directMatch.excerpt,
  });

  const titleSearch = discovery(await local("search", directory, "二次関数の教材"));
  expect(titleSearch.documents?.[0]?.matches).toEqual(expect.arrayContaining([
    expect.objectContaining({ blockType: "documentTitle", areaPath: "title", excerpt: expect.stringContaining("二次関数の教材") }),
  ]));

  const problemSearch = discovery(await local("search", directory, "問題文キーワード", "--scope", "problems"));
  expect(problemSearch).toMatchObject({ scope: "problems", count: 1 });
  expect(problemSearch.documents?.[0]?.matches[0]).toMatchObject({
    blockType: "problem", excerpt: expect.stringContaining("問題文キーワード"),
  });
}, 30000);

it("leaves listed and searched files unchanged", async () => {
  const files = [path.join(directory, "a.sigma"), path.join(directory, "sub", "a.sigma")];
  await createDocument(files[0]!, "A", "検索語 A");
  await createDocument(files[1]!, "B", "検索語 B");
  const before = await Promise.all(files.map(file => readFile(file)));
  const entriesBefore = await readdir(directory, { recursive: true });

  await local("list", directory, "--recursive");
  await local("search", directory, "検索語", "--recursive");
  await local("search", directory, "問題", "--recursive", "--scope", "problems");

  expect(await Promise.all(files.map(file => readFile(file)))).toEqual(before);
  expect(await readdir(directory, { recursive: true })).toEqual(entriesBefore);
}, 30000);

it.skipIf(process.platform === "win32")("does not follow links and reports outside links separately", async () => {
  const workspace = path.join(directory, "workspace");
  const outside = path.join(directory, "outside");
  await mkdir(workspace);
  await mkdir(outside);
  await createDocument(path.join(workspace, "ok.sigma"), "内側", "内側の本文");
  await createDocument(path.join(workspace, "sub", "inside.sigma"), "サブ", "サブの本文");
  await createDocument(path.join(outside, "secret.sigma"), "外部", "外部の本文");

  await symlink(path.join(outside, "secret.sigma"), path.join(workspace, "outside-file.sigma"));
  await symlink(outside, path.join(workspace, "outside-dir"));
  await symlink(path.join(workspace, "ok.sigma"), path.join(workspace, "inside-file.sigma"));
  await symlink(path.join(workspace, "sub"), path.join(workspace, "inside-dir"));

  const listed = discovery(await local("list", workspace, "--recursive"));
  expect(listed.files?.map(file => file.relativePath)).toEqual(["ok.sigma", "sub/inside.sigma"]);
  expect(listed.skipped).toEqual(expect.arrayContaining([
    expect.objectContaining({ relativePath: "outside-file.sigma", reason: "outside-link" }),
    expect.objectContaining({ relativePath: "outside-dir", reason: "outside-link" }),
    expect.objectContaining({ relativePath: "inside-file.sigma", reason: "link" }),
    expect.objectContaining({ relativePath: "inside-dir", reason: "link" }),
  ]));
  expect(listed.counts).toMatchObject({ files: 2, skipped: 4, outsideLinks: 2, links: 2, unreadable: 0, unsupported: 0 });
  expect(listed.files?.every(file => !file.relativePath.includes("outside"))).toBe(true);

  const searched = discovery(await local("search", workspace, "外部", "--recursive"));
  expect(searched.documents).toEqual([]);
  expect(searched.skipped).toHaveLength(4);

  const rootLink = path.join(directory, "root-link");
  await symlink(workspace, rootLink);
  await expect(local("list", rootLink)).rejects.toMatchObject({ code: "INVALID_INPUT" });
}, 30000);

it("skips unreadable and unsupported files with distinct counts", async () => {
  await createDocument(path.join(directory, "good.sigma"), "良い教材", "検索できる本文");
  await writeFile(path.join(directory, "broken.sigma"), "{");
  await writeFile(path.join(directory, "future.sigma"), JSON.stringify(futureFigureDocument()));
  await writeFile(path.join(directory, "notes.txt"), "検索できる本文");

  const listed = discovery(await local("list", directory));
  expect(listed.files?.map(file => file.relativePath)).toEqual(["good.sigma"]);
  expect(listed.skipped).toEqual(expect.arrayContaining([
    expect.objectContaining({ relativePath: "broken.sigma", reason: "unreadable" }),
    expect.objectContaining({ relativePath: "future.sigma", reason: "unsupported" }),
  ]));
  expect(listed.counts).toMatchObject({ files: 1, skipped: 2, unreadable: 1, unsupported: 1, outsideLinks: 0 });

  const searched = discovery(await local("search", directory, "検索できる本文"));
  expect(searched.documents?.map(document => document.relativePath)).toEqual(["good.sigma"]);
  expect(searched.counts).toMatchObject({ files: 1, matched: 1, skipped: 2, unreadable: 1, unsupported: 1 });

  await expect(local("list", path.join(directory, "missing"))).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(local("list", path.join(directory, "good.sigma"))).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(local("list", directory, "--scope", "all")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(local("search", directory, "本文", "--scope", "unknown")).rejects.toMatchObject({ code: "INVALID_INPUT" });
}, 30000);
