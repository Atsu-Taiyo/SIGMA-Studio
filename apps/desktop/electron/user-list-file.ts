import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { atomicRename } from "./atomic-rename";

interface UserListFileOptions<Item> {
  /** 一覧を持つ JSON ファイル。`{ version: 1, [listKey]: [...] }` の形で書く。 */
  filePath: string;
  listKey: string;
  /** この版が読めない行には null を返す。 */
  parseItem: (row: unknown) => Item | null;
}

interface ListContents<Item> {
  items: Item[];
  /** この版が読めなかった行。次に書くときも、そのまま書き戻す。 */
  unreadRows: unknown[];
}

/**
 * 利用者が貯めた一覧 (テンプレート・素材) を 1 つの JSON ファイルに持つ。
 *
 * 書くたびに一覧を丸ごと書き直すので、「読めなかった」を「空だった」と扱うと、次の保存で
 * それまでの全件が消える。ここでは空と扱うのを「ファイルが無い」ときだけにする。
 *
 * - 読めなかった (EBUSY・EACCES など) ら失敗させ、書かない。
 * - 中身を解釈できないファイルは、上書きする前に `recovery/` へバイトのまま写す。
 * - この版が読めない行は、そのまま書き戻す。
 * - 一覧も写しも、一時ファイルに書き終えてから置く。変更は 1 つずつ行う。
 */
export class UserListFile<Item> {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: UserListFileOptions<Item>) {}

  async list(): Promise<Item[]> {
    return (await this.read()).items;
  }

  /** いまの一覧から次の一覧を作って書く。`items` を返さなければ何も書かない。 */
  update<Result>(change: (items: Item[]) => { items?: Item[]; result: Result }): Promise<Result> {
    const run = async () => {
      const current = await this.read();
      const { items, result } = change(current.items);
      if (items) {
        await this.write({ items, unreadRows: current.unreadRows });
      }
      return result;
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
        return { items: [], unreadRows: [] };
      }
      throw error;
    }

    const rows = listRows(raw.toString("utf8"), this.options.listKey);
    if (!rows) {
      await this.keepUnreadableFile(raw);
      return { items: [], unreadRows: [] };
    }
    const contents: ListContents<Item> = { items: [], unreadRows: [] };
    for (const row of rows) {
      const item = this.options.parseItem(row);
      if (item) {
        contents.items.push(item);
      } else {
        contents.unreadRows.push(row);
      }
    }
    return contents;
  }

  private async write({ items, unreadRows }: ListContents<Item>): Promise<void> {
    const { filePath, listKey } = this.options;
    await writeWholeFile(filePath, JSON.stringify({ version: 1, [listKey]: [...items, ...unreadRows] }, null, 2));
  }

  /**
   * `library.json` と同じく `recovery/<名前>-<hash>.json` へ、中身を解釈せずに写す。
   *
   * 名前が中身のハッシュで、書き終えたものしかその名前にならないので、同じ名前があれば写し済み。
   */
  private async keepUnreadableFile(raw: Buffer): Promise<void> {
    const { filePath } = this.options;
    const hash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
    const copyPath = path.join(path.dirname(filePath), "recovery", `${path.parse(filePath).name}-${hash}.json`);
    const copied = await fs.access(copyPath).then(() => true, () => false);
    if (!copied) {
      await writeWholeFile(copyPath, raw);
    }
  }
}

/** 一時ファイルに書き終えてから `filePath` に置く。途中で止まっても `filePath` は前のまま。 */
async function writeWholeFile(filePath: string, data: string | Buffer): Promise<void> {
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
