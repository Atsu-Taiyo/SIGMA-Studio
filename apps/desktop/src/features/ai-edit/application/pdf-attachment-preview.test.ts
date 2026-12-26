// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ aiEdit: {
  openPdfPreview: vi.fn(), getPdfPreviewPage: vi.fn(), openPdfPreviewExternally: vi.fn(), closePdfPreview: vi.fn(),
} }));
vi.mock("@/lib/desktop-bridge", () => ({ getDesktopBridge: () => bridge }));

import { isPdfAttachment, PdfPreviewError, PdfPreviewSession } from "./pdf-attachment-preview";

const draft = { kind: "draft" as const, name: "a.pdf", dataUrl: `data:application/pdf;base64,${btoa("%PDF")}` };
let live: Set<string>;
beforeEach(() => {
  live = new Set();
  let next = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => { const url = `blob:${next += 1}`; live.add(url); return url; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => { live.delete(url); });
  bridge.aiEdit.openPdfPreview.mockResolvedValue({ ok: true, previewId: "p" });
  bridge.aiEdit.getPdfPreviewPage.mockResolvedValue({ ok: true, bytes: new Uint8Array([1]), mimeType: "image/png", pageCount: 20 });
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("PdfPreviewSession", () => {
  it("sends the bytes of an unsent PDF, and only the room and id of a sent one", async () => {
    await new PdfPreviewSession(draft).page(1);
    expect(bridge.aiEdit.openPdfPreview).toHaveBeenLastCalledWith({ kind: "draft", name: "a.pdf", bytes: new Uint8Array([37, 80, 68, 70]) });
    const sent = { kind: "sent" as const, name: "a.pdf", roomId: "r", attachmentId: "x", fileSize: 4 };
    await new PdfPreviewSession(sent).page(1);
    expect(bridge.aiEdit.openPdfPreview).toHaveBeenLastCalledWith(sent);
  });

  it("reuses a page it has drawn and keeps only a few pictures in memory", async () => {
    const session = new PdfPreviewSession(draft);
    await session.page(1);
    await session.page(1);
    expect(bridge.aiEdit.getPdfPreviewPage).toHaveBeenCalledTimes(1);
    for (let page = 2; page <= 12; page += 1) await session.page(page);
    await vi.waitFor(() => expect(live.size).toBe(6));
  });

  it("releases every picture and the main-process copy when closed, even one still being drawn", async () => {
    const session = new PdfPreviewSession(draft);
    await session.page(1);
    const late = session.page(2);
    session.close();
    session.close();
    await expect(late).rejects.toBeInstanceOf(PdfPreviewError);
    await vi.waitFor(() => expect(live.size).toBe(0));
    expect(bridge.aiEdit.closePdfPreview).toHaveBeenCalledTimes(1);
    expect(bridge.aiEdit.closePdfPreview).toHaveBeenCalledWith("p");
  });

  it("passes on why it cannot be shown, and tries again when asked again", async () => {
    bridge.aiEdit.openPdfPreview.mockResolvedValueOnce({ ok: false, reason: "missing" });
    await expect(new PdfPreviewSession(draft).page(1)).rejects.toMatchObject({ reason: "missing" });
    const session = new PdfPreviewSession(draft);
    bridge.aiEdit.getPdfPreviewPage.mockResolvedValueOnce({ ok: false, reason: "failed" });
    await expect(session.page(1)).rejects.toMatchObject({ reason: "failed" });
    await expect(session.page(1)).resolves.toMatchObject({ pageCount: 20 });
  });
});

it("recognizes a PDF by type first, by name when the type is unknown", () => {
  expect(isPdfAttachment({ name: "a", mimeType: "application/pdf" })).toBe(true);
  expect(isPdfAttachment({ name: "a.PDF", mimeType: null })).toBe(true);
  expect(isPdfAttachment({ name: "a.pdf", mimeType: "image/png" })).toBe(false);
});
