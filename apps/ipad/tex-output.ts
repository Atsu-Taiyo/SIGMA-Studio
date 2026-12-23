import JSZip from "jszip";
import { extractTexPageRuns, type TexPageRun } from "@/lib/tex-project/page-runs";
import { texCharacters, type TexFontRanges, texProjectSources } from "@/lib/tex-project/source";
import type { DesktopPageExportPayload } from "@/types/desktop";
import { callNative } from "./shared/native";

/** What the app printed of a page (base64), and how large the page was shown against its paper. */
interface Sheet { pdf: string; scale: number }

const frame = () => new Promise(done => requestAnimationFrame(done));

/** The fonts of a project as they go into it, and the characters each has (`tex-fonts.mjs`). */
async function openFonts() {
  const zip = await JSZip.loadAsync(await (await fetch("tex-fonts.zip")).arrayBuffer());
  const ranges = JSON.parse(await zip.file("characters.json")!.async("string")) as TexFontRanges;
  zip.remove("characters.json");
  // The mark of the build which packed them stays here.
  Object.assign(zip, { comment: "" });
  return { zip, characters: texCharacters(ranges) };
}

/** The pages of the preview as they are now, and their size. Whatever loads a font can have the preview break its pages again. */
function pagesOf(surface: HTMLElement) {
  const pages = surface.querySelectorAll<HTMLElement>(".paged-surface-pages .paged-surface-page");
  return { pages, width: pages[0]?.offsetWidth, height: pages[0]?.offsetHeight };
}

/** Each page, printed with and without its text and math, and where these stand. */
async function printPages({ pages, width, height }: ReturnType<typeof pagesOf>) {
  const scale = Math.min(innerWidth / width, innerHeight / height, 1);
  const table = document.createElement("div"), alone = document.createElement("style");
  // The copy looks like the page of the preview, and like the pages of a PDF of the note (`Output.swift`).
  table.id = "sigma-output-page";
  table.className = "paged-surface paged-surface--preview";
  Object.assign(table.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "block", background: "white", padding: "0", margin: "0" });
  // What lies under the page would be in its PDF as well, letter by letter.
  alone.textContent = "body > :not(#sigma-output-page) { opacity: 0 !important }";
  const reference: Sheet[] = [], artwork: Sheet[] = [], runs: TexPageRun[][] = [];
  await callNative("holdScreen", { held: true });
  document.head.append(alone);
  document.body.append(table);
  try {
    for (const page of pages) {
      const shown = page.cloneNode(true) as HTMLElement;
      Object.assign(shown.style, { position: "absolute", top: "0", left: "0", transformOrigin: "0 0", transform: `scale(${scale})`, margin: "0", boxShadow: "none" });
      table.replaceChildren(shown);
      await document.fonts.ready;
      await Promise.all(Array.from(shown.querySelectorAll<HTMLImageElement>("img[src]"), image => image.getAttribute("src") && !image.complete ? image.decode() : undefined));
      await document.fonts.ready;
      await frame();
      await frame();
      const sheet = async (): Promise<Sheet> => ({ pdf: await callNative<string>("printPage", { width: width * scale, height: height * scale }), scale });
      reference.push(await sheet());
      // The open preview makes all that is beside it inert (`Modal.tsx`), and a page finds nothing inert under a point.
      table.inert = false;
      runs.push(extractTexPageRuns(shown, scale));
      artwork.push(await sheet());
    }
  } finally {
    table.remove();
    alone.remove();
    await callNative("holdScreen", { held: false });
  }
  return { reference, artwork, runs };
}

/** Writes the preview as a TeX project, the same as the desktop app does (`electron/tex-project.ts`). The person chooses where it goes. */
export async function exportTex({ surfaceId, revision, pageWidthMm, pageHeightMm, texPreamble = "", texExpandMacros, suggestedName }: DesktopPageExportPayload) {
  const surface = Array.from(document.querySelectorAll<HTMLElement>(".preview-drawer [data-paged-surface-id]")).find(({ dataset }) =>
    dataset.pagedSurfaceId === surfaceId && dataset.pagedSurfaceState === "ready" && Number(dataset.pagedSurfaceRevision) === revision);
  const preview = surface && pagesOf(surface);
  if (!preview?.width) throw new Error();
  try {
    const { zip, characters } = await openFonts(), { reference, artwork, runs } = await printPages(preview);
    const sources = await texProjectSources(runs, { pageWidthMm, pageHeightMm }, texPreamble,
      { characters, md5: text => callNative<string>("md5", { text }), expandMacros: texExpandMacros });
    for (const [name, source] of sources) zip.file(name, source);
    for (const [name, sheets] of Object.entries({ reference, artwork })) {
      zip.file(`${name}.pdf`, await callNative<string>("bindPages", { sheets, width: pageWidthMm / 25.4 * 72, height: pageHeightMm / 25.4 * 72 }), { base64: true });
    }
    const data = await zip.generateAsync({ type: "base64", compression: "DEFLATE", compressionOptions: { level: 3 } });
    await callNative("saveFile", { name: suggestedName, data });
  } catch (cause) {
    // The editor has words for it. The app's codes are not for people.
    throw new Error("", { cause });
  }
}
