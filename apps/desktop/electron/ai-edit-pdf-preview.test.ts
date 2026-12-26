import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiEditPdfPreviews, pdfFileName, type AiEditPdfPreviewDeps } from "./ai-edit-pdf-preview";
import { PdfReaderError } from "./pdf-reader-client";

const PICTURE = { bytes: new Uint8Array([1]), mimeType: "image/png", pageCount: 8 };
let directory: string;
let temporaryRoot: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ai-pdf-preview-"));
  temporaryRoot = path.join(directory, "previews");
});
afterEach(() => fs.rm(directory, { recursive: true, force: true }));

function previews(options: Partial<AiEditPdfPreviewDeps> = {}) {
  const drawPage = vi.fn<NonNullable<AiEditPdfPreviewDeps["drawPage"]>>(async () => PICTURE);
  const openPath = vi.fn(async () => "");
  const list = vi.fn<AiEditPdfPreviewDeps["store"]["list"]>(async () => []);
  return { drawPage, openPath, list, target: new AiEditPdfPreviews({ store: { list }, temporaryRoot, openPath, drawPage, ...options }) };
}
const folders = () => fs.readdir(temporaryRoot).catch(() => [] as string[]);
async function opened(target: AiEditPdfPreviews, source: unknown): Promise<string> {
  const result = await target.openPreview(source);
  if (!result.ok) throw new Error(result.reason);
  return result.previewId;
}
const draft = { kind: "draft", name: "練習.pdf", bytes: new Uint8Array(Buffer.from("%PDF")) };

describe("AiEditPdfPreviews", () => {
  it("shows a PDF that has not been sent yet, and leaves nothing behind when closed", async () => {
    const { target, drawPage } = previews();
    const id = await opened(target, draft);
    await expect(target.page(id, 3)).resolves.toEqual({ ok: true, ...PICTURE });
    const [request] = drawPage.mock.calls[0]!;
    expect(request.pageNumber).toBe(3);
    await expect(fs.readFile(request.filePath, "utf8")).resolves.toBe("%PDF");

    await target.closePreview(id);
    expect(await folders()).toEqual([]);
    await expect(target.page(id, 1)).resolves.toEqual({ ok: false, reason: "failed" });
  });

  it("finds a sent PDF by its id, or by name and size once the same file was attached again", async () => {
    const filePath = path.join(directory, "stored.pdf");
    await fs.writeFile(filePath, "%PDF");
    const { target, list, drawPage } = previews();
    list.mockResolvedValue([{ attachmentId: "new", name: "2.pdf", fileSize: 4, filePath }] as never);
    const sent = { kind: "sent", name: "2.pdf", roomId: "room", attachmentId: "new", fileSize: 4 };
    await target.page(await opened(target, sent), 1);
    const again = await opened(target, { ...sent, attachmentId: "old" });
    await target.page(again, 1);
    expect(drawPage.mock.calls.map(([request]) => request.filePath)).toEqual([filePath, filePath]);
    // 会話に残した PDF は、閉じても消さない。
    await target.closePreview(again);
    await expect(fs.access(filePath)).resolves.toBeUndefined();

    await expect(target.openPreview({ ...sent, attachmentId: "old", fileSize: 5 })).resolves.toEqual({ ok: false, reason: "missing" });
  });

  it("says why a page cannot be shown", async () => {
    const reader = vi.fn(async () => { throw new PdfReaderError("reported", "locked", "password"); });
    const { target } = previews({ drawPage: reader });
    const id = await opened(target, draft);
    await expect(target.page(id, 1)).resolves.toEqual({ ok: false, reason: "password" });
    reader.mockRejectedValue(new Error("crash"));
    await expect(target.page(id, 1)).resolves.toEqual({ ok: false, reason: "failed" });
    await fs.rm(temporaryRoot, { recursive: true });
    await expect(target.page(id, 1)).resolves.toEqual({ ok: false, reason: "missing" });
  });

  it("refuses what the renderer must not send: a path, an empty file, a bad page", async () => {
    const { target } = previews();
    for (const source of [null, "x", { kind: "file", name: "a", path: "/etc/passwd" }, { ...draft, bytes: new Uint8Array() }, { kind: "sent", name: "a", roomId: "", attachmentId: "a" }]) {
      await expect(target.openPreview(source)).resolves.toEqual({ ok: false, reason: "failed" });
    }
    const id = await opened(target, draft);
    for (const page of [0, 1.5, "1", undefined]) await expect(target.page(id, page)).resolves.toEqual({ ok: false, reason: "failed" });
  });

  it("closes the oldest preview instead of piling up copies", async () => {
    const { target } = previews();
    const ids = [];
    for (let index = 0; index < 6; index += 1) ids.push(await opened(target, draft));
    expect(await folders()).toHaveLength(4);
    await expect(target.page(ids[0], 1)).resolves.toMatchObject({ ok: false });
    await expect(target.page(ids[5], 1)).resolves.toMatchObject({ ok: true });
  });

  it("hands another app a copy under the original name, and sweeps it at the next start", async () => {
    const { target, openPath } = previews();
    const id = await opened(target, draft);
    await expect(target.openExternally(id)).resolves.toEqual({ ok: true });
    const [copy] = openPath.mock.calls[0] as unknown as [string];
    expect(path.basename(copy)).toBe("練習.pdf");
    openPath.mockResolvedValue("no application");
    await expect(target.openExternally(id)).resolves.toEqual({ ok: false });
    await target.sweep();
    expect(await folders()).toEqual([]);
  });

  it("never opens a copy as anything but a PDF", () => {
    expect(pdfFileName("a.app")).toBe("a.app.pdf");
    expect(pdfFileName("../../x/y.PDF")).toBe("_.._x_y.pdf");
    expect(pdfFileName("...")).toBe("attachment.pdf");
  });
});
