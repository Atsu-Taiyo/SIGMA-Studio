import { extractTexPageRuns, type TexPageRun } from "@/lib/tex-project/page-runs";
import { texCharacters, type TexFontRanges, texProjectSources } from "@/lib/tex-project/source";
import type { DesktopPageExportPayload } from "@/types/desktop";
import { callNative } from "./shared/native";

const frame = () => new Promise(done => requestAnimationFrame(done));

/** The pages of the preview as they are now, and their size. Whatever loads a font can have the preview break its pages again. */
function pagesOf(surface: HTMLElement) {
  const pages = surface.querySelectorAll<HTMLElement>(".paged-surface-pages .paged-surface-page");
  return { pages, width: pages[0]?.offsetWidth, height: pages[0]?.offsetHeight };
}

/** Prints each page with and without its text and math, and tells where these stand. The app keeps the sheets (`TexProject.swift`). */
async function printPages({ pages, width, height }: ReturnType<typeof pagesOf>) {
  const scale = Math.min(innerWidth / width, innerHeight / height, 1);
  const table = document.createElement("div");
  // The copy looks like the page of the preview, and like the pages of a PDF of the note (`Output.swift`).
  table.id = "sigma-output-page";
  table.className = "paged-surface paged-surface--preview";
  // Nothing else is to be seen (`tablet.css`).
  table.dataset.texSheet = "";
  Object.assign(table.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "block", background: "white", padding: "0", margin: "0" });
  const print = (sheets: "reference" | "artwork") => callNative("texSheet", { sheets, width: width * scale, height: height * scale, scale });
  const runs: TexPageRun[][] = [];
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
      await print("reference");
      // The open preview makes all that is beside it inert (`Modal.tsx`), and a page finds nothing inert under a point.
      table.inert = false;
      runs.push(extractTexPageRuns(shown, scale));
      await print("artwork");
    }
  } finally {
    table.remove();
    // The app shows the page again from here on.
    await frame();
    await frame();
  }
  return runs;
}

/** Writes the preview as a TeX project, the same as the desktop app does (`electron/tex-project.ts`). The person chooses where it goes, or calls it off. */
export async function exportTex({ surfaceId, revision, pageWidthMm, pageHeightMm, texPreamble = "", texExpandMacros, suggestedName }: DesktopPageExportPayload) {
  const surfaces = Array.from(document.querySelectorAll<HTMLElement>(".preview-drawer [data-paged-surface-id]"));
  const surface = surfaces.find(({ dataset }) =>
    dataset.pagedSurfaceId === surfaceId && dataset.pagedSurfaceState === "ready" && Number(dataset.pagedSurfaceRevision) === revision);
  const preview = surface && pagesOf(surface);
  if (!preview?.width) {
    console.warn("The pages to be written are not those of the preview", { surfaceId, revision,
      shown: surfaces.map(({ dataset: { pagedSurfaceId, pagedSurfaceState, pagedSurfaceRevision } }) => [pagedSurfaceId, pagedSurfaceState, pagedSurfaceRevision]) });
    throw new Error();
  }
  try {
    const characters = texCharacters(await (await fetch("tex-fonts/characters.json")).json() as TexFontRanges);
    await callNative("texBegin", { width: pageWidthMm / 25.4 * 72, height: pageHeightMm / 25.4 * 72 });
    const sources = await texProjectSources(await printPages(preview), { pageWidthMm, pageHeightMm }, texPreamble,
      { characters, md5: text => callNative<string>("md5", { text }), expandMacros: texExpandMacros });
    return await callNative<boolean>("texSave", { name: suggestedName, sources: Object.fromEntries(sources) });
  } catch (cause) {
    // The editor has words for it. The app's codes are not for people.
    throw new Error("", { cause });
  } finally {
    await callNative("texEnd").catch(() => {});
  }
}
