import type { ChoiceGroupOption } from "@/components/ui/ChoiceGroup";
import { ICONS } from "@/components/ui/icons";
import type { Translate } from "@/lib/i18n";

/** 紙面を組んで出す形式。右に紙面を見せ、載せるものを選べる。 */
export type PaperFormat = "pdf" | "print" | "tex";
/** `sigma` は教材のファイル、`text` はクリップボードへのコピー。 */
export type OutputFormat = PaperFormat | "sigma" | "text";

const PICTURES = {
  pdf: ICONS.formatPdf.picture,
  print: ICONS.formatPrint.picture,
  tex: ICONS.formatTex.picture,
  sigma: ICONS.formatSigma.picture,
  text: ICONS.copy.picture,
} as const satisfies Record<OutputFormat, unknown>;

/** 「出力する」に並べる1行。 */
export interface OutputFormatRow extends ChoiceGroupOption<OutputFormat> {
  /** 紙面の無い形式で、出した物がどう使えるか。 */
  about?: string;
}

export function isPaperFormat(format: OutputFormat): format is PaperFormat {
  return format === "pdf" || format === "print" || format === "tex";
}

export interface OutputPlace {
  isDesktopApp: boolean;
  isEmbedded: boolean;
  /** 手書きのノートの器 (iPad)。PDF と TeX は器が書く。 */
  isNotebook: boolean;
}

/**
 * 「出力する」に並べる形式。並びがそのまま一覧の順になる。
 * ブラウザでは PDF と TeX を書けないので、探す人が分かるように、理由を添えて押せない行で見せる。
 * 埋め込み先には、デスクトップ版の案内を出さない。
 */
export function listOutputFormats(
  { isDesktopApp, isEmbedded, isNotebook }: OutputPlace,
  t: Translate<"chrome">,
): readonly OutputFormatRow[] {
  const about: Partial<Record<OutputFormat, string>> = {
    sigma: t(isNotebook ? "transfer.output.sigmaOnIpadNote" : "transfer.output.sigmaNote"),
    text: t("transfer.output.textNote"),
  };
  const row = (format: OutputFormat): OutputFormatRow => ({
    value: format,
    label: t(`transfer.output.${format}`),
    icon: PICTURES[format],
    about: about[format],
  });
  if (isNotebook || (isDesktopApp && !isEmbedded)) return [row("pdf"), row("tex"), row("sigma"), row("text")];
  const inBrowser = [row("print"), row("sigma"), row("text")];
  if (isEmbedded) return inBrowser;
  const desktopOnly = { disabled: true, note: t("transfer.output.desktopOnly") };
  return [...inBrowser, { ...row("pdf"), ...desktopOnly }, { ...row("tex"), ...desktopOnly }];
}

/** 開いたときに選んでおく形式。頼まれた形式、前に使った形式の順に見て、ここでできる最初のものにする。 */
export function chooseOutputFormat(
  formats: readonly ChoiceGroupOption<OutputFormat>[],
  ...wanted: readonly (string | null | undefined)[]
): OutputFormat {
  const able = formats.filter((format) => !format.disabled).map((format) => format.value);
  for (const name of wanted) {
    // ブラウザでは、PDF は印刷の画面から保存する。
    const found = able.find((format) => format === name) ?? (name === "pdf" ? able.find((format) => format === "print") : undefined);
    if (found) return found;
  }
  return able[0];
}
