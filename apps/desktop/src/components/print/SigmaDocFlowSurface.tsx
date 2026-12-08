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
import type { OverlayShape, ProblemAreaKind, SigmaDocument } from "@/features/document";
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
export function SigmaDocFlowSurface({ document, areaLabels, className }: SigmaDocFlowSurfaceProps) {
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
            referenceShapes={figurePlan.referenceShapes}
            mathEnvironment={mathEnvironment}
          />
        )) : undefined,
        after: after.length > 0 ? after.map((figure) => (
          <FlowFigureView
            key={figure.id}
            figure={figure}
            referenceShapes={figurePlan.referenceShapes}
            mathEnvironment={mathEnvironment}
          />
        )) : undefined,
        replace: figures.some((figure) => figure.placement === "replace"),
      });
    }
    return (blockId: string) => decorations.get(blockId);
  }, [figurePlan, mathEnvironment]);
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
 * 描くのはこの図の図形だけだが、参照 (グラフの参照元の表) は本文の図形すべてから引く。
 * 幅は紙面での大きさ (CSS px) を上限に、画面が狭ければ縦横比を保って縮む。
 */
function FlowFigureView({
  figure,
  referenceShapes,
  mathEnvironment,
}: {
  figure: FlowFigure;
  referenceShapes: readonly OverlayShape[];
  mathEnvironment: MathRenderEnvironment;
}) {
  const { bounds } = figure;
  const svg = exportOverlaySvg(figure.shapes, figure.assets, {
    width: bounds.w,
    height: bounds.h,
    offsetX: bounds.x,
    offsetY: bounds.y,
  }, { mathEnvironment, viewportPaddingPx: 0, referenceShapes });
  if (!svg) {
    return null;
  }
  return (
    <figure
      className="sigma-doc-flow-figure"
      data-sigma-doc-flow-figure={figure.anchorBlockId}
      style={{ "--sigma-doc-flow-figure-width": `${Math.ceil(bounds.w)}px` } as CSSProperties}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export { planFlowFigures, type FlowFigure, type FlowFigurePlan } from "@/components/print/flow-figures";
