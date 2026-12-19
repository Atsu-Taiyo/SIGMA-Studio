// The stand-in save dialog answers one path, but the app may write a different name for it: a PDF export
// adds ".pdf" when the answer does not end with it (apps/desktop/electron/pdf-file-path.ts), a TeX export
// and the log export add ".zip" the same way (apps/desktop/electron/tex-file-path.ts), and a SigmaDoc save writes the answer
// as it is. Every name the app may write is checked, not only the answer.
// scripts/verify-sigma-studio.test.mjs runs the app's own functions on the same names, so a change on
// either side is noticed.

/** The files the app may write when its save dialog answers `answer`. */
export function namesTheAppMayWrite(answer) {
  const added = [".pdf", ".zip"].map((extension) => answer.toLowerCase().endsWith(extension) ? answer : `${answer}${extension}`);
  return [...new Set([answer, ...added])];
}
