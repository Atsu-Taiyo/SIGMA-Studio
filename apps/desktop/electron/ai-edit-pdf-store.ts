import { createHash, randomUUID, type Hash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * AI のチャットに添付された PDF の置き場 (`data/ai-chat-attachments/<会話>/<sha256>.pdf`)。
 *
 * - 会話の続きでも AI が道具で続きのページを読めるよう、会話が消えるまで残す。
 * - 同じ PDF は中身の sha256 で見分け、どの AI の会話 (agentThreadId) に渡し済みかを覚える。
 * - メインプロセスに PDF を丸ごと持たないための置き場でもある。書き込みは少しずつ行う。
 */
export interface StoredAiEditPdf {
  sha256: string;
  attachmentId: string;
  name: string;
  fileSize: number;
  pageCount: number | null;
  /** この PDF を渡し済みの AI の会話。 */
  deliveredThreadIds: string[];
  filePath: string;
}

type IndexEntry = Omit<StoredAiEditPdf, "filePath">;

/** 1 つの会話に残す数。古いものから消す。 */
export const MAX_STORED_PDFS_PER_ROOM = 8;
const MAX_REMEMBERED_THREADS = 8;
/** base64 の 4 文字 = 3 バイトの境界に合わせた、一度に復号する文字数。 */
const BASE64_CHUNK_CHARS = 4 * 1024 * 1024;

export class AiEditPdfStore {
  private readonly rootDir: string;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly pendingCleanup = new Map<string, Set<string>>();

  constructor(userDataPath: string) {
    this.rootDir = path.join(userDataPath, "data", "ai-chat-attachments");
  }

  /** PDF は一時ファイルで確認し、準備に成功したものだけを会話に登録する。 */
  async save<T extends { pageCount: number | null }>(
    roomId: string,
    attachment: { id: string; name: string },
    base64: string,
    prepare: (pdf: StoredAiEditPdf) => Promise<T>,
  ): Promise<{ pdf: StoredAiEditPdf; prepared: T }> {
    const dir = this.roomDir(roomId);
    await fs.mkdir(dir, { recursive: true });
    const temporary = path.join(dir, `${randomUUID()}.tmp`);
    try {
      const written = await writeBase64File(temporary, base64);
      base64 = "";
      const makeEntry = (previous: IndexEntry | undefined): IndexEntry => ({
        pageCount: null,
        deliveredThreadIds: [],
        ...previous,
        ...written,
        attachmentId: attachment.id,
        name: attachment.name,
      });
      const previous = await this.enqueue(async () =>
        (await this.readIndex(dir)).find(entry => entry.sha256 === written.sha256));
      // 読み取り中は別の会話の保存を止めない。一時ファイルは古いPDFの削除にも影響されない。
      const prepared = await prepare({ ...makeEntry(previous), filePath: temporary });
      return await this.enqueue(async () => {
        const entries = await this.readIndex(dir);
        const latest = entries.find(entry => entry.sha256 === written.sha256);
        const entry = makeEntry(latest);
        if (prepared.pageCount !== null) entry.pageCount = prepared.pageCount;
        const target = path.join(dir, `${written.sha256}.pdf`);
        // 同じ中身が既にあればそのまま使う (Windows では、読まれている最中のファイルを置き換えられない)。
        const created = !(await fs.stat(target).catch(() => null));
        if (created) await fs.rename(temporary, target);
        const next = [...entries.filter(item => item !== latest), entry];
        const dropped = next.splice(0, Math.max(0, next.length - MAX_STORED_PDFS_PER_ROOM));
        try {
          await this.writeIndex(dir, next);
        } catch (error) {
          if (created && !latest) await this.removeCachedFile(dir, target);
          throw error;
        }
        // 台帳の更新後に古いPDFを消す。Windowsなどで削除できなければ次の保存で再試行する。
        const referenced = new Set(next.map(item => path.join(dir, `${item.sha256}.pdf`)));
        const cleanup = new Set([...this.pendingCleanup.get(dir) ?? [], ...dropped.map(item => path.join(dir, `${item.sha256}.pdf`))]);
        this.pendingCleanup.delete(dir);
        for (const file of cleanup) {
          if (!referenced.has(file)) await this.removeCachedFile(dir, file);
        }
        return { pdf: this.toStored(dir, entry), prepared };
      });
    } finally {
      await this.enqueue(() => this.removeCachedFile(dir, temporary));
    }
  }

  /** この会話に残っている PDF (新しい順)。 */
  async list(roomId: string): Promise<StoredAiEditPdf[]> {
    const dir = this.roomDir(roomId);
    const entries = await this.enqueue(() => this.readIndex(dir));
    const stored = await Promise.all(entries.reverse().map(async (entry) => {
      const item = this.toStored(dir, entry);
      return (await fs.stat(item.filePath).catch(() => null))?.isFile() ? item : null;
    }));
    return stored.filter((item): item is StoredAiEditPdf => item !== null);
  }

  /** ページ数と、渡した相手の会話を書き足す。会話ごと消えた後なら何もしない。 */
  async update(roomId: string, sha256: string, change: { pageCount?: number; deliveredThreadId?: string }): Promise<void> {
    const dir = this.roomDir(roomId);
    await this.enqueue(async () => {
      const entries = await this.readIndex(dir);
      const entry = entries.find((item) => item.sha256 === sha256);
      if (!entry) return;
      if (change.pageCount !== undefined) entry.pageCount = change.pageCount;
      if (change.deliveredThreadId && !entry.deliveredThreadIds.includes(change.deliveredThreadId)) {
        entry.deliveredThreadIds = [...entry.deliveredThreadIds, change.deliveredThreadId].slice(-MAX_REMEMBERED_THREADS);
      }
      await this.writeIndex(dir, entries);
    });
  }

  async deleteRoom(roomId: string): Promise<void> {
    if (!roomId) return;
    const dir = this.roomDir(roomId);
    await this.enqueue(async () => {
      await fs.rm(dir, { recursive: true, force: true });
      this.pendingCleanup.delete(dir);
    });
  }

  /** 起動時だけ呼ぶ。もう無い会話の PDF を消す。 */
  async sweep(liveRoomIds: Iterable<string>): Promise<void> {
    const live = new Set([...liveRoomIds].map(roomDirName));
    const names = await fs.readdir(this.rootDir).catch(() => [] as string[]);
    await Promise.all(names.filter((name) => !live.has(name))
      .map((name) => fs.rm(path.join(this.rootDir, name), { recursive: true, force: true })));
  }

  private roomDir(roomId: string): string {
    return path.join(this.rootDir, roomDirName(roomId));
  }

  private toStored(dir: string, entry: IndexEntry): StoredAiEditPdf {
    return { ...entry, filePath: path.join(dir, `${entry.sha256}.pdf`) };
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async removeCachedFile(dir: string, file: string): Promise<void> {
    try {
      await fs.rm(file, { force: true });
    } catch {
      const pending = this.pendingCleanup.get(dir) ?? new Set<string>();
      pending.add(file);
      this.pendingCleanup.set(dir, pending);
    }
  }

  private async readIndex(dir: string): Promise<IndexEntry[]> {
    try {
      const value = JSON.parse(await fs.readFile(path.join(dir, "index.json"), "utf8")) as unknown;
      return Array.isArray(value) ? value.filter(isIndexEntry) : [];
    } catch {
      // 無い・壊れている: 中身は付け直せば戻るので、空として扱う。
      return [];
    }
  }

  private async writeIndex(dir: string, entries: IndexEntry[]): Promise<void> {
    const file = path.join(dir, "index.json");
    const temporary = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(entries), "utf8");
    await fs.rename(temporary, file);
  }
}

/** 会話の id はパスの部品にそのまま使わない (renderer から届く文字列のため)。 */
function roomDirName(roomId: string): string {
  return createHash("sha256").update(roomId).digest("hex").slice(0, 32);
}

/** 復号した全体を一度に持たず、少しずつ書く。 */
async function writeBase64File(file: string, base64: string): Promise<{ sha256: string; fileSize: number }> {
  const hash: Hash = createHash("sha256");
  let fileSize = 0;
  const handle = await fs.open(file, "w");
  try {
    for (let index = 0; index < base64.length; index += BASE64_CHUNK_CHARS) {
      const bytes = Buffer.from(base64.slice(index, index + BASE64_CHUNK_CHARS), "base64");
      hash.update(bytes);
      fileSize += bytes.length;
      await handle.writeFile(bytes);
    }
  } finally {
    await handle.close();
  }
  return { sha256: hash.digest("hex"), fileSize };
}

function isIndexEntry(value: unknown): value is IndexEntry {
  const entry = value as Partial<IndexEntry> | null;
  return typeof entry === "object" && entry !== null
    && typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/.test(entry.sha256)
    && typeof entry.attachmentId === "string" && typeof entry.name === "string"
    && typeof entry.fileSize === "number"
    && (entry.pageCount === null || typeof entry.pageCount === "number")
    && Array.isArray(entry.deliveredThreadIds) && entry.deliveredThreadIds.every((id) => typeof id === "string");
}
