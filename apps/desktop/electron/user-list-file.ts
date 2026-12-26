import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { atomicRename } from "./atomic-rename";
import { acquireFileLock } from "./file-lock";

interface UserListFileOptions<Item> {
  /** 一覧を持つ JSON ファイル。`{ version: 1, [listKey]: [...] }` の形で書く。 */
  filePath: string;
  listKey: string;
  /** この版が読めない行には null を返す。 */
  parseItem: (row: unknown) => Item | null;
}

interface ListContents<Item> {
  items: Item[];
  /** パースできた各行に対応する元の生 JSON。未変更の行は未知フィールドを保ったまま書き戻す。 */
  rawRows: Map<Item, unknown>;
  /** この版が読めなかった行。次に書くときも、そのまま書き戻す。 */
  unreadRows: unknown[];
}

export interface UserListUpdateContext<Item> {
  /** 読み込み時の元の生 JSON を返す（未変更の未知フィールドを保った更新に使う）。 */
  rawRowOf(item: Item): unknown;
  /** この版が読めなかった行の一覧（重複 ID の検出などに使う）。 */
  readonly unreadRows: readonly unknown[];
  /** 指定した更新後の行を、渡した生 JSON として書き戻すよう紐づける。 */
  preserveRaw(item: Item, rawRow: unknown): Item;
}

/**
 * 利用者が貯めた一覧 (テンプレート・素材) を 1 つの JSON ファイルに持つ。
 *
 * 書くたびに一覧を丸ごと書き直すので、「読めなかった」を「空だった」と扱うと、次の保存で
 * それまでの全件が消える。ここでは空と扱うのを「ファイルが無い」ときだけにする。
 *
 * - 読めなかった (EBUSY・EACCES など) ら失敗させ、書かない。
 * - 中身を解釈できないファイルは、上書きする前に `recovery/` へバイトのまま写す。
 * - この版が読めない行と、変更していない行の未知フィールドは、そのまま書き戻す。
 * - 一覧も写しも、一時ファイルに書き終えてから置く。変更は 1 つずつ行う。
 */
export class UserListFile<Item> {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: UserListFileOptions<Item>) {}

  async list(): Promise<Item[]> {
    return (await this.read()).items;
  }

  /** いまの一覧から次の一覧を作って書く。`items` を返さなければ何も書かない。 */
  update<Result>(
    change: (items: Item[], context: UserListUpdateContext<Item>) => { items?: Item[]; result: Result },
  ): Promise<Result> {
    const run = async () => {
      const lock = await acquireFileLock(`${this.options.filePath}.lock`, { op: "user-list-file" });
      try {
        const current = await this.read();
        const preservedRaw = new Map<Item, unknown>();
        const context: UserListUpdateContext<Item> = {
          rawRowOf: (item) => current.rawRows.get(item),
          unreadRows: current.unreadRows,
          preserveRaw: (item, rawRow) => {
            preservedRaw.set(item, rawRow);
            return item;
          },
        };
        const { items, result } = change(current.items, context);
        if (items) {
          const serializedRows = items.map((item) => (
            preservedRaw.has(item)
              ? preservedRaw.get(item)
              : current.rawRows.has(item)
                ? current.rawRows.get(item)
                : item
          ));
          await this.writeRows(serializedRows, current.unreadRows);
        }
        return result;
      } finally {
        await lock.release();
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async read(): Promise<ListContents<Item>> {
    let raw: Buffer;
    try {
      raw = await fs.readFile(this.options.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { items: [], rawRows: new Map(), unreadRows: [] };
      }
      throw error;
    }

    const rows = listRows(raw.toString("utf8"), this.options.listKey);
    if (!rows) {
      await this.keepUnreadableFile(raw);
      return { items: [], rawRows: new Map(), unreadRows: [] };
    }
    const contents: ListContents<Item> = { items: [], rawRows: new Map(), unreadRows: [] };
    for (const row of rows) {
      const item = this.options.parseItem(row);
      if (item) {
        contents.items.push(item);
        contents.rawRows.set(item, row);
      } else {
        contents.unreadRows.push(row);
      }
    }
    return contents;
  }

  private async writeRows(rows: unknown[], unreadRows: unknown[]): Promise<void> {
    const { filePath, listKey } = this.options;
    await writeWholeFile(filePath, JSON.stringify({ version: 1, [listKey]: [...rows, ...unreadRows] }, null, 2));
  }

  /**
   * `library.json` と同じく `recovery/<名前>-<hash>.json` へ、中身を解釈せずに写す。
   *
   * 名前が中身のハッシュで、書き終えたものしかその名前にならないので、同じ名前があれば写し済み。
   */
  private async keepUnreadableFile(raw: Buffer): Promise<void> {
    const { filePath } = this.options;
    const recoveryDir = path.join(path.dirname(filePath), "recovery");
    await assertNotSymlink(recoveryDir, "dir");
    const hash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
    const copyPath = path.join(recoveryDir, `${path.parse(filePath).name}-${hash}.json`);
    await assertNotSymlink(copyPath, "file");
    const copied = await fs.access(copyPath).then(() => true, () => false);
    if (!copied) {
      await writeWholeFile(copyPath, raw);
    }
  }
}

async function assertNotSymlink(targetPath: string, expectedKind: "dir" | "file"): Promise<void> {
  let info;
  try {
    info = await fs.lstat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink()) {
    throw new Error(`Refusing to follow symbolic link: ${targetPath}`);
  }
  if (expectedKind === "dir" && !info.isDirectory()) {
    throw new Error(`Expected directory at path: ${targetPath}`);
  }
  if (expectedKind === "file" && !info.isFile()) {
    throw new Error(`Expected regular file at path: ${targetPath}`);
  }
}

/** 一時ファイルに書き終えてから `filePath` に置く。途中で止まっても `filePath` は前のまま。 */
async function writeWholeFile(filePath: string, data: string | Buffer): Promise<void> {
  await assertNotSymlink(path.dirname(filePath), "dir");
  await assertNotSymlink(filePath, "file");
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporaryPath, data, { flush: true });
    await atomicRename(temporaryPath, filePath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function listRows(raw: string, listKey: string): unknown[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const file = parsed as Record<string, unknown>;
  const rows = file[listKey];
  return file.version === 1 && Array.isArray(rows) ? rows : null;
}
