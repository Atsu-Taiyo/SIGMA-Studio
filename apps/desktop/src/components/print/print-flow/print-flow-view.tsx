"use client";

import { memo, type CSSProperties, type ReactNode, type Ref } from "react";

import {
  FLOW_BODY_ATTRIBUTE,
  FLOW_BREAK_BEFORE_ATTRIBUTE,
  FLOW_SECTION_START_ATTRIBUTE,
  FLOW_SPAN_ATTRIBUTE,
} from "@/components/editor/page-canvas/flow-probe";
import {
  getLayoutSectionColumnGapPx,
  getSingleColumnProblemLayoutSectionMinHeightMm,
  isFullSpanUnit,
} from "@/components/editor/page-canvas/render-units";
import type { RenderUnit } from "@/components/editor/page-canvas/types";
import { PrintBlock } from "@/components/print/print-static-blocks";
import {
  formatProblemNumberLabel,
  getProblemAreaLayoutStyle,
  getProblemFontStyle,
  getProblemFrameLayoutStyle,
  getProblemNumberLayoutStyle,
  type PageMetrics,
  type SigmaBlock,
  type SigmaDocument,
} from "@/features/document";
import { createColumnRuleStyle } from "@/features/rendering/adapters";
import { ColumnRuleLines } from "@/features/rendering/adapters/react";
import { createIndependentColumnLayout, getSafeProblemAreaMinHeightPx } from "@/features/rendering/core";
import {
  getLayoutSectionColumns,
  getLayoutSectionColumnWidths,
  getProblemNumberFontSize,
  migrateLegacyLayoutColumns,
} from "@/features/text-editing/model";
import { getCustomFrameStyle } from "@/lib/custom-frame";
import { getProblemCustomFrame, getProblemFrameStyleId, problemFrameClassName } from "@/lib/problem-frame";
import type { PrintPagePiece } from "./plan-print-pages";

type ProblemUnit = Extract<RenderUnit, { type: "problemArea" }>;
type SectionUnit = Extract<RenderUnit, { type: "layoutSection" | "problemLayoutSection" }>;

interface PrintFlowProps {
  units: readonly RenderUnit[];
  metrics: PageMetrics;
  mathFractionSizing: SigmaDocument["metadata"]["mathFractionSizing"];
}

/**
 * 本文を 1 本の自然な流れに置いた、計測のための層。編集画面の `.page-flow` と同じ幅・余白・ユニットの並びで、
 * `probeFlow` がここを読む。ページ割りの答えでこの層が変わることは無い (計測は答えに依存しない)。
 */
export const PrintNaturalFlow = memo(function PrintNaturalFlow({
  units,
  metrics,
  mathFractionSizing,
  flowRef,
}: PrintFlowProps & { flowRef: Ref<HTMLDivElement> }) {
  const { page, margins, flow, content } = metrics;
  const isColumnPage = flow.columnCount > 1;
  const width = isColumnPage ? flow.columnWidthPx : content.widthPx;
  return (
    <div
      ref={flowRef}
      className="print-flow"
      style={{
        width: `${page.widthPx}px`,
        // eslint-disable-next-line design-system/spacing-token -- ページ割りの計測幅を教材の用紙余白と段幅に合わせる
        padding: `${margins.topPx}px ${page.widthPx - margins.leftPx - width}px 0 ${margins.leftPx}px`,
      }}
    >
      {units.map((unit, index) => (
        <PrintFlowUnit
          key={unit.id}
          unit={unit}
          continues={units[index + 1]?.type === "textFlow"}
          metrics={metrics}
          fullSpan={isColumnPage && isFullSpanUnit(unit)}
          mathFractionSizing={mathFractionSizing}
        />
      ))}
    </div>
  );
});

function PrintFlowUnit({ unit, continues, metrics, fullSpan, mathFractionSizing }: {
  continues: boolean;
  unit: RenderUnit;
  metrics: PageMetrics;
  fullSpan: boolean;
  mathFractionSizing: PrintFlowProps["mathFractionSizing"];
}) {
  const body = (blocks: readonly SigmaBlock[]) => (
    <div className="text-flow-shell">
      <div className="print-flow-body" {...{ [FLOW_BODY_ATTRIBUTE]: "" }}>
        {blocks.map((block) => (
          <PrintFlowBlock key={block.id} block={block} metrics={metrics} mathFractionSizing={mathFractionSizing} />
        ))}
      </div>
    </div>
  );
  const attributes = (breakOwner: SigmaBlock | null) => ({
    "data-flow-unit-id": unit.id,
    [FLOW_BREAK_BEFORE_ATTRIBUTE]: breakOwner?.pagination?.break === true ? "true" : undefined,
    [FLOW_SPAN_ATTRIBUTE]: fullSpan ? "full" : undefined,
  });
  const widthStyle: CSSProperties | undefined = fullSpan ? { width: `${metrics.content.widthPx}px` } : undefined;

  if (unit.type === "textFlow") {
    // 同じ本文の連なりを分けた続きのユニットは、つなぎ目の余白を落とす (`document-surface.css`)。
    return <div {...attributes(null)} data-text-run-group="" data-text-run-continues={continues || undefined}>{body(unit.blocks)}</div>;
  }

  if (unit.type === "problemArea") {
    const { className, style, showNumber } = problemUnitPresentation(unit);
    const minHeightPx = getSafeProblemAreaMinHeightPx(
      unit.problem.areaLayout?.[unit.area]?.minHeightMm ?? 0,
      metrics.content.heightPx,
    );
    return (
      <section
        {...attributes(unit.isFirstProblemArea ? unit.problem : null)}
        data-problem-id={unit.problem.id}
        data-problem-area={unit.area}
        data-problem-padding={unit.problem.areaLayout?.[unit.area]?.paddingPx ? "explicit" : undefined}
        className={className}
        style={{ ...widthStyle, ...style, minHeight: minHeightPx > 0 ? `${minHeightPx}px` : undefined }}
      >
        <div className={`print-flow-unit-content ${showNumber ? "with-number" : ""}`}>
          {showNumber ? <PrintProblemNumber unit={unit} /> : null}
          <div className="print-flow-unit-body">{body(unit.blocks)}</div>
        </div>
      </section>
    );
  }

  if (unit.type === "block" && unit.block.type === "pageSection") {
    // 区間の開始。高さ 0 の印で、紙を改めるのは組版 (place-flow の sectionStart) が決める。
    return <div data-flow-unit-id={unit.id} {...{ [FLOW_SECTION_START_ATTRIBUTE]: unit.block.id, [FLOW_SPAN_ATTRIBUTE]: "full" }} style={{ height: 0 }} />;
  }

  if (unit.type === "block") {
    return <div {...attributes(unit.block)}>{body([unit.block])}</div>;
  }

  const { columns, presentation, ruleStyle } = sectionPresentation(unit, metrics);
  const minHeightPx = getSafeProblemAreaMinHeightPx(
    getSingleColumnProblemLayoutSectionMinHeightMm(unit, false),
    metrics.content.heightPx,
  );
  return (
    <section
      {...attributes(unit.section)}
      className="print-flow-unit print-flow-section"
      style={{ ...widthStyle, minHeight: minHeightPx > 0 ? `${minHeightPx}px` : undefined }}
    >
      <div className="print-flow-unit-content">
        <div
          className="print-flow-columns"
          style={{ ...ruleStyle, gridTemplateColumns: presentation.gridTemplateColumns, columnGap: presentation.columnGap }}
        >
          {columns.map((column, index) => (
            <div key={column[0]?.id ?? index} className="print-flow-column" data-layout-column-index={index}>
              {body(column)}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function PrintFlowBlock({ block, metrics, mathFractionSizing }: {
  block: SigmaBlock;
  metrics: PageMetrics;
  mathFractionSizing: PrintFlowProps["mathFractionSizing"];
}) {
  return (
    <PrintBlock
      unit={{ type: "block", id: block.id, block }}
      columnGapMm={metrics.flow.columnGapMm}
      mathFractionSizing={mathFractionSizing}
    />
  );
}

/** 1 ページに描く片。どれも、計算が返した位置に絶対配置で置く。 */
export function PrintPagePieces({ pieces, units, metrics, mathFractionSizing }: PrintFlowProps & {
  pieces: readonly PrintPagePiece[];
}) {
  const unitById = new Map(units.map((unit) => [unit.id, unit]));
  return pieces.map((piece): ReactNode => {
    const unit = unitById.get(piece.unitId);
    if (!unit) return null;
    const key = `${piece.kind}:${piece.unitId}:${piece.kind === "block" ? `${piece.blockId}:${piece.fragmentIndex}` : piece.y}`;
    const box: CSSProperties = {
      left: `${piece.x}px`,
      top: `${piece.y}px`,
      width: `${piece.width}px`,
      height: `${piece.height}px`,
    };

    if (piece.kind === "block") {
      const block = findUnitBlock(unit, piece.blockId);
      if (!block) return null;
      return (
        <div
          key={key}
          className={`print-flow-piece ${piece.split ? "is-split" : ""} ${piece.columnLimit === null ? "" : "before-column"}`}
          data-print-piece={piece.fragmentIndex}
          style={{
            ...box,
            ...(piece.fragmentIndex > 0 ? { "--piece-clip-top": "0px" } : {}),
            // 最後の帯は下を 1px 広げる。ちょうどで切ると、丸めの端数しだいで枠の下の線が細る。
            ...(piece.split ? { "--piece-clip-bottom": piece.endsBlock ? "-1px" : "0px" } : {}),
            ...(piece.columnLimit === null ? {} : { "--piece-clip-right": `${piece.width - piece.columnLimit}px` }),
            // 編集画面・PDF と同じく、問題の書体は領域の本文だけに効く。問題の中の段組み (`problemLayoutSection`) には効かない。
            ...(unit.type === "problemArea" ? getProblemFontStyle(unit.problem.fontFamily) : {}),
          } as CSSProperties}
        >
          <div className="print-flow-body" style={piece.sourceOffsetY ? { top: `${-piece.sourceOffsetY}px` } : undefined}>
            <PrintFlowBlock block={block} metrics={metrics} mathFractionSizing={mathFractionSizing} />
          </div>
        </div>
      );
    }

    if (piece.kind === "columnRule") {
      if (unit.type !== "layoutSection" && unit.type !== "problemLayoutSection") return null;
      const { presentation, ruleStyle } = sectionPresentation(unit, metrics);
      return (
        <div key={key} className="print-flow-decoration" style={{ ...box, ...ruleStyle }}>
          <ColumnRuleLines rule={unit.section.layout.columnRule} dividers={presentation.dividers} />
        </div>
      );
    }

    if (unit.type === "layoutSection" || unit.type === "problemLayoutSection") {
      return piece.kind === "shell"
        ? <div key={key} className="print-flow-decoration" data-sigma-doc-id={unit.section.id} style={box} />
        : null;
    }
    if (unit.type !== "problemArea") return null;

    const { className, frameClassName, style, showNumber } = problemUnitPresentation(unit);
    // 位置と大きさは計測した箱のもの。外の余白・幅・横のずらしはそこに入っている。
    const decorationStyle = { ...style, ...box, position: "absolute", margin: 0, minHeight: 0, boxSizing: "border-box" } as const;
    if (piece.kind === "frame") {
      return (
        <div
          key={key}
          aria-hidden="true"
          className={`print-flow-decoration ${frameClassName} ${piece.openTop ? "" : "first-frame-area"} ${piece.openBottom ? "" : "last-frame-area"}`}
          style={{ ...decorationStyle, padding: 0 }}
        />
      );
    }
    return (
      <section
        key={key}
        data-sigma-doc-id={unit.isFirstProblemArea ? unit.problem.id : undefined}
        data-problem-id={unit.problem.id}
        data-problem-area={unit.area}
        className={`print-flow-decoration ${className} ${piece.frameSplit ? "frame-split" : ""}`}
        style={decorationStyle}
      >
        {showNumber ? (
          <div className="print-flow-unit-content with-number"><PrintProblemNumber unit={unit} /></div>
        ) : null}
      </section>
    );
  });
}

function PrintProblemNumber({ unit }: { unit: ProblemUnit }) {
  return (
    // eslint-disable-next-line design-system/font-size-scale -- 印刷時も教材の問題番号に設定したポイント数で組む
    <span className="print-problem-number" style={{ fontSize: `${getProblemNumberFontSize(unit.problem)}pt` }}>
      {formatProblemNumberLabel(unit.problemNumber!, unit.problem.numbering)}
    </span>
  );
}

/** 問題の領域の箱。編集画面の `ProblemAreaFlowUnit` と同じ値を、同じ順に重ねる。 */
function problemUnitPresentation(unit: ProblemUnit) {
  const { problem, area } = unit;
  const areaLayout = problem.areaLayout?.[area];
  const hasFrame = problem.frame?.enabled === true && area === "prompt";
  const customFrame = hasFrame ? getProblemCustomFrame(problem) : undefined;
  const frameClassName = `print-problem-area print-flow-unit ${hasFrame ? problemFrameClassName("with-frame", getProblemFrameStyleId(problem)) : ""}`;
  return {
    frameClassName,
    className: [
      frameClassName,
      hasFrame && unit.isFirstProblemFrameArea ? "first-frame-area" : "",
      hasFrame && unit.isLastProblemFrameArea ? "last-frame-area" : "",
    ].filter(Boolean).join(" "),
    style: {
      ...(customFrame ? getCustomFrameStyle(customFrame, "px") : {}),
      ...getProblemAreaLayoutStyle(areaLayout),
      ...getProblemFrameLayoutStyle(hasFrame ? problem.frame : undefined),
      ...getProblemNumberLayoutStyle(problem.numbering),
      ...getProblemFontStyle(problem.fontFamily),
    } as CSSProperties,
    // 番号は、表示する領域のうち先頭のものが持つ。
    showNumber: unit.isFirstProblemArea && typeof unit.problemNumber === "number",
  };
}

function sectionPresentation(unit: SectionUnit, metrics: PageMetrics) {
  const section = migrateLegacyLayoutColumns(unit.section);
  const columns = getLayoutSectionColumns(section);
  const gapPx = getLayoutSectionColumnGapPx(section, metrics.flow.columnGapMm, metrics.flow.columnGapPx);
  return {
    columns,
    presentation: createIndependentColumnLayout(getLayoutSectionColumnWidths(section, columns.length), `${gapPx}px`),
    ruleStyle: createColumnRuleStyle(section.layout.columnRule) as CSSProperties,
  };
}

function findUnitBlock(unit: RenderUnit, blockId: string): SigmaBlock | undefined {
  return unit.type === "block" ? unit.block : unit.blocks.find((block) => block.id === blockId);
}
