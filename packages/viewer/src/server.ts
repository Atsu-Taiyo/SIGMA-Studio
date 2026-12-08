import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  SigmaDocFlowSurface,
  getDefaultFlowAreaLabels,
  planFlowFigures,
} from "@sigma-studio/viewer-internal/flow-surface";

import type { ProblemAreaKind } from "./types.js";
import {
  SigmaDocParseError,
  normalizeVisibleParts,
  prepareViewerDocument,
  type SigmaDocViewerError,
  type SigmaDocViewerPart,
} from "./viewer-document.js";

export {
  SigmaDocParseError,
  parseSigmaDocument,
  type SigmaDocViewerError,
  type SigmaDocViewerPart,
} from "./viewer-document.js";
export type * from "./types.js";
export type * from "./overlay-types.js";
export type * from "./graph3d-types.js";

export interface RenderSigmaDocHtmlOptions {
  /** `SigmaDocViewer` の `visibleParts` と同じ。未指定なら全内容 (制作コメントは除く)。 */
  visibleParts?: readonly SigmaDocViewerPart[];
  /** `SigmaDocViewer` の `hideProblemNumbers` と同じ。 */
  hideProblemNumbers?: boolean;
  /**
   * 問題の領域の前に出す区切りの文字。既定 (`true`) は `locale` の「解答」「コメント」。
   * `false` で出さない。オブジェクトを渡すと、その領域だけ文字を差し替える。
   */
  areaLabels?: boolean | Partial<Record<ProblemAreaKind, string>>;
  /** 区切りの文字の言語。既定は `"ja"`。 */
  locale?: "ja" | "en";
  /** 外側の要素 (`.sigma-viewer`) に足す class。 */
  className?: string;
}

export interface RenderSigmaDocHtmlResult {
  /** `<section class="sigma-viewer sigma-viewer--flow">…</section>` の HTML。script は含まない。 */
  html: string;
  /** 表示できなかった画像など。該当箇所には同じ大きさの代わりの枠が描かれる。 */
  errors: SigmaDocViewerError[];
  /**
   * 流す形に置けず、HTML に入らなかった本文の図形の ID。ページに固定した図形と、固定先の段落が
   * 本文に無い図形。段落に固定し直せば入る。ヘッダー・フッターは数えない (流す形には出さない)。
   */
  omittedShapeIds: string[];
}

/**
 * SigmaDoc (`.sigma` の中身) を、ページ割りも A4 の縮小もしない「流す形」の HTML にする。
 *
 * DOM を使わず同期的に終わるので、Node のビルド時 (静的書き出し) に呼べる。出てくる HTML は
 * JavaScript なしで読める: 本文の文字、ビルド時に描いた数式 (元の TeX も文字で残る)、段落に固定した
 * 図のインライン SVG が入る。見た目は `@sigma-studio/viewer/styles.css` が付ける。
 *
 * 文書が SigmaDoc として読めないときは `SigmaDocParseError` を投げる。
 */
export function renderSigmaDocHtml(
  input: unknown,
  options: RenderSigmaDocHtmlOptions = {},
): RenderSigmaDocHtmlResult {
  const prepared = prepareViewerDocument(
    input,
    normalizeVisibleParts(options.visibleParts),
    options.hideProblemNumbers ?? false,
  );
  if (prepared.kind === "error") {
    throw new SigmaDocParseError(prepared.error.issues);
  }

  const areaLabels = resolveAreaLabels(options.areaLabels, options.locale ?? "ja");
  const html = renderToStaticMarkup(createElement(
    "section",
    {
      className: ["sigma-viewer", "sigma-viewer--flow", options.className].filter(Boolean).join(" "),
      "data-sigma-viewer": "true",
      "data-sigma-viewer-layout": "flow",
      "data-sigma-viewer-state": "ready",
    },
    createElement(SigmaDocFlowSurface, { document: prepared.document, referenceDocument: prepared.referenceDocument, areaLabels }),
  ));

  return {
    html,
    errors: [...prepared.errors],
    omittedShapeIds: [...planFlowFigures(prepared.document).omittedShapeIds],
  };
}

function resolveAreaLabels(
  option: RenderSigmaDocHtmlOptions["areaLabels"],
  locale: "ja" | "en",
): Partial<Record<ProblemAreaKind, string>> | undefined {
  if (option === false) {
    return undefined;
  }
  const defaults = getDefaultFlowAreaLabels(locale === "en" ? "en" : "ja");
  return option === undefined || option === true ? defaults : { ...defaults, ...option };
}
