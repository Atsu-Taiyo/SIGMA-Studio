import type { LucideIcon } from "lucide-react";

import { EXTENSION_ICON_COMPONENTS } from "@/components/editor/extensions/extension-icons";
import type { ChoiceGroupOption } from "@/components/ui/ChoiceGroup";
import { ICONS } from "@/components/ui/icons";
import type { ExtensionMenuGroup } from "@/lib/extension-contracts";
import type { PdfRoom } from "@/lib/goodnotes/pdf-room";
import type { Translate } from "@/lib/i18n";
import { isSupportedOverlayImageFile, OVERLAY_IMAGE_FILE_ACCEPT } from "@/lib/overlay-image-files";
import { isPdfFilename, PDF_IMPORT_ACCEPT } from "@/lib/pdf-import/build-document";
import { isPowerPointPptxFilename, POWERPOINT_IMPORT_ACCEPT } from "@/lib/powerpoint-import";
import { isTexFilename } from "@/lib/tex-import";

/** `here` は開いている教材、`fresh` は新しい教材。 */
export type ImportPlace = "here" | "fresh";

/** 「取り込む」に並べる1行。 */
export interface ImportKind extends ChoiceGroupOption<string> {
  icon: LucideIcon;
  /** 入れられる先。先に書いた方を選んでおく。 */
  places: readonly ImportPlace[];
  /** ファイルで受け取るもの。無い行は、文字を貼る (`text`) か、選ぶ所から相手が行う (`run`)。 */
  file?: {
    /** `<input type="file">` の `accept`。 */
    accept: string;
    /** 落としたファイルがこの行のものか。 */
    takes(file: File): boolean;
    /** いくつもまとめて取り込める。 */
    multiple?: true;
    /** 選んだ後に見せる中身の絵。同じ関数を渡し続ける (替わると描き直す)。絵にできなければ null。 */
    picture?(file: File): Promise<Blob | null>;
  };
  /** PDF に付けられる、書き込む余白。開いたときに選んでおくもの。付けられない行には無い。 */
  room?: PdfRoom;
  /** 選ぶ所から相手が行うもの (拡張機能)。 */
  run?(): void;
  /** `run` の行の説明。1行目が何をするか、残りは拡張機能がメニューに書いた文。 */
  about?: readonly string[];
}

const FILES = {
  pdf: { accept: PDF_IMPORT_ACCEPT, takes: (file) => isPdfFilename(file.name) },
  powerPoint: { accept: POWERPOINT_IMPORT_ACCEPT, takes: (file) => isPowerPointPptxFilename(file.name) },
  tex: { accept: ".tex,.latex,text/x-tex,application/x-tex", takes: (file) => isTexFilename(file.name) },
  image: { accept: OVERLAY_IMAGE_FILE_ACCEPT, takes: isSupportedOverlayImageFile, multiple: true, picture: async (file) => file },
  sigma: { accept: ".sigma,.json,application/json", takes: (file) => /\.(?:sigma|json)$/i.test(file.name) },
  goodnotes: { accept: ".goodnotes,.zip", takes: (file) => /\.(?:goodnotes|zip)$/i.test(file.name) },
} as const satisfies Record<string, NonNullable<ImportKind["file"]>>;

/** 種類のファイルの拡張子。ほかの所にある、ファイルを選ぶ画面へ渡す。 */
export const importExtensions = (kind: string) =>
  FILES[kind as keyof typeof FILES].accept.split(",").filter((part) => part.startsWith(".")).map((part) => part.slice(1));

const PICTURES = {
  pdf: ICONS.formatPdf.picture,
  powerPoint: ICONS.formatPowerPoint.picture,
  tex: ICONS.formatTex.picture,
  image: ICONS.formatImage.picture,
  sigma: ICONS.formatSigma.picture,
  goodnotes: ICONS.note.picture,
  text: ICONS.formatText.picture,
} as const satisfies Record<keyof typeof FILES | "text", LucideIcon>;

export interface ImportScope {
  /** PDF を読めるか。読むのはデスクトップ版の主プロセスか、iPad の器。 */
  readsPdf: boolean;
  /** PDF の1ページ目を描く。描く所は `readsPdf` と同じ。 */
  drawPdf?(file: File): Promise<Blob | null>;
  /** ほかのアプリに埋め込まれている。デスクトップ版の案内を出さない。 */
  isEmbedded?: boolean;
  /** 手書きのノートの器 (iPad)。画像と Goodnotes のノートも、新しいノートにできる。 */
  notebook?: {
    /** PDF の「書き込む余白」で、前に選んだもの。 */
    readonly pdfRoom: PdfRoom;
  };
  /** 開いている教材に入れられるもの。ホームでは無し。 */
  here?: {
    /** 問題や本文。ホワイトボードと、紙面を写した教材 (PDF・PowerPoint) には、本文の並びが無い。 */
    content: boolean;
    image: boolean;
  };
  extensions?: readonly ExtensionMenuGroup[];
  runExtension?(extensionId: string, itemId: string): void;
}

/** 「取り込む」に並べるもの。拡張機能が足したものは、その名前の見出しの下に続ける。 */
export function listImportKinds(
  { readsPdf, drawPdf, isEmbedded, notebook, here, extensions = [], runExtension }: ImportScope,
  t: Translate<"chrome">,
): readonly ImportKind[] {
  const row = (value: keyof typeof PICTURES, places: readonly ImportPlace[]): ImportKind => ({
    value,
    label: t(`transfer.import.${value}`),
    icon: PICTURES[value],
    places,
    ...(value !== "text" && { file: FILES[value] }),
  });
  const content: readonly ImportPlace[] = here?.content ? ["here", "fresh"] : ["fresh"];
  const pdf: ImportKind = { ...row("pdf", ["fresh"]), file: { ...FILES.pdf, picture: drawPdf }, room: notebook?.pdfRoom };
  const imagePlaces: readonly ImportPlace[] = [...(here?.image ? ["here" as const] : []), ...(notebook ? ["fresh" as const] : [])];
  // ノートは写真を JPEG に描き直して置く。HEIC など、端末が読めるものは何でも選べる。
  const image: ImportKind = {
    ...row("image", imagePlaces),
    ...(notebook && { file: { ...FILES.image, accept: "image/*", takes: (file) => file.type.startsWith("image/") } }),
  };
  return [
    ...(readsPdf ? [pdf] : []),
    ...(notebook ? [row("goodnotes", ["fresh"])] : []),
    row("powerPoint", ["fresh"]),
    row("tex", content),
    ...(imagePlaces.length > 0 ? [image] : []),
    row("sigma", content),
    row("text", content),
    ...(readsPdf || isEmbedded ? [] : [{ ...pdf, disabled: true, note: t("transfer.output.desktopOnly") }]),
    ...extensions.flatMap((group) => group.sections.flatMap((section, sectionIndex) => {
      const texts = section.entries.flatMap((entry) => entry.type === "text" ? [entry.text] : []);
      return section.entries.filter((entry) => entry.type === "button").map((entry, index): ImportKind => ({
        value: `${group.extensionId}/${entry.id}`,
        label: entry.label,
        icon: entry.icon ? EXTENSION_ICON_COMPONENTS[entry.icon] : ICONS.formatExtension.picture,
        places: ["fresh"],
        // アプリ自身の行に見えないように、拡張機能の名前から始める。
        ...(index === 0 && { heading: sectionIndex === 0 ? group.name : section.title }),
        about: [entry.description ?? entry.label, ...texts],
        run: () => runExtension?.(group.extensionId, entry.id),
      }));
    })),
  ];
}
