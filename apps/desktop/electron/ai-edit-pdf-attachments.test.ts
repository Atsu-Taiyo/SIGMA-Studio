import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_AI_EDIT_PDF_BYTES } from "@/lib/ai/ai-edit-attachment-limits";
import type { AiEditRunEvent } from "@/lib/ai/ai-edit-runtime";
import type { AiEditAttachment } from "@/lib/ai/sigma-doc-agent-tools";
import type { PageGeometry } from "@/lib/pdf-import/page-geometry";
import { createTranslator } from "@/lib/i18n";
import { AiEditPdfPreparationCancelledError, prepareAiEditPdfAttachments } from "./ai-edit-pdf-attachments";
import { AiEditPdfStore, MAX_STORED_PDFS_PER_ROOM } from "./ai-edit-pdf-store";
import type { AiEditProvider } from "./ai-edit-provider";
import { PdfReaderError, type renderPdfAttachmentInChildProcess } from "./pdf-reader-client";

const te = createTranslator("ja", "error");
type Render = typeof renderPdfAttachmentInChildProcess;
type Payload = { instruction?: string; roomId?: string; agentThreadId?: string; attachments: AiEditAttachment[]; conversationPdfs?: AiEditAttachment[] };

let userDataPath: string;
let store: AiEditPdfStore;

beforeEach(async () => {
  userDataPath = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ai-pdf-prepare-"));
  store = new AiEditPdfStore(userDataPath);
});
afterEach(async () => {
  await fs.rm(userDataPath, { recursive: true, force: true });
});

const pdf = (name: string, body = name): AiEditAttachment => ({
  id: `media_${name}`, name, mimeType: "application/pdf",
  dataUrl: `data:application/pdf;base64,${Buffer.from(body).toString("base64")}`,
});

/** 21ページの PDF を読む子プロセスの代わり。ページ画像は本物と同じく outputDir に書く。 */
const renderPages = (pageCount = 21) => vi.fn<Render>(async (request) => {
  await fs.mkdir(request.outputDir, { recursive: true });
  const pages = await Promise.all(Array.from({ length: Math.min(request.pageLimit, pageCount) }, async (_, index) => {
    const previewFile = path.join(request.outputDir, `${request.filePrefix}-page-${index + 1}.png`);
    await fs.writeFile(previewFile, "png");
    return { pageNumber: index + 1, text: `text ${index + 1}`, previewFile, geometry: { pageWidthPx: index + 1 } as PageGeometry };
  }));
  return { pageCount, pages, nextPageStart: pages.length < pageCount ? pages.length + 1 : null };
});

function prepare(payload: Payload, options: { provider?: AiEditProvider; render?: Render; signal?: AbortSignal; events?: AiEditRunEvent[]; runId?: string } = {}) {
  return prepareAiEditPdfAttachments({
    payload, userDataPath, store, locale: "ja",
    provider: options.provider ?? "chatgpt",
    runId: options.runId ?? "run_1",
    signal: options.signal ?? new AbortController().signal,
    onEvent: (event) => options.events?.push(event),
    render: options.render ?? renderPages(),
  });
}

const storedPdfs = async () => (await fs.readdir(path.join(userDataPath, "data", "ai-chat-attachments"), { recursive: true }).catch(() => [] as string[]))
  .filter((name) => name.endsWith(".pdf"));

describe("prepareAiEditPdfAttachments", () => {
  it("moves the PDF out of the payload, attaches its first pages and shows progress", async () => {
    const payload: Payload = { roomId: "room_1", attachments: [
      { id: "photo", name: "photo.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
      pdf("練習問題.pdf"), pdf("解答.pdf"),
    ] };
    const events: AiEditRunEvent[] = [];
    const prepared = await prepare(payload, { events });

    const [photo, first, second] = payload.attachments;
    expect(photo).toEqual({ id: "photo", name: "photo.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" });
    expect(first.dataUrl).toBe("data:application/pdf;base64,");
    await expect(fs.readFile(first.filePath!, "utf8")).resolves.toBe("練習問題.pdf");
    expect(first.pdf).toMatchObject({ delivery: "pages", pageCount: 21 });
    expect(first.pdf?.pages?.map((page) => page.pageNumber)).toEqual([1, 2, 3, 4]);
    expect(second.pdf?.pages?.[0].previewFile).not.toBe(first.pdf?.pages?.[0].previewFile);
    expect(events.map((event) => [event.itemId, event.itemStatus])).toEqual([
      ["pdf-attachment-0", "started"], ["pdf-attachment-0", "completed"],
      ["pdf-attachment-1", "started"], ["pdf-attachment-1", "completed"],
    ]);
    expect(events[0].message).toContain("練習問題.pdf");

    await prepared.cleanup();
    await expect(fs.access(first.pdf!.pages![0].previewFile)).rejects.toThrow();
    await expect(fs.access(first.filePath!)).resolves.toBeUndefined();
  });

  it("does not attach the same PDF again once the same conversation has received it", async () => {
    const first: Payload = { roomId: "room_1", attachments: [pdf("a.pdf")] };
    await (await prepare(first)).recordDelivered("thread_1");

    const render = renderPages();
    const again: Payload = { roomId: "room_1", agentThreadId: "thread_1", attachments: [pdf("a.pdf")] };
    await prepare(again, { render });
    expect(render).not.toHaveBeenCalled();
    expect(again.attachments[0].pdf).toEqual({ delivery: "conversation", pageCount: 21 });
    expect(again.conversationPdfs).toBeUndefined();

    // 別の AI の会話へ切り替えた・新しい会話になったときは、付け直す。
    const other: Payload = { roomId: "room_1", agentThreadId: "thread_2", attachments: [pdf("a.pdf")] };
    await prepare(other);
    expect(other.attachments[0].pdf?.delivery).toBe("pages");
  });

  it("does not treat a PDF as received when the run never reported success", async () => {
    await prepare({ roomId: "room_1", attachments: [pdf("a.pdf")] });
    const retry: Payload = { roomId: "room_1", agentThreadId: "thread_1", attachments: [pdf("a.pdf")] };
    await prepare(retry);
    expect(retry.attachments[0].pdf?.delivery).toBe("pages");
  });

  it("keeps earlier PDFs of the conversation readable on follow-up turns, and only there", async () => {
    await (await prepare({ roomId: "room_1", attachments: [pdf("a.pdf")] })).recordDelivered("thread_1");
    const followUp: Payload = { roomId: "room_1", agentThreadId: "thread_1", attachments: [] };
    await prepare(followUp);
    expect(followUp.conversationPdfs).toMatchObject([{ id: "media_a.pdf", name: "a.pdf", pdf: { delivery: "conversation", pageCount: 21 } }]);

    const switched: Payload = { roomId: "room_1", attachments: [] };
    await prepare(switched, { provider: "claude" });
    expect(switched.conversationPdfs?.[0].pdf?.delivery).toBe("available");

    const otherRoom: Payload = { roomId: "room_2", attachments: [] };
    await prepare(otherRoom);
    expect(otherRoom.conversationPdfs).toBeUndefined();
  });

  it("gives Claude the PDF itself, refusing only one that is known to be unreadable", async () => {
    const payload: Payload = { roomId: "room_1", attachments: [pdf("a.pdf")] };
    const render = renderPages(5);
    await prepare(payload, { provider: "claude", render });
    expect(render.mock.calls[0][0].pageLimit).toBe(0);
    expect(payload.attachments[0].pdf).toEqual({ delivery: "document", pageCount: 5 });

    const crashed: Payload = { attachments: [pdf("b.pdf")] };
    await prepare(crashed, { provider: "claude", render: async () => { throw new PdfReaderError("stopped", "exit 1"); } });
    expect(crashed.attachments[0].pdf).toEqual({ delivery: "document", pageCount: null });

    await expect(prepare({ attachments: [pdf("c.pdf")] }, {
      provider: "claude", render: async () => { throw new PdfReaderError("reported", "x", "password"); },
    })).rejects.toThrow(te("electron.pdfAttachment.password", { replace: { name: "c.pdf" } }));
  });

  it.each(["chatgpt", "claude"] as const)("gives %s the measured layout only when the page is to be reproduced", async (provider) => {
    const reproduce: Payload = { instruction: "1ページ目を再現して", attachments: [pdf("a.pdf")] };
    await prepare(reproduce, { provider });
    expect(reproduce.attachments[0].pdf?.delivery).toBe(provider === "claude" ? "document" : "pages");
    expect(reproduce.attachments[0].pdf?.pageGeometry?.map(({ pageNumber, geometry }) => [pageNumber, geometry.pageWidthPx])).toEqual([[1, 1], [2, 2], [3, 3], [4, 4]]);

    const summarize: Payload = { instruction: "この資料を要約して", attachments: [pdf("b.pdf")] };
    await prepare(summarize, { provider });
    expect(summarize.attachments[0].pdf).not.toHaveProperty("pageGeometry");
    expect(summarize.attachments[0].pdf?.pages?.[0] ?? {}).not.toHaveProperty("geometry");
  });

  it.each([
    ["password", new PdfReaderError("reported", "No password given", "password"), te("electron.pdfAttachment.password", { replace: { name: "a.pdf" } })],
    ["damaged", new PdfReaderError("reported", "Invalid PDF structure.", "invalid"), te("electron.pdfAttachment.invalid", { replace: { name: "a.pdf" } })],
    ["timeout", new PdfReaderError("timeout", "60000ms"), te("electron.pdfAttachment.timeout", { replace: { name: "a.pdf", seconds: 60 } })],
    ["crash", new PdfReaderError("stopped", "exit 3221225477"), te("electron.pdfAttachment.failed", { replace: { name: "a.pdf", detail: "exit 3221225477" } })],
  ])("explains a %s failure before anything is sent and leaves nothing behind", async (_label, error, message) => {
    await expect(prepare({ attachments: [pdf("a.pdf")] }, { render: async () => { throw error; } })).rejects.toThrow(message);
    expect(await storedPdfs()).toEqual([]);
  });

  it("does not remember rejected PDFs or evict earlier attachments from a full conversation", async () => {
    const roomId = "room_full";
    for (let index = 0; index < MAX_STORED_PDFS_PER_ROOM; index += 1) {
      await store.save(roomId, { id: `valid_${index}`, name: `valid_${index}.pdf` }, Buffer.from(`valid ${index}`).toString("base64"), async () => ({ pageCount: 1 }));
    }
    const before = await store.list(roomId);

    await expect(prepare({ roomId, attachments: [pdf("rejected.pdf")] }, {
      render: async () => { throw new PdfReaderError("reported", "invalid", "invalid"); },
    })).rejects.toThrow("rejected.pdf");

    expect(await store.list(roomId)).toEqual(before);
    expect(await storedPdfs()).toHaveLength(MAX_STORED_PDFS_PER_ROOM);
    const followUp: Payload = { roomId, attachments: [] };
    await prepare(followUp);
    expect(followUp.conversationPdfs?.map(item => item.name)).not.toContain("rejected.pdf");
  });

  it("refuses a PDF over the size limit without writing it", async () => {
    const huge = { ...pdf("huge.pdf"), dataUrl: `data:application/pdf;base64,${"A".repeat(Math.ceil((MAX_AI_EDIT_PDF_BYTES + 4) / 3) * 4)}` };
    await expect(prepare({ attachments: [huge] })).rejects.toThrow("90MB");
    expect(await storedPdfs()).toEqual([]);
  });

  it("stops when the user cancels while a PDF is being converted", async () => {
    const controller = new AbortController();
    const pending = prepare({ roomId: "room_cancelled", attachments: [pdf("a.pdf")] }, {
      signal: controller.signal,
      render: (_request, options) => new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new PdfReaderError("cancelled", "cancelled")));
        controller.abort();
      }),
    });
    await expect(pending).rejects.toBeInstanceOf(AiEditPdfPreparationCancelledError);
    expect(await store.list("room_cancelled")).toEqual([]);
    expect(await storedPdfs()).toEqual([]);
  });

  it("ignores a file path or delivery sent by the renderer", async () => {
    const payload: Payload = {
      conversationPdfs: [{ ...pdf("x.pdf"), filePath: "/etc/hosts" }],
      attachments: [{ id: "n", name: "n.txt", mimeType: "text/plain", dataUrl: "data:text/plain;base64,QQ==", filePath: "/etc/hosts", pdf: { delivery: "document", pageCount: 1 } }],
    };
    await prepare(payload);
    expect(payload.conversationPdfs).toBeUndefined();
    expect(payload.attachments[0]).toEqual({ id: "n", name: "n.txt", mimeType: "text/plain", dataUrl: "data:text/plain;base64,QQ==" });
  });

  it("deletes the PDF of a run without a conversation when the run ends", async () => {
    const prepared = await prepare({ attachments: [pdf("a.pdf")] });
    expect(await storedPdfs()).toHaveLength(1);
    await prepared.cleanup();
    expect(await storedPdfs()).toEqual([]);
  });
});

describe("AiEditPdfStore", () => {
  const save = (room: string, body: string) => store.save(room, { id: body, name: `${body}.pdf` }, Buffer.from(body).toString("base64"), async () => ({ pageCount: 1 }));

  it("stores identical bytes once, also across decode chunks", async () => {
    const bytes = Buffer.alloc(7 * 1024 * 1024 + 1, 3);
    const { pdf: first } = await store.save("room", { id: "1", name: "a.pdf" }, bytes.toString("base64"), async () => ({ pageCount: 1 }));
    const { pdf: second } = await store.save("room", { id: "2", name: "b.pdf" }, bytes.toString("base64"), async () => ({ pageCount: 1 }));
    expect(second.filePath).toBe(first.filePath);
    expect((await fs.readFile(first.filePath)).equals(bytes)).toBe(true);
    expect(await store.list("room")).toMatchObject([{ attachmentId: "2", name: "b.pdf", fileSize: bytes.length }]);
  });

  it("keeps an attachment private to its preparation until it is ready, without blocking other saves", async () => {
    let finishPreparation!: () => void;
    let notifyStarted!: () => void;
    const started = new Promise<void>(resolve => { notifyStarted = resolve; });
    const gate = new Promise<void>(resolve => { finishPreparation = resolve; });
    const pending = store.save("waiting", { id: "pending", name: "pending.pdf" }, "QQ==", async staged => {
      expect(await fs.readFile(staged.filePath, "utf8")).toBe("A");
      notifyStarted();
      await gate;
      return { pageCount: 2 };
    });
    try {
      await started;
      expect(await store.list("waiting")).toEqual([]);
      await save("other", "other");
      expect(await store.list("other")).toHaveLength(1);
    } finally {
      finishPreparation();
      await pending;
    }
    expect(await store.list("waiting")).toMatchObject([{ attachmentId: "pending", pageCount: 2 }]);
  });

  it("still returns a committed attachment when eviction cleanup fails and retries safely", async () => {
    const room = "room_cleanup";
    for (let index = 0; index < MAX_STORED_PDFS_PER_ROOM; index += 1) await save(room, `pdf${index}`);
    const oldest = (await store.list(room)).at(-1)!;
    const rm = fs.rm.bind(fs);
    const remove = vi.spyOn(fs, "rm").mockImplementation(async (file, options) => {
      if (file === oldest.filePath) throw new Error("file is locked");
      await rm(file, options);
    });
    try {
      await expect(save(room, "new")).resolves.toMatchObject({ pdf: { name: "new.pdf" } });
    } finally {
      remove.mockRestore();
    }
    expect((await store.list(room)).map(item => item.name)).not.toContain(oldest.name);
    expect(await fs.readFile(oldest.filePath, "utf8")).toBe("pdf0");

    await save(room, "another");
    await expect(fs.access(oldest.filePath)).rejects.toThrow();
    expect(await storedPdfs()).toHaveLength(MAX_STORED_PDFS_PER_ROOM);
  });

  it("keeps a bounded number per conversation and drops conversations that no longer exist", async () => {
    for (let index = 0; index < MAX_STORED_PDFS_PER_ROOM + 2; index += 1) await save("room_1", `pdf${index}`);
    await save("room_2", "other");
    expect((await store.list("room_1")).map((item) => item.attachmentId)[0]).toBe(`pdf${MAX_STORED_PDFS_PER_ROOM + 1}`);
    expect(await storedPdfs()).toHaveLength(MAX_STORED_PDFS_PER_ROOM + 1);

    await store.sweep(["room_2"]);
    expect(await store.list("room_1")).toEqual([]);
    expect(await store.list("room_2")).toHaveLength(1);
    await store.deleteRoom("room_2");
    expect(await storedPdfs()).toEqual([]);
  });
});
