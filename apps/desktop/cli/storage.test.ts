import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PreflightResult } from "./preflight";
import { runSigma } from "./sigma";

let tempRoot: string;

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "sigma-storage-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(tempRoot, { recursive: true, force: true });
});

function hexName(hex: string): string {
  return hex.repeat(64);
}

async function writeBytes(root: string, relative: string, bytes: number): Promise<string> {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, Buffer.alloc(bytes, 0x61));
  return file;
}

async function storageFromPreflight(stateDir: string) {
  const result = await runSigma(["preflight", "--offline", "--json", "--non-interactive", "--state-dir", stateDir]);
  expect(result).toBeDefined();
  return (result!.output as PreflightResult).checks.storage;
}

it("unwraps profile namespaces and reports strict storage totals", async () => {
  const stateDir = path.join(tempRoot, "state");
  const profileA = path.join(stateDir, hexName("a"));
  const profileB = path.join(stateDir, hexName("b"));

  await writeBytes(profileA, "data/documents/original.sigma", 10);
  await writeBytes(profileA, "data/recovery/recovered.sigma", 11);
  await writeBytes(profileA, "data/proposals/proposal.json", 12);
  await writeBytes(profileA, "data/doc-versions/version.json", 13);
  await writeBytes(profileA, "data/doc-block-hashes/blocks.jsonl", 14);
  await writeBytes(profileA, "data/cache/original-in-data-cache.sigma", 15);
  await writeBytes(profileA, "cache/original-in-profile-cache.sigma", 16);
  await writeBytes(stateDir, "cache/original-in-state-cache.sigma", 19);
  await writeBytes(profileA, "collaboration-v1/approval-attempts/attempt.json", 17);
  await writeBytes(profileA, "collaboration-v1/records/record.json", 18);
  await writeBytes(profileA, `collaboration-v1/version-cache/${hexName("c")}.json`, 20);
  await writeBytes(profileA, "collaboration-v1/version-cache/not-a-hash.json", 21);
  await writeBytes(profileA, `collaboration-v1/version-cache/${hexName("e")}.txt`, 22);
  await writeBytes(profileA, `collaboration-v1/version-cache/nested/${hexName("f")}.json`, 23);
  await writeBytes(profileA, `collaboration-v1/version-cache/${hexName("1")}.json/original.sigma`, 24);
  await writeBytes(profileB, `collaboration-v1/version-cache/${hexName("d")}.json`, 30);

  const outsideFile = await writeBytes(tempRoot, "outside/cache.json", 99);
  await symlink(outsideFile, path.join(profileA, "collaboration-v1", "version-cache", `${hexName("3")}.json`));
  await writeBytes(tempRoot, "outside/directory/original.sigma", 88);
  await symlink(path.join(tempRoot, "outside", "directory"), path.join(profileA, "data", "recovery", "outside-link"));

  const unreadable = path.join(profileA, "data", "recovery", "unreadable");
  await mkdir(unreadable, { recursive: true });
  await writeFile(path.join(unreadable, "hidden.sigma"), Buffer.alloc(50, 0x61));
  await chmod(unreadable, 0o000);
  try {
    const storage = await storageFromPreflight(stateDir);
    expect(storage).toMatchObject({
      pathExists: true,
      incomplete: true,
      scannedBytes: 285,
      scannedFiles: 16,
      skippedLinks: 2,
      skippedUnreadable: 1,
      skippedSpecial: 0,
      cleanupCandidateBytes: 50,
      protectedBytes: 235,
      unknownBytes: 35,
      cleanupCandidates: [{ category: "cache", bytes: 50, files: 2 }],
      categories: {
        originals: { bytes: 10, files: 1, present: true, protected: true, cleanupCandidate: false },
        recovery: { bytes: 11, files: 1, present: true, protected: true, cleanupCandidate: false },
        proposals: { bytes: 12, files: 1, present: true, protected: true, cleanupCandidate: false },
        histories: { bytes: 27, files: 2, present: true, protected: true, cleanupCandidate: false },
        data: { bytes: 15, files: 1, present: true, protected: true, cleanupCandidate: false },
        unknown: { bytes: 35, files: 2, present: true, protected: true, cleanupCandidate: false },
        "collaboration-approval-attempts": { bytes: 17, files: 1, present: true, protected: true, cleanupCandidate: false },
        "collaboration-records": { bytes: 18, files: 1, present: true, protected: true, cleanupCandidate: false },
        "collaboration-other": { bytes: 90, files: 4, present: true, protected: true, cleanupCandidate: false },
        cache: { bytes: 50, files: 2, present: true, protected: false, cleanupCandidate: true },
      },
    });
    expect(storage.protectedBytes + storage.cleanupCandidateBytes).toBe(storage.scannedBytes);
  } finally {
    await chmod(unreadable, 0o700);
  }
});

it("keeps cache-like directories, non-canonical version-cache items, and external links protected", async () => {
  const stateDir = path.join(tempRoot, "state");
  const profile = path.join(stateDir, hexName("a"));

  await writeBytes(profile, "data/cache/original.sigma", 31);
  await writeBytes(profile, "cache/original.sigma", 32);
  await writeBytes(stateDir, "cache/original.sigma", 33);
  await writeBytes(stateDir, `collaboration-v1/version-cache/${hexName("4")}.json`, 34);
  await writeBytes(profile, "collaboration-v1/version-cache/other.json", 36);
  await writeBytes(profile, `collaboration-v1/version-cache/${hexName("6")}.txt`, 37);
  await writeBytes(profile, `collaboration-v1/version-cache/nested/${hexName("7")}.json`, 38);
  await writeBytes(profile, `collaboration-v1/version-cache/${hexName("8")}.json/original.sigma`, 39);
  await writeBytes(profile, "data/doc-block-hashes/blocks.jsonl", 40);
  await writeBytes(profile, "data/proposals/proposal.json", 41);
  await writeBytes(profile, "data/recovery/recovery.sigma", 42);

  const outside = await writeBytes(tempRoot, "outside/candidate.json", 200);
  await symlink(outside, path.join(profile, "collaboration-v1", "version-cache", `${hexName("9")}.json`));

  const storage = await storageFromPreflight(stateDir);
  expect(storage.cleanupCandidates).toEqual([]);
  expect(storage).toMatchObject({
    incomplete: false,
    scannedBytes: 403,
    scannedFiles: 11,
    skippedLinks: 1,
    skippedUnreadable: 0,
    cleanupCandidateBytes: 0,
    protectedBytes: 403,
    unknownBytes: 65,
    categories: {
      cache: { bytes: 0, files: 0, present: false, protected: false, cleanupCandidate: true },
      data: { bytes: 31, files: 1, present: true, protected: true, cleanupCandidate: false },
      unknown: { bytes: 65, files: 2, present: true, protected: true, cleanupCandidate: false },
      histories: { bytes: 40, files: 1, present: true, protected: true, cleanupCandidate: false },
      proposals: { bytes: 41, files: 1, present: true, protected: true, cleanupCandidate: false },
      recovery: { bytes: 42, files: 1, present: true, protected: true, cleanupCandidate: false },
      "collaboration-other": { bytes: 184, files: 5, present: true, protected: true, cleanupCandidate: false },
    },
  });
});
