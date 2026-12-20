import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { createTranslator } from "@/lib/i18n";
import type { PdfImportResult } from "@/lib/pdf-import/types";

import { extractPdfInChildProcess, renderPdfAttachmentInChildProcess, type PdfReaderChild } from "./pdf-reader-client";

const te = createTranslator("ja", "error");

class FakeReader extends EventEmitter implements PdfReaderChild {
  readonly sent: unknown[] = [];
  readonly kill = vi.fn(() => true);
  send(message: unknown): boolean {
    this.sent.push(message);
    return true;
  }
}

const RESULT: PdfImportResult = { pageCount: 1, pages: [], issues: [] };

describe("extractPdfInChildProcess", () => {
  it("sends the bytes, forwards progress and resolves with the child's result", async () => {
    const reader = new FakeReader();
    const progress: unknown[] = [];
    const bytes = new Uint8Array([37, 80, 68, 70]);
    const pending = extractPdfInChildProcess(bytes, { onProgress: (value) => progress.push(value) }, () => reader);

    expect(reader.sent).toEqual([{ type: "extract", bytes }]);
    reader.emit("message", { type: "progress", progress: { page: 1, pageCount: 1 } });
    reader.emit("message", { type: "result", result: RESULT });

    await expect(pending).resolves.toEqual(RESULT);
    expect(progress).toEqual([{ page: 1, pageCount: 1 }]);
    expect(reader.kill).toHaveBeenCalled();
  });

  it("rejects with the child's own message (encrypted, too many pages, ...)", async () => {
    const reader = new FakeReader();
    const pending = extractPdfInChildProcess(new Uint8Array([1]), {}, () => reader);
    reader.emit("message", { type: "error", message: te("electron.pdfImport.encrypted") });
    await expect(pending).rejects.toThrow(te("electron.pdfImport.encrypted"));
  });

  it("turns a native crash or out-of-memory exit of the reader into an error instead of taking the app down", async () => {
    const reader = new FakeReader();
    const pending = extractPdfInChildProcess(new Uint8Array([1]), {}, () => reader);
    // Windows のアクセス違反 (0xC0000005) で utility process が落ちた場合。
    reader.emit("exit", 3221225477, null);
    await expect(pending).rejects.toThrow("exit 3221225477");
    // 結果の後に来る exit は無視する。
    const second = new FakeReader();
    const done = extractPdfInChildProcess(new Uint8Array([1]), {}, () => second);
    second.emit("message", { type: "result", result: RESULT });
    second.emit("exit", 0, null);
    await expect(done).resolves.toEqual(RESULT);
  });

  it("reports a reader killed by a signal (posix crash) and a reader that fails to start", async () => {
    const crashed = new FakeReader();
    const pending = extractPdfInChildProcess(new Uint8Array([1]), {}, () => crashed);
    crashed.emit("exit", null, "SIGSEGV");
    await expect(pending).rejects.toThrow("SIGSEGV");

    const failed = new FakeReader();
    const failing = extractPdfInChildProcess(new Uint8Array([1]), {}, () => failed);
    failed.emit("error", new Error("spawn EACCES"));
    await expect(failing).rejects.toThrow("spawn EACCES");
  });

  it("rejects when the reader cannot be launched", async () => {
    await expect(extractPdfInChildProcess(new Uint8Array([1]), {}, () => {
      throw new Error("spawn failed");
    })).rejects.toThrow("spawn failed");
  });

  it("stops the reader when the window goes away", async () => {
    const reader = new FakeReader();
    const controller = new AbortController();
    const pending = extractPdfInChildProcess(new Uint8Array([1]), { signal: controller.signal }, () => reader);
    controller.abort();
    await expect(pending).rejects.toThrow(te("electron.pdfImport.cancelled"));
    expect(reader.kill).toHaveBeenCalled();
    reader.emit("message", { type: "result", result: RESULT });
  });
});

describe("renderPdfAttachmentInChildProcess", () => {
  const request = { filePath: "/data/a.pdf", outputDir: "/pages", filePrefix: "pdf-1", pageStart: 1, pageLimit: 4 };

  it("hands over only the path and returns the pages", async () => {
    const reader = new FakeReader();
    const result = { pageCount: 1, pages: [], nextPageStart: null };
    const pending = renderPdfAttachmentInChildProcess(request, {}, () => reader);
    expect(reader.sent).toEqual([{ type: "attachment-pages", ...request }]);
    reader.emit("message", { type: "attachment-pages-result", result });
    await expect(pending).resolves.toEqual(result);
    expect(reader.kill).toHaveBeenCalled();
  });

  it("tells apart a reported reason, a crash, a hang and a cancellation, and always stops the reader", async () => {
    const start = (options: Parameters<typeof renderPdfAttachmentInChildProcess>[1] = {}) => {
      const reader = new FakeReader();
      return { reader, pending: renderPdfAttachmentInChildProcess(request, options, () => reader) };
    };
    const reported = start();
    reported.reader.emit("message", { type: "error", message: "No password given", code: "password" });
    await expect(reported.pending).rejects.toMatchObject({ reason: "reported", code: "password" });

    const crashed = start();
    crashed.reader.emit("exit", 3221225477, null);
    await expect(crashed.pending).rejects.toMatchObject({ reason: "stopped", detail: "exit 3221225477" });

    const hung = start({ timeoutMs: 5 });
    await expect(hung.pending).rejects.toMatchObject({ reason: "timeout" });
    expect(hung.reader.kill).toHaveBeenCalled();

    const controller = new AbortController();
    const cancelled = start({ signal: controller.signal });
    controller.abort();
    await expect(cancelled.pending).rejects.toMatchObject({ reason: "cancelled" });
    expect(cancelled.reader.kill).toHaveBeenCalled();
  });
});
