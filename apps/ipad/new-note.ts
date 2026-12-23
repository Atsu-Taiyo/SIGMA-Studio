import { createBlankDocument } from "@/lib/blank-document";
import { applyNewDocumentPageSetup, getPageLayoutIssues, normalizeNewDocumentPageSetup, type NewDocumentPageSetup, getDefaultPageLayout, normalizePageLayout, PAGE_BACKGROUNDS, type PageBackground, type PageOrientation, type PageSizePreset, type SigmaDocument } from "@/features/document";
import { isPageTemplate } from "@/components/editor/page-canvas/paper-templates";
import { convertToSections } from "@/lib/notebook";

export const NEW_NOTE = "無題のノート";
export const NEW_BOARD = "無題のボード";

export type NewKind = "note" | "board" | "pdf";
/** Where a PDF leaves room to write: on the page itself, below it, or beside it. */
export type PdfRoom = "none" | "below" | "beside";
export const NOTE_SIZES = ["A4", "B5", "A3", "B4"] as const satisfies readonly PageSizePreset[];

export interface NewChoices {
  kind: NewKind;
  paper: PageBackground;
  size: typeof NOTE_SIZES[number] | "custom";
  setup?: NewDocumentPageSetup;
  orientation: PageOrientation;
  board: PageBackground;
  room: PdfRoom;
}
const DEFAULTS: NewChoices = { kind: "note", paper: "lines", size: "A4", orientation: "portrait", board: "dots", room: "none" };
const STORAGE_KEY = "sigma-notebook-new";

/** What was chosen last is chosen again, so the usual note takes one more tap and no thought. */
export function storedChoices(): NewChoices {
  let stored: Partial<Record<keyof NewChoices, unknown>> = {};
  try { stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {}; } catch { /* Use the defaults. */ }
  const one = <K extends keyof NewChoices>(key: K, allowed: readonly NewChoices[K][]) =>
    allowed.includes(stored[key] as NewChoices[K]) ? stored[key] as NewChoices[K] : DEFAULTS[key];
  const setup = normalizeNewDocumentPageSetup(stored.setup);
  const valid = setup && !getPageLayoutIssues(setup.pageLayout).length ? setup : undefined;
  return {
    setup: valid,
    kind: one("kind", ["note", "board", "pdf"]),
    paper: one("paper", PAGE_BACKGROUNDS),
    size: valid && stored.size === "custom" ? "custom" : one("size", NOTE_SIZES),
    orientation: one("orientation", ["portrait", "landscape"]),
    board: one("board", PAGE_BACKGROUNDS.filter(paper => !isPageTemplate(paper))),
    room: one("room", ["none", "below", "beside"]),
  };
}
export function storeChoices(choices: NewChoices) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(choices)); } catch { /* The next dialog starts from the defaults. */ }
}

export function newDocument(name: string, { kind, paper, size, orientation, board, setup }: NewChoices = storedChoices()): SigmaDocument {
  const doc = createBlankDocument(name);
  if (kind === "board") return { ...doc, version: "2.1", content: [], pageLayout: { ...getDefaultPageLayout("whiteboard"), background: board } };
  const note = applyNewDocumentPageSetup(doc, setup);
  const layout = normalizePageLayout({ ...(note.pageLayout ?? getDefaultPageLayout(size)), preset: size, orientation, background: paper });
  return convertToSections({ ...note, version: "2.1", pageLayout: getPageLayoutIssues(layout).length ? setup?.pageLayout : layout });
}
