import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { PDFDocument, rgb } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pdfAttachmentErrorCode, renderAttachedPdfPages, type AttachedPdfPageImage } from "./ai-edit-pdf";

/** 開くのにパスワードが要る、空の 1 ページ (pypdf で作成)。pdf-lib は暗号化した PDF を書けない。 */
const PASSWORD_PDF_BASE64 = "JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPDFhMDU0YTkxMjM+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKPj4KL01lZGlhQm94IFsgMC4wIDAuMCAxMDAgMTAwIF0KL1BhcmVudCAyIDAgUgo+PgplbmRvYmoKNSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MGU1MjI5MjVhM2U0ZTg3NGMzY2ZhY2JlZjUxMWE3M2FjNGVjMmJkODY1ZGNkM2Q0NjI3NjE0OTE3YWJmZDdlND4KL1UgPDU0NmI4OWFhOWRkOWJiM2JjZWVmYTFjNWFlYzc2OTRiMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI2MSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDYKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKL0lEIFsgPGQ1MzU0NDc3YjAzZjYyNjFiNmFhMDdhNGU1ZTNiYmQyPiA8ZDUzNTQ0NzdiMDNmNjI2MWI2YWEwN2E0ZTVlM2JiZDI+IF0KL0VuY3J5cHQgNSAwIFIKPj4Kc3RhcnR4cmVmCjQ3NgolJUVPRgo=";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("renderAttachedPdfPages", () => {
  it("preserves text, scanned images, and later pages without truncating the PDF", async () => {
    const pdf = await PDFDocument.create();
    const scan = createCanvas(80, 80);
    scan.getContext("2d").fillStyle = "#ff0000";
    scan.getContext("2d").fillRect(0, 0, 80, 80);
    const scanImage = await pdf.embedPng(scan.toBuffer("image/png"));
    for (let number = 1; number <= 5; number += 1) {
      const page = pdf.addPage([200, 300]);
      if (number === 2) page.drawImage(scanImage, { x: 60, y: 100, width: 80, height: 80 });
      else page.drawText(`Worksheet page ${number}`, { x: 20, y: 240, size: 12, color: rgb(0, 0, 0) });
    }
    const bytes = await pdf.save();
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ai-pdf-"));
    directories.push(directory);
    const writePage = async (pageNumber: number, image: AttachedPdfPageImage) => {
      const file = path.join(directory, `${pageNumber}${image.extension}`);
      await fs.writeFile(file, image.bytes);
      return file;
    };
    const first = await renderAttachedPdfPages(bytes, { pageStart: 1, writePage });
    expect(first.pageCount).toBe(5);
    expect(first.pages.map((page) => page.pageNumber)).toEqual([1, 2, 3, 4]);
    expect(first.nextPageStart).toBe(5);
    expect(first.pages[0].text).toContain("Worksheet page 1");
    expect(first.pages[1].text.trim()).toBe("");
    const image = await loadImage(first.pages[1].previewFile);
    const decoded = createCanvas(image.width, image.height);
    decoded.getContext("2d").drawImage(image, 0, 0);
    const pixel = decoded.getContext("2d").getImageData(200, 320, 1, 1).data;
    expect([...pixel]).toEqual([255, 0, 0, 255]);
    const last = await renderAttachedPdfPages(bytes, { pageStart: first.nextPageStart!, writePage });
    expect(last.pages.map((page) => page.pageNumber)).toEqual([5]);
    expect(last.pages[0].text).toContain("Worksheet page 5");
    expect(last.nextPageStart).toBeNull();
    await expect(renderAttachedPdfPages(bytes, { pageStart: 6, writePage })).rejects.toThrow("5ページ");
  });

  it("only counts pages when no page is asked for, and names the reasons a user can fix", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 300]); pdf.addPage([200, 300]);
    const writePage = vi.fn(async () => "unused.png");
    await expect(renderAttachedPdfPages(await pdf.save(), { pageStart: 1, pageLimit: 0, writePage }))
      .resolves.toEqual({ pageCount: 2, pages: [], nextPageStart: 1 });
    expect(writePage).not.toHaveBeenCalled();

    const broken = await renderAttachedPdfPages(new Uint8Array([1, 2, 3]), { pageStart: 1, writePage }).catch((error: unknown) => error);
    expect(pdfAttachmentErrorCode(broken)).toBe("invalid");
    const locked = await renderAttachedPdfPages(Buffer.from(PASSWORD_PDF_BASE64, "base64"), { pageStart: 1, writePage }).catch((error: unknown) => error);
    expect(pdfAttachmentErrorCode(locked)).toBe("password");
    expect(pdfAttachmentErrorCode(new Error("x"))).toBe("failed");
  });

  it("measures the paper of each page, and skips text and measuring when only a picture is wanted", async () => {
    const pdf = await PDFDocument.create();
    // B4 横 (364 x 257mm)。
    const page = pdf.addPage([364 / 25.4 * 72, 257 / 25.4 * 72]);
    page.drawRectangle({ x: 100, y: 300, width: 300, height: 200, borderWidth: 1, borderColor: rgb(0, 0, 0) });
    page.drawText("Boxed", { x: 120, y: 400, size: 12 });
    const bytes = await pdf.save();
    const measured = await renderAttachedPdfPages(bytes, { pageStart: 1, writePage: async () => "page.png" });
    expect(measured.pages[0].geometry?.pageLayout).toMatchObject({ preset: "B4", orientation: "landscape" });
    expect(measured.pages[0].geometry?.frames).toMatchObject([{ style: "solid", text: "Boxed" }]);

    const writePage = vi.fn(async () => "unused.png");
    const pictures: AttachedPdfPageImage[] = [];
    const picture = await renderAttachedPdfPages(bytes, { pageStart: 1, writePage, maxPixels: 3000, pictureOnly: true, onPageImage: (_number, image) => pictures.push(image) });
    expect(picture).toMatchObject({ pageCount: 1, pages: [] });
    expect(writePage).not.toHaveBeenCalled();
    expect((await loadImage(Buffer.from(pictures[0].bytes))).width).toBeGreaterThan(2900);
  });

  it("sends a heavy scanned page as a JPEG", async () => {
    const noise = createCanvas(1000, 1400);
    const context = noise.getContext("2d");
    const data = context.createImageData(1000, 1400);
    let seed = 1;
    for (let index = 0; index < data.data.length; index += 1) {
      seed = (seed * 48271) % 2147483647;
      data.data[index] = index % 4 === 3 ? 255 : seed & 255;
    }
    context.putImageData(data, 0, 0);
    const pdf = await PDFDocument.create();
    pdf.addPage([500, 700]).drawImage(await pdf.embedPng(noise.toBuffer("image/png")), { x: 0, y: 0, width: 500, height: 700 });
    const images: AttachedPdfPageImage[] = [];
    await renderAttachedPdfPages(await pdf.save(), { pageStart: 1, writePage: async (_page, image) => { images.push(image); return "page"; } });
    expect(images[0]).toMatchObject({ mimeType: "image/jpeg", extension: ".jpg" });
    expect(images[0].bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("reports invalid PDFs and invalid page numbers instead of returning empty success", async () => {
    const writePage = async () => "unused.png";
    await expect(renderAttachedPdfPages(new Uint8Array([1, 2, 3]), { pageStart: 1, writePage })).rejects.toThrow();
    await expect(renderAttachedPdfPages(new Uint8Array(), { pageStart: 0, writePage })).rejects.toThrow("pageStart");
  });
});
