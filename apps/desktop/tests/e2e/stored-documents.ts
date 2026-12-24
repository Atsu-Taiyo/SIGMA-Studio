import { expect, type Page } from "@playwright/test";

import type { SigmaDocument } from "@/types/sigma-doc";

/** Web 版 (bridge の無い素のブラウザ) が、もう書き込み終えた教材。 */
export async function readStoredDocuments(page: Page): Promise<SigmaDocument[]> {
  return page.evaluate(async () => {
    const read = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const open = indexedDB.open("sigma-studio");
    open.onupgradeneeded = () => open.transaction!.abort();
    const database = await read(open);
    try {
      const records: { document: SigmaDocument }[] = await read(
        database.transaction("documents").objectStore("documents").getAll(),
      );
      return records.map((record) => record.document);
    } finally {
      database.close();
    }
  });
}

/**
 * 書き込み終えた教材の1つに、`texts` が全部入るまで待つ。読み込み直す前に使う。
 *
 * 画面の「保存済み」の印だけでは足りない。直したことが印へ届くまでは、印は前の保存のことを言っている。
 */
export async function waitForStoredText(page: Page, ...texts: string[]): Promise<void> {
  await expect.poll(async () => {
    const documents = (await readStoredDocuments(page)).map((document) => JSON.stringify(document));
    return documents.some((document) => texts.every((text) => document.includes(text)));
  }, { message: "直した中身が、まだ保存されていない" }).toBe(true);
}
