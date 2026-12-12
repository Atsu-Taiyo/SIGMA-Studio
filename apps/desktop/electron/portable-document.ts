import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { constants } from "node:fs";
import { link, lstat, mkdtemp, open, readFile, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { atomicRename } from "./atomic-rename";
import { tryLockFileDescriptor } from "./file-lock-native";

const te = createCurrentLocaleTranslator("error");
export class PortableDocumentConflict extends Error {}

/** External .sigma files are imported as copies. Keep the source protected for the importing window. */
export class ImportSources {
  private readonly sources = new Map<string, FileHandle>();
  private closed = false;

  async read(file: string): Promise<Buffer> {
    // The standalone CLI only runs on macOS and Linux. Windows locks also prevent other readers.
    if (process.platform === "win32" || !/\.sigma$/i.test(file)) return readFile(file);
    const handle = await open(file, "r");
    let retained = false;
    try {
      if (!tryLockFileDescriptor(handle.fd, true)) throw new PortableDocumentConflict(te("electron.file.sourceBusy"));
      const info = await handle.stat({ bigint: true });
      const current = await lstat(file, { bigint: true });
      if (!current.isSymbolicLink() && (current.dev !== info.dev || current.ino !== info.ino)) throw new PortableDocumentConflict(te("electron.file.sourceChanged"));
      const data = await handle.readFile();
      const key = `${info.dev}:${info.ino}`;
      if (!this.closed && !this.sources.has(key)) {
        this.sources.set(key, handle);
        retained = true;
      }
      return data;
    } finally {
      if (!retained) await handle.close();
    }
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.sources.values()].map(handle => handle.close()));
    this.sources.clear();
  }
}

/** Stage on the destination filesystem. New files are published without replacement.
 * For edits lock the original inode, then verify both its bytes and the directory entry. */
export async function publishPortableDocument(file: string, data: string, previous?: Buffer): Promise<void> {
  const directory = await mkdtemp(path.join(path.dirname(file), ".sigma-pending-"));
  const staged = path.join(directory, "document");
  let original: FileHandle | undefined;
  try {
    if (previous) {
      original = await open(file, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (!tryLockFileDescriptor(original.fd)) throw new PortableDocumentConflict("busy");
    }
    const info = await original?.stat({ bigint: true });
    if (info && (!info.isFile() || info.nlink !== BigInt(1))) throw new PortableDocumentConflict("linked");
    const pending = await open(staged, "wx", 0o600);
    try {
      await pending.writeFile(data);
      if (info) await pending.chmod(Number(info.mode) & 0o777);
      await pending.sync();
    } finally {
      await pending.close();
    }
    if (!original || !info || !previous) {
      await link(staged, file);
      return;
    }
    const bytes = await original.readFile();
    const current = await lstat(file, { bigint: true });
    if (!bytes.equals(previous) || current.ino !== info.ino || current.dev !== info.dev || current.ctimeNs !== info.ctimeNs) {
      throw new PortableDocumentConflict("changed");
    }
    await atomicRename(staged, file);
  } finally {
    await original?.close();
    await rm(directory, { recursive: true, force: true });
  }
}
