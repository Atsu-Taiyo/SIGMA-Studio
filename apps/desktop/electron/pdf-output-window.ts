import { BrowserWindow, type WebContents } from "electron";
import { pdfPrintPageSize, type PdfOutputTarget, type PdfPrintPage } from "./pdf-output-session";

/**
 * The desktop app's PDF target: the editor window that shows the settled preview, printing from a
 * hidden BrowserWindow in the same session. What goes on each page is decided by
 * `renderPdfOutputSession`; this file only supplies the windows.
 */
export function electronPdfOutputTarget(webContents: WebContents): PdfOutputTarget {
  return {
    url: () => typeof webContents.getURL === "function" ? webContents.getURL() : "",
    evaluate: <T>(script: string) => webContents.executeJavaScript(script, true) as Promise<T>,
    openPrintPage: async (url, expectation) => {
      const { width, height } = pdfPrintPageSize(expectation);
      const window = new BrowserWindow({
        show: false,
        width,
        height,
        useContentSize: true,
        paintWhenInitiallyHidden: true,
        backgroundColor: "#ffffff",
        webPreferences: {
          ...(webContents.session ? { session: webContents.session } : {}),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      const page: PdfPrintPage = {
        evaluate: <T>(script: string) => window.webContents.executeJavaScript(script, true) as Promise<T>,
        printToPdf: (options) => window.webContents.printToPDF(options),
        isClosed: () => window.isDestroyed() || window.webContents.isDestroyed(),
        close: () => window.close(),
      };
      try {
        await window.loadURL(url);
      } catch (error) {
        if (!page.isClosed()) window.close();
        throw error;
      }
      return page;
    },
  };
}
