import { app, dialog, shell, type BrowserWindow } from "electron";
import path from "node:path";

import type { DesktopDiagnosticsExportResult } from "@/lib/diagnostics/diagnostics-bridge";
import { createCurrentLocaleTranslator, getAppLocale } from "@/lib/i18n";

import {
  acknowledgeCrashReportingNotice,
  crashReportingState,
  diagnosticsAbout,
  diagnosticsArchiveFileName,
  setCrashReportingEnabled,
  writeDiagnosticsArchive,
} from "../crash-reporting";
import { ipcMain } from "../trusted-ipc";

const te = createCurrentLocaleTranslator("error");

export type DiagnosticsExportResult = DesktopDiagnosticsExportResult;

/** ログと版の情報を zip にして、保存先を選ばせて書く。書けたらその場所を開いて見せる。 */
export async function exportDiagnosticsLogs(parent: BrowserWindow | null): Promise<DiagnosticsExportResult> {
  const options = {
    title: te("electron.diagnostics.exportTitle"),
    defaultPath: path.join(app.getPath("downloads"), diagnosticsArchiveFileName()),
    filters: [{ name: te("electron.diagnostics.exportFilter"), extensions: ["zip"] }],
  };
  const result = parent && !parent.isDestroyed() ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return { ok: true, canceled: true };
  const filePath = result.filePath.toLowerCase().endsWith(".zip") ? result.filePath : `${result.filePath}.zip`;
  try {
    await writeDiagnosticsArchive(filePath, diagnosticsAbout({ version: app.getVersion(), locale: getAppLocale() }));
  } catch (error) {
    const detail = error && typeof error === "object" && "code" in error ? String(error.code) : error instanceof Error ? error.message : String(error);
    console.error("[desktop] diagnostics export failed", error);
    return { ok: false, error: te("electron.diagnostics.exportFailed", { detail }) };
  }
  shell.showItemInFolder(filePath);
  return { ok: true, canceled: false, filePath };
}

export function registerDiagnosticsIpc(deps: { getMainWindow: () => BrowserWindow | null }): void {
  ipcMain.handle("diagnostics:get-state", () => crashReportingState());
  ipcMain.handle("diagnostics:set-enabled", async (_event, value: unknown) => {
    if (typeof value !== "boolean") throw new Error(te("electron.diagnostics.invalidSetting"));
    return setCrashReportingEnabled(value);
  });
  ipcMain.handle("diagnostics:acknowledge-notice", () => acknowledgeCrashReportingNotice());
  ipcMain.handle("diagnostics:export-logs", () => exportDiagnosticsLogs(deps.getMainWindow()));
}
