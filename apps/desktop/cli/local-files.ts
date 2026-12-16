import { constants } from "node:fs";
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import type { SigmaDocument } from "@/features/document";
import { hasUnknownFigures } from "@/lib/figure-compatibility";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";

export type LocalSkipReason = "outside-link" | "link" | "unreadable" | "unsupported";

export interface LocalSkippedEntry {
  relativePath: string;
  reason: LocalSkipReason;
  message?: string;
}

export interface LocalDiscoveredFile {
  relativePath: string;
  readPath: string;
  document: SigmaDocument;
}

export interface LocalDirectoryScan {
  directory: string;
  recursive: boolean;
  files: LocalDiscoveredFile[];
  skipped: LocalSkippedEntry[];
}

const SIGMA_FILE = /\.sigma$/i;
const UNREADABLE_FILE = "ファイルを読み取れませんでした。";
const UNREADABLE_DIRECTORY = "ディレクトリを読み取れませんでした。";
const UNSUPPORTED_FIGURES = "この版が扱えない種類の図があります。";
const NOT_SIGMADOC = "SigmaDoc として読み取れませんでした。";
const LINK_SKIPPED = "リンクはたどりません。";

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function relativePath(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join("/");
}

async function readRegularFile(file: string): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

type ReadOutcome =
  | { ok: true; document: SigmaDocument }
  | { ok: false; reason: "unreadable" | "unsupported"; message: string };

async function readDocument(file: string): Promise<ReadOutcome> {
  let bytes: Buffer;
  try {
    bytes = await readRegularFile(file);
  } catch {
    return { ok: false, reason: "unreadable", message: UNREADABLE_FILE };
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(bytes.toString("utf8"));
  } catch {
    return { ok: false, reason: "unreadable", message: NOT_SIGMADOC };
  }
  if (hasUnknownFigures(candidate)) {
    return { ok: false, reason: "unsupported", message: UNSUPPORTED_FIGURES };
  }
  try {
    return { ok: true, document: parseSigmaDocument(candidate) };
  } catch {
    return { ok: false, reason: "unreadable", message: NOT_SIGMADOC };
  }
}

/**
 * Reads `.sigma` files under `directory` without following symbolic links or writing anything.
 * Paths returned in `files` and `skipped` are relative to `directory`.
 */
export async function scanLocalDirectory(directory: string, options: { recursive: boolean }): Promise<LocalDirectoryScan> {
  const root = path.resolve(directory);
  const realRoot = await realpath(root);
  const files: LocalDiscoveredFile[] = [];
  const skipped: LocalSkippedEntry[] = [];
  const skip = (target: string, reason: LocalSkipReason, message?: string) => {
    skipped.push({
      relativePath: relativePath(root, target),
      reason,
      ...(message ? { message } : {}),
    });
  };
  const linkReason = async (target: string): Promise<"outside-link" | "link"> => {
    let destination: string | null = null;
    try {
      destination = await readlink(target);
    } catch {
      return "link";
    }
    const lexical = path.resolve(path.dirname(target), destination);
    let resolved: string | null = null;
    try {
      resolved = await realpath(target);
    } catch {
      // Broken links still must not be followed; classify by where the link points.
    }
    const effective = resolved ?? lexical;
    return inside(realRoot, effective) || inside(root, effective) ? "link" : "outside-link";
  };
  async function visit(current: string, depth: number): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      if (depth === 0) throw new Error("unreadable-directory");
      skip(current, "unreadable", UNREADABLE_DIRECTORY);
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      let info;
      try {
        info = await lstat(target);
      } catch {
        skip(target, "unreadable", UNREADABLE_FILE);
        continue;
      }
      if (info.isSymbolicLink()) {
        skip(target, await linkReason(target), LINK_SKIPPED);
        continue;
      }
      if (info.isDirectory()) {
        if (options.recursive) await visit(target, depth + 1);
        continue;
      }
      if (!info.isFile()) {
        if (SIGMA_FILE.test(entry.name)) skip(target, "unsupported", NOT_SIGMADOC);
        continue;
      }
      if (!SIGMA_FILE.test(entry.name)) continue;
      const outcome = await readDocument(target);
      if (outcome.ok) {
        files.push({ relativePath: relativePath(root, target), readPath: target, document: outcome.document });
      } else {
        skip(target, outcome.reason, outcome.message);
      }
    }
  }
  await visit(root, 0);
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  skipped.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  return { directory: root, recursive: options.recursive, files, skipped };
}
