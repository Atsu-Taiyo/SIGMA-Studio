// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import * as desktop from "@/lib/desktop-bridge";
import type { DesktopAPI } from "@/types/desktop";

import { drawPdfFirstPage, pickImportFile } from "./import-files";

afterEach(() => vi.restoreAllMocks());
const withFile = (file: Partial<DesktopAPI["file"]> | null) => vi.spyOn(desktop, "getDesktopBridge").mockReturnValue(file && { file } as unknown as DesktopAPI);

describe("pickImportFile", () => {
  it("opens the picker of the OS for each kind, and names the file without its folder", async () => {
    const openSigmaDoc = vi.fn(async () => ({ filePath: "C:\\Documents\\選択した名前.sigmadoc.json", data: "{}" }));
    const openImportDocument = vi.fn(async () => ({ filePath: "/教材/問題.tex", dataBase64: btoa("A") }));
    const openImportOtherDocument = vi.fn(async () => ({ filePath: "/教材/教材.pdf", dataBase64: btoa("%PDF") }));
    withFile({ openSigmaDoc, openImportDocument, openImportOtherDocument });

    const picked = await pickImportFile("sigma");
    expect([picked?.name, await picked?.text()]).toEqual(["選択した名前.sigmadoc.json", "{}"]);
    expect((await pickImportFile("tex"))?.name).toBe("問題.tex");
    const pdf = await pickImportFile("pdf");
    expect([pdf?.name, await pdf?.text()]).toEqual(["教材.pdf", "%PDF"]);
    await pickImportFile("powerPoint");
    expect([openSigmaDoc, openImportDocument, openImportOtherDocument].map((open) => open.mock.calls.length)).toEqual([1, 1, 2]);
  });

  it("holds nothing when the picker is closed, and leaves the choice to the browser where there is no picker", async () => {
    withFile({ openSigmaDoc: async () => null });
    expect(await pickImportFile("sigma")).toBeNull();
    expect(pickImportFile("tex")).toBeNull();
    expect(pickImportFile("image")).toBeNull();
    withFile(null);
    expect(pickImportFile("sigma")).toBeNull();
  });
});

describe("drawPdfFirstPage", () => {
  it("turns the first page into a picture, and gives none when the page cannot be drawn", async () => {
    const pdf = new File([new Uint8Array([37, 80])], "教材.pdf");
    const pdfFirstPage = vi.fn(async (): Promise<{ bytes: Uint8Array; mimeType: string } | null> => ({ bytes: new Uint8Array([7]), mimeType: "image/jpeg" }));
    withFile({ pdfFirstPage });
    const picture = await drawPdfFirstPage(pdf);
    expect(picture?.type).toBe("image/jpeg");
    expect([...new Uint8Array(await picture!.arrayBuffer())]).toEqual([7]);
    expect(pdfFirstPage).toHaveBeenCalledExactlyOnceWith(new Uint8Array([37, 80]));
    pdfFirstPage.mockResolvedValueOnce(null);
    expect(await drawPdfFirstPage(pdf)).toBeNull();
    withFile(null);
    expect(await drawPdfFirstPage(pdf)).toBeNull();
  });
});
