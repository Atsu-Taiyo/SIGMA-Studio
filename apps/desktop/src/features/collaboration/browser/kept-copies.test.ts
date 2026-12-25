import { describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createMemoryStoreBackend } from "@/lib/runtime/browser/memory-backend";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { CopyNotKept, KeptCopies } from "./kept-copies";

const material = (title: string, text: string): SigmaDocument => ({ ...createBlankDocument(title), docId: "doc_shared", content: [{ id: "p", type: "paragraph", children: [{ type: "text", text }] }] });
const texts = async (copies: KeptCopies) => (await copies.list()).map(copy => (copy.document.content[0] as { children: { text: string }[] }).children[0]!.text);

describe("what a browser keeps of a shared material", () => {
  it("is a document of the person's own, which is there until it is deleted", async () => {
    const backend = createMemoryStoreBackend(["copies"]), copies = new KeptCopies("alice", backend), source = material("二次関数", "Never sent");
    const copy = await copies.keep(source);
    expect(copy.document).toEqual({ ...source, docId: expect.stringMatching(/^doc_/), metadata: { ...source.metadata, title: "二次関数 のコピー" } });
    expect(copy.document.docId).not.toBe(source.docId);
    expect(parseSigmaDocument(copy.document)).toEqual(copy.document);
    // Another visit, with nothing of the first one but the store.
    const later = new KeptCopies("alice", backend);
    expect(await later.list()).toEqual([copy]);
    await later.remove(copy.id);
    expect(await copies.list()).toEqual([]);
  });

  it("is one copy when the same is kept again, and another one when it is not the same", async () => {
    const copies = new KeptCopies("alice", createMemoryStoreBackend(["copies"])), source = material("二次関数", "Never sent");
    await copies.keep(source);
    await copies.keep(structuredClone(source));
    expect(await texts(copies)).toEqual(["Never sent"]);
    await copies.keep(material("二次関数", "Never sent either"));
    expect((await texts(copies)).sort()).toEqual(["Never sent", "Never sent either"]);
  });

  it("is listed from the newest", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const copies = new KeptCopies("alice", createMemoryStoreBackend(["copies"]));
      for (const day of ["02", "03", "01"]) {
        vi.setSystemTime(`2026-12-${day}T00:00:00Z`);
        await copies.keep(material("二次関数", day));
      }
      expect(await texts(copies)).toEqual(["03", "02", "01"]);
    } finally { vi.useRealTimers(); }
  });

  it("is seen and deleted by its own account only", async () => {
    const backend = createMemoryStoreBackend(["copies"]), alice = new KeptCopies("alice", backend), bob = new KeptCopies("bob", backend);
    const { id } = await alice.keep(material("二次関数", "Alice"));
    await bob.keep(material("二次関数", "Bob"));
    await bob.remove(id);
    expect([await texts(alice), await texts(bob)]).toEqual([["Alice"], ["Bob"]]);
  });

  it.each(["is refused", "is not there afterwards", "is not the same afterwards"])("tells that it is not kept when the write %s, with what it would have held", async how => {
    const backend = createMemoryStoreBackend(["copies"]), full = new DOMException("No room", "QuotaExceededError");
    const copies = new KeptCopies("alice", {
      read: backend.read,
      write: async (stores, run) => {
        if (how === "is refused") throw full;
        return backend.write(stores, tx => run({ ...tx, put: async (store, key, value) => {
          if (how === "is not the same afterwards") await tx.put(store, key, { ...value as object, document: null });
        } }));
      },
    });
    const error = await copies.keep(material("二次関数", "Never sent")).then(() => undefined, (error: unknown) => error);
    expect(error).toBeInstanceOf(CopyNotKept);
    expect((error as CopyNotKept).document).toMatchObject({ metadata: { title: "二次関数 のコピー" }, content: [{ children: [{ text: "Never sent" }] }] });
    if (how === "is refused") expect((error as CopyNotKept).cause).toBe(full);
  });
});
