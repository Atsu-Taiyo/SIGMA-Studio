import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalSigmaDocStore } from "./local-sigma-doc-store";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaDocument } from "@/types/sigma-doc";

// 保存の通知を受けた処理 (文体学習の自動確認など) は、保存が終わった後に動く。
// 通知は保存のロックと台帳の読み書きの中から呼ばれるので、そこで予約した処理も
// 同じ非同期コンテキストを引き継ぐ。終わった保存のロックや台帳を、後の処理が
// 自分のものとして使ってはならない。

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("LocalSigmaDocStore save observers", () => {
  let userDataDir: string;
  let laterWork: Array<() => Promise<unknown>>;
  let gate: ReturnType<typeof deferred>;
  let store: LocalSigmaDocStore;

  beforeEach(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-save-observer-"));
    laterWork = [];
    gate = deferred();
    store = new LocalSigmaDocStore(userDataDir, {
      // 通知の中で予約した処理は、通知元の非同期コンテキストを引き継ぐ (setTimeout と同じ)。
      onDocumentSaved: () => {
        const scheduled = laterWork.splice(0);
        for (const work of scheduled) void gate.promise.then(work);
      },
    });
  });

  afterEach(async () => {
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  async function ledgerRevision(fileId: string): Promise<number> {
    const raw = await fs.readFile(path.join(store.getDataDir(), "library.json"), "utf8");
    return (JSON.parse(raw) as { files: Array<{ fileId: string; revision: number }> })
      .files.find((file) => file.fileId === fileId)!.revision;
  }

  it("reads the current ledger after later saves and does not move the revision back", async () => {
    let fileId = "";
    let read: Awaited<ReturnType<LocalSigmaDocStore["loadDocumentWithRecovery"]>> | undefined;
    let listed: number | undefined;
    const done = deferred();
    laterWork.push(async () => {
      listed = (await store.listFiles()).find((file) => file.fileId === fileId)?.revision;
      read = await store.loadDocumentWithRecovery(fileId);
      done.resolve();
    });
    // 最初の保存 (本文入力) の通知で予約される。その後の保存が済んでから動く。
    const created = await store.createFileFromDocument({ document: createBlankDocument("保存の確認") });
    fileId = created.file.fileId;
    const document = created.document;
    document.content = [{ id: "p1", type: "paragraph", children: [{ type: "text", text: "化学の実験" }] }] as SigmaDocument["content"];
    expect(await store.saveDocument(fileId, document, { expectedRevision: 1 })).toMatchObject({ ok: true, revision: 2 });
    for (let revision = 2; revision <= 4; revision += 1) {
      document.updatedAt = new Date(Date.now() + revision * 1000).toISOString();
      expect(await store.saveDocument(fileId, document, { expectedRevision: revision }))
        .toMatchObject({ ok: true, revision: revision + 1 });
    }
    gate.resolve();
    await done.promise;

    expect(listed).toBe(5);
    expect(read).toMatchObject({ ok: true, revision: 5 });
    expect(await ledgerRevision(fileId)).toBe(5);
    expect(await store.saveDocument(fileId, document, { expectedRevision: 5 })).toMatchObject({ ok: true, revision: 6 });
    const reloaded = await store.loadDocumentWithRecovery(fileId);
    expect(reloaded).toMatchObject({ ok: true, revision: 6 });
    expect(JSON.stringify(reloaded.ok && reloaded.document.content)).toContain("化学の実験");
  });

  it("waits for the file lock held by another save", async () => {
    const order: string[] = [];
    const done = deferred();
    let fileId = "";
    laterWork.push(async () => {
      await store.runExclusive(fileId, async () => { order.push("observer"); });
      done.resolve();
    });
    const created = await store.createFileFromDocument({ document: createBlankDocument("ロックの確認") });
    fileId = created.file.fileId;
    expect(await store.saveDocument(fileId, created.document, { expectedRevision: 1 })).toMatchObject({ ok: true });

    const release = deferred();
    const holder = store.runExclusive(fileId, async () => {
      order.push("holder-start");
      await release.promise;
      order.push("holder-end");
    });
    await Promise.resolve();
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    release.resolve();
    await holder;
    await done.promise;

    expect(order).toEqual(["holder-start", "holder-end", "observer"]);
  });
});
