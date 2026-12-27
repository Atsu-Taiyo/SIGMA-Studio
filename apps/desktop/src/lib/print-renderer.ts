import {
  ensurePageLayout,
  getDefaultPageLayout,
  isWhiteboardPageLayout,
  MM_TO_PX,
  normalizeOverlaySnapshot,
  PROBLEM_AREA_ORDER,
  type OverlayAsset,
  type OverlayShape,
  type SigmaBlock,
  type SigmaDocument,
  type OutputProfile,
  type OutputProfileName,
  type PageLayout,
  type ProblemNode,
  WHITEBOARD_BASE_CELL_PX,
} from "@/features/document";
import { getShapesVisualBounds, resolveShapeAnchorPositions } from "@/features/drawing";
import { collectProblemDisplayHiddenShapeIds, isProblemDisplayFiltered, type ProblemDisplay } from "@/features/rendering/core";

import { collectBlocksById, collectProblemAreaBlockLocations, isEmptyTopLevelTextFlowBlock, type ProblemAreaBlockLocation } from "@/lib/document-tree";
import { resolveDocumentTitle } from "@/lib/document-title";
import { createCurrentLocaleTranslator, type Translate } from "@/lib/i18n";
import { getProblemNumberMap } from "@/lib/problem-numbering";
import { callsTexMacro, parseTexPreamble } from "@/lib/tex-preamble";
import { allInkStrokes, mapInkStrokes } from "@/lib/notebook-ink";
import { omitEmptyOutputOverlays } from "./output-overlays";

const DEFAULT_PRINT_TRANSLATE = createCurrentLocaleTranslator("print");

export function resolveOutputProfile(
  document: SigmaDocument,
  profileName: OutputProfileName,
): OutputProfile {
  return document.outputProfiles[profileName] ?? document.outputProfiles.teacher;
}

export function getPrintableDocument(
  document: SigmaDocument,
  profileName: OutputProfileName,
  t: Translate<"print"> = DEFAULT_PRINT_TRANSLATE,
  problemDisplay?: ProblemDisplay,
): SigmaDocument {
  const sourceDocument = omitEmptyOutputOverlays(ensurePageLayout(document));
  if (isWhiteboardPageLayout(sourceDocument.pageLayout)) {
    return cropWhiteboardDocumentForPrint(sourceDocument);
  }
  const display = problemDisplay && isProblemDisplayFiltered(problemDisplay) ? problemDisplay : undefined;
  // デスクトップの編集画面から書き出すPDFとTeXでは、表示を絞ったときはチェックした問題領域をその順に出す。
  // ふだんの全表示では、教材が持つ出力プロファイルを使う。
  const profile: OutputProfile = display
    ? { showSolutions: display.solution, includeAnswers: display.solution, showHints: display.hints }
    : resolveOutputProfile(sourceDocument, profileName);
  const problemAreaBlockLocations = collectProblemAreaBlockLocations(sourceDocument);

  if (profile.onlySolutions) {
    const content = buildAnswerBookContent(sourceDocument.content, profile, t);
    return withPrintableInk({
      ...sourceDocument,
      metadata: {
        ...sourceDocument.metadata,
        title: t("baked.answerBookTitle", { title: resolveDocumentTitle(sourceDocument) }),
      },
      content,
      pageLayout: filterPageLayoutOverlay(sourceDocument.pageLayout, collectVisibleBlockIds(content), problemAreaBlockLocations),
    });
  }

  const content = sourceDocument.content.flatMap((block) => filterBlock(block, profile, display));
  return withPrintableInk({
    ...sourceDocument,
    content,
    pageLayout: filterPageLayoutOverlay(
      sourceDocument.pageLayout,
      collectVisibleBlockIds(content),
      problemAreaBlockLocations,
      display ? { content: sourceDocument.content, filter: display } : undefined,
    ),
  });
}

/**
 * 手書き (2.1) の線のうち、置き場所 (段落・数式・図形・区間) が紙面に残らないものを外す。置き場所の無い線 (`free`) は
 * ページに固定した図形と同じく残す。まとまりと層はそのまま (空のまとまりは何も描かない)。
 */
function withPrintableInk(printable: SigmaDocument): SigmaDocument {
  if (!printable.ink) return printable;
  const nodeIds = collectNodeIds(printable.content);
  const shapeIds = new Set(printable.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id));
  return mapInkStrokes(printable, (stroke) => {
    const pin = stroke.pin;
    switch (pin.type) {
      case "text": return nodeIds.has(pin.blockId) ? stroke : null;
      case "formula": return nodeIds.has(pin.mathInlineId) ? stroke : null;
      case "figure": return shapeIds.has(pin.shapeId) ? stroke : null;
      case "sheet": return nodeIds.has(pin.sectionId) ? stroke : null;
      case "free": return stroke;
    }
  });
}

/** 本文の入れ子のノード (段落・数式・区間の開始など) の ID。 */
function collectNodeIds(content: readonly SigmaBlock[]): Set<string> {
  const ids = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const record = node as Record<string, unknown>;
    if (typeof record.id === "string") ids.add(record.id);
    for (const [key, value] of Object.entries(record)) {
      if (key !== "reference" && key !== "extensions" && value && typeof value === "object") visit(value);
    }
  };
  visit(content);
  return ids;
}

/**
 * 紙面 (`printable` = `source` の `getPrintableDocument`) に出ない内容が、教材に残っているか。表示の絞り込み、
 * 出力プロファイル、図形の非表示、ホワイトボードの本文のどれで消えても同じに数える。紙面に無いものも書く
 * 書き出し (TeX のマクロの定義) はこれで決め、何が隠れているかを紙面と別に判断しない。
 *
 * 短い正答 (`problem.answer`) は編集画面にも教師用の紙面にも出ず、誰かが隠したものではない。教材のマクロを
 * 使うときだけ、その定義が答えになるので数える。
 */
export function hidesContent(
  source: SigmaDocument,
  printable: SigmaDocument,
  problemDisplay?: ProblemDisplay,
): boolean {
  if (problemDisplay && isProblemDisplayFiltered(problemDisplay)) return true;
  const shownBlockIds = collectVisibleBlockIds(printable.content);
  const { macros } = parseTexPreamble(source.metadata.texPreamble ?? "");
  for (const block of collectBlocksById(source.content).values()) {
    // 項目の中身は、その箇条書きで数える。
    if (!shownBlockIds.has(block.id) && block.type !== "listItem" && !isEmptyTopLevelTextFlowBlock(block)) return true;
    if (block.type === "problem" && callsTexMacro(block.answer?.expected ?? "", macros)) return true;
  }
  const shapes = source.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const shapeById = new Map(shapes.map((shape) => [shape.id, shape]));
  const shownShapeIds = new Set(printable.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id));
  if (shapes.some((shape) => !shownShapeIds.has(shape.id) || isShapeHiddenForPrint(shape, shapeById))) return true;
  return allInkStrokes(source).length !== allInkStrokes(printable).length;
}

export const WHITEBOARD_PRINT_PADDING_PX = 40;

/**
 * Turns an infinite whiteboard into one custom paper sheet around its visible shapes.
 * The stored document remains a whiteboard; this custom layout exists only in the print view.
 */
export function cropWhiteboardDocumentForPrint(
  document: SigmaDocument,
  paddingPx = WHITEBOARD_PRINT_PADDING_PX,
): SigmaDocument {
  const source = ensurePageLayout(document);
  const snapshot = normalizeOverlaySnapshot(source.pageLayout?.overlay?.overlaySnapshot);
  const shapeById = new Map(snapshot.shapes.map((shape) => [shape.id, shape]));
  const visibleShapes = resolveShapeAnchorPositions(snapshot.shapes)
    .filter((shape) => !isShapeHiddenForPrint(shape, shapeById));
  const bounds = getShapesVisualBounds(visibleShapes, visibleShapes);

  if (!bounds) {
    return {
      ...source,
      content: [],
      pageLayout: {
        ...getDefaultPageLayout("A4"),
        preset: "custom",
        marginsMm: { top: 0, right: 0, bottom: 0, left: 0 },
        flow: { type: "columns", columnCount: 1, columnGapMm: 0 },
        header: undefined,
        footer: undefined,
        background: source.pageLayout?.background,
        overlay: {
          ...source.pageLayout?.overlay,
          overlaySnapshot: snapshot,
        },
      },
    };
  }

  const background = source.pageLayout?.background;
  // 下地のパターンがあるときは、切り出し原点をセル境界へ寄せる。紙面は原点を 0 として
  // 同じ 24px セルで描くので、原点がセルの倍数でなければ紙面のグリッドが画面のワールド
  // グリッドと位相ずれし、「図形とマス目の相対位置が画面と違う」紙が出る。
  // ジオメトリを動かすのはここだけで、寄せたぶんは紙を広げて吸収する (余白は 40〜63px)。
  const snapsToCells = background === "grid" || background === "dots";
  const snapOrigin = (value: number) => (
    snapsToCells
      ? Math.floor(value / WHITEBOARD_BASE_CELL_PX) * WHITEBOARD_BASE_CELL_PX
      : value
  );
  const originX = snapOrigin(bounds.x - paddingPx);
  const originY = snapOrigin(bounds.y - paddingPx);
  const widthPx = Math.max(1, bounds.x + bounds.w + paddingPx - originX);
  const heightPx = Math.max(1, bounds.y + bounds.h + paddingPx - originY);
  const translatedShapes = snapshot.shapes.map((shape) => ({
    ...shape,
    x: shape.x - originX,
    y: shape.y - originY,
  }));

  return {
    ...source,
    content: [],
    pageLayout: {
      ...getDefaultPageLayout("A4"),
      preset: "custom",
      pageSize: {
        widthMm: widthPx / MM_TO_PX,
        heightMm: heightPx / MM_TO_PX,
      },
      marginsMm: { top: 0, right: 0, bottom: 0, left: 0 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 0 },
      header: undefined,
      footer: undefined,
      background,
      overlay: {
        ...source.pageLayout?.overlay,
        overlaySnapshot: { ...snapshot, shapes: translatedShapes },
      },
    },
  };
}

/** 図形だけのPDFの余白。AIチャットへ添付する図形の画像と同じ。 */
export const SHAPE_SELECTION_PRINT_PADDING_PX = 10;

/**
 * 選択した図形だけを載せた、図形の大きさの 1 枚紙の文書。PDF 出力面 (`PagedRenderSurface`) へそのまま渡す。
 *
 * 図形は画面の位置のまま受け取る。本文や選択外の図形へのアンカーは、相手がこの文書に無いと図形ごと
 * 出力から落ちるので、位置を確定させてから外す。
 */
export function getShapeSelectionDocument(
  document: SigmaDocument,
  shapes: readonly OverlayShape[],
  assets: Record<string, OverlayAsset>,
): SigmaDocument {
  const source = ensurePageLayout(document);
  const standaloneShapes = resolveShapeAnchorPositions([...shapes])
    .map((shape): OverlayShape => ({ ...shape, anchor: undefined }));
  return cropWhiteboardDocumentForPrint({
    ...source,
    // 解答だけを出す設定でも、図形の紙に解答の見出しを足さない。
    outputProfiles: { ...source.outputProfiles, teacher: { ...source.outputProfiles.teacher, onlySolutions: false } },
    pageLayout: {
      ...source.pageLayout!,
      background: undefined,
      overlay: { overlaySnapshot: { version: 1, shapes: standaloneShapes, assets } },
    },
  }, SHAPE_SELECTION_PRINT_PADDING_PX);
}

function isShapeHiddenForPrint(shape: OverlayShape, byId: ReadonlyMap<string, OverlayShape>): boolean {
  const visited = new Set<string>();
  let current: OverlayShape | undefined = shape;
  while (current && !visited.has(current.id)) {
    if (current.hidden) return true;
    visited.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}

export function shouldRenderAnswer(profile: OutputProfile): boolean {
  return profile.includeAnswers === true;
}

export function shouldRenderSolution(profile: OutputProfile): boolean {
  return profile.showSolutions === true || profile.onlySolutions === true;
}

export function shouldRenderHint(profile: OutputProfile): boolean {
  return profile.showHints === true;
}

function filterBlock<T extends SigmaBlock>(block: T, profile: OutputProfile, display?: ProblemDisplay): T[] {
  if (block.type === "boxBlock" || block.type === "quote") return [{ ...block, blocks: block.blocks.flatMap((child) => filterBlock(child, profile, display)) }];
  if (block.type === "layoutSection") return [{ ...block, children: block.children.flatMap((child) => filterBlock(child, profile, display)) }];
  if (block.type === "problem") {
    const solution = shouldRenderSolution(profile) || display?.answerSpaces?.has(block.id);
    return [
      {
        ...block,
        answer: shouldRenderAnswer(profile) ? block.answer : undefined,
        lead: display?.problem === false ? [] : block.lead.flatMap((child) => filterBlock(child, profile, display)),
        prompt: display?.problem === false ? [] : block.prompt.flatMap((child) => filterBlock(child, profile, display)),
        solution: solution ? block.solution.flatMap((child) => filterBlock(child, profile, display)) : [],
        hints: shouldRenderHint(profile) ? block.hints.flatMap((child) => filterBlock(child, profile, display)) : [],
      },
    ];
  }

  return [block];
}

function buildAnswerBookContent(
  content: SigmaBlock[],
  profile: OutputProfile,
  t: Translate<"print">,
): SigmaBlock[] {
  const blocks: SigmaBlock[] = [
    {
      type: "heading",
      id: "answer_book_heading",
      level: 1,
      children: [{ type: "text", text: t("baked.answerHeading") }],
    },
  ];

  // Use the paper's numbering before replacing problems with answer headings.
  // An unnumbered example still needs its solution but cannot advance the counter.
  const numbers = getProblemNumberMap(content);
  for (const block of collectBlocksById(content).values()) {
    if (block.type !== "problem") {
      continue;
    }

    blocks.push(...problemToAnswerBlocks(block, numbers.get(block.id), profile, t));
  }

  return blocks;
}

function filterPageLayoutOverlay(
  pageLayout: PageLayout | undefined,
  visibleBlockIds: Set<string>,
  problemAreaBlockLocations: Map<string, ProblemAreaBlockLocation>,
  problemDisplay?: { content: readonly SigmaBlock[]; filter: ProblemDisplay },
): PageLayout | undefined {
  const overlay = pageLayout?.overlay;
  if (!pageLayout || !overlay?.overlaySnapshot) {
    return pageLayout;
  }

  const snapshot = normalizeOverlaySnapshot(overlay.overlaySnapshot);
  const hiddenShapeIds = problemDisplay && collectProblemDisplayHiddenShapeIds(problemDisplay.content, snapshot.shapes, problemDisplay.filter);
  const shapes = filterVisibleOverlayShapes(snapshot.shapes, visibleBlockIds, problemAreaBlockLocations);
  return {
    ...pageLayout,
    overlay: {
      ...overlay,
      overlaySnapshot: {
        ...snapshot,
        shapes: hiddenShapeIds ? shapes.filter(shape => !hiddenShapeIds.has(shape.id)) : shapes,
      },
    },
  };
}

function filterVisibleOverlayShapes(
  shapes: OverlayShape[],
  visibleBlockIds: Set<string>,
  problemAreaBlockLocations: Map<string, ProblemAreaBlockLocation>,
): OverlayShape[] {
  const shapeById = new Map(shapes.map((shape) => [shape.id, shape]));
  const visibilityCache = new Map<string, boolean>();

  const isVisibleShape = (shape: OverlayShape, visiting = new Set<string>()): boolean => {
    const cached = visibilityCache.get(shape.id);
    if (cached !== undefined) {
      return cached;
    }

    if (visiting.has(shape.id)) {
      visibilityCache.set(shape.id, false);
      return false;
    }

    visiting.add(shape.id);
    let visible = true;

    if (shape.anchor?.type === "block") {
      const owner = problemAreaBlockLocations.get(shape.anchor.blockId);
      visible = owner
        ? visibleBlockIds.has(owner.blockId)
        : visibleBlockIds.has(shape.anchor.blockId);
    } else if (shape.anchor?.type === "shape") {
      const parent = shapeById.get(shape.anchor.shapeId);
      visible = parent ? isVisibleShape(parent, visiting) : false;
    }

    visiting.delete(shape.id);
    visibilityCache.set(shape.id, visible);
    return visible;
  };

  return shapes.filter((shape) => isVisibleShape(shape));
}

function collectVisibleBlockIds(content: readonly SigmaBlock[]): Set<string> {
  const ids = new Set<string>();
  const visit = (block: SigmaBlock) => {
    ids.add(block.id);
    if (block.type === "problem") {
      PROBLEM_AREA_ORDER.forEach(area => block[area].forEach(visit));
    } else if (block.type === "layoutSection") {
      block.children.forEach(visit);
    } else if (block.type === "boxBlock" || block.type === "quote") {
      block.blocks.forEach(visit);
    } else if (block.type === "list") {
      for (const item of block.items) {
        ids.add(item.id);
        item.continuations?.forEach(visit);
        item.nested?.forEach(visit);
      }
    }
  };

  content.forEach(visit);
  return ids;
}

function problemToAnswerBlocks(
  problem: ProblemNode,
  problemNumber: number | undefined,
  profile: OutputProfile,
  t: Translate<"print">,
): SigmaBlock[] {
  const suffix = problemNumber ?? "unnumbered";
  const blocks: SigmaBlock[] = [
    {
      type: "heading",
      id: `${problem.id}_answer_problem_${suffix}`,
      level: 2,
      children: [{ type: "text", text: problemNumber === undefined
        ? t("baked.unnumberedProblemHeading")
        : t("baked.problemHeading", { number: problemNumber }) }],
    },
  ];

  if (shouldRenderAnswer(profile) && problem.answer?.expected) {
    blocks.push({
      type: "paragraph",
      id: `${problem.id}_answer_expected_${suffix}`,
      children: problem.answer.type === "text"
        ? [{ type: "text", text: problem.answer.expected }]
        : [{
            type: "mathInline",
            id: `${problem.id}_answer_expected_math_${suffix}`,
            tex: problem.answer.expected,
            display: "inline",
            semanticRole: "expression",
          }],
      align: "center",
    });
  }

  blocks.push(...problem.solution);
  return blocks;
}
