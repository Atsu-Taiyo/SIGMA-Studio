import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaDocument } from "@/types/sigma-doc";
import { LocalSigmaDocStore } from "./local-sigma-doc-store";
import { saveFailureMessage } from "./save-failure";

function edit(document: SigmaDocument, text: string): SigmaDocument {
  return {
    ...document,
    content: [{ type: "paragraph", id: "p_shared", children: [{ type: "text", text }] }],
  };
}

describe("one revision per distinct local save with active filesystem observers", () => {
  let profile: string;
  let writer: LocalSigmaDocStore;
  const stops: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    profile = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-peer-watch-"));
    writer = new LocalSigmaDocStore(profile);
    await writer.initializeWorkspace({ initialDocument: createBlankDocument("別の教材") });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(stops.splice(0).map(stop => stop()));
    await fs.rm(profile, { recursive: true, force: true });
  });

  function observe(store: LocalSigmaDocStore) {
    const seen: string[] = [];
    stops.push(store.watch(event => {
      if (event.type === "document" && event.change === "changed") seen.push(event.fileId);
    }));
    return (fileId: string, timeout = 5000) => vi.waitFor(() => expect(seen).toContain(fileId), { timeout });
  }

  async function seed() {
    return writer.createFileFromDocument({ document: edit(createBlankDocument("題名と時刻は固定"), "A") });
  }

  it.each(["save", "recovery", "external"] as const)("notifies both observers without advancing the ledger twice (%s)", async mode => {
    const { file, document } = await seed();
    const peers = [new LocalSigmaDocStore(profile), new LocalSigmaDocStore(profile)];
    const observed = peers.map(observe);
    const edited = edit(document, "B");
    const revision = file.revision + 1;
    const body = writer.documentBodyPath(file);
    if (mode === "external") {
      // Replace by rename so a watcher never reads half of a test fixture.
      await fs.writeFile(body + ".other", JSON.stringify(edited));
      await fs.rename(body + ".other", body);
    } else {
      const rename = fs.rename;
      if (mode === "recovery") {
        const ledger = path.join(profile, "data", "library.json");
        let failed = false;
        vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
          if (!failed && to === ledger) {
            failed = true;
            throw new Error("ledger not committed");
          }
          await rename(from, to);
        });
      }
      const saved = await writer.saveDocument(file.fileId, edited, { expectedRevision: file.revision });
      vi.restoreAllMocks();
      if (mode === "save") expect(saved).toMatchObject({ ok: true, revision });
      else {
        // The user reads what to do next; which step failed is in the log.
        expect(saved).toEqual({ ok: false, error: saveFailureMessage(new Error("ledger not committed")) });
        expect(await fs.readFile(path.join(profile, "data", "logs", "ledger.log"), "utf8")).toContain("ledger not committed");
      }
    }

    await Promise.all(observed.map(wait => wait(file.fileId)));
    for (const peer of peers) {
      await expect(peer.loadDocumentWithRecovery(file.fileId)).resolves
        .toMatchObject({ ok: true, revision, document: { content: edited.content } });
    }
    const fresh = new LocalSigmaDocStore(profile);
    await expect(fresh.loadDocumentWithRecovery(file.fileId)).resolves
      .toMatchObject({ ok: true, revision, document: { content: edited.content } });
    if (mode === "external") {
      const stale = await writer.saveDocument(file.fileId, edit(document, "AC"), { expectedRevision: file.revision });
      expect(stale).toMatchObject({ ok: false, code: "revision-mismatch", currentRevision: revision });
    }
    const next = await writer.saveDocument(file.fileId, edit(edited, "BC"), { expectedRevision: revision });
    expect(next).toMatchObject({ ok: true, revision: revision + 1 });
    expect(JSON.parse(await fs.readFile(body, "utf8")).content).toEqual(edit(document, "BC").content);
  });

  it("releases the ledger lock before stopping from a document notification", async () => {
    const { file, document } = await seed();
    const peer = new LocalSigmaDocStore(profile);
    const stopped = new Promise<void>(resolve => {
      const stop = peer.watch(event => {
        if (event.type === "document" && event.fileId === file.fileId) resolve(stop());
      });
      stops.push(stop);
    });
    const body = writer.documentBodyPath(file);
    await fs.writeFile(body + ".other", JSON.stringify(edit(document, "B")));
    await fs.rename(body + ".other", body);
    await stopped;
    expect(await fs.readdir(path.join(profile, "data", "locks"))).not.toContain("library.lock");
  });

  it("keeps the initial revision of a new material created in another store", async () => {
    const peer = new LocalSigmaDocStore(profile);
    const observed = observe(peer);
    const { file, document } = await seed();
    expect(file).not.toHaveProperty("bodySha256");
    await observed(file.fileId);
    await expect(peer.loadDocumentWithRecovery(file.fileId)).resolves
      .toMatchObject({ ok: true, revision: file.revision, document: { content: document.content } });
  });

  it("rejects an obsolete save even before observers run, then lets the reader continue from the new body", async () => {
    const { file, document } = await seed();
    const peer = new LocalSigmaDocStore(profile);
    const body = writer.documentBodyPath(file);
    const edited = edit(document, "B");
    await fs.writeFile(body, JSON.stringify(edited));
    const stale = await writer.saveDocument(file.fileId, edit(document, "AC"), { expectedRevision: file.revision });
    expect(stale).toMatchObject({ ok: false, code: "revision-mismatch", currentRevision: file.revision + 1 });
    expect(JSON.parse(await fs.readFile(body, "utf8")).content).toEqual(edited.content);
    const current = await peer.loadDocumentWithRecovery(file.fileId);
    if (!current.ok) throw new Error(current.error);
    expect(current.revision).toBe(file.revision + 1);
    const next = await peer.saveDocument(file.fileId, edit(current.document, "BC"), { expectedRevision: current.revision });
    expect(next).toMatchObject({ ok: true, revision: file.revision + 2 });
  });

  it("keeps one revision when the watcher notices a replacement only after a stale save was refused (#856)", { timeout: 20_000 }, async () => {
    const { file, document } = await seed();
    const probe = await writer.createFileFromDocument({ document: edit(createBlankDocument("監視の確認"), "P") });
    const observed = observe(writer);
    // macOS starts delivering fs.watch events shortly after watch() returns.
    // Wait for a real notification about another material before racing it.
    const probeBody = writer.documentBodyPath(probe.file);
    await vi.waitFor(async () => {
      await fs.writeFile(probeBody + ".other", JSON.stringify(edit(probe.document, `P${Date.now()}`)));
      await fs.rename(probeBody + ".other", probeBody);
      await observed(probe.file.fileId, 500);
    }, { timeout: 10_000, interval: 0 });
    const body = writer.documentBodyPath(file);
    const replaced = JSON.stringify(edit(document, "B"));
    // Completed rename replacement, then a save from the old body inside the watcher's wait.
    await fs.writeFile(body + ".other", replaced);
    await fs.rename(body + ".other", body);
    await expect(writer.saveDocument(file.fileId, edit(document, "AC"), { expectedRevision: file.revision }))
      .resolves.toMatchObject({ ok: false, code: "revision-mismatch", currentRevision: file.revision + 1 });
    expect(await fs.readFile(body, "utf8")).toBe(replaced);
    // The late notification must not publish the same body again.
    await observed(file.fileId);
    const fresh = new LocalSigmaDocStore(profile);
    for (const store of [writer, fresh]) {
      await expect(store.loadDocumentWithRecovery(file.fileId)).resolves
        .toMatchObject({ ok: true, revision: file.revision + 1, document: { content: edit(document, "B").content } });
    }
    await expect(writer.saveDocument(file.fileId, edit(document, "BC"), { expectedRevision: file.revision + 1 }))
      .resolves.toMatchObject({ ok: true, revision: file.revision + 2 });
  });

  it("returns the external revision on open even before the watcher runs", async () => {
    const { file, document } = await seed();
    const edited = edit(document, "B");
    await fs.writeFile(writer.documentBodyPath(file), JSON.stringify(edited));
    const peer = new LocalSigmaDocStore(profile);
    const current = await peer.loadDocumentWithRecovery(file.fileId);
    if (!current.ok) throw new Error(current.error);
    expect(current.revision).toBe(file.revision + 1);
    expect(current.document.content).toEqual(edited.content);
    await expect(writer.saveDocument(file.fileId, edit(document, "AC"), { expectedRevision: file.revision }))
      .resolves.toMatchObject({ ok: false, code: "revision-mismatch", currentRevision: current.revision });
    await expect(peer.saveDocument(file.fileId, edit(current.document, "BC"), { expectedRevision: current.revision }))
      .resolves.toMatchObject({ ok: true, revision: current.revision + 1 });
  });

  it("protects an opened legacy document without rewriting the library just to record a digest", async () => {
    const { file, document } = await seed();
    const ledgerPath = path.join(profile, "data", "library.json");
    const ledger = JSON.parse(await fs.readFile(ledgerPath, "utf8"));
    for (const row of ledger.files) delete row.bodySha256;
    const original = JSON.stringify(ledger);
    await fs.writeFile(ledgerPath, original);
    const peer = new LocalSigmaDocStore(profile);
    const opened = await peer.loadDocumentWithRecovery(file.fileId);
    if (!opened.ok) throw new Error(opened.error);
    expect(await fs.readFile(ledgerPath, "utf8")).toBe(original);
    const body = writer.documentBodyPath(file);
    const external = JSON.stringify(edit(document, "B"));
    await fs.writeFile(body, external);
    await expect(peer.saveDocument(file.fileId, edit(opened.document, "AC"), { expectedRevision: opened.revision }))
      .resolves.toMatchObject({ ok: false, code: "revision-mismatch", currentRevision: opened.revision + 1 });
    expect(await fs.readFile(body, "utf8")).toBe(external);
  });

  it("does not replace invalid external bytes with a stale document", async () => {
    const { file, document } = await seed();
    const body = writer.documentBodyPath(file);
    await fs.writeFile(body, "{broken");
    const result = await writer.saveDocument(file.fileId, edit(document, "AC"), { expectedRevision: file.revision });
    expect(result.ok).toBe(false);
    expect(await fs.readFile(body, "utf8")).toBe("{broken");
    await expect(writer.loadDocumentWithRecovery(file.fileId)).resolves.toMatchObject({ ok: false, failureKind: "json" });
  });

  it("does not mistake an external revert to our earlier exact bytes for our own write", async () => {
    const { file, document } = await seed();
    const body = writer.documentBodyPath(file);
    const initial = await fs.readFile(body);
    const peer = new LocalSigmaDocStore(profile);
    await expect(peer.saveDocument(file.fileId, edit(document, "B"), { expectedRevision: file.revision }))
      .resolves.toMatchObject({ ok: true, revision: file.revision + 1 });
    const observed = observe(writer);
    await fs.writeFile(body + ".other", initial);
    await fs.rename(body + ".other", body);
    await observed(file.fileId);
    await expect(writer.loadDocumentWithRecovery(file.fileId)).resolves
      .toMatchObject({ ok: true, revision: file.revision + 2, document: { content: document.content } });
  });
});
