"use client";

import { Fragment, useMemo, type CSSProperties } from "react";

import { HeadingNumberingProvider } from "@/components/editor/text-flow/HeadingNumberingContext";
import { ProblemNumberingProvider } from "@/components/editor/text-flow/ProblemNumberingContext";
import { planFlowFigures, type FlowFigure } from "@/components/print/flow-figures";
import { buildPrintContent } from "@/components/print/PrintPreview";
import { PrintBlock } from "@/components/print/print-static-blocks";
import {
  StaticBlockDecorationProvider,
  type StaticBlockDecoration,
} from "@/components/print/static-block-decoration";
import {
  getDocumentOverlayReferenceScope,
  type OverlayReferenceScope,
  type ProblemAreaKind,
  type SigmaDocument,
} from "@/features/document";
import {
  MathEnvironmentValueProvider,
  MathSourceTextProvider,
} from "@/features/rendering/adapters/react";
import { exportOverlaySvg } from "@/features/rendering/adapters/svg";
import { getHeadingNumberMap } from "@/lib/heading-numbering";
import { createTranslator, type AppLocale } from "@/lib/i18n";
import { createMathRenderEnvironment, type MathRenderEnvironment } from "@/lib/math-environment";
import { getProblemNumberMap } from "@/lib/problem-numbering";

export type SigmaDocFlowAreaLabels = Partial<Record<ProblemAreaKind, string>>;

/**
 * 区切りの既定の文字。領域の呼び名は編集画面と同じ `editor.block.problem*` を引く
 * (`page-canvas/problem-area-view.tsx` の `problemAreaLabel` と同じ出典)。
 * 問題文は番号で始まるので、区切りを出すのは解答とコメントだけにする。
 */
export function getDefaultFlowAreaLabels(locale: AppLocale): SigmaDocFlowAreaLabels {
  const t = createTranslator(locale, "editor");
  return {
    hints: t("block.problemHints"),
    solution: t("block.problemSolution"),
  };
}

export interface SigmaDocFlowSurfaceProps {
  /** 検証・射影済みの文書。この部品は渡された文書をそのまま描く。 */
  document: SigmaDocument;
  /**
   * 参照を引くためだけに読む、射影する前の文書 (`visibleParts` で絞る前)。グラフの参照元の表は、
   * 段落ごとの図の外・ページ固定・見せない部分にあってもここから引く。ここから描くものは無い。
   */
  referenceDocument: SigmaDocument;
  /** 問題の領域の前に出す区切りの文字 (例: `{ solution: "解答" }`)。無い領域には何も出さない。 */
  areaLabels?: SigmaDocFlowAreaLabels;
  className?: string;
}

/**
 * ページ割りも A4 の縮小もしない「流す形」の文書面。画面の幅で本文が折り返す。
 *
 * 本文は紙面と同じ静的レンダラ (`buildPrintContent` + `PrintBlock`) で描くので、字体・大きさの
 * 比率・数式・問題の番号と枠は紙面と揃う。違うのは次の 3 点だけ。
 * - ページ・段・ヘッダー・フッターを持たない (計測もしないので DOM の無い Node でも描ける)。
 * - 段落に固定した図を、その段落の前後に切り出した SVG として置く (`flow-figures.ts`)。
 * - 数式の横に元の TeX を文字で残す (`MathSourceTextProvider`)。
 *
 * React の effect に頼らないので `renderToStaticMarkup` の 1 回で完成した HTML になる。
 */
export function SigmaDocFlowSurface({ document, referenceDocument, areaLabels, className }: SigmaDocFlowSurfaceProps) {
  const mathFractionSizing = document.metadata.mathFractionSizing ?? "uniform";
  const mathEnvironment = useMemo(
    () => createMathRenderEnvironment(document.metadata.texPreamble, mathFractionSizing),
    [document.metadata.texPreamble, mathFractionSizing],
  );
  const units = useMemo(() => buildPrintContent(document.content), [document.content]);
  const problemNumbers = useMemo(() => getProblemNumberMap(document.content), [document.content]);
  const headingNumbers = useMemo(
    () => getHeadingNumberMap(document.content, document.metadata.headingNumbering),
    [document.content, document.metadata.headingNumbering],
  );
  const figurePlan = useMemo(() => planFlowFigures(document), [document]);
  const referenceScope = useMemo(() => getDocumentOverlayReferenceScope(referenceDocument), [referenceDocument]);
  const decorate = useMemo(() => {
    const decorations = new Map<string, StaticBlockDecoration>();
    for (const [hostBlockId, figures] of figurePlan.byHostBlockId) {
      const before = figures.filter((figure) => figure.placement === "before");
      const after = figures.filter((figure) => figure.placement !== "before");
      decorations.set(hostBlockId, {
        before: before.length > 0 ? before.map((figure) => (
          <FlowFigureView
            key={figure.id}
            figure={figure}
            referenceScope={referenceScope}
            mathEnvironment={mathEnvironment}
          />
        )) : undefined,
        after: after.length > 0 ? after.map((figure) => (
          <FlowFigureView
            key={figure.id}
            figure={figure}
            referenceScope={referenceScope}
            mathEnvironment={mathEnvironment}
          />
        )) : undefined,
        replace: figures.some((figure) => figure.placement === "replace"),
      });
    }
    return (blockId: string) => decorations.get(blockId);
  }, [figurePlan, mathEnvironment, referenceScope]);
  const columnGapMm = document.pageLayout?.flow.columnGapMm ?? 0;

  return (
    <MathEnvironmentValueProvider environment={mathEnvironment}>
      <MathSourceTextProvider>
        <ProblemNumberingProvider numbers={problemNumbers}>
          <HeadingNumberingProvider numbers={headingNumbers}>
            <StaticBlockDecorationProvider decorate={decorate}>
              <article
                className={["sigma-doc-flow", className].filter(Boolean).join(" ")}
                data-sigma-doc-flow=""
              >
                {units.map((unit, index) => {
                  const area = unit.type === "problemArea" && unit.blocks.length > 0 ? unit.area : undefined;
                  const label = area ? areaLabels?.[area] : undefined;
                  return (
                    <Fragment key={`${unit.id}-${index}`}>
                      {area && label ? (
                        <p className="sigma-doc-flow-area-label" data-problem-area-label={area}>{label}</p>
                      ) : null}
                      <PrintBlock unit={unit} columnGapMm={columnGapMm} mathFractionSizing={mathFractionSizing} />
                    </Fragment>
                  );
                })}
              </article>
            </StaticBlockDecorationProvider>
          </HeadingNumberingProvider>
        </ProblemNumberingProvider>
      </MathSourceTextProvider>
    </MathEnvironmentValueProvider>
  );
}

/**
 * 切り出した図 1 枚。紙面と同じ `exportOverlaySvg` が描く SVG を本文の流れに置く。
 * 描くのはこの図の図形だけだが、参照 (グラフの参照元の表) は射影する前の文書の範囲から引く。
 * 幅は紙面での大きさ (CSS px) を上限に、画面が狭ければ縦横比を保って縮む。縮め方 (SVG を紙面での
 * 大きさのまま置き、CSS の transform で縮める) は `document-surface.css` の `.sigma-doc-flow-figure`。
 */
function FlowFigureView({
  figure,
  referenceScope,
  mathEnvironment,
}: {
  figure: FlowFigure;
  referenceScope: OverlayReferenceScope;
  mathEnvironment: MathRenderEnvironment;
}) {
  const { w, h } = figure.bounds;
  // 図形は図の左上を原点にした座標なので、viewBox は 0 から始める (`flow-figures.ts`)。
  const svg = exportOverlaySvg(figure.shapes, figure.assets, { width: w, height: h }, {
    mathEnvironment,
    viewportPaddingPx: 0,
    referenceScope,
    // 読む人の画面。紙面と同じく、絵の無い 3D グラフも図そのものを描く。
    printed: true,
  });
  if (!svg) {
    return null;
  }
  return (
    <figure
      className="sigma-doc-flow-figure"
      data-sigma-doc-flow-figure={figure.anchorBlockId}
      style={{
        "--sigma-doc-flow-figure-width": `${Math.ceil(w)}px`,
        "--sigma-doc-flow-figure-natural-width": `${w}px`,
        "--sigma-doc-flow-figure-ratio": `${w} / ${h}`,
      } as CSSProperties}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export { planFlowFigures, type FlowFigure, type FlowFigurePlan } from "@/components/print/flow-figures";
