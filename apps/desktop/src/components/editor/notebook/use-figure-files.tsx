import { useRef, useState, type ReactNode } from "react";
import type { OverlayAsset, SigmaDocument } from "@/features/document";
import { useMathRenderEnvironment } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";
import { OVERLAY_IMAGE_FILE_ACCEPT } from "@/lib/overlay-image-files";
import { getShapeSelectionDocument } from "@/lib/print-renderer";
import { SvgConversionError } from "@/lib/svg-image-source";
import { convertSvgImageToSigma } from "@/lib/svg-to-sigma";
import { useDocumentSession } from "../document-session-context";
import { replaceOverlayImageAsset, resizeOverlayImageToNaturalSize } from "../overlay-canvas/image-actions";
import { createOverlayImageAsset } from "../overlay-canvas/image-file";
import { measureSvgFragment } from "../overlay-canvas/svg-fragment-bounds";
import { measureSvgOverlayText } from "../overlay-canvas/svg-text-measurement";
import { selectionSvg } from "../overlay-canvas/use-selection-image-export";
import { readSvgSource } from "../overlay-canvas/use-svg-conversion";
import { shareFile } from "./host";
import { PageOutput, type PaperOutput } from "./PageOutput";
import { isPhoto, photoAsset } from "./photos";
import { preparePhoto } from "./prepare-photo";
import type { Selection } from "./use-selection";

/** A picture file as the note keeps it. An SVG stays one, so that it can still become figures. */
async function pictureAsset(file: File): Promise<OverlayAsset | undefined> {
  if (file.type === "image/svg+xml") return createOverlayImageAsset(file);
  const photo = await preparePhoto(file, file.name || undefined);
  return photo && photoAsset(photo);
}

/** What the editor of the material does with a picture, and the files it makes of what is chosen. */
export function useFigureFiles({ doc, selection, room, say }: {
  doc: SigmaDocument; selection: Selection;
  /** The largest a picture becomes in its own size. */
  room: { w: number; h: number };
  say(message: string): void;
}) {
  const t = useT("shape"), words = useT("editor");
  const session = useDocumentSession(), math = useMathRenderEnvironment();
  const picker = useRef<HTMLInputElement>(null), replacing = useRef<string>(undefined);
  const [output, send] = useState<PaperOutput>();
  /** A shared material keeps its pictures elsewhere. */
  const read = async (source: string) => await session?.readAssetSource?.(source) ?? session?.resolveAssetSource?.(source) ?? source;

  /** The picture chosen in the window of the system takes the place of the one in the frame. */
  const replace = async (id: string, file: File) => {
    const asset = await pictureAsset(file).catch(() => undefined);
    if (asset) selection.remake(id, (shapes, assets) => replaceOverlayImageAsset(shapes, assets, id, asset));
    else say(words("notebook.pictureUnreadable"));
  };
  const convert = async (id: string) => {
    const picture = selection.chosen.find(s => s.id === id), asset = picture?.type === "image" ? selection.assets[picture.props.assetId] as OverlayAsset : undefined;
    try {
      const svg = await readSvgSource(asset, read);
      let made: ReturnType<typeof convertSvgImageToSigma> | undefined;
      const done = selection.remake(id, (shapes, assets) => {
        made = convertSvgImageToSigma({ version: 1, shapes, assets }, id, svg, measureSvgFragment, shape => measureSvgOverlayText(shape, math));
        return made.snapshot;
      });
      if (done && made) say(t(made.preservedCount ? "svgConversion.partial" : "svgConversion.done", { count: made.convertedCount }));
    } catch (error) {
      say(t(`svgConversion.${error instanceof SvgConversionError ? error.reason : "source"}`));
    }
  };
  const svg = async () => {
    try {
      const made = await selectionSvg(selection.chosen, selection.onPage(), selection.assets as Record<string, OverlayAsset>, read, math);
      await shareFile(new Blob([made.svg], { type: "image/svg+xml" }), "SIGMA.svg");
    } catch { say(t("menu.imageExportFailed")); }
  };

  return {
    replace(id: string) { replacing.current = id; picker.current?.click(); },
    natural: (id: string) => selection.change(s => s.id === id && isPhoto(s)
      ? resizeOverlayImageToNaturalSize(s, selection.assets[s.props.assetId] as OverlayAsset, room) : s, { move: true }),
    convert: (id: string) => void convert(id),
    svg: () => void svg(),
    /** Only what is chosen, on a sheet of its size. The ink among it comes with it as shapes. */
    pdf: () => send({ format: "pdf", pages: [0], count: 1,
      doc: { ...getShapeSelectionDocument(doc, selection.chosen, selection.assets as Record<string, OverlayAsset>), ink: undefined } }),
    /** Belongs on the page while something is chosen, and until a file is made. */
    element: <>
      <input ref={picker} type="file" accept={OVERLAY_IMAGE_FILE_ACCEPT} hidden data-testid="notebook-picture-input" onChange={event => {
        const input = event.currentTarget, file = input.files?.[0], id = replacing.current;
        input.value = "";
        if (file && id) void replace(id, file);
      }}/>
      {output && <PageOutput output={output} omitTape={false} done={failed => { send(undefined); if (failed) say(words("notebook.pageOutputFailed")); }}/>}
    </> as ReactNode,
  };
}
