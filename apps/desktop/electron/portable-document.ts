import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { link, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, unlink, writeFile, type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicRename } from "./atomic-rename";
import { tryLockFileDescriptor } from "./file-lock-native";
import { PortableAttributeError, stageReplacement } from "./portable-attributes";

const te = createCurrentLocaleTranslator("error");
export class PortableDocumentConflict extends Error {}
const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const unsupported = (error: unknown) => ["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL", "ENOLCK"].includes(code(error));

function lock(handle: FileHandle, shared: boolean, desktop: boolean) {
  try {
    if (!tryLockFileDescriptor(handle.fd, shared)) throw new PortableDocumentConflict("busy");
    return true;
  } catch (error) {
    if (desktop && unsupported(error)) return false;
    throw error;
  }
}

// A window holds a copy of the document. Leave a notice for the CLI on the
// local machine, never an open descriptor or a sidecar on removable media.
const notices = () => path.join(os.tmpdir(), "sigma-open-" + process.getuid?.());
const prefix = (info: BigIntStats) => `${info.dev}-${info.ino}-`;

async function checkImports(info: BigIntStats) {
  const directory = notices();
  const names = await readdir(directory).catch(error => {
    if (code(error) === "ENOENT") return [];
    throw error;
  });
  for (const name of names) {
    if (!name.startsWith(prefix(info))) continue;
    const pid = Number(name.slice(prefix(info).length).split("-")[0]);
    if (!Number.isSafeInteger(pid) || pid < 1) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (code(error) === "ESRCH") {
        await rm(path.join(directory, name), { force: true }).catch(() => {});
        continue;
      }
    }
    throw new PortableDocumentConflict("busy");
  }
}

export class ImportSources {
  private readonly id = process.pid + "-" + randomUUID();
  private readonly paths = new Set<string>();
  private closed = false;

  private async remember(info: BigIntStats) {
    const marker = path.join(notices(), prefix(info) + this.id);
    if (this.closed || this.paths.has(marker)) return;
    await mkdir(notices(), { recursive: true, mode: 0o700 });
    await writeFile(marker, "", { flag: "wx", mode: 0o600 });
    if (this.closed) await rm(marker, { force: true });
    else this.paths.add(marker);
  }

  async read(file: string): Promise<Buffer> {
    // Windows locks prevent other readers. The standalone CLI targets macOS and Linux.
    if (process.platform === "win32" || !/\.sigma$/i.test(file)) return readFile(file);
    const handle = await open(file, "r");
    try {
      if (!lock(handle, true, true)) return await handle.readFile();
      const info = await handle.stat({ bigint: true });
      const data = await handle.readFile();
      const current = await lstat(file, { bigint: true });
      if (!current.isSymbolicLink() && (current.dev !== info.dev || current.ino !== info.ino)) throw new PortableDocumentConflict("changed");
      // Failure to create a local notice must never prevent importing a readable document.
      await this.remember(info).catch(() => {});
      return data;
    } catch (error) {
      if (error instanceof PortableDocumentConflict) throw new Error(te(error.message === "busy" ? "electron.file.sourceBusy" : "electron.file.sourceChanged"));
      throw error;
    } finally {
      await handle.close();
    }
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.paths].map(marker => rm(marker, { force: true })));
    this.paths.clear();
  }
}

async function publishNew(staged: string, file: string, data: string, signal?: AbortSignal) {
  await writeFile(staged, data, { flag: "wx", mode: 0o600, flush: true, signal });
  signal?.throwIfAborted();
  try {
    await link(staged, file);
  } catch (error) {
    if (!unsupported(error) && !["EPERM", "EXDEV", "EMLINK"].includes(code(error))) throw error;
    // exFAT has no hard links. Keep the exclusive handle until cleanup so an
    // interrupted writer never unlinks another writer's replacement.
    signal?.throwIfAborted();
    const created = await open(file, "wx", 0o600);
    try {
      await created.writeFile(data, { signal });
      await created.sync();
      signal?.throwIfAborted();
    } catch (failure) {
      const ours = await created.stat({ bigint: true });
      const current = await lstat(file, { bigint: true }).catch(() => undefined);
      if (ours.ino !== BigInt(0) && ours.dev === current?.dev && ours.ino === current.ino) await unlink(file);
      throw failure;
    } finally {
      await created.close();
    }
  }
}

/** Stage next to the destination, and hold the original inode lock through replacement. */
export async function publishPortableDocument(file: string, data: string, previous?: Buffer, desktop = false, signal?: AbortSignal): Promise<void> {
  let original: FileHandle | undefined;
  let directory: string | undefined;
  try {
    signal?.throwIfAborted();
    if (previous) {
      original = await open(file, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      // A desktop export can proceed on volumes without locks. It still needs
      // the same handle comparison, pathname check and attribute-preserving replacement.
      lock(original, false, desktop);
      const info = await original.stat({ bigint: true });
      if (!info.isFile() || info.nlink !== BigInt(1)) throw new PortableDocumentConflict("linked");
      if (!desktop) await checkImports(info);
      directory = await mkdtemp(path.join(path.dirname(file), ".sigma-pending-"));
      const staged = path.join(directory, "document");
      await stageReplacement(file, staged, data, original, info, signal);
      const bytes = await original.readFile();
      const current = await lstat(file, { bigint: true });
      if (!bytes.equals(previous) || current.ino !== info.ino || current.dev !== info.dev || current.ctimeNs !== info.ctimeNs) {
        throw new PortableDocumentConflict("changed");
      }
      signal?.throwIfAborted();
      await atomicRename(staged, file, process.platform, signal);
    } else {
      directory = await mkdtemp(path.join(path.dirname(file), ".sigma-pending-"));
      await publishNew(path.join(directory, "document"), file, data, signal);
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    await original?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

export async function exportPortableDocument(file: string, data: string) {
  try {
    const previous = await readFile(file).catch(error => {
      if (code(error) === "ENOENT") return undefined;
      throw error;
    });
    await publishPortableDocument(file, data, previous, true);
  } catch (error) {
    if (error instanceof PortableAttributeError) throw new Error(te("electron.file.attributesFailed"));
    if (error instanceof PortableDocumentConflict || code(error) === "EEXIST") {
      throw new Error(te(error instanceof PortableDocumentConflict && error.message === "busy" ? "electron.file.sourceBusy" : "electron.file.sourceChanged"));
    }
    throw error;
  }
}
