import type { DesktopPageExportPayload } from "@/types/desktop";
import { callNative } from "./shared/native";

/** Writes the pages of 「出力する」 as a PDF (`Output.swift`). The person chooses where it goes, or calls it off. */
export async function exportPdf({ surfaceId, revision, suggestedName }: DesktopPageExportPayload) {
  try { return await callNative<boolean>("pdf", { surface: surfaceId, revision, name: suggestedName }); }
  // The editor has words for it. The app's codes are not for people.
  catch (cause) { throw new Error("", { cause }); }
}
