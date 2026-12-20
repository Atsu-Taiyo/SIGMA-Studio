import type { print as ja } from "../ja/print";
import type { TranslationsOf } from "../types";

export const print = {
  texProject: {
    instructions: String.raw`SIGMA Studio editable TeX

Extract the ZIP and edit pages/page-001.tex, etc. The last argument of each line is editable text or math. Document macros are in main.tex with the prefix SigmaUser. When the material holds content that these pages do not show (hidden solutions, comments or shapes, for example), the macros are expanded in the formulas and not defined.
Run the following in the directory containing main.tex to build main.pdf.

  lualatex -halt-on-error main.tex

To install the packages in TeX Live, run:

  tlmgr install fontspec mathtools amsfonts graphics xcolor eso-pic pdftexcmds esvect geometry mhchem

On Debian and Ubuntu, apt install texlive-luatex texlive-latex-recommended provides the base packages. For chemical equations (\ce), also install texlive-science (mhchem). Without esvect, the arrow of \vv is typeset with \overrightarrow (esvect is in texlive-fonts-extra).

The engine is LuaLaTeX and the class is article. Bundled text faces are M PLUS 1p and Noto Serif JP, with Noto Sans Symbols and STIX Two Math for fallback glyphs. Formulas use the default Computer Modern family. Custom fonts are used when installed. Font licenses are in fonts/.

Each run fits its original position and width. To add lines, add SigmaPlace entries and adjust their coordinates. Artwork and rules are in artwork.pdf. Untouched pages use reference.pdf at native size. Editing a page typesets that page again. Editing main.tex typesets all pages. To always typeset every page, change \SigmaReuseLayouttrue to \SigmaReuseLayoutfalse in main.tex.

If formulas/ is present, it holds expressions requiring a native replacement (web-only or unfinished input, formulas that expanding a macro would change, colors and table shapes LuaLaTeX lacks, or characters the bundled fonts lack). The original source is in the comment, unless the material holds content that these pages do not show. Edit the final formula to replace the original appearance.`,
  },
  toolbar: {
    title: "PDF preview",
    pageCount: "{{count}} pages",
    stalled: "Couldn't prepare the preview",
    openExternal: "Open in a new window",
    texTitle: "TeX preview",
    texSaveAfterReady: "Save when the preview is ready",
    texSave: "Save TeX (ZIP)",
    texSaving: "Saving TeX",
    saveAfterReady: "You can save the PDF when the preview is ready",
    saving: "Saving PDF",
    save: "Save PDF",
    desktopOnly: "PDF saving is available in the desktop app",
    close: "Close",
  },
  load: {
    checkingAvailability: "Checking whether PDF saving is available",
    aiDocumentFailed: "Couldn't load the material for AI rendering.",
    requestedDocumentFailed: "Couldn't load the requested material.",
    documentRequired: "No material was specified for PDF saving.",
    documentRequiredShort: "No material was specified for PDF saving",
    failed: "Couldn't load the material.",
    failedTitle: "Couldn't load the material",
    backToEditor: "Back to editor",
    pending: "Loading material",
  },
  export: {
    previewNotReady: "Wait for the preview to finish, then try again",
    exporting: "Exporting PDF",
    exported: "Exported PDF: {{path}}",
    cancelled: "PDF export cancelled",
    failed: "Couldn't export the PDF",
    retryAfterReady: "You can try again when the preview is ready",
    retry: "Export again",
    closeError: "Dismiss error",
    texSavedTitle: "TeX saved",
    texSavedBody: "Extract the ZIP and edit the text and math in pages, then compile main.tex with LuaLaTeX.",
    savedTitle: "PDF saved",
    savedBody: "The PDF was saved to this computer.",
  },
  figureProblems: {
    title: "Some figures need checking",
    onPage: "Page {{page}}, {{figure}}: {{message}}",
    only: "3D figure",
    numbered: "3D figure {{number}} ({{area}})",
    area: {
      topLeft: "top left", top: "top", topRight: "top right",
      left: "left", center: "center", right: "right",
      bottomLeft: "bottom left", bottom: "bottom", bottomRight: "bottom right",
    },
    showAll: "Show all {{count}}",
    showFewer: "Show fewer",
    close: "Dismiss notice",
  },
  pagination: {
    page: "Page {{page}} of {{total}}",
    preview: "Page preview",
    stalledTitle: "Couldn't display the preview",
    stalledBody: "Couldn't finish preparing the pages. Try again.",
    retry: "Prepare again",
  },
  baked: {
    answerBookTitle: "{{title}} Answer Book",
    answerHeading: "Answers",
    problemHeading: "Problem {{number}}",
    unnumberedProblemHeading: "Unnumbered problem",
  },
} satisfies TranslationsOf<typeof ja>;
