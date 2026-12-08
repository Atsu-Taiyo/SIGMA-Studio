/**
 * The file a PDF export writes for the path its save dialog answered: ".pdf" is added when missing.
 * The verify-sigma-studio skill checks this same name before its stand-in dialog answers
 * (`.agents/skills/verify-sigma-studio/scripts/app-save-names.mjs`; scripts/verify-sigma-studio.test.mjs
 * compares the two), so keep this file free of imports.
 */
export function ensurePdfFilePath(filePath: string): string {
  return filePath.toLowerCase().endsWith(".pdf") ? filePath : `${filePath}.pdf`;
}
