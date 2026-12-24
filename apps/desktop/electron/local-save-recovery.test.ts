import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaDocument } from "@/types/sigma-doc";
import { LocalSigmaDocStore } from "./local-sigma-doc-store";
import { saveFailureMessage } from "./save-failure";

function edit(document: SigmaDocument, text: string, title = document.metadata.title): SigmaDocument {
  return {
    ...document,
    metadata: { ...document.metadata, title },
    content: [{ type: "paragraph", id: "p_marker", children: [{ type: "text", text }] }],
  };
}

describe("consistent document body and ledger revision", () => {
  let profile: string;
  let writer: LocalSigmaDocStore;
  let ledgerPath: string;

  beforeEach(async () => {
    profile = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ledger-recovery-"));
    writer = new LocalSigmaDocStore(profile);
    ledgerPath = path.join(profile, "data", "library.json");
    await writer.initializeWorkspace({ initialDocument: createBlankDocument("別の教材") });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(profile, { recursive: true, force: true });
  });

  function failLedger() {
    const realRename = fs.rename;
    return vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === ledgerPath) throw new Error("ledger rename failed");
      await realRename(from, to);
    });
  }

  /** The user reads what to do next; which step failed is in the log. */
  async function expectSaveFailure(saving: ReturnType<LocalSigmaDocStore["saveDocument"]>, reason: string) {
    await expect(saving).resolves.toEqual({ ok: false, error: saveFailureMessage(new Error(reason)) });
    const log = await fs.readFile(path.join(profile, "data", "logs", "ledger.log"), "utf8");
    expect(log.split("\n").filter(line => line.includes('"document-save-failed"')).at(-1)).toContain(reason);
  }

  async function interruptSave(renameTitle: boolean) {
    const { file, document } = await writer.createFileFromDocument({ document: edit(createBlankDocument("A"), "first") });
    const peer = new LocalSigmaDocStore(profile);
    const stale = await peer.loadDocumentWithRecovery(file.fileId);
    if (!stale.ok) throw new Error(stale.error);
    const edited = edit(document, "first + second", renameTitle ? "B" : "A");
    const bodyPath = writer.documentBodyPath(file);
    const oldLedger = await fs.readFile(ledgerPath, "utf8");
    const fail = failLedger();
    try {
      await expectSaveFailure(writer.saveDocument(file.fileId, edited, { expectedRevision: file.revision }), "ledger rename failed");
    } finally {
      fail.mockRestore();
    }
    expect(JSON.parse(await fs.readFile(bodyPath, "utf8"))).toMatchObject({ metadata: { title: edited.metadata.title }, content: edited.content });
    expect(await fs.readFile(ledgerPath, "utf8")).toBe(oldLedger);
    return { file, peer, stale, edited, bodyPath };
  }

  it.each(["same session", "restart"] as const)("recovers one revision via normal %s reads and keeps another edit", async (mode) => {
    const { file, edited } = await interruptSave(true);
    const store = mode === "restart" ? new LocalSigmaDocStore(profile) : writer;
    if (mode === "restart") await store.initializeWorkspace();
    const row = (await store.listFiles()).find(item => item.fileId === file.fileId);
    expect(row).toMatchObject({ title: "B", revision: file.revision + 1 });
    const reopened = await store.loadDocumentWithRecovery(file.fileId);
    if (!reopened.ok) throw new Error(reopened.error);
    expect(reopened).toMatchObject({ revision: file.revision + 1, document: { metadata: { title: "B" }, content: edited.content } });
    const next = edit(reopened.document, "first + second + third");
    await expect(store.saveDocument(file.fileId, next, { expectedRevision: reopened.revision }))
      .resolves.toMatchObject({ ok: true, revision: file.revision + 2 });
    const fresh = new LocalSigmaDocStore(profile);
    await expect(fresh.loadDocumentWithRecovery(file.fileId)).resolves
      .toMatchObject({ ok: true, revision: file.revision + 2, document: { metadata: { title: "B" }, content: next.content } });
    expect((await fresh.listFiles()).filter(item => item.fileId === file.fileId)).toHaveLength(1);
  });

  it("fences a stale peer before its very next save, even when the title and time did not change", async () => {
    const { file, peer, stale, edited, bodyPath } = await interruptSave(false);
    expect(edited.updatedAt).toBe(stale.document.updatedAt);
    const result = await peer.saveDocument(file.fileId, edit(stale.document, "first + third"), { expectedRevision: stale.revision });
    expect.soft(result).toMatchObject({ ok: false, code: "revision-mismatch", currentRevision: file.revision + 1 });
    expect(JSON.parse(await fs.readFile(bodyPath, "utf8"))).toMatchObject({ metadata: { title: edited.metadata.title }, content: edited.content });
  });

  it("does not publish another edit while the ledger still cannot be written", async () => {
    const { file, peer, edited, bodyPath } = await interruptSave(false);
    const failure = failLedger();
    try {
      const stale = await peer.saveDocument(file.fileId, edit(edited, "stale"), { expectedRevision: file.revision });
      expect(stale).toMatchObject({ ok: false, code: "revision-mismatch", currentRevision: file.revision + 1 });
      const current = await peer.loadDocumentWithRecovery(file.fileId);
      expect(current).toMatchObject({ ok: true, revision: file.revision + 1, document: { content: edited.content } });
      await expectSaveFailure(peer.saveDocument(file.fileId, edit(edited, "retry"), { expectedRevision: file.revision + 1 }), "ledger rename failed");
      expect(JSON.parse(await fs.readFile(bodyPath, "utf8")).content).toEqual(edited.content);
    } finally {
      failure.mockRestore();
    }
    await expect(new LocalSigmaDocStore(profile).loadDocumentWithRecovery(file.fileId))
      .resolves.toMatchObject({ ok: true, revision: file.revision + 1, document: { content: edited.content } });
  });

  it.each(["missing", "invalid"] as const)("keeps other files editable if the interrupted body is %s", async (state) => {
    const { file, peer, bodyPath } = await interruptSave(false);
    const original = await fs.readFile(bodyPath);
    if (state === "missing") await fs.unlink(bodyPath);
    else await fs.writeFile(bodyPath, "{");
    const sibling = (await peer.listFiles()).find(item => item.fileId !== file.fileId)!;
    const current = await peer.loadDocument(sibling.fileId);
    expect(current).not.toBeNull();
    await expect(peer.saveDocument(sibling.fileId, edit(current!, "unrelated"), { expectedRevision: sibling.revision }))
      .resolves.toMatchObject({ ok: true, revision: sibling.revision + 1 });
    await expect(peer.loadDocumentWithRecovery(file.fileId)).resolves.toMatchObject({ ok: false });
    await fs.writeFile(bodyPath, original);
    await expect(peer.loadDocumentWithRecovery(file.fileId)).resolves.toMatchObject({ ok: true, revision: file.revision + 1 });
  });

  it.each(["marker", "body"] as const)("does not return new contents at the old revision on a transient %s read failure", async (target) => {
    const { file, peer, bodyPath, edited } = await interruptSave(true);
    const read = fs.readFile;
    let failed = false;
    vi.spyOn(fs, "readFile").mockImplementation(async (...args) => {
      if (!failed && (target === "body" ? args[0] === bodyPath : String(args[0]).includes("document-save.pending"))) {
        failed = true;
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      }
      return read(...args);
    });
    await expect(peer.loadDocumentWithRecovery(file.fileId))
      .resolves.toMatchObject({ ok: true, revision: file.revision + 1, document: { content: edited.content } });
    expect(failed).toBe(true);
    expect(await peer.listFiles()).toContainEqual(expect.objectContaining({ title: "B", revision: file.revision + 1 }));
  });

  it.each(["before body", "after ledger"] as const)("handles marker cleanup failure %s without inventing a revision", async (phase) => {
    const { file, document } = await writer.createFileFromDocument({ document: edit(createBlankDocument("A"), "first") });
    const bodyPath = writer.documentBodyPath(file);
    const rename = fs.rename;
    const unlink = fs.unlink;
    let denied = false;
    vi.spyOn(fs, "unlink").mockImplementation(async filePath => {
      if (String(filePath).includes("document-save.pending")) {
        denied = true;
        throw new Error("cleanup denied");
      }
      await unlink(filePath);
    });
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (phase === "before body" && to === bodyPath) throw new Error("body failure");
      await rename(from, to);
    });
    const saved = await writer.saveDocument(file.fileId, edit(document, "second"), { expectedRevision: file.revision });
    expect(saved.ok).toBe(phase === "after ledger");
    expect(denied).toBe(true);
    vi.restoreAllMocks();
    const revision = file.revision + Number(phase === "after ledger");
    const fresh = new LocalSigmaDocStore(profile);
    await expect(fresh.loadDocumentWithRecovery(file.fileId)).resolves.toMatchObject({ ok: true, revision });
    await expect(fresh.saveDocument(file.fileId, edit(document, "third"), { expectedRevision: revision }))
      .resolves.toMatchObject({ ok: true, revision: revision + 1 });
  });

  it("does not scan bodies or take the writer lock on an ordinary list", async () => {
    const read = vi.spyOn(fs, "readFile");
    const open = vi.spyOn(fs, "open");
    expect(await writer.listFiles()).toHaveLength(1);
    expect(read.mock.calls.some(([file]) => String(file).endsWith(".sigmadoc.json"))).toBe(false);
    expect(open.mock.calls.some(([file]) => String(file).includes("library.lock"))).toBe(false);
  });

  it("does not touch the document if it cannot publish the recovery marker", async () => {
    const { file, document } = await writer.createFileFromDocument({ document: edit(createBlankDocument("A"), "first") });
    const body = writer.documentBodyPath(file);
    const original = await fs.readFile(body);
    const rename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).includes("document-save.pending")) throw new Error("no space for marker");
      await rename(from, to);
    });
    await expectSaveFailure(writer.saveDocument(file.fileId, edit(document, "second"), { expectedRevision: file.revision }), "no space for marker");
    await expect(fs.readFile(body)).resolves.toEqual(original);
    await expect(writer.loadDocumentWithRecovery(file.fileId)).resolves.toMatchObject({ ok: true, revision: file.revision });
  });

  it.each(["committed", "interrupted"] as const)("reads the right revision when save overlaps a read (%s)", async (mode) => {
    const { file, document } = await writer.createFileFromDocument({ document: edit(createBlankDocument("A"), "first") });
    const reader = new LocalSigmaDocStore(profile);
    const edited = edit(document, "first + second");
    const body = writer.documentBodyPath(file);
    const read = fs.readFile;
    let paused = false;
    const start = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    vi.spyOn(fs, "readFile").mockImplementation(async (...args) => {
      if (args[0] === body && !paused) {
        paused = true;
        start.resolve();
        await resume.promise;
      }
      return read(...args);
    });
    const snapshot = reader.loadDocumentWithRecovery(file.fileId);
    await start.promise;
    const failure = mode === "interrupted" ? failLedger() : undefined;
    try {
      const saved = await writer.saveDocument(file.fileId, edited, { expectedRevision: file.revision });
      expect(saved.ok).toBe(mode === "committed");
    } finally {
      failure?.mockRestore();
      resume.resolve();
    }
    await expect(snapshot).resolves.toMatchObject({
      ok: true, revision: file.revision + 1, document: { content: edited.content },
    });
  });
});
