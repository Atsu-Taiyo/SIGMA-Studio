import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { BrowserWindow } from "electron";
import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  executeJavaScript: vi.fn(),
  visiblePrintToPDF: vi.fn(),
  printToPDF: vi.fn(),
  hiddenExecuteJavaScript: vi.fn(),
  hiddenLoadURL: vi.fn(),
  hiddenClose: vi.fn(),
  showSaveDialog: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  open: vi.fn(),
  getPath: vi.fn(() => "/Users/test/Downloads"),
  drawPdfFirstPage: vi.fn(),
  extractPdf: vi.fn(),
}));

const sender = {
  executeJavaScript: mocks.executeJavaScript,
  printToPDF: mocks.visiblePrintToPDF,
  isDestroyed: () => false,
  getURL: () => "file:///tmp/out/index.html",
  session: undefined,
};

vi.mock("electron", () => ({
  app: { getPath: mocks.getPath },
  shell: { showItemInFolder: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    }),
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: mocks.showSaveDialog,
  },
  BrowserWindow: class BrowserWindow {
    static fromWebContents = vi.fn(() => null);
    webContents = {
      executeJavaScript: mocks.hiddenExecuteJavaScript,
      printToPDF: mocks.printToPDF,
      isDestroyed: () => false,
    };
    loadURL = mocks.hiddenLoadURL;
    close = mocks.hiddenClose;
    isDestroyed = () => false;
  },
}));

vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  default: {
    rename: (await importOriginal<typeof import("node:fs/promises")>()).rename,
    readFile: vi.fn(),
    writeFile: mocks.writeFile,
    mkdir: mocks.mkdir,
    open: mocks.open,
  },
}));

vi.mock("../pdf-reader-client", () => ({
  drawPdfFirstPageInChildProcess: mocks.drawPdfFirstPage,
  extractPdfInChildProcess: mocks.extractPdf,
}));

import { registerFileIpc } from "./file";
import { tryLockFileDescriptor } from "../file-lock-native";
import os from "node:os";
import path from "node:path";

it("does not export over a portable document being saved by the CLI", async () => {
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-export-"));
  const filePath = path.join(dir, "教材.sigma");
  const handle = await fs.open(filePath, "wx+");
  try {
    await handle.writeFile("initial");
    expect(tryLockFileDescriptor(handle.fd)).toBe(true);
    registerFileIpc({ getMainWindow: () => null });
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath });
    const save = mocks.handlers.get("file:save-sigma-doc")!;
    await expect(save({ sender }, { data: "app" })).rejects.toThrow();
    await handle.close();
    expect(await fs.readFile(filePath, "utf8")).toBe("initial");
    await save({ sender }, { data: "app" });
    expect(await fs.readFile(filePath, "utf8")).toBe("app");
  } finally {
    await handle.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("only lets the main editor receive and acknowledge OS-selected paths", async () => {
  const mainWindow = new BrowserWindow();
  const pending = { id: 1, filePath: "/Downloads/数学.sigma", data: "content" };
  const readNext = vi.fn(async () => pending);
  const acknowledge = vi.fn();
  registerFileIpc({ getMainWindow: () => mainWindow, externalDocumentOpenQueue: { readNext, acknowledge } });
  const read = mocks.handlers.get("file:get-pending-open-document")!;
  const ack = mocks.handlers.get("file:acknowledge-open-document")!;
  expect(await read({ sender })).toBeNull();
  await ack({ sender }, 1);
  expect(readNext).not.toHaveBeenCalled();
  expect(acknowledge).not.toHaveBeenCalled();
  expect(await read({ sender: mainWindow.webContents })).toEqual(pending);
  await ack({ sender: mainWindow.webContents }, 1);
  expect(acknowledge).toHaveBeenCalledWith(1);
});

it("creates a linked material only for the main window, by its pending id", async () => {
  const mainWindow = new BrowserWindow();
  const createLinkedMaterial = vi.fn(async (id: number) => ({ fileId: `file_${id}` }));
  registerFileIpc({ getMainWindow: () => mainWindow, createLinkedMaterial });
  const create = mocks.handlers.get("file:create-linked-material")!;
  await expect(create({ sender: {} }, 1)).rejects.toThrow("FORBIDDEN");
  await expect(create({ sender: mainWindow.webContents }, "1")).rejects.toThrow("MATERIAL_UNAVAILABLE");
  await expect(create({ sender: mainWindow.webContents }, 1.5)).rejects.toThrow("MATERIAL_UNAVAILABLE");
  expect(createLinkedMaterial).not.toHaveBeenCalled();
  expect(await create({ sender: mainWindow.webContents }, 3)).toEqual({ fileId: "file_3" });
  expect(createLinkedMaterial).toHaveBeenCalledExactlyOnceWith(3);
});

describe("file:pdf-first-page", () => {
  const bytes = new Uint8Array([37, 80, 68, 70]);
  const picture = { bytes: new Uint8Array([1]), mimeType: "image/jpeg" };
  /** 止められるまで返さない読み手。 */
  const waitForAbort = (_bytes: Uint8Array, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
  });
  beforeEach(() => {
    mocks.drawPdfFirstPage.mockReset();
    mocks.extractPdf.mockReset();
    registerFileIpc({ getMainWindow: () => null });
  });
  const draw = (payload: unknown = bytes) => mocks.handlers.get("file:pdf-first-page")!({ sender }, payload);

  it("returns the picture, and nothing for a PDF it cannot draw or for no PDF at all", async () => {
    mocks.drawPdfFirstPage.mockResolvedValueOnce(picture).mockRejectedValueOnce(new Error("password"));
    expect(await draw()).toEqual(picture);
    expect(await draw()).toBeNull();
    expect(await draw(new Uint8Array())).toBeNull();
    expect(await draw("a.pdf")).toBeNull();
    expect(mocks.drawPdfFirstPage).toHaveBeenCalledTimes(2);
  });

  it("stops drawing when another PDF is chosen or the import starts, and does not draw beside an import", async () => {
    mocks.drawPdfFirstPage.mockImplementationOnce(waitForAbort).mockImplementationOnce(waitForAbort);
    const first = draw();
    await vi.waitFor(() => expect(mocks.drawPdfFirstPage).toHaveBeenCalledTimes(1));
    const second = draw();
    expect(await first).toBeNull();
    await vi.waitFor(() => expect(mocks.drawPdfFirstPage).toHaveBeenCalledTimes(2));

    let finish!: (result: unknown) => void;
    mocks.extractPdf.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const importing = mocks.handlers.get("file:import-pdf")!({ sender: { ...sender, once: vi.fn(), removeListener: vi.fn(), send: vi.fn() } }, bytes);
    expect(await second).toBeNull();
    expect(await draw()).toBeNull();
    expect(mocks.drawPdfFirstPage).toHaveBeenCalledTimes(2);
    finish({ pageCount: 1, pages: [], issues: [] });
    await importing;
    mocks.drawPdfFirstPage.mockResolvedValueOnce(picture);
    expect(await draw()).toEqual(picture);
  });
});

const B5 = {
  surfaceId: "pdf_surface_test",
  revision: 4,
  pageCount: 2,
  pageWidthMm: 182,
  pageHeightMm: 257,
};

describe("file:export-pdf", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.printToPDF.mockReset();
    mocks.hiddenExecuteJavaScript.mockReset();
    mocks.hiddenLoadURL.mockReset();
    mocks.hiddenClose.mockReset();
    mocks.handlers.clear();
    mocks.hiddenLoadURL.mockResolvedValue(undefined);
    mocks.hiddenExecuteJavaScript.mockResolvedValue(true);
    mocks.executeJavaScript.mockImplementation(async (script: string) => {
      if (script.includes("pdfCaptureMode")) {
        return {
          ...B5,
          htmlLang: "ja",
          htmlClass: "",
          htmlStyle: "",
          cssText: ".paper { color: black; }",
          pageHtmls: Array.from({ length: B5.pageCount }, (_, i) => `<div class="paged-surface-page">page-${i + 1}</div>`),
        };
      }
      return B5;
    });
  });

  it.each(["\t", "\r", "\r\n"].flatMap(whitespace =>
    ["pdf", "sigma"].map(extension => ({ whitespace, extension })),
  ))("normalizes control whitespace $whitespace before suggesting an OS $extension filename", async ({ whitespace, extension }) => {
    mocks.showSaveDialog.mockResolvedValue({ canceled: true });
    registerFileIpc({ getMainWindow: () => null });
    const channel = extension === "pdf" ? "file:export-pdf" : "file:save-sigma-doc";
    await expect(mocks.handlers.get(channel)!({ sender }, {
      ...B5, data: "{}", suggestedName: `高校${whitespace}数学　3年 A-B組.${extension}`,
    })).resolves.toBeNull();
    expect(mocks.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({
      defaultPath: `高校-数学　3年 A-B組.${extension}`,
    }));
    expect(mocks.printToPDF).not.toHaveBeenCalled();
  });

  it("captures settled preview pages once, prints a validated chunk from a hidden blank window, and writes the PDF", async () => {
    const chunkPdf = await createPdf(2, B5.pageWidthMm, B5.pageHeightMm);
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材" });
    mocks.printToPDF.mockResolvedValue(chunkPdf);

    registerFileIpc({ getMainWindow: () => null });

    const handler = mocks.handlers.get("file:export-pdf");
    expect(handler).toBeDefined();

    await expect(handler?.({ sender }, {
      ...B5,
      suggestedName: "高校数学　高校3年 A-B組.pdf",
    })).resolves.toEqual({ filePath: "/Users/test/Downloads/教材.pdf", pageCount: 2 });

    expect(mocks.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({
      title: "PDFを出力する",
      defaultPath: "高校数学　高校3年 A-B組.pdf",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    }));
    expect(mocks.visiblePrintToPDF).not.toHaveBeenCalled();
    expect(mocks.printToPDF).toHaveBeenCalledTimes(1);
    expect(mocks.printToPDF).toHaveBeenNthCalledWith(1, expect.objectContaining({
      pageSize: { width: 182 / 25.4, height: 257 / 25.4 },
      preferCSSPageSize: true,
      printBackground: true,
    }));
    expect(mocks.hiddenLoadURL).toHaveBeenCalledWith("file:///tmp/out/pdf-blank.html");
    expect(mocks.hiddenClose).toHaveBeenCalled();

    const captureScripts = mocks.executeJavaScript.mock.calls.map((call) => String(call[0]));
    expect(captureScripts.some((script) => script.includes("pdfCaptureMode"))).toBe(true);
    expect(captureScripts.every((script) => (
      !script.includes("document.documentElement.setAttribute(\"data-sigma-pdf-export-page\"")
      && !script.includes("document.body.appendChild")
    ))).toBe(true);

    const written = mocks.writeFile.mock.calls[0]?.[1] as Buffer;
    const parsed = await PDFDocument.load(written);
    expect(parsed.getPageCount()).toBe(2);
    expect(mocks.writeFile).toHaveBeenCalledWith("/Users/test/Downloads/教材.pdf", expect.any(Buffer));
  });

  it("captures duplicate font faces once while preserving subsets, weights, metrics and different sources", async () => {
    const dom = new JSDOM(`
      <div class="paged-surface" data-paged-surface-id="${B5.surfaceId}" data-paged-surface-state="ready"
        data-paged-surface-revision="${B5.revision}" data-paged-surface-page-count="2"
        data-paged-surface-page-width-mm="${B5.pageWidthMm}" data-paged-surface-page-height-mm="${B5.pageHeightMm}">
        <div class="paged-surface-pages">
          <div class="paged-surface-page-slot"><div class="paged-surface-page">one</div></div>
          <div class="paged-surface-page-slot"><div class="paged-surface-page">two</div></div>
        </div>
      </div>
    `, { url: "https://sigma.test/app/", runScripts: "outside-only" });
    // jsdom's CSS parser does not retain all @font-face descriptors in Vitest.
    // Supply the browser CSSOM shape while evaluating the actual capture script.
    const declarations: Array<Record<string, string>> = [
      { "font-family": "Math", "font-weight": "400", src: "url(font.woff2), url(font.woff)", "font-display": "block" },
      { "font-family": "Math", "font-weight": "400", src: "url(font.woff2)" },
      { "font-family": "Math", "font-weight": "700", src: "url(font.woff2)" },
      { "font-family": "Math", "font-weight": "400", src: "url(font.woff2)", "unicode-range": "U+30-39" },
      { "font-family": "Math", "font-weight": "400", src: "url(font.woff2)", "size-adjust": "110%" },
      { "font-family": "Math", "font-weight": "400", src: "url(other.woff2)" },
    ];
    const rules = declarations.map(declaration => ({
      type: dom.window.CSSRule.FONT_FACE_RULE,
      cssText: "@font-face { " + Object.entries(declaration).map(([name, value]) => `${name}: ${value};`).join(" ") + " }",
      style: { getPropertyValue: (name: string) => declaration[name] ?? "" },
    }));
    Object.defineProperty(dom.window.document, "styleSheets", { value: [{
      cssRules: [...rules, { type: dom.window.CSSRule.STYLE_RULE, cssText: ".paper { color: black; }" }],
    }] });
    const capturedBatches: Array<{ cssText: string; pageHtmls: string[] }> = [];
    mocks.executeJavaScript.mockImplementation(async (script: string) => {
      const result = await dom.window.eval(script) as { cssText?: string; pageHtmls?: string[] };
      if (typeof result.cssText === "string" && Array.isArray(result.pageHtmls)) {
        capturedBatches.push({ cssText: result.cssText, pageHtmls: result.pageHtmls });
      }
      return result;
    });
    mocks.printToPDF.mockResolvedValue(await createPdf(2, B5.pageWidthMm, B5.pageHeightMm));
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Downloads/math.pdf" });
    try {
      registerFileIpc({ getMainWindow: () => null });
      await mocks.handlers.get("file:export-pdf")!({ sender }, B5);
      expect(capturedBatches).toHaveLength(1);
      const { cssText, pageHtmls } = capturedBatches[0];
      expect(pageHtmls).toHaveLength(2);
      expect(cssText.match(/@font-face/g)).toHaveLength(5);
      expect(cssText).not.toContain("font-display: block");
      expect(cssText).toContain("https://sigma.test/app/font.woff2");
      expect(cssText).toContain("https://sigma.test/app/other.woff2");
      expect(cssText).toContain("unicode-range: U+30-39");
      expect(cssText).toContain("size-adjust: 110%");
      expect(cssText).toContain("font-weight: 700");
      expect(cssText).toContain(".paper");
      // Capturing the output must not mutate the preview's own font definitions.
      expect(dom.window.document.styleSheets[0].cssRules).toHaveLength(7);
    } finally {
      dom.window.close();
    }
  });

  it("does not render or write when the save dialog is cancelled", async () => {
    mocks.showSaveDialog.mockResolvedValue({ canceled: true });

    registerFileIpc({ getMainWindow: () => null });

    const handler = mocks.handlers.get("file:export-pdf");
    await expect(handler?.({ sender }, B5)).resolves.toBeNull();
    expect(mocks.executeJavaScript).not.toHaveBeenCalled();
    expect(mocks.visiblePrintToPDF).not.toHaveBeenCalled();
    expect(mocks.printToPDF).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  // #549: the reason reaches the preview as a sentence, not as an errno or an internal code.
  it("says the PDF could not be written when the chosen file is locked or refused", async () => {
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "C:\\Users\\test\\Documents\\教材.pdf" });
    mocks.printToPDF.mockResolvedValue(await createPdf(2, B5.pageWidthMm, B5.pageHeightMm));
    mocks.writeFile.mockRejectedValueOnce(Object.assign(new Error("EBUSY: resource busy or locked, open 'C:\\Users\\test\\Documents\\教材.pdf'"), { code: "EBUSY" }));
    registerFileIpc({ getMainWindow: () => null });

    await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).rejects.toThrow(
      "PDFを保存先に書き込めませんでした（EBUSY）。同じ名前のPDFをほかのアプリで開いている場合は閉じるか、別の名前や場所を選んで、もう一度お試しください。",
    );
    expect(mocks.hiddenClose).toHaveBeenCalled();
  });

  it("says an image could not be loaded instead of the internal code", async () => {
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.executeJavaScript.mockImplementation(async (script: string) => script.includes("pdfCaptureMode")
      ? {
        ...B5,
        htmlLang: "ja",
        htmlClass: "",
        htmlStyle: "",
        cssText: "",
        pageHtmls: ['<div class="paged-surface-page"><img src="sigma-doc-storage://asset_1"></div>', '<div class="paged-surface-page">p2</div>'],
      }
      : B5);
    registerFileIpc({ getMainWindow: () => null, resolveSessionImage: async () => { throw new Error("PDF_IMAGE_UNAVAILABLE"); } });

    await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).rejects.toThrow(
      "教材の画像を読み込めなかったため、PDFの出力を中止しました。画像が表示されているか確認して、もう一度お試しください。",
    );
    expect(mocks.printToPDF).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("fails closed when the preview revision changes during export", async () => {
    const chunkPdf = await createPdf(2, B5.pageWidthMm, B5.pageHeightMm);
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.printToPDF.mockResolvedValue(chunkPdf);
    mocks.executeJavaScript.mockImplementation(async () => ({
      ...B5,
      revision: B5.revision + 1,
      htmlLang: "ja",
      htmlClass: "",
      htmlStyle: "",
      cssText: "",
      pageHtmls: ["<div></div>", "<div></div>"],
    }));

    registerFileIpc({ getMainWindow: () => null });

    const handler = mocks.handlers.get("file:export-pdf");
    await expect(handler?.({ sender }, B5)).rejects.toThrow("紙面が更新されたため");
    expect(mocks.visiblePrintToPDF).not.toHaveBeenCalled();
    expect(mocks.printToPDF).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.hiddenClose).toHaveBeenCalled();
  });

  it("restores exact paper dimensions while retaining the printed top-left content origin", async () => {
    const source = await PDFDocument.create();
    for (let i = 0; i < 2; i += 1) {
      const page = source.addPage([516, 729.12]);
      page.drawRectangle({ x: 20, y: 699.12, width: 4, height: 5 });
    }
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.printToPDF.mockResolvedValue(Buffer.from(await source.save()));
    registerFileIpc({ getMainWindow: () => null });
    await mocks.handlers.get("file:export-pdf")?.({ sender }, B5);
    const result = await PDFDocument.load(mocks.writeFile.mock.calls[0][1]);
    expect(result.getPageCount()).toBe(2);
    for (const output of result.getPages()) {
      expect(output.getWidth()).toBeCloseTo(182 / 25.4 * 72, 9);
      expect(output.getHeight()).toBeCloseTo(257 / 25.4 * 72, 9);
      const contents = output.node.Contents() as PDFArray;
      const streams = contents.asArray().map(ref => Buffer.from(decodePDFRawStream(result.context.lookup(ref) as PDFRawStream).decode()).toString()).join("\n");
      const translations = [...streams.matchAll(/1 0 0 1 ([-\d.]+) ([-\d.]+) cm/g)];
      const first = translations[0];
      expect(Number(first[1])).toBe(0);
      expect(output.getHeight() - (699.12 + Number(first[2]))).toBeCloseTo(30, 9);
      expect(streams).toContain("1 0 0 1 20 699.12 cm");
    }
  });

  it("falls back to single-page printing when a batched chunk has unexpected page count", async () => {
    const badChunkPdf = await createPdf(3, B5.pageWidthMm, B5.pageHeightMm);
    const singlePagePdf = await createPdf(1, B5.pageWidthMm, B5.pageHeightMm);
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.printToPDF
      .mockResolvedValueOnce(badChunkPdf)
      .mockResolvedValueOnce(singlePagePdf)
      .mockResolvedValueOnce(singlePagePdf);

    registerFileIpc({ getMainWindow: () => null });

    await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).resolves.toEqual({
      filePath: "/Users/test/Downloads/教材.pdf",
      pageCount: 2,
    });
    expect(mocks.printToPDF).toHaveBeenCalledTimes(3);
    const parsed = await PDFDocument.load(mocks.writeFile.mock.calls[0][1]);
    expect(parsed.getPageCount()).toBe(2);
    expect(mocks.hiddenClose).toHaveBeenCalled();
  });

  it("falls back to single-page printing when batched printToPDF throws and saves the PDF", async () => {
    const singlePagePdf = await createPdf(1, B5.pageWidthMm, B5.pageHeightMm);
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.printToPDF
      .mockRejectedValueOnce(new Error("batched printToPDF failed"))
      .mockResolvedValueOnce(singlePagePdf)
      .mockResolvedValueOnce(singlePagePdf);

    registerFileIpc({ getMainWindow: () => null });

    await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).resolves.toEqual({
      filePath: "/Users/test/Downloads/教材.pdf",
      pageCount: 2,
    });
    expect(mocks.printToPDF).toHaveBeenCalledTimes(3);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    const parsed = await PDFDocument.load(mocks.writeFile.mock.calls[0][1]);
    expect(parsed.getPageCount()).toBe(2);
    expect(mocks.hiddenClose).toHaveBeenCalled();
  });

  it("falls back to single-page printing when batched chunk preparation fails (e.g. font settle error) and saves the PDF", async () => {
    const singlePagePdf = await createPdf(1, B5.pageWidthMm, B5.pageHeightMm);
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.hiddenExecuteJavaScript
      .mockResolvedValueOnce(true) // batched initWorkerShell
      .mockRejectedValueOnce(new Error("fonts not ready in batched chunk")) // batched swapWorkerContent
      .mockResolvedValueOnce(true) // single-page initWorkerShell
      .mockResolvedValueOnce([]) // single-page swapWorkerContent (page 1)
      .mockResolvedValueOnce([]); // single-page swapWorkerContent (page 2)
    mocks.printToPDF
      .mockResolvedValueOnce(singlePagePdf)
      .mockResolvedValueOnce(singlePagePdf);

    registerFileIpc({ getMainWindow: () => null });

    await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).resolves.toEqual({
      filePath: "/Users/test/Downloads/教材.pdf",
      pageCount: 2,
    });
    expect(mocks.printToPDF).toHaveBeenCalledTimes(2);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    const parsed = await PDFDocument.load(mocks.writeFile.mock.calls[0][1]);
    expect(parsed.getPageCount()).toBe(2);
    expect(mocks.hiddenClose).toHaveBeenCalled();
  });

  it("falls back to single-page printing when a batched chunk has mismatched MediaBox", async () => {
    const wrongSizeChunkPdf = await createPdf(2, 210, 297);
    const singlePagePdf = await createPdf(1, B5.pageWidthMm, B5.pageHeightMm);
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.printToPDF
      .mockResolvedValueOnce(wrongSizeChunkPdf)
      .mockResolvedValueOnce(singlePagePdf)
      .mockResolvedValueOnce(singlePagePdf);

    registerFileIpc({ getMainWindow: () => null });

    await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).resolves.toEqual({
      filePath: "/Users/test/Downloads/教材.pdf",
      pageCount: 2,
    });
    expect(mocks.printToPDF).toHaveBeenCalledTimes(3);
    const parsed = await PDFDocument.load(mocks.writeFile.mock.calls[0][1]);
    expect(parsed.getPageCount()).toBe(2);
  });

  it("produces zero unhandledRejections when preview capture fails and closing the loading hidden window rejects loadURL", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      let rejectLoad: ((err: Error) => void) | undefined;
      mocks.hiddenLoadURL.mockImplementation(() => new Promise<void>((_, reject) => {
        rejectLoad = reject;
      }));
      mocks.hiddenClose.mockImplementation(() => {
        rejectLoad?.(new Error("ERR_ABORTED: window closed during loadURL"));
      });
      mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
      mocks.executeJavaScript.mockRejectedValueOnce(new Error("capture failed mid-export"));

      registerFileIpc({ getMainWindow: () => null });

      await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).rejects.toThrow("capture failed mid-export");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mocks.hiddenClose).toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("produces zero unhandledRejections when loadURL rejects before image preparation fails", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      mocks.hiddenLoadURL.mockImplementation(() => Promise.reject(new Error("ERR_FAILED: hidden loadURL failed")));
      mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
      mocks.executeJavaScript.mockImplementation(async (script: string) => script.includes("pdfCaptureMode")
        ? {
          ...B5,
          htmlLang: "ja",
          htmlClass: "",
          htmlStyle: "",
          cssText: "",
          pageHtmls: ['<div class="paged-surface-page"><img src="sigma-doc-storage://asset_1"></div>', '<div class="paged-surface-page">p2</div>'],
        }
        : B5);

      registerFileIpc({ getMainWindow: () => null, resolveSessionImage: async () => { throw new Error("PDF_IMAGE_UNAVAILABLE"); } });

      await expect(mocks.handlers.get("file:export-pdf")!({ sender }, B5)).rejects.toThrow("教材の画像を読み込めなかったため");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mocks.hiddenClose).toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("fails closed when Chromium returns more than one page for an isolated page", async () => {
    const invalidChunkPdf = await createPdf(3, B5.pageWidthMm, B5.pageHeightMm);
    const invalidSinglePdf = await createPdf(2, B5.pageWidthMm, B5.pageHeightMm);
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/Users/test/Downloads/教材.pdf" });
    mocks.printToPDF
      .mockResolvedValueOnce(invalidChunkPdf)
      .mockResolvedValue(invalidSinglePdf);

    registerFileIpc({ getMainWindow: () => null });

    const handler = mocks.handlers.get("file:export-pdf");
    await expect(handler?.({ sender }, B5)).rejects.toThrow("PDFのページ数がプレビューと一致しません");
    expect(mocks.visiblePrintToPDF).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.hiddenClose).toHaveBeenCalled();
  });
});

async function createPdf(pageCount: number, widthMm: number, heightMm: number): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const size: [number, number] = [widthMm / 25.4 * 72, heightMm / 25.4 * 72];
  for (let index = 0; index < pageCount; index += 1) {
    pdf.addPage(size);
  }
  return Buffer.from(await pdf.save());
}

describe("file:save-to-downloads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.getPath.mockReturnValue("/Users/test/Downloads");
    mocks.mkdir.mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ close: vi.fn().mockResolvedValue(undefined) });
    mocks.writeFile.mockResolvedValue(undefined);
    registerFileIpc({ getMainWindow: () => null });
  });

  const save = (payload: unknown) => mocks.handlers.get("file:save-to-downloads")!({}, payload);

  it("writes the bytes into the download folder", async () => {
    const result = await save({ fileName: "3Dアニメーション.mp4", dataBase64: Buffer.from("movie").toString("base64") });

    expect(result).toEqual({ filePath: "/Users/test/Downloads/3Dアニメーション.mp4" });
    expect(mocks.writeFile).toHaveBeenCalledWith(
      "/Users/test/Downloads/3Dアニメーション.mp4",
      Buffer.from("movie"),
    );
  });

  it("preserves spaces without changing the download directory or extension", async () => {
    mocks.getPath.mockReturnValue("/Users/test/My Downloads");
    const result = await save({ fileName: " 数学\u3000演習.mp4 ", dataBase64: Buffer.from("x").toString("base64") });
    expect(result).toEqual({ filePath: "/Users/test/My Downloads/数学\u3000演習.mp4" });
  });

  it("never lets the renderer choose the directory or the kind of file", async () => {
    // パスを渡されても葉の名前しか使わない。拡張子は許可リストにあるものだけ。
    await save({ fileName: "../../evil/../3D.mp4", dataBase64: Buffer.from("x").toString("base64") });
    expect(mocks.open).toHaveBeenCalledWith("/Users/test/Downloads/3D.mp4", "wx");

    await expect(save({ fileName: "run.sh", dataBase64: Buffer.from("x").toString("base64") }))
      .rejects.toThrow("この形式のファイルは保存できません");
  });

  it("accepts a screenshot only when the bytes really are a PNG", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("rest")]);
    const result = await save({ fileName: "screenshot-20261003-142530.png", dataBase64: png.toString("base64") });
    expect(result).toEqual({ filePath: "/Users/test/Downloads/screenshot-20261003-142530.png" });
    expect(mocks.writeFile).toHaveBeenCalledWith("/Users/test/Downloads/screenshot-20261003-142530.png", png);

    mocks.writeFile.mockClear();
    await expect(save({ fileName: "fake.png", dataBase64: Buffer.from("#!/bin/sh").toString("base64") }))
      .rejects.toThrow("この形式のファイルは保存できません");
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("adds a suffix instead of replacing a file that is already there", async () => {
    const taken = Object.assign(new Error("exists"), { code: "EEXIST" });
    mocks.open.mockRejectedValueOnce(taken).mockResolvedValueOnce({ close: vi.fn().mockResolvedValue(undefined) });

    const result = await save({ fileName: "3D.mp4", dataBase64: Buffer.from("x").toString("base64") });

    expect(result).toEqual({ filePath: "/Users/test/Downloads/3D-2.mp4" });
  });

  it("refuses an empty payload", async () => {
    await expect(save({ fileName: "3D.mp4", dataBase64: "" })).rejects.toThrow("保存する内容が指定されていません");
  });
});


describe("hidden PDF route and worker sizing", () => {
  it("loads the lightweight blank HTML shell on the same origin as the caller", async () => {
    const { resolveHiddenPdfDocumentUrl } = await import("../pdf-output-session");
    expect(resolveHiddenPdfDocumentUrl("http://127.0.0.1:3107/?x=1#page")).toBe("http://127.0.0.1:3107/pdf-blank.html");
    expect(resolveHiddenPdfDocumentUrl("http://localhost:3107/print?fileId=1")).toBe("http://localhost:3107/pdf-blank.html");
    expect(resolveHiddenPdfDocumentUrl("file:///tmp/out/index.html?x=1#page")).toBe("file:///tmp/out/pdf-blank.html");
    expect(resolveHiddenPdfDocumentUrl("file:///C:/app/out/print.html?fileId=1")).toBe("file:///C:/app/out/pdf-blank.html");
  });

  it("uses one worker for short documents and scales up to 4 workers for long documents", async () => {
    const { getPdfWorkerCount } = await import("../pdf-output-session");
    expect(getPdfWorkerCount(1, 16)).toBe(1);
    expect(getPdfWorkerCount(8, 16)).toBe(1);
    expect(getPdfWorkerCount(10, 16)).toBe(2);
    expect(getPdfWorkerCount(24, 16)).toBe(3);
    expect(getPdfWorkerCount(40, 16)).toBe(4);
    expect(getPdfWorkerCount(100, 16)).toBe(4);
    expect(getPdfWorkerCount(100, 4)).toBe(2);
    expect(getPdfWorkerCount(100, 2)).toBe(1);
  });
});

// These tests isolate handler behavior; sender authorization is tested in trusted-ipc.test.ts.
vi.mock("../trusted-ipc", async () => ({ ipcMain: (await import("electron")).ipcMain }));
