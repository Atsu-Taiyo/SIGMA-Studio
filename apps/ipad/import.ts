import { PDFArray, PDFDocument, PDFName } from "pdf-lib";
import type { ImportOutcome, ImportRequest } from "@/components/transfer/ImportDialog";
import { sendToTablet } from "@/components/editor/notebook/host";
import { preparePhoto } from "@/components/editor/notebook/prepare-photo";
import { normalizeNewFileName } from "@/lib/file-name";
import { importNotebooks, type PdfPage } from "@/lib/goodnotes";
import type { PdfRoom } from "@/lib/goodnotes/pdf-room";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { bytesToBase64 } from "@/lib/powerpoint-import/xml-source";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { bytesOf, converter, howFar, type ImportProgress } from "./converter";
import { setOpening } from "./Loading";
import { storeChoices, storedChoices } from "./new-note";
import { readDocumentFile } from "./read-file";
import { fromTrial } from "./trial-notes";

const words = createCurrentLocaleTranslator("editor");
const CANNOT_OPEN = "ファイルを開けませんでした", CANNOT_SAVE = "保存できませんでした";
/** Files whose pages are drawn one by one. An archive holds many notes. */
const isBook = (name: string) => /\.(pdf|goodnotes|zip)$/i.test(name);
const stem = (name: string) => name.replace(/\.[^.]+$/, "");
/** A photo becomes a page with the short side of A4, drawn as finely as the page of a PDF (`Import.swift`). */
const PAGE_SHORT_SIDE = 595.28, PAGE_LONG_SIDE_PX = 2400;

interface Import {
  /** The file as it is called. Without a title of its own the note is named after it. */
  name: string;
  read(): Promise<Uint8Array>;
  /** They become the pages of one note, in place of a file. */
  photos?: readonly File[];
  room?: PdfRoom;
  step(progress: Partial<ImportProgress>): void;
  stopped(): boolean;
}

/** Makes notes in the folder for which the app has begun the import, and says what went wrong. */
async function makeNotes({ name, read, photos, room, step, stopped }: Import) {
  const bridge = converter()!, single = !/\.zip$/i.test(name), issues: string[] = [];
  let made = 0;
  const problem = (path: readonly string[], text: string) => issues.push(single ? text : path.join("/") + "　" + text);
  const save = async (path: string[], json: string, warning?: string) => {
    try { await bridge.postMessage({ path, json }); } catch { problem(path, CANNOT_SAVE); return; }
    made++;
    if (warning) problem(path, warning);
  };

  let last: Uint8Array | undefined, pdf = 0;
  const draw = async (data: Uint8Array, page: number) => {
    const bytes = last === data ? undefined : bytesToBase64(data);
    if (bytes) { last = data; pdf++; }
    return await bridge.postMessage({ pdf: String(pdf), page, ...(bytes && { bytes }) }) as PdfPage;
  };
  const repaired = async (data: Uint8Array, page: number) => {
    try { return await draw(data, page); }
    catch (error) {
      // Some Quartz files declare [0 0 0 0] on a page with a valid parent box.
      // Repair only the in-memory render copy. The original PDF is never changed.
      const copy = await PDFDocument.load(data, { updateMetadata: false });
      const leaf = copy.getPage(page - 1), size = leaf.getMediaBox();
      if (size.width > 0 && size.height > 0) throw error;
      const media = leaf.node.Parent()?.lookup(PDFName.of("MediaBox"));
      if (!(media instanceof PDFArray)) throw error;
      const { x, y, width, height } = media.asRectangle();
      if (!(width > 0 && height > 0 && Number.isFinite(width + height))) throw error;
      leaf.setMediaBox(x, y, width, height);
      leaf.setCropBox(x, y, width, height);
      return await draw(await copy.save(), page);
    }
  };
  const render = async (data: Uint8Array, page: number) => {
    if (stopped()) throw new Error("cancelled");
    const picture = await repaired(data, page);
    if (single) step({ done: page, total: picture.count });
    return picture;
  };
  const rtf = async (data: Uint8Array) => await bridge.postMessage({ rtf: bytesToBase64(data) }) as string;

  try {
    if (photos) {
      const pages: Omit<PdfPage, "count">[] = [];
      for (const [i, file] of photos.entries()) {
        if (stopped()) throw new Error("cancelled");
        const photo = await preparePhoto(file, PAGE_LONG_SIDE_PX);
        if (photo) {
          const points = PAGE_SHORT_SIDE / Math.min(photo.width, photo.height);
          pages.push({ src: photo.src, width: photo.width * points, height: photo.height * points });
        } else issues.push(file.name + "　" + words("notebook.pictureUnreadable"));
        step({ done: i + 1, total: photos.length });
      }
      if (!pages.length) return { made, issues };
      for await (const item of importNotebooks(name, new Uint8Array(), async (_, page) => ({ ...pages[page - 1], count: pages.length }))) {
        if ("document" in item) await save(item.path, JSON.stringify(item.document));
      }
    } else if (isBook(name)) {
      let n = 0;
      for await (const item of importNotebooks(name, await read(), render, rtf, { room, note: json => parseSigmaDocument(fromTrial(json)) })) {
        if (stopped()) break;
        if (!single) step({ name: item.path.at(-1)!, done: ++n });
        if ("error" in item) problem(item.path, item.error);
        // A material of version 2.0 is stored as it came. It is converted when it is opened.
        else await save(item.path, JSON.stringify(item.document), item.warnings.join("、"));
      }
    } else {
      const { name: title, json, warning } = await readDocumentFile(new File([await read() as BlobPart], name));
      // The app takes the last ending off. A title which was written on the paper can hold any letter.
      if (!stopped()) await save([(normalizeNewFileName(title).replace(/[/:]/g, "-") || stem(name)) + ".sigma"], json, warning);
    }
  } catch (error) { issues.push(error instanceof Error ? error.message : CANNOT_OPEN); }
  return { made, issues };
}

/** A file which came from another app, or was dropped on the library. The app has begun its import, and the logo is over the screen. */
export async function openArchive(event: Event) {
  const { base64, name } = (event as CustomEvent<{ base64: string; name: string }>).detail;
  if (!converter()) return;
  const show = (detail: ImportProgress) => window.dispatchEvent(new CustomEvent("sigma-import-progress", { detail }));
  const title = stem(name);
  let cancelled = false;
  const cancel = () => { cancelled = true; };
  window.addEventListener("sigma-import-cancel", cancel);
  show({ name: title, done: 0 });
  const { issues } = await makeNotes({ name, read: async () => bytesOf(base64), step: progress => show({ name: title, ...progress }), stopped: () => cancelled });
  window.removeEventListener("sigma-import-cancel", cancel);
  show({ name: "" });
  sendToTablet({ action: "imported", operation: cancelled ? "close" : undefined, report: issues.join("\n") });
}

/** What was chosen in 「取り込む」. The dialog shows how far it is, and why nothing came of it. A note which was made opens. */
export async function importFresh({ kind, files, room }: ImportRequest, report: (progress: string) => void, signal: AbortSignal): Promise<ImportOutcome> {
  const photos = kind === "image" ? files : undefined, [file] = files;
  const name = photos ? stem(file.name) + ".pdf" : file.name;
  if (room) storeChoices({ ...storedChoices(), room });
  try { await converter()!.postMessage({ begin: name }); }
  catch (error) { return { error: error instanceof Error ? error.message : CANNOT_OPEN }; }
  const { made, issues } = await makeNotes({ name, read: async () => new Uint8Array(await file.arrayBuffer()), photos, room,
    step: progress => report(howFar(progress)), stopped: () => signal.aborted });
  const problems = issues.join("\n"), opens = made > 0 && !signal.aborted;
  // The logo stays until the note is there.
  if (opens) setOpening(true);
  sendToTablet(opens ? { action: "imported", report: problems } : { action: "imported", operation: "close" });
  return opens ? "imported" : signal.aborted ? "cancelled" : { error: problems || CANNOT_OPEN };
}
