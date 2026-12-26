import { ColumnRuleLines } from "@/features/rendering/adapters/react";
import { createColumnRuleStyle } from "@/features/rendering/adapters";
import type { CSSProperties } from "react";

import { PrintableRichBlock } from "@/components/print/PrintableRichBlock";
import { DecoratedStaticBlock } from "@/components/print/static-block-decoration";
import { useProblemNumbers } from "@/components/editor/text-flow/ProblemNumberingContext";
import { useHeadingNumber } from "@/components/editor/text-flow/HeadingNumberingContext";
import {
  blockSpaceAfterStyleVars,
  PROBLEM_AREA_ORDER,
  getProblemFontStyle,
  getProblemNumberLayoutStyle,
  getProblemAreaLayoutStyle,
  getProblemFrameLayoutStyle,
  formatProblemNumberLabel,
  type ProblemNumbering,
  type ProblemAreaLayout,
  type ProblemFrame,
  type BoxBlockChildBlock,
  type PaginationHints,
  type ProblemAreaBlock,
  type CustomFrame,
  type ProblemAreaColumnSpan,
  type ProblemAreaKind,
  type SigmaBlock,
  type SigmaDocument,
} from "@/features/document";
import { renderInlineContent } from "@/features/rendering/adapters/react";
import { getProblemNumberFontSize, getLayoutSectionColumns, getLayoutSectionColumnWidths, migrateLegacyLayoutColumns } from "@/features/text-editing/model";
import { createIndependentColumnLayout, isProblemLeadFolded } from "@/features/rendering/core";
import {
  boxBlockSubtitleText,
  boxBlockTitleText,
  boxFrameHasSubtitle,
  boxFrameClassName,
  boxFrameDecorationAttributes,
  boxFrameStyleVars,
  cornerBoxReferenceHeightStyleVars,
  resolveBoxFrame,
} from "@/lib/box-blocks";
import {
  getProblemCustomFrame,
  getProblemFrameStyleId,
  problemFrameClassName,
} from "@/lib/problem-frame";
import { getCustomFrameStyle } from "@/lib/custom-frame";
import { getProblemNumberMap } from "@/lib/problem-numbering";

export type PrintContentUnit =
  | {
      type: "block";
      id: string;
      block: SigmaBlock;
      pagination?: PaginationHints;
    }
  | {
      type: "problemArea";
      id: string;
      problemId: string;
      area: ProblemAreaKind;
      blocks: ProblemAreaBlock[];
      minHeightMm?: number;
      problemNumber?: number;
      numberFontSize: number;
      numbering?: ProblemNumbering;
      fontFamily?: string;
      areaLayout?: ProblemAreaLayout;
      frame?: ProblemFrame;
      hasFrame: boolean;
      frameStyleId?: string;
      frameCustom?: CustomFrame;
      isFirstProblemArea: boolean;
      isLastProblemArea: boolean;
      isFirstProblemFrameArea: boolean;
      isLastProblemFrameArea: boolean;
      columnSpan?: ProblemAreaColumnSpan;
      pagination?: PaginationHints;
    };

export function buildProblemAreaPrintUnits(
  problem: Extract<SigmaBlock, { type: "problem" }>,
  problemNumber?: number,
): Array<Extract<PrintContentUnit, { type: "problemArea" }>> {
  const areas = PROBLEM_AREA_ORDER
    .map((area) => ({
      area,
      blocks: problem[area],
      minHeightMm: problem.areaLayout?.[area]?.minHeightMm,
      columnSpan: problem.areaLayout?.[area]?.columnSpan,
    }))
    .filter(({ area, blocks, minHeightMm }) => (
      area === "lead"
        ? !isProblemLeadFolded(problem) && (typeof problemNumber === "number" || blocks.length > 0 || Boolean(minHeightMm))
        : area === "prompt" || blocks.length > 0 || Boolean(minHeightMm)
    ));
  const frameAreas = areas.filter(({ area }) => isProblemFrameArea(area));
  const firstFrameArea = frameAreas[0]?.area;
  const lastFrameArea = frameAreas.at(-1)?.area;

  return areas.map((areaUnit, index) => ({
    type: "problemArea",
    id: `${problem.id}:${areaUnit.area}`,
    problemId: problem.id,
    area: areaUnit.area,
    blocks: areaUnit.blocks,
    minHeightMm: areaUnit.minHeightMm,
    problemNumber,
    numberFontSize: getProblemNumberFontSize(problem),
    numbering: problem.numbering,
    fontFamily: problem.fontFamily,
    areaLayout: problem.areaLayout?.[areaUnit.area],
    frame: problem.frame,
    hasFrame: problem.frame?.enabled === true && isProblemFrameArea(areaUnit.area),
    frameStyleId: problem.frame?.enabled === true && isProblemFrameArea(areaUnit.area)
      ? getProblemFrameStyleId(problem)
      : undefined,
    frameCustom: problem.frame?.enabled === true && isProblemFrameArea(areaUnit.area)
      ? getProblemCustomFrame(problem)
      : undefined,
    isFirstProblemArea: index === 0,
    isLastProblemArea: index === areas.length - 1,
    isFirstProblemFrameArea: areaUnit.area === firstFrameArea,
    isLastProblemFrameArea: areaUnit.area === lastFrameArea,
    columnSpan: areaUnit.columnSpan,
    pagination: paginationForProblemArea(problem.pagination, index),
  }));
}

/** 本文を、流す形が上から順に描く単位に分ける。 */
export function buildPrintContent(content: SigmaBlock[]): PrintContentUnit[] {
  const problemNumbers = getProblemNumberMap(content);

  return content.flatMap((block): PrintContentUnit[] => {
    if (block.type !== "problem") {
      return [{
        type: "block",
        id: block.id,
        block,
        pagination: block.pagination,
      }];
    }

    return buildProblemAreaPrintUnits(block, problemNumbers.get(block.id));
  });
}

/** 問題の改ページ指定は先頭エリアの前でだけ効く。 */
function paginationForProblemArea(
  pagination: PaginationHints | undefined,
  index: number,
): PaginationHints | undefined {
  return index === 0 && pagination?.break === true ? { break: true } : undefined;
}

function isProblemFrameArea(area: ProblemAreaKind): boolean {
  return area === "prompt";
}

export function PrintBlock({
  unit,
  columnGapMm,
  mathFractionSizing,
}: {
  unit: PrintContentUnit;
  columnGapMm: number;
  mathFractionSizing?: SigmaDocument["metadata"]["mathFractionSizing"];
}) {
  if (unit.type === "problemArea") {
    return <PrintProblemArea {...unit} columnGapMm={columnGapMm} mathFractionSizing={mathFractionSizing} />;
  }

  const { block } = unit;
  if (block.type === "section") {
    return <DecoratedStaticBlock blockId={block.id}><PrintSection block={block} /></DecoratedStaticBlock>;
  }

  if (block.type === "heading" || block.type === "paragraph" || block.type === "list"
    || block.type === "divider" || block.type === "quote" || block.type === "codeBlock") {
    // 差し込みは `PrintableRichBlock` 自身が受ける (問題・箱・段組の中からも同じ入口を通る)。
    return <PrintableRichBlock block={block} mathFractionSizing={mathFractionSizing} />;
  }

  if (block.type === "boxBlock") {
    return (
      <DecoratedStaticBlock blockId={block.id}>
        <PrintBoxBlock block={block} columnGapMm={columnGapMm} mathFractionSizing={mathFractionSizing} />
      </DecoratedStaticBlock>
    );
  }

  if (block.type === "layoutSection") {
    return (
      <DecoratedStaticBlock blockId={block.id}>
        <PrintLayoutSection block={block} columnGapMm={columnGapMm} mathFractionSizing={mathFractionSizing} />
      </DecoratedStaticBlock>
    );
  }
}

function PrintLayoutSection({
  block,
  columnGapMm,
  mathFractionSizing,
}: {
  block: Extract<SigmaBlock, { type: "layoutSection" }>;
  columnGapMm: number;
  mathFractionSizing?: SigmaDocument["metadata"]["mathFractionSizing"];
}) {
  const columns = getLayoutSectionColumns(migrateLegacyLayoutColumns(block));
  const layoutColumnGapMm = block.layout.columnGapMm ?? columnGapMm;
  const presentation = createIndependentColumnLayout(getLayoutSectionColumnWidths(block, columns.length), `${layoutColumnGapMm}mm`);
  return (
    <section
      data-sigma-doc-id={block.id}
      className="print-layout-section print-independent-columns"
      style={{
        ...createColumnRuleStyle(block.layout.columnRule),
        position: "relative",
        display: "grid",
        gridTemplateColumns: presentation.gridTemplateColumns,
        columnGap: presentation.columnGap,
      } as CSSProperties}
    >
      <ColumnRuleLines rule={block.layout.columnRule} dividers={presentation.dividers} />
      {columns.map((column, index) => (
        <div key={column[0]?.id ?? index} className="print-layout-section-column" style={{ minWidth: 0 }}>
          {column.map(child => <PrintBlock
            key={child.id}
            unit={{ type: "block", id: child.id, block: child, pagination: child.pagination }}
            columnGapMm={layoutColumnGapMm}
            mathFractionSizing={mathFractionSizing}
          />)}
        </div>
      ))}
    </section>
  );
}

function PrintSection({ block }: { block: Extract<SigmaBlock, { type: "section" }> }) {
  const headingNumber = useHeadingNumber(block.id);
  return (
    <h1
      data-sigma-doc-id={block.id}
      className="print-section"
      style={{
        textAlign: block.align ?? "left",
        lineHeight: block.lineHeight,
        ...blockSpaceAfterStyleVars(block),
      } as CSSProperties}
    >
      {headingNumber ? <span className="heading-number-prefix">{headingNumber} </span> : null}
      {block.title}
    </h1>
  );
}

export function PrintBoxBlock({
  block,
  columnGapMm,
  mathFractionSizing,
  cornerReferenceHeightPx,
}: {
  block: Extract<SigmaBlock, { type: "boxBlock" }>;
  columnGapMm: number;
  mathFractionSizing?: SigmaDocument["metadata"]["mathFractionSizing"];
  cornerReferenceHeightPx?: number;
}) {
  const frame = resolveBoxFrame(block);
  const hasTitle = boxBlockTitleText(block).length > 0;
  // 2 欄の見出しは、どちらかに文字があれば両方の欄を出す (欄が欠けると grid の列がずれる)。
  const hasSubtitleCell = boxFrameHasSubtitle(frame);
  const hasHeader = frame.titleVisible !== false && (hasTitle || (hasSubtitleCell && boxBlockSubtitleText(block).length > 0));
  return (
    <section
      data-sigma-doc-id={block.id}
      data-corner-reference-height={cornerReferenceHeightPx ? "explicit" : undefined}
      className={boxFrameClassName("print-box-block", frame, block.styleId)}
      data-box-style={block.styleId}
      {...boxFrameDecorationAttributes(frame)}
      style={{
        ...boxFrameStyleVars(frame),
        ...cornerBoxReferenceHeightStyleVars(cornerReferenceHeightPx),
      } as CSSProperties}
    >
      <span className="print-box-corner top-left" aria-hidden="true" />
      <span className="print-box-corner top-right" aria-hidden="true" />
      <span className="print-box-corner bottom-left" aria-hidden="true" />
      <span className="print-box-corner bottom-right" aria-hidden="true" />
      {hasHeader && (
        <div className="print-box-title">
          {renderInlineContent(block.title ?? [], { keyPrefix: `${block.id}-title`, mathFractionSizing })}
        </div>
      )}
      {hasHeader && hasSubtitleCell && (
        <div className="print-box-title print-box-subtitle">
          {renderInlineContent(block.subtitle ?? [], { keyPrefix: `${block.id}-subtitle`, mathFractionSizing })}
        </div>
      )}
      <div className="print-box-body">
        {block.blocks.map((child) => (
          <PrintBoxBlockChild
            key={child.id}
            block={child}
            columnGapMm={columnGapMm}
            mathFractionSizing={mathFractionSizing}
          />
        ))}
      </div>
    </section>
  );
}

export function PrintBoxBlockChild({
  block,
  columnGapMm,
  mathFractionSizing,
}: {
  block: BoxBlockChildBlock;
  columnGapMm: number;
  mathFractionSizing?: SigmaDocument["metadata"]["mathFractionSizing"];
}) {
  if (block.type === "problem") {
    return <PrintNestedProblem block={block} columnGapMm={columnGapMm} mathFractionSizing={mathFractionSizing} />;
  }
  if (block.type === "layoutSection" || block.type === "section" || block.type === "boxBlock") {
    return (
      <PrintBlock
        unit={{ type: "block", id: block.id, block, pagination: block.pagination }}
        columnGapMm={columnGapMm}
        mathFractionSizing={mathFractionSizing}
      />
    );
  }
  return <PrintableRichBlock block={block} mathFractionSizing={mathFractionSizing} />;
}

function PrintNestedProblem({ block, columnGapMm, mathFractionSizing }: {
  block: Extract<SigmaBlock, { type: "problem" }>;
  columnGapMm: number;
  mathFractionSizing?: SigmaDocument["metadata"]["mathFractionSizing"];
}) {
  const numbers = useProblemNumbers();
  return <>{buildProblemAreaPrintUnits(block, numbers.get(block.id)).map(unit => (
    <PrintBlock key={unit.id} unit={unit} columnGapMm={columnGapMm} mathFractionSizing={mathFractionSizing} />
  ))}</>;
}

export function PrintProblemArea({
  problemId,
  area,
  blocks,
  minHeightMm,
  problemNumber,
  numberFontSize,
  numbering,
  fontFamily,
  areaLayout,
  frame,
  hasFrame,
  frameStyleId,
  frameCustom,
  isFirstProblemArea,
  isFirstProblemFrameArea,
  isLastProblemFrameArea,
  columnGapMm,
  mathFractionSizing,
}: {
  problemId: string;
  area: ProblemAreaKind;
  blocks: ProblemAreaBlock[];
  minHeightMm?: number;
  problemNumber?: number;
  numberFontSize: number;
  numbering?: ProblemNumbering;
  fontFamily?: string;
  areaLayout?: ProblemAreaLayout;
  frame?: ProblemFrame;
  hasFrame: boolean;
  frameStyleId?: string;
  frameCustom?: CustomFrame;
  isFirstProblemArea: boolean;
  isFirstProblemFrameArea: boolean;
  isLastProblemFrameArea: boolean;
  columnGapMm: number;
  mathFractionSizing?: SigmaDocument["metadata"]["mathFractionSizing"];
}) {
  // 番号は問題の先頭の領域に付く。ふだんは導入文だが、導入文の行を出さない設定では問題文が持つ。
  const showNumber = isFirstProblemArea && typeof problemNumber === "number";
  if (blocks.length === 0 && !minHeightMm && !showNumber) return null;

  const showEmptyLeadPlaceholder = showNumber && blocks.length === 0;
  const frameClasses = hasFrame ? problemFrameClassName("print-problem-area with-frame", frameStyleId) : "print-problem-area";
  const baseFrameStyle: CSSProperties | undefined = hasFrame && frameCustom
    ? { ...(minHeightMm ? { minHeight: `${minHeightMm}mm` } : {}), ...getCustomFrameStyle(frameCustom, "mm") }
    : minHeightMm ? { minHeight: `${minHeightMm}mm` } : undefined;
  const printFrameStyle = {
    ...baseFrameStyle,
    ...getProblemAreaLayoutStyle(areaLayout),
    ...getProblemFrameLayoutStyle(hasFrame ? frame : undefined),
    ...getProblemNumberLayoutStyle(numbering),
    ...getProblemFontStyle(fontFamily),
  } as CSSProperties;
  const reservationClass = blocks.length === 0 && minHeightMm
    ? " print-problem-area-reservation-only"
    : "";

  return (
    <section
      className={`${frameClasses}${reservationClass} ${hasFrame && isFirstProblemFrameArea ? "first-frame-area" : ""} ${hasFrame && isLastProblemFrameArea ? "last-frame-area" : ""}`}
      data-sigma-doc-id={isFirstProblemArea ? problemId : undefined}
      data-problem-area={area}
      data-problem-frame-style={hasFrame ? frameStyleId : undefined}
      data-problem-padding={areaLayout?.paddingPx ? "explicit" : undefined}
      style={printFrameStyle}
    >
      <div className={`print-problem-area-content ${showNumber ? "with-number" : ""}`}>
        {showNumber && (
          <span
            className="print-problem-number"
            // eslint-disable-next-line design-system/font-size-scale -- 印刷時も教材の問題番号に設定したポイント数で組む
            style={{ fontSize: `${numberFontSize}pt` }}
          >
            {formatProblemNumberLabel(problemNumber, numbering)}
          </span>
        )}
        <div className={`print-problem-area-body ${showEmptyLeadPlaceholder ? "empty-lead-placeholder" : ""}`}>
          {showEmptyLeadPlaceholder ? (
            <div className="print-empty-lead-shell" aria-hidden="true" />
          ) : (
            blocks.map((child) => child.type === "layoutSection" || child.type === "boxBlock" ? (
              <PrintBlock
                key={child.id}
                unit={{ type: "block", id: child.id, block: child, pagination: child.pagination }}
                columnGapMm={columnGapMm}
                mathFractionSizing={mathFractionSizing}
              />
            ) : (
              <PrintableRichBlock key={child.id} block={child} mathFractionSizing={mathFractionSizing} />
            ))
          )}
        </div>
      </div>
    </section>
  );
}
