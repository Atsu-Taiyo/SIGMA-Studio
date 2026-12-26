import { z } from "zod";

import {
  isValidOverlaySnapshot,
  prepareOverlaySnapshotForValidation,
  recoverOverlaySnapshot,
  isOverlayAsset,
  SIGMA_COMMENT_AGENT_VENDORS,
  type BoxBlockChildBlock,
  type BoxBlockNode,
  type InlineNode,
  type LayoutSectionChildBlock,
  type LayoutSectionNode,
  type ListItemNode,
  type ListNode,
  type OverlaySnapshot,
  type QuoteBlockNode,
  type ProblemAreaBlock,
  type RichBlock,
  type SigmaBlock,
  type SigmaCommentAnchor,
  type SigmaDocument,
  normalizeBlockSpaceAfterPx,
  normalizeFixedLine,
  settleFixedLines,
  normalizeCodeBlockTheme,
  normalizeCodeLanguage,
  normalizeLineHeight,
  normalizeListIndentEm,
  normalizeListItemNestedAfter,
  normalizeOrderedListMarkerStyle,
  expandMarginsForRunningRegions,
  getPageLayoutIssues,
  isWhiteboardPageLayout,
  normalizePageLayout,
  normalizePageNumberStart,
  PAGE_BACKGROUNDS,
  getDefaultPageLayout,
} from "@/features/document";
import { FONT_SIZE_UNIT_PT, pxToPt } from "@/lib/font-size-units";
import { createCurrentLocaleTranslator } from "@/lib/i18n";

import { isAllowedOverlayAssetSource } from "@/features/document/asset-source";
import {
  CUSTOM_FRAME_BORDER_RANGE,
  CUSTOM_FRAME_PADDING_RANGE,
  isCanonicalFrameSvg,
  MAX_CUSTOM_FRAME_SVG_LENGTH,
} from "@/features/document/custom-frame";
import { getUndrawableFormulaIssues, getWrittenFormulaIssues } from "@/lib/sigma-doc-formulas";
import { isSafeCssFontFamily } from "@/features/document/css-safety";
import { KNOWN_VERSIONS, isSigmaDocVersion, isNewerSigmaDocVersion, requiredSigmaDocVersion } from "@/features/document/model/version";
import { getNotebookIssues, repairInkLayers } from "@/features/document/model/notebook-validation";
import { settleSections } from "@/features/document/model/page-section";
import { decodeInkData } from "@/features/drawing/ink-data";

const te = createCurrentLocaleTranslator("error");

/**
 * ページ指定。残っているのは手動改ページ / 改段の `break` だけ。
 *
 * 廃止した `keepTogether` / `keepWithNext` を持つ旧教材も開けるよう、未知キーとして受けて
 * 黙って落とす (zod の object は未知キーを strip する)。落とした結果が空になったら
 * `pagination` ごと消す — `{}` を残すと、読み直すたびに「指定なし」と「空の指定」が
 * 別の形で残り続ける。どの入れ子 (問題エリア・枠・段組み・引用・リスト) もこの 1 つを通る。
 */
const PaginationSchema = z
  .object({
    break: z.boolean().optional(),
  })
  .transform((pagination) => (
    pagination.break === undefined ? undefined : { break: pagination.break }
  ))
  .optional();

/**
 * ブロック下余白。壊れた値 (負数 / 非数 / 文字列 / 上限超過) は **issue を上げずに落とす**。
 * 見た目の微調整 1 つのために教材が開けなくなる方が損害が大きく、落とせば「未指定」= 従来の
 * 見た目に戻るだけで済む (lineHeight と方針が違うのはそのため — あちらは値が本文の組版を
 * 決めるので、黙って既定へ戻ると読み手が気づけない)。
 */
const BlockSpaceAfterSchema = z
  .number()
  .transform((value) => normalizeBlockSpaceAfterPx(value))
  .catch(() => undefined)
  .optional();

const BaseNodeSchema = z.object({
  id: z.string().min(1),
  pagination: PaginationSchema,
  spaceAfterPx: BlockSpaceAfterSchema,
});

const TextAlignSchema = z.enum(["left", "center", "right", "justify"]).optional();
const LineHeightSchema = z.string().transform((value, context) => {
  const normalized = normalizeLineHeight(value);
  if (!normalized) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "lineHeight must be a unitless number between 0.8 and 3",
    });
    return z.NEVER;
  }
  return normalized;
}).optional();
const BoxedVariantSchema = z.enum(["frame", "thick", "double", "oval", "shade", "compact"]).optional();
const BoxedToneSchema = z.enum(["gray", "blue", "green", "red", "yellow"]).optional();
// 0–100 (%)。上限は描くときに丸める (範囲外の 1 値で文書全体を読めなくしない)。
const BoxedRoundnessSchema = z.number().min(0).optional();

const TextInlineSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  mentionUserId: z.string().min(1).optional(),
  reference: z.object({ kind: z.enum(["document", "material"]), id: z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u) }).optional(),
  marks: z.array(z.enum(["bold", "italic", "underline", "boxed"])).optional(),
  color: z.string().optional(),
  backgroundColor: z.string().optional(),
  fontFamily: z.string().optional(),
  fontSize: z.number().positive().optional(),
  letterSpacingPx: z.number().finite().optional(),
  fontKerning: z.enum(["auto", "normal", "none"]).optional(),
  baselineShiftPx: z.number().finite().optional(),
  underlineStyle: z.enum(["solid", "wavy", "dotted", "double"]).optional(),
  boxedPaddingY: z.number().min(0).optional(),
  boxedVariant: BoxedVariantSchema,
  boxedTone: BoxedToneSchema,
  boxedRoundness: BoxedRoundnessSchema,
});

const MathInlineSchema = z.object({
  type: z.literal("mathInline"),
  id: z.string().min(1),
  tex: z.string(),
  display: z.literal("inline"),
  marks: z.array(z.enum(["underline", "boxed"])).optional(),
  color: z.string().optional(),
  backgroundColor: z.string().optional(),
  fontFamily: z.string().optional(),
  fontSize: z.number().positive().optional(),
  underlineStyle: z.enum(["solid", "wavy", "dotted", "double"]).optional(),
  boxedPaddingY: z.number().min(0).optional(),
  boxedVariant: BoxedVariantSchema,
  boxedTone: BoxedToneSchema,
  boxedRoundness: BoxedRoundnessSchema,
  semanticRole: z.enum(["expression", "equation", "variable"]).optional(),
  altText: z.string().optional(),
});

export const InlineNodeSchema: z.ZodType<InlineNode> = z.discriminatedUnion("type", [
  TextInlineSchema,
  MathInlineSchema,
]);

const CommentTextPositionSchema = z.object({
  blockId: z.string().min(1),
  offset: z.number().int().min(0),
});

const CommentAnchorSchema: z.ZodType<SigmaCommentAnchor> = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("textRange"),
    start: CommentTextPositionSchema,
    end: CommentTextPositionSchema,
    quote: z.string(),
    mathInlineIds: z.array(z.string().min(1)).optional(),
    mathTex: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal("inlineMath"),
    blockId: z.string().min(1),
    mathInlineId: z.string().min(1),
    quote: z.string().optional(),
    tex: z.string().optional(),
  }),
  z.object({
    type: z.literal("block"),
    blockId: z.string().min(1),
    quote: z.string().optional(),
  }),
  z.object({
    type: z.literal("document"),
    quote: z.string().optional(),
  }),
  z.object({
    type: z.literal("canvasRegion"),
    bounds: z.object({
      x: z.number().finite(),
      y: z.number().finite(),
      w: z.number().finite().positive(),
      h: z.number().finite().positive(),
    }),
    quote: z.string().optional(),
  }),
  z.object({
    type: z.literal("overlayShape"),
    shapeIds: z.array(z.string().min(1)).min(1),
    quote: z.string().optional(),
  }),
  z.object({
    type: z.literal("overlayMath"),
    shapeId: z.string().min(1).optional(),
    mathInlineId: z.string().min(1).optional(),
    quote: z.string().optional(),
    tex: z.string().optional(),
  }),
]);

const CommentReactionSchema = z.object({
  id: z.string().min(1),
  emoji: z.string().min(1),
  authorId: z.string().min(1).max(200).optional(),
  authorName: z.string().optional(),
  createdAt: z.string(),
});

const CommentAgentSchema = z.object({
  vendor: z.enum(SIGMA_COMMENT_AGENT_VENDORS),
  model: z.string().min(1).optional(),
});

const CommentMessageSchema = z.object({
  id: z.string().min(1),
  authorId: z.string().min(1).max(200).optional(),
  authorName: z.string().optional(),
  agent: CommentAgentSchema.optional(),
  body: z.array(InlineNodeSchema),
  reactions: z.array(CommentReactionSchema).optional(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});

const CommentThreadSchema = z.object({
  id: z.string().min(1),
  anchor: CommentAnchorSchema,
  messages: z.array(CommentMessageSchema).min(1),
  reactions: z.array(CommentReactionSchema).optional(),
  resolved: z.boolean().optional(),
  color: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});

const SectionNodeSchema = BaseNodeSchema.extend({
  type: z.literal("section"),
  title: z.string(),
  align: TextAlignSchema,
  lineHeight: LineHeightSchema,
});

const HeadingNodeSchema = BaseNodeSchema.extend({
  type: z.literal("heading"),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  children: z.array(InlineNodeSchema),
  align: TextAlignSchema,
  lineHeight: LineHeightSchema,
});

/** 固定行。壊れた値は落として普通の段落に戻す (`normalizeFixedLine`、中身との突き合わせは `settleFixedLines`)。 */
const FixedLineSchema = z.object({
  length: z.number(),
  lines: z.array(z.object({ start: z.number(), page: z.number(), column: z.number().optional(), baselinePx: z.number() })),
}).transform((value) => normalizeFixedLine(value)).optional().catch(undefined);

const ParagraphNodeSchema = BaseNodeSchema.extend({
  type: z.literal("paragraph"),
  children: z.array(InlineNodeSchema),
  align: TextAlignSchema,
  lineHeight: LineHeightSchema,
  fixedLine: FixedLineSchema,
});

const CodeBlockNodeSchema = BaseNodeSchema.extend({
  type: z.literal("codeBlock"),
  children: z.array(InlineNodeSchema),
  // 読めない言語は「自動判定」へ落とす。色が付かないだけで本文は残る。
  language: z.unknown().transform(normalizeCodeLanguage).optional(),
  // 未知の値は従来のライト背景へ戻し、本文そのものは開けるようにする。
  theme: z.unknown().transform(normalizeCodeBlockTheme).optional(),
});

const DividerNodeSchema = BaseNodeSchema.extend({
  type: z.literal("divider"),
});

const ListNodeSchema: z.ZodType<ListNode> = z.lazy(() => BaseNodeSchema.extend({
  type: z.literal("list"),
  listType: z.enum(["bullet", "ordered"]),
  start: z.number().int().positive().optional(),
  // 未知の形式 (新しいビルドの値) は decimal に落とす。リストごと読めなくするより損失が小さい。
  markerStyle: z.unknown().transform(normalizeOrderedListMarkerStyle).optional(),
  indentEm: z.unknown().transform(normalizeListIndentEm).optional(),
  items: z.array(ListItemNodeSchema).min(1),
}));

const ListItemNodeSchema: z.ZodType<ListItemNode> = z.lazy(() => z.object({
  type: z.literal("listItem"),
  id: z.string().min(1),
  children: z.array(InlineNodeSchema),
  align: TextAlignSchema,
  spaceAfterPx: BlockSpaceAfterSchema,
  continuations: z.array(z.union([
    HeadingNodeSchema,
    ParagraphNodeSchema,
    DividerNodeSchema,
  ])).optional(),
  nested: z.array(ListNodeSchema).optional(),
  // 入れ子のリストの位置。形の違う値 (新しいビルドの値) は欄ごと落とし、この欄ができる前の並びで読む。
  nestedAfter: z.unknown().transform(normalizeListItemNestedAfter).optional(),
}));

/**
 * 引用ブロック。中身は `QuoteChildBlock` だけ。空配列は受け付けない — 中身の無い入れ物は
 * 編集面のスキーマ (content 式が `+`) でも作れないので、保存側でも同じ形を強制する。
 */
const QuoteBlockNodeSchema: z.ZodType<QuoteBlockNode> = z.lazy(() => BaseNodeSchema.extend({
  type: z.literal("quote"),
  blocks: z.array(z.union([
    HeadingNodeSchema,
    ParagraphNodeSchema,
    ListNodeSchema as never,
    CodeBlockNodeSchema,
    DividerNodeSchema,
  ])).min(1),
}));

export const RichBlockSchema: z.ZodType<RichBlock> = z.union([
  HeadingNodeSchema,
  ParagraphNodeSchema,
  ListNodeSchema,
]);

const BoxSpacingPxSchema = z.object({
  top: z.number().nonnegative(),
  right: z.number().nonnegative(),
  bottom: z.number().nonnegative(),
  left: z.number().nonnegative(),
});

const BoxDecorationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("cornerSquares"),
    sizePx: z.number().positive(),
    color: z.string(),
  }),
  z.object({
    type: z.literal("doubleRule"),
    offsetPx: z.number().nonnegative(),
    widthPx: z.number().positive().optional(),
    color: z.string().optional(),
  }),
  z.object({
    type: z.literal("titleDoubleRule"),
    ruleWidthPx: z.number().positive().optional(),
    ruleColor: z.string().optional(),
    guideColor: z.string().optional(),
  }),
  z.object({
    type: z.literal("titleBand"),
    heightPx: z.number().positive().optional(),
    backgroundColor: z.string().optional(),
    ruleWidthPx: z.number().nonnegative().optional(),
    ruleColor: z.string().optional(),
  }),
  z.object({
    type: z.literal("titleSplit"),
    subtitleShare: z.number().min(0.05).max(0.95).optional(),
    gapPx: z.number().nonnegative().optional(),
    order: z.enum(["subtitleFirst", "titleFirst"]).optional(),
    subtitleBackgroundColor: z.string().optional(),
    subtitleColor: z.string().optional(),
    subtitleAlign: z.enum(["l", "c", "r"]).optional(),
  }),
  z.object({
    type: z.literal("titleTab"),
    heightPx: z.number().positive().optional(),
    radiusPx: z.number().nonnegative().optional(),
    offsetXPx: z.number().optional(),
    paddingPx: BoxSpacingPxSchema.optional(),
    backgroundColor: z.string().optional(),
  }),
  z.object({
    type: z.literal("titlePlate"),
    borderColor: z.string().optional(),
    radiusPx: z.number().nonnegative().optional(),
    paddingPx: BoxSpacingPxSchema.optional(),
  }),
  z.object({
    type: z.literal("leftBar"),
    widthPx: z.number().positive(),
    color: z.string(),
  }),
  z.object({
    type: z.literal("shadow"),
    offsetXPx: z.number(),
    offsetYPx: z.number(),
    blurPx: z.number().nonnegative().optional(),
    spreadPx: z.number().optional(),
    color: z.string(),
  }),
  z.object({
    type: z.literal("horizontalRules"),
    widthPx: z.number().positive().optional(),
    color: z.string().optional(),
  }),
  z.object({
    type: z.literal("notebookRules"),
    baseBodyWidthPx: z.number().positive().optional(),
    frameLeftPx: z.number().nonnegative().optional(),
    frameHeightPx: z.number().positive().optional(),
    frameStrokeOpacity: z.number().min(0).max(1).optional(),
    lineColor: z.string().optional(),
    lineGapPx: z.number().positive().optional(),
    lineWidthPx: z.number().positive().optional(),
    lineOffsetPx: z.number().nonnegative().optional(),
    bindingColor: z.string().optional(),
    bindingWidthPx: z.number().positive().optional(),
    bindingXPx: z.number().nonnegative().optional(),
    bindingStrokeOpacity: z.number().min(0).max(1).optional(),
    ringColor: z.string().optional(),
    ringWidthPx: z.number().positive().optional(),
    ringHeightPx: z.number().positive().optional(),
    ringStrokePx: z.number().positive().optional(),
    ringGapPx: z.number().positive().optional(),
    ringTopPx: z.number().nonnegative().optional(),
    ringCount: z.number().int().positive().optional(),
    ringLeftOverhangPx: z.number().nonnegative().optional(),
    minHeightPx: z.number().positive().optional(),
  }),
]);

/** A user-drawn frame (`CustomFrame`), shared by problems and boxes. */
const CustomFrameSchema = z.object({
  svg: z.string().max(MAX_CUSTOM_FRAME_SVG_LENGTH).refine(isCanonicalFrameSvg),
  width: z.number().positive(),
  height: z.number().positive(),
  slice: z.number().positive(),
  borderPx: z.number().min(CUSTOM_FRAME_BORDER_RANGE.min).max(CUSTOM_FRAME_BORDER_RANGE.max),
  paddingPx: z.number().min(CUSTOM_FRAME_PADDING_RANGE.min).max(CUSTOM_FRAME_PADDING_RANGE.max),
  tikz: z.object({
    source: z.string().min(1).max(100_000),
    environment: z.object({
      packages: z.string().max(20_000),
      libraries: z.string().max(20_000),
      preamble: z.string().max(20_000),
    }),
  }).optional(),
}).refine((frame) => frame.slice * 2 < Math.min(frame.width, frame.height));

export const BoxFrameSchema = z.object({
  titleVisible: z.boolean().optional(),
  borderWidthPx: z.number().nonnegative().optional(),
  borderColor: z.string().optional(),
  borderStyle: z.enum(["solid", "dashed", "dotted", "double", "none"]).optional(),
  backgroundColor: z.string().optional(),
  titleBackgroundColor: z.string().optional(),
  titleColor: z.string().optional(),
  titleAlign: z.enum(["left", "center", "right", "justify"]).optional(),
  titlePosition: z.enum(["l", "c", "r"]).optional(),
  titleFontWeight: z.enum(["normal", "bold"]).optional(),
  titleFontFamily: z.string().optional(),
  titleFontSizePx: z.number().positive().optional(),
  titleLineHeight: z.string().optional(),
  bodyColor: z.string().optional(),
  bodyAlign: z.enum(["left", "center", "right", "justify"]).optional(),
  bodyFontFamily: z.string().optional(),
  bodyFontSizePx: z.number().positive().optional(),
  bodyLineHeight: z.string().optional(),
  cornerStyle: z.enum(["sharp", "round"]).optional(),
  radiusPx: z.number().nonnegative().optional(),
  marginPx: z.object({
    left: z.number().nonnegative(),
    right: z.number().nonnegative(),
    top: z.number().nonnegative().optional(),
    bottom: z.number().nonnegative().optional(),
  }).optional(),
  paddingPx: BoxSpacingPxSchema.optional(),
  decorations: z.array(BoxDecorationSchema).optional(),
  custom: CustomFrameSchema.optional(),
}).optional();

const BoxBlockChildBlockSchema: z.ZodType<BoxBlockChildBlock> = z.lazy(() => z.union([
  SectionNodeSchema,
  HeadingNodeSchema,
  ParagraphNodeSchema,
  ListNodeSchema,
  QuoteBlockNodeSchema,
  CodeBlockNodeSchema,
  DividerNodeSchema,
  BoxBlockNodeSchema,
  LayoutSectionNodeSchema,
  ProblemNodeSchema,
]));

const BoxBlockNodeSchema: z.ZodType<BoxBlockNode> = z.lazy(() => BaseNodeSchema.extend({
  type: z.literal("boxBlock"),
  styleId: z.string().min(1),
  title: z.array(InlineNodeSchema).optional(),
  subtitle: z.array(InlineNodeSchema).optional(),
  blocks: z.array(BoxBlockChildBlockSchema).min(1),
  frame: BoxFrameSchema,
}));

const LayoutSectionChildBlockSchema: z.ZodType<LayoutSectionChildBlock> = z.lazy(() => z.union([
  SectionNodeSchema,
  HeadingNodeSchema,
  ParagraphNodeSchema,
  ListNodeSchema,
  QuoteBlockNodeSchema,
  CodeBlockNodeSchema,
  DividerNodeSchema,
  BoxBlockNodeSchema,
]));

const ProblemAreaLayoutSchema = z.object({
  minHeightMm: z.number().nonnegative().optional(),
  paddingPx: z.object({ top: z.number().min(0).max(256), right: z.number().min(0).max(256), bottom: z.number().min(0).max(256), left: z.number().min(0).max(256) }).optional(),
  marginTopPx: z.number().min(0).max(400).optional(),
  marginBottomPx: z.number().min(0).max(400).optional(),
  widthMm: z.number().positive().max(1000).optional(),
  rightOverhangPx: z.number().min(0).max(256).optional(),
  offsetXPx: z.number().min(-256).max(256).optional(),
  columnSpan: z.enum(["column", "full"]).optional(),
});

export const ProblemAreaBlockSchema: z.ZodType<ProblemAreaBlock> = z.lazy(() => z.union([
  RichBlockSchema,
  QuoteBlockNodeSchema,
  CodeBlockNodeSchema,
  DividerNodeSchema,
  LayoutSectionNodeSchema,
  BoxBlockNodeSchema,
]));

const ProblemNodeSchema = BaseNodeSchema.extend({
  type: z.literal("problem"),
  tags: z.array(z.string()),
  lead: z.array(ProblemAreaBlockSchema).optional().default([]),
  prompt: z.array(ProblemAreaBlockSchema),
  answer: z
    .object({
      type: z.enum(["math", "text"]),
      expected: z.string(),
    })
    .optional(),
  solution: z.array(ProblemAreaBlockSchema),
  hints: z.array(ProblemAreaBlockSchema),
  areaLayout: z
    .object({
      lead: ProblemAreaLayoutSchema.extend({ hidden: z.boolean().optional() }).optional(),
      prompt: ProblemAreaLayoutSchema.optional(),
      solution: ProblemAreaLayoutSchema.optional(),
      hints: ProblemAreaLayoutSchema.optional(),
    })
    .optional(),
  fontFamily: z.string().refine(isSafeCssFontFamily).optional(),
  numbering: z
    .object({
      enabled: z.boolean().optional(),
      fontSize: z.number().positive().optional(),
      value: z.number().int().positive().optional(),
      fontFamily: z.string().refine(isSafeCssFontFamily).optional(),
      fontWeight: z.number().int().min(100).max(900).optional(),
      format: z.enum(["decimal", "fullwidth", "fullwidthSingleDigit"]).optional(),
      fullwidthSingleDigit: z.boolean().optional(),
      widthPx: z.number().positive().max(256).optional(),
      heightPx: z.number().positive().max(256).optional(),
      gapPx: z.number().min(0).max(256).optional(),
      borderWidthPx: z.number().min(0).max(24).optional(),
      borderRadiusPx: z.number().min(0).max(128).optional(),
      borderStyle: z.enum(["solid", "double", "none"]).optional(),
      outlineWidthPx: z.number().min(0).max(24).optional(),
      outlineOffsetPx: z.number().min(0).max(128).optional(),
      textAlign: z.enum(["center", "start"]).optional(),
      textOffsetXPx: z.number().min(-128).max(128).optional(),
      textOffsetYPx: z.number().min(-128).max(128).optional(),
      offsetXPx: z.number().min(-256).max(256).optional(),
      offsetYPx: z.number().min(-256).max(256).optional(),
    })
    .transform(({ format, ...numbering }) => format === "fullwidthSingleDigit"
      ? { ...numbering, format: "fullwidth" as const, fullwidthSingleDigit: true }
      : { ...numbering, ...(format === undefined ? {} : { format }) })
    .optional(),
  frame: z
    .object({
      enabled: z.boolean().optional(),
      styleId: z.string().min(1).optional(),
      custom: CustomFrameSchema.optional(),
      borderWidthPx: z.number().min(0).max(24).optional(),
      borderRadiusPx: z.number().min(0).max(128).optional(),
    })
    .optional(),
});

const ColumnRuleSchema = z.object({
  style: z.enum(["none", "solid", "dashed", "dotted", "double"]),
  widthPx: z.number().min(0.5).max(8),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
});

const LayoutSectionNodeSchema: z.ZodType<LayoutSectionNode> = z.lazy(() => BaseNodeSchema.extend({
  type: z.literal("layoutSection"),
  layout: z.object({
    columnCount: z.number().int().min(1).max(4),
    columnGapMm: z.number().nonnegative().optional(),
    columnRule: ColumnRuleSchema.optional(),
    columnStartIds: z.array(z.string().min(1)).min(1).max(4).optional(),
    columnWidths: z.array(z.number().positive()).min(1).max(4).optional(),
  }),
  children: z.array(LayoutSectionChildBlockSchema).min(1),
}));

/**
 * 本文ブロックの種別。`SigmaBlockSchema` の唯一の出典で、テストが「旧 `z.union` と
 * 新 `z.discriminatedUnion` の受理集合が同一」を確かめるためにここから両方を組む。
 */
/** 区間の開始 (2.1)。最上位だけに置ける (入れ物の子の union には入れない)。 */
const PageSectionBlockSchema = z.object({
  type: z.literal("pageSection"),
  id: z.string().min(1),
  background: z.enum(PAGE_BACKGROUNDS).optional(),
});

export const SIGMA_BLOCK_SCHEMA_MEMBERS = [
  PageSectionBlockSchema,
  SectionNodeSchema,
  HeadingNodeSchema,
  ParagraphNodeSchema,
  CodeBlockNodeSchema,
  DividerNodeSchema,
  // 再帰のため `z.lazy` + `z.ZodType<T>` 注釈で定義されている 3 種だけ、型の上で
  // discriminator を失う (実行時は zod v4 が lazy を解決して読める)。
  // **この 3 つだけ**を通し、残り 4 つは型検査を効かせたままにする — 配列ごと通すと、
  // 将来 `type` リテラルを失ったメンバーが混ざっても気付けない (そして zod は
  // `safeParse` の中から素の Error を投げるので、壊れた教材の失敗画面にすら乗らない)。
  ListNodeSchema as never,
  QuoteBlockNodeSchema as never,
  ProblemNodeSchema,
  LayoutSectionNodeSchema as never,
  BoxBlockNodeSchema as never,
] as const;

/**
 * `type` で分岐する。`z.union` は候補を順に試すので、末尾の種別ほど「手前の 6 つを
 * 全部失敗させてから」通っていた (1,500 ブロックの教材ではこれが開く時間に出る)。
 * `InlineNodeSchema` は元から discriminatedUnion で、同じ規約に揃えた形。
 *
 * 受理集合は変わらない — `lib/sigma-doc-schema.union-parity.test.ts` が
 * 旧 union と本スキーマの `success` をリポジトリ内の全 fixture で突き合わせている。
 * zod v4 は `z.lazy` のメンバーも discriminator を解決できる (実測で確認済み)。
 */
export const SigmaBlockSchema: z.ZodType<SigmaBlock> = z.discriminatedUnion(
  "type",
  SIGMA_BLOCK_SCHEMA_MEMBERS,
);

const OverlaySnapshotSchema: z.ZodType<OverlaySnapshot> = z.preprocess(
  prepareOverlaySnapshotForValidation,
  z.custom<OverlaySnapshot>(isValidOverlaySnapshot),
);

const PageOverlaySchema = z.object({
  overlaySnapshot: OverlaySnapshotSchema.optional(),
  updatedAt: z.string().optional(),
});

const PageFlowSchema = z.object({
  type: z.literal("columns").optional(),
  columnCount: z.number().int().min(1).max(4).optional(),
  columnGapMm: z.number().nonnegative().optional(),
  columnRule: ColumnRuleSchema.optional(),
  pageColumnRules: z.array(z.object({ page: z.number().int().positive(), rule: ColumnRuleSchema })).optional(),
});

const PageRunningRegionSchema = z.object({
  enabled: z.boolean().optional(),
  heightMm: z.number().nonnegative().optional(),
  offsetMm: z.number().nonnegative().optional(),
  showOnFirstPage: z.boolean().optional(),
  showOnLaterPages: z.boolean().optional(),
  hiddenPages: z.array(z.number().int().positive()).optional(),
  shownPages: z.array(z.number().int().positive()).optional(),
  pageContents: z.array(z.object({
    page: z.number().int().positive(),
    blocks: z.array(RichBlockSchema),
  })).optional(),
  blocks: z.array(RichBlockSchema).optional(),
  overlay: PageOverlaySchema.optional(),
});

const PageLayoutSchema = z
  .object({
    preset: z.enum(["A4", "A3", "B5", "B4", "custom", "whiteboard"]).optional(),
    orientation: z.enum(["portrait", "landscape"]).optional(),
    pageSize: z
      .object({
        widthMm: z.number().positive().optional(),
        heightMm: z.number().positive().optional(),
      })
      .optional(),
    marginsMm: z
      .object({
        top: z.number().nonnegative().optional(),
        right: z.number().nonnegative().optional(),
        bottom: z.number().nonnegative().optional(),
        left: z.number().nonnegative().optional(),
      })
      .optional(),
    flow: PageFlowSchema.optional(),
    header: PageRunningRegionSchema.optional(),
    footer: PageRunningRegionSchema.optional(),
    overlay: PageOverlaySchema.optional(),
    // zod の既定は unknown key を strip する。ここに足さないと保存 → 読み直しで背景が消える。
    background: z.enum(PAGE_BACKGROUNDS).optional(),
    // 範囲外・小数・文字は、教材を開けなくするより既定 (1) へ戻す。既定は `normalizePageLayout` が持たない。
    pageNumberStart: z.unknown().transform(normalizePageNumberStart).optional(),
  })
  .transform((layout) => expandMarginsForRunningRegions(normalizePageLayout(layout)))
  .superRefine((layout, context) => {
    for (const issue of getPageLayoutIssues(layout)) {
      context.addIssue({
        code: "custom",
        message: issue,
      });
    }
  });

const finiteNumber = z.number().finite();
const InkPinSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"), blockId: z.string().min(1), offset: z.number().int().nonnegative(),
    dx: finiteNumber, dy: finiteNumber, edge: z.literal(true).optional(),
  }),
  z.object({ type: z.literal("formula"), mathInlineId: z.string().min(1), rx: finiteNumber, ry: finiteNumber }),
  z.object({ type: z.literal("figure"), shapeId: z.string().min(1), rx: finiteNumber, ry: finiteNumber }),
  z.object({
    type: z.literal("sheet"), sectionId: z.string().min(1), leaf: z.number().int().nonnegative(),
    dx: finiteNumber, dy: finiteNumber,
  }),
  z.object({ type: z.literal("free") }),
]);

/** 1 本の線。筆跡のデータは読めることまで確かめる (欠けた線は描かない。復旧では除いて報告する)。 */
export const InkStrokeSchema = z.object({
  id: z.string().min(1),
  brush: z.enum(["pen", "pencil", "fountain", "highlighter", "tape"]),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  width: z.number().finite().positive().max(256),
  pin: InkPinSchema,
  data: z.string().min(1).refine((data) => decodeInkData(data).ok, { message: "ink data is broken" }),
});

const InkSchema = z.object({
  chunks: z.array(z.object({
    id: z.string().min(1),
    strokes: z.array(InkStrokeSchema),
  })),
});

const SigmaDocumentInputSchema = z.object({
  version: z.enum(KNOWN_VERSIONS),
  docId: z.string().min(1),
  metadata: z.object({
    title: z.string(),
    source: z.object({
      format: z.string().optional(),
      layoutMode: z.literal("fixedOverlay").optional(),
      printFlowContent: z.boolean().optional(),
      originalFileName: z.string().optional(),
      importedAt: z.string().optional(),
      slideCount: z.number().int().nonnegative().optional(),
      pageSize: z.object({
        widthPx: z.number().nonnegative().optional(),
        heightPx: z.number().nonnegative().optional(),
        widthMm: z.number().nonnegative().optional(),
        heightMm: z.number().nonnegative().optional(),
      }).optional(),
    }).optional(),
    styleUnits: z.object({
      fontSize: z.literal("pt").optional(),
    }).optional(),
    mathFractionSizing: z.enum(["uniform", "texDefault"]).optional(),
    headingNumbering: z.object({
      enabled: z.boolean(),
      style: z.enum(["decimal", "sectionSign", "chapterJa"]).optional(),
      depth: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    }).optional(),
    texPreamble: z.string().max(20_000).optional(),
    tikzEnvironment: z.object({
      packages: z.string().max(20_000),
      libraries: z.string().max(20_000),
      preamble: z.string().max(20_000),
    }).optional(),
  }),
  content: z.array(SigmaBlockSchema),
  outputProfiles: z.object({
    student: z.object({
      showSolutions: z.boolean().optional(),
      showHints: z.boolean().optional(),
      includeAnswers: z.boolean().optional(),
      onlySolutions: z.boolean().optional(),
      includeComments: z.boolean().optional(),
    }),
    teacher: z.object({
      showSolutions: z.boolean().optional(),
      showHints: z.boolean().optional(),
      includeAnswers: z.boolean().optional(),
      onlySolutions: z.boolean().optional(),
      includeComments: z.boolean().optional(),
    }),
    answerBook: z.object({
      showSolutions: z.boolean().optional(),
      showHints: z.boolean().optional(),
      includeAnswers: z.boolean().optional(),
      onlySolutions: z.boolean().optional(),
      includeComments: z.boolean().optional(),
    }),
  }),
  comments: z.array(CommentThreadSchema).optional(),
  pageLayout: PageLayoutSchema.optional(),
  ink: InkSchema.optional(),
  updatedAt: z.string().optional(),
}).superRefine((document, context) => {
  // 層の過不足は下の transform で直す (失うものが無い)。復旧の経路は直したことを報告する。
  for (const issue of getNotebookIssues(document as SigmaDocument, { layers: false })) {
    context.addIssue({ code: "custom", message: issue.message, path: issue.path });
  }
  if (isWhiteboardPageLayout(document.pageLayout) && document.content.some((block) => block.type !== "pageSection")) {
    context.addIssue({
      code: "custom",
      message: te("schemaRecovery.whiteboardContent"),
      path: ["content"],
    });
  }
  if (isWhiteboardPageLayout(document.pageLayout)) {
    const invalidAnchorIndex = document.pageLayout?.overlay?.overlaySnapshot?.shapes.findIndex(
      (shape) => shape.anchor !== undefined && shape.anchor.type !== "shape",
    ) ?? -1;
    if (invalidAnchorIndex >= 0) {
      context.addIssue({
        code: "custom",
        message: te("schemaRecovery.whiteboardAnchor"),
        path: ["pageLayout", "overlay", "overlaySnapshot", "shapes", invalidAnchorIndex, "anchor"],
      });
    }
  }
});

export const SigmaDocumentSchema: z.ZodType<SigmaDocument> = SigmaDocumentInputSchema.transform((input) => repairInkLayers({
  ...input,
  pageLayout: input.pageLayout ?? (input.ink ? getDefaultPageLayout() : undefined),
} as SigmaDocument)).transform((document) => ({
  ...document,
  // 中身と合わない固定行は外す (固定を保ったまま本文だけが変わった。docs/sigma-doc-schema.md「固定行」)。
  content: settleFixedLines(document.content),
})).transform((document) => ({
  ...document,
  version: requiredSigmaDocVersion(document),
  metadata: {
    ...document.metadata,
    styleUnits: {
      ...document.metadata.styleUnits,
      fontSize: FONT_SIZE_UNIT_PT,
    },
  },
  pageLayout: normalizePageLayout(document.pageLayout),
}));

// 短期間存在した chapter モデル (PR #160 で content へ revert) で保存された教材を救出する。
// `chapters` だけを持ち `content` が無い旧教材を、章の content を連結して content 形式へ正規化する。
// これが無いと旧教材は parse に失敗し「読み込めませんでした」になる。
function normalizeLegacyChapters(input: unknown): unknown {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray((input as { content?: unknown }).content) ||
    !Array.isArray((input as { chapters?: unknown }).chapters)
  ) {
    return input;
  }
  const { chapters, ...rest } = input as { chapters: unknown[] };
  const content = chapters.flatMap((chapter) =>
    chapter && typeof chapter === "object" && Array.isArray((chapter as { content?: unknown }).content)
      ? (chapter as { content: unknown[] }).content
      : [],
  );
  return { ...rest, content };
}

export function parseSigmaDocument(input: unknown): SigmaDocument {
  return SigmaDocumentSchema.parse(normalizeFontSizeUnits(normalizeLegacyChapters(input)));
}

// Re-exported so read-only consumers (the viewer package) can drop
// independently-broken overlay shapes/assets the same way Sigma Studio's own
// file-open path already does, instead of rejecting an otherwise-valid document.
export { recoverOverlaySnapshot };

export type SigmaDocumentRecoveryIssueKind =
  | "overlayShape"
  | "overlayAsset"
  | "overlaySnapshot"
  | "block"
  | "inlineNode"
  | "comment"
  | "commentMessage"
  | "commentReaction"
  | "ink"
  | "pageSection";

export interface SigmaDocumentRecoveryIssue {
  kind: SigmaDocumentRecoveryIssueKind;
  path: Array<string | number>;
  id?: string;
  type?: string;
  message: string;
}

/**
 * 「要素を捨てても救えなかった」ときに、どこがスキーマに合わなかったのかを
 * 人間とAIの両方が読める形にした1件分の記録。UI の失敗画面と、そこから
 * コピーする修復プロンプトの素材になる。
 */
export interface SigmaDocumentSchemaFailure {
  /** 例: "pageLayout.preset" / "content[3].children[0].type"。ルート自体なら "(root)"。 */
  path: string;
  message: string;
  code?: string;
  /** 期待値の要約 (enum候補・literal・型名など)。 */
  expected?: string;
  /** 実際に入っていた値のJSONプレビュー (長い値は切り詰める)。 */
  received?: string;
}

export type SigmaDocumentRecoveryResult =
  | { ok: true; document: SigmaDocument; issues: SigmaDocumentRecoveryIssue[] }
  | { ok: false; error: string; failures: SigmaDocumentSchemaFailure[] };

const MAX_SCHEMA_FAILURES = 12;
const MAX_RECEIVED_PREVIEW_LENGTH = 240;

/** zod のバージョン差に依存しないよう、必要なフィールドだけを構造的に受け取る。 */
type SchemaIssueLike = {
  code?: string;
  message: string;
  path?: ReadonlyArray<string | number | symbol>;
  expected?: string;
  values?: readonly unknown[];
  keys?: readonly string[];
  /** z.union が失敗したとき、各候補の内訳 (zod v4)。 */
  errors?: ReadonlyArray<readonly SchemaIssueLike[]>;
};

function formatSchemaFailurePath(path: ReadonlyArray<string | number | symbol>): string {
  if (path.length === 0) {
    return "(root)";
  }
  return path.reduce<string>((text, segment) => {
    if (typeof segment === "number") {
      return `${text}[${segment}]`;
    }
    const key = String(segment);
    return text === "" ? key : `${text}.${key}`;
  }, "");
}

function readValueAtPath(root: unknown, path: ReadonlyArray<string | number | symbol>): unknown {
  let current = root;
  for (const segment of path) {
    if (typeof segment === "symbol") {
      return undefined;
    }
    if (Array.isArray(current) && typeof segment === "number") {
      current = current[segment];
      continue;
    }
    if (isRecord(current)) {
      current = current[String(segment)];
      continue;
    }
    return undefined;
  }
  return current;
}

function previewSchemaValue(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    return undefined;
  }
  return text.length > MAX_RECEIVED_PREVIEW_LENGTH
    ? `${text.slice(0, MAX_RECEIVED_PREVIEW_LENGTH)}…`
    : text;
}

function describeSchemaExpectation(issue: SchemaIssueLike): string | undefined {
  if (issue.values && issue.values.length > 0) {
    return issue.values.map((value) => JSON.stringify(value)).join(" | ");
  }
  if (issue.keys && issue.keys.length > 0) {
    return te("schemaRecovery.disallowedKeys", { keys: issue.keys.join(", ") });
  }
  return issue.expected;
}

/**
 * ZodError を失敗記録の一覧へ変換する。union の内訳 (errors) は候補ごとに
 * 潜って展開し、同じ path/message は 1 件に畳む。
 */
export function describeSigmaDocumentSchemaFailures(
  issues: ReadonlyArray<unknown>,
  candidate: unknown,
): SigmaDocumentSchemaFailure[] {
  const failures: SigmaDocumentSchemaFailure[] = [];
  const seen = new Set<string>();

  const visit = (
    list: ReadonlyArray<SchemaIssueLike>,
    prefix: ReadonlyArray<string | number | symbol>,
  ) => {
    for (const issue of list) {
      if (!issue || typeof issue.message !== "string") {
        continue;
      }
      const path = [...prefix, ...(issue.path ?? [])];
      if (Array.isArray(issue.errors) && issue.errors.length > 0) {
        for (const nested of issue.errors) {
          if (Array.isArray(nested)) {
            visit(nested, path);
          }
        }
        continue;
      }
      const formattedPath = formatSchemaFailurePath(path);
      const key = `${formattedPath}\u0000${issue.message}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      failures.push({
        path: formattedPath,
        message: issue.message,
        code: typeof issue.code === "string" ? issue.code : undefined,
        expected: describeSchemaExpectation(issue),
        received: previewSchemaValue(readValueAtPath(candidate, path)),
      });
    }
  };

  visit(issues as ReadonlyArray<SchemaIssueLike>, []);
  return failures.slice(0, MAX_SCHEMA_FAILURES);
}

/**
 * ファイル読み込み専用の寛容な入口。独立して検証できる要素だけを除外し、
 * 最後は必ず通常の SigmaDocumentSchema を通して正規データへ戻す。
 */
export function recoverSigmaDocument(input: unknown): SigmaDocumentRecoveryResult {
  // 後の版の教材は壊れていない。読める版を伝え、ファイルはそのままにする。
  if (isRecord(input) && isNewerSigmaDocVersion(input.version)) {
    const message = te("schemaRecovery.newerVersion", { version: String(input.version) });
    return { ok: false, error: message, failures: [{ path: "version", message, code: "newer_version", received: JSON.stringify(input.version) }] };
  }
  // 試験版の 2.1 の形 (pageLayout.sections・線の props.ink) は読まない。項目を黙って落とさずに断る。
  const trial = findTrialNotebookShape(input);
  if (trial) {
    const message = te("schemaRecovery.trialFormat");
    return { ok: false, error: message, failures: [{ path: trial, message, code: "trial_format" }] };
  }
  const normalized = normalizeFontSizeUnits(normalizeLegacyChapters(input));

  // 健全な文書はここで終わる。
  //
  // 以前は必ず `recoverDocumentCandidate` を通していたので、壊れていない教材でも
  // **ブロック 1 つずつ** safeParse してから全体をもう一度 safeParse していた
  // (1,500 ブロックの教材で 1,501 回 / 34.4ms。全体 1 回だけなら 10.8ms)。
  //
  // 速い道に乗せてよいのは「落とされるものが何も無い」文書だけ。
  //
  // 受理集合そのものは広がりも狭まりもしない (通る文書は復旧経路でも同じ結果になり、
  // 通らない文書は下の従来経路へそのまま落ちる) が、**issues は黙って空になり得る**:
  // `prepareOverlaySnapshotForValidation` は許可外の `src` を持つ素材を検証の前段で
  // 黙って捨てるので、全体スキーマは成功してしまう。そのまま速い道で返すと
  //  - 「素材を除外した」警告がユーザーに出ない (`formatDocumentRecoveryStatus`)
  //  - 元のバイト列の復旧バックアップ (.bak) が作られない (`issues.length > 0` が条件)
  // となり、`file://` / `https://` を仕込まれた教材を開いた痕跡が残らない。
  // 落ちる素材がある文書は速い道に乗せず、従来どおり復旧経路に報告させる。
  const fastPath = SigmaDocumentSchema.safeParse(normalized);
  if (fastPath.success && !hasDroppableOverlayAsset(normalized) && !needsInkLayerRepair(normalized)) {
    return { ok: true, document: fastPath.data, issues: [] };
  }

  const issues: SigmaDocumentRecoveryIssue[] = [];
  const candidate = recoverDocumentCandidate(normalized, issues);
  const parsed = SigmaDocumentSchema.safeParse(candidate);
  if (!parsed.success) {
    const failures = describeSigmaDocumentSchemaFailures(parsed.error.issues, candidate);
    const firstFailure = failures[0];
    const location = firstFailure && firstFailure.path !== "(root)" ? ` (${firstFailure.path})` : "";
    return {
      ok: false,
      error: te("schemaRecovery.requiredStructure", {
        location,
        detail: firstFailure?.message ?? te("schemaRecovery.invalidFormat"),
      }),
      failures,
    };
  }
  return { ok: true, document: parsed.data, issues };
}

function recoverDocumentCandidate(
  value: unknown,
  issues: SigmaDocumentRecoveryIssue[],
): unknown {
  if (!isRecord(value)) {
    return value;
  }
  const next: Record<string, unknown> = { ...value };
  if (Array.isArray(value.content)) {
    next.content = recoverBlockArray(value.content, ["content"], SigmaBlockSchema, issues);
  }
  if (Array.isArray(value.comments)) {
    next.comments = recoverCommentArray(value.comments, ["comments"], issues);
  } else if (value.comments !== undefined) {
    delete next.comments;
    issues.push(createRecoveryIssue("comment", ["comments"], value.comments, te("schemaRecovery.dropped.commentList")));
  }
  if (isRecord(value.pageLayout)) {
    next.pageLayout = recoverPageLayout(value.pageLayout, ["pageLayout"], issues);
  }
  recoverNotebook(next, issues);
  return next;
}

/** 層の過不足を直す教材か。直すなら復旧の経路で報告する (速い道は黙って直してしまう)。 */
function needsInkLayerRepair(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.ink)) return false;
  try {
    const document = value as unknown as SigmaDocument;
    return repairInkLayers(document) !== document;
  } catch {
    return true;
  }
}

/** 試験版の 2.1 の形がある場所。無ければ undefined。 */
function findTrialNotebookShape(input: unknown): string | undefined {
  if (!isRecord(input) || !isRecord(input.pageLayout)) return undefined;
  const layout = input.pageLayout;
  if (layout.sections !== undefined) return "pageLayout.sections";
  for (const key of ["overlay", "header", "footer"] as const) {
    const holder = key === "overlay" ? layout : layout[key];
    const overlay = isRecord(holder) ? holder.overlay : undefined;
    const shapes = isRecord(overlay) && isRecord(overlay.overlaySnapshot) ? overlay.overlaySnapshot.shapes : undefined;
    if (!Array.isArray(shapes)) continue;
    const index = shapes.findIndex((shape) => isRecord(shape) && isRecord(shape.props) && shape.props.ink !== undefined);
    if (index >= 0) return `pageLayout${key === "overlay" ? "" : `.${key}`}.overlay.overlaySnapshot.shapes[${index}].props.ink`;
  }
  return undefined;
}

/**
 * 2.1 の形の復旧 (docs/sigma-doc-schema.md)。筆跡のデータが欠けた線は除き、まとまりと層の過不足を直し、
 * 区間の先頭を直す。ホワイトボードの区間の開始は除く。どれも報告に出す (原文は呼び出し側が復旧用に残す)。
 */
function recoverNotebook(next: Record<string, unknown>, issues: SigmaDocumentRecoveryIssue[]): void {
  const layout = isRecord(next.pageLayout) ? next.pageLayout : undefined;
  const whiteboard = layout?.preset === "whiteboard";
  if (Array.isArray(next.content)) {
    let content = next.content as SigmaBlock[];
    if (whiteboard) {
      content = content.filter((block, index) => {
        if (block.type !== "pageSection") return true;
        issues.push(createRecoveryIssue("pageSection", ["content", index], block, te("schemaRecovery.dropped.pageSection")));
        return false;
      });
    }
    const docId = typeof next.docId === "string" ? next.docId : "";
    const version = typeof next.version === "string" ? next.version : "2.0";
    const settled = settleSections(content, { docId, version, whiteboard });
    // 空の本文は、保存し直すまで空のまま読む (読み込みで本文を足さない)。先頭の開始だけここで直す。
    if (settled.repairs.includes("lead")) {
      content = settled.content;
      issues.push(createRecoveryIssue("pageSection", ["content", 0], content[0], te("schemaRecovery.repaired.sectionLead")));
    }
    next.content = content;
  }
  if (!isRecord(next.ink) || !Array.isArray(next.ink.chunks)) return;
  const chunks = next.ink.chunks.flatMap((chunk, chunkIndex) => {
    if (!isRecord(chunk) || typeof chunk.id !== "string" || !Array.isArray(chunk.strokes)) {
      issues.push(createRecoveryIssue("ink", ["ink", "chunks", chunkIndex], chunk, te("schemaRecovery.dropped.inkStroke")));
      return [];
    }
    const strokes = chunk.strokes.filter((stroke, strokeIndex) => {
      if (InkStrokeSchema.safeParse(stroke).success) return true;
      const broken = isRecord(stroke) && typeof stroke.data === "string" && !decodeInkData(stroke.data).ok;
      issues.push(createRecoveryIssue(
        "ink", ["ink", "chunks", chunkIndex, "strokes", strokeIndex], stroke,
        broken ? te("schemaRecovery.dropped.inkStroke") : te("schemaRecovery.dropped.block"),
      ));
      return false;
    });
    return [{ ...chunk, id: chunk.id as string, strokes }];
  });
  next.ink = { ...next.ink, chunks };
  const overlay = isRecord(layout?.overlay) ? layout.overlay : undefined;
  const snapshot = isRecord(overlay?.overlaySnapshot) ? overlay.overlaySnapshot : undefined;
  const shapes: unknown[] = Array.isArray(snapshot?.shapes) ? snapshot.shapes : [];
  const chunkIds = new Set(chunks.map((chunk) => chunk.id as string));
  const layered = new Set<string>();
  const kept = shapes.filter((shape, index) => {
    if (!isRecord(shape) || shape.type !== "inkLayer") return true;
    const chunkId = isRecord(shape.props) ? shape.props.chunkId : undefined;
    if (typeof chunkId === "string" && chunkIds.has(chunkId) && !layered.has(chunkId)) {
      layered.add(chunkId);
      return true;
    }
    issues.push(createRecoveryIssue("ink", ["pageLayout", "overlay", "overlaySnapshot", "shapes", index], shape, te("schemaRecovery.dropped.inkLayer")));
    return false;
  });
  const added = chunks.filter((chunk) => !layered.has(chunk.id as string)).map((chunk) => {
    const layer = { id: `ink_layer_${chunk.id as string}`, type: "inkLayer", x: 0, y: 0, props: { chunkId: chunk.id } };
    issues.push(createRecoveryIssue("ink", ["ink", "chunks"], layer, te("schemaRecovery.repaired.inkLayer")));
    return layer;
  });
  if (added.length === 0 && kept.length === shapes.length) return;
  const nextLayout = layout ?? {};
  next.pageLayout = {
    ...nextLayout,
    overlay: {
      ...(overlay ?? {}),
      overlaySnapshot: { version: 1, assets: {}, ...(snapshot ?? {}), shapes: [...kept, ...added] },
    },
  };
}

function recoverBlockArray(
  values: unknown[],
  path: Array<string | number>,
  schema: z.ZodTypeAny,
  issues: SigmaDocumentRecoveryIssue[],
): unknown[] {
  return values.flatMap((value, index) => {
    const itemPath = [...path, index];
    const candidate = recoverBlockCandidate(value, itemPath, issues);
    const parsed = schema.safeParse(candidate);
    if (parsed.success) {
      return [parsed.data];
    }
    issues.push(createRecoveryIssue("block", itemPath, value, te("schemaRecovery.dropped.block")));
    return [];
  });
}

function recoverBlockCandidate(
  value: unknown,
  path: Array<string | number>,
  issues: SigmaDocumentRecoveryIssue[],
): unknown {
  if (!isRecord(value)) {
    return value;
  }
  const next: Record<string, unknown> = { ...value };
  if ((value.type === "heading" || value.type === "paragraph") && Array.isArray(value.children)) {
    next.children = recoverInlineArray(value.children, [...path, "children"], issues);
  }
  if (value.type === "list" && Array.isArray(value.items)) {
    next.items = value.items.flatMap((item, index) => {
      const itemPath = [...path, "items", index];
      if (!isRecord(item)) {
        issues.push(createRecoveryIssue("block", itemPath, item, te("schemaRecovery.dropped.listItem")));
        return [];
      }
      const nextItem: Record<string, unknown> = { ...item };
      if (Array.isArray(item.children)) {
        nextItem.children = recoverInlineArray(item.children, [...itemPath, "children"], issues);
      }
      if (Array.isArray(item.nested)) {
        nextItem.nested = recoverBlockArray(item.nested, [...itemPath, "nested"], ListNodeSchema, issues);
      }
      const parsed = ListItemNodeSchema.safeParse(nextItem);
      if (parsed.success) {
        return [parsed.data];
      }
      issues.push(createRecoveryIssue("block", itemPath, item, te("schemaRecovery.dropped.listItem")));
      return [];
    });
  }
  if (value.type === "boxBlock") {
    if (Array.isArray(value.title)) {
      next.title = recoverInlineArray(value.title, [...path, "title"], issues);
    }
    if (Array.isArray(value.blocks)) {
      next.blocks = recoverBlockArray(value.blocks, [...path, "blocks"], BoxBlockChildBlockSchema, issues);
    }
  }
  if (value.type === "layoutSection" && Array.isArray(value.children)) {
    next.children = recoverBlockArray(value.children, [...path, "children"], LayoutSectionChildBlockSchema, issues);
  }
  if (value.type === "problem") {
    for (const key of ["lead", "prompt", "solution", "hints"] as const) {
      if (Array.isArray(value[key])) {
        next[key] = recoverBlockArray(value[key], [...path, key], ProblemAreaBlockSchema, issues);
      }
    }
  }
  return next;
}

function recoverInlineArray(
  values: unknown[],
  path: Array<string | number>,
  issues: SigmaDocumentRecoveryIssue[],
): unknown[] {
  return values.flatMap((value, index) => {
    const parsed = InlineNodeSchema.safeParse(value);
    if (parsed.success) {
      return [parsed.data];
    }
    issues.push(createRecoveryIssue("inlineNode", [...path, index], value, te("schemaRecovery.dropped.inlineNode")));
    return [];
  });
}

function recoverCommentArray(
  values: unknown[],
  path: Array<string | number>,
  issues: SigmaDocumentRecoveryIssue[],
): unknown[] {
  return values.flatMap((value, index) => {
    const threadPath = [...path, index];
    if (!isRecord(value)) {
      issues.push(createRecoveryIssue("comment", threadPath, value, te("schemaRecovery.dropped.comment")));
      return [];
    }
    const next: Record<string, unknown> = { ...value };
    if (Array.isArray(value.messages)) {
      next.messages = value.messages.flatMap((message, messageIndex) => {
        const messagePath = [...threadPath, "messages", messageIndex];
        if (!isRecord(message)) {
          issues.push(createRecoveryIssue("commentMessage", messagePath, message, te("schemaRecovery.dropped.commentBody")));
          return [];
        }
        const nextMessage: Record<string, unknown> = { ...message };
        if (Array.isArray(message.body)) {
          nextMessage.body = recoverInlineArray(message.body, [...messagePath, "body"], issues);
        }
        if (Array.isArray(message.reactions)) {
          nextMessage.reactions = recoverSchemaArray(
            message.reactions,
            [...messagePath, "reactions"],
            CommentReactionSchema,
            "commentReaction",
            te("schemaRecovery.dropped.commentReaction"),
            issues,
          );
        }
        const parsed = CommentMessageSchema.safeParse(nextMessage);
        if (parsed.success) {
          return [parsed.data];
        }
        issues.push(createRecoveryIssue("commentMessage", messagePath, message, te("schemaRecovery.dropped.commentBody")));
        return [];
      });
    }
    if (Array.isArray(value.reactions)) {
      next.reactions = recoverSchemaArray(
        value.reactions,
        [...threadPath, "reactions"],
        CommentReactionSchema,
        "commentReaction",
        te("schemaRecovery.dropped.commentReaction"),
        issues,
      );
    }
    const parsed = CommentThreadSchema.safeParse(next);
    if (parsed.success) {
      return [parsed.data];
    }
    issues.push(createRecoveryIssue("comment", threadPath, value, te("schemaRecovery.dropped.comment")));
    return [];
  });
}

function recoverSchemaArray(
  values: unknown[],
  path: Array<string | number>,
  schema: z.ZodTypeAny,
  kind: SigmaDocumentRecoveryIssueKind,
  message: string,
  issues: SigmaDocumentRecoveryIssue[],
): unknown[] {
  return values.flatMap((value, index) => {
    const parsed = schema.safeParse(value);
    if (parsed.success) {
      return [parsed.data];
    }
    issues.push(createRecoveryIssue(kind, [...path, index], value, message));
    return [];
  });
}

function recoverPageLayout(
  layout: Record<string, unknown>,
  path: Array<string | number>,
  issues: SigmaDocumentRecoveryIssue[],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...layout };
  if (isRecord(layout.overlay)) {
    next.overlay = recoverPageOverlay(layout.overlay, [...path, "overlay"], issues);
  }
  for (const key of ["header", "footer"] as const) {
    if (!isRecord(layout[key])) {
      continue;
    }
    const region: Record<string, unknown> = { ...layout[key] };
    if (Array.isArray(layout[key].blocks)) {
      region.blocks = recoverBlockArray(layout[key].blocks, [...path, key, "blocks"], RichBlockSchema, issues);
    }
    if (isRecord(layout[key].overlay)) {
      region.overlay = recoverPageOverlay(layout[key].overlay, [...path, key, "overlay"], issues);
    }
    next[key] = region;
  }
  return next;
}

function recoverPageOverlay(
  overlay: Record<string, unknown>,
  path: Array<string | number>,
  issues: SigmaDocumentRecoveryIssue[],
): Record<string, unknown> {
  if (overlay.overlaySnapshot === undefined) {
    return { ...overlay };
  }
  const recovered = recoverOverlaySnapshot(overlay.overlaySnapshot);
  for (const issue of recovered.issues) {
    const issuePath = issue.kind === "shape"
      ? [...path, "overlaySnapshot", "shapes", issue.index ?? 0]
      : issue.kind === "asset"
        ? [...path, "overlaySnapshot", "assets", issue.key ?? "unknown"]
        : [...path, "overlaySnapshot"];
    issues.push({
      kind: issue.kind === "shape" ? "overlayShape" : issue.kind === "asset" ? "overlayAsset" : "overlaySnapshot",
      path: issuePath,
      id: issue.id,
      type: issue.type,
      message: issue.kind === "shape"
        ? te("schemaRecovery.dropped.overlayShape")
        : issue.kind === "asset"
          ? te("schemaRecovery.dropped.overlayAsset")
          : te("schemaRecovery.dropped.overlayLayer"),
    });
  }
  return { ...overlay, overlaySnapshot: recovered.snapshot };
}

function createRecoveryIssue(
  kind: SigmaDocumentRecoveryIssueKind,
  path: Array<string | number>,
  value: unknown,
  message: string,
): SigmaDocumentRecoveryIssue {
  return {
    kind,
    path,
    id: isRecord(value) && typeof value.id === "string" ? value.id : undefined,
    type: isRecord(value) && typeof value.type === "string" ? value.type : undefined,
    message,
  };
}

function normalizeFontSizeUnits(input: unknown): unknown {
  if (!isRecord(input) || !isSigmaDocVersion(input.version)) {
    return input;
  }
  const metadata = isRecord(input.metadata) ? input.metadata : {};
  const styleUnits = isRecord(metadata.styleUnits) ? metadata.styleUnits : {};
  if (styleUnits.fontSize === FONT_SIZE_UNIT_PT) {
    return input;
  }

  const migrated = convertLegacyFontSizePxToPt(input);
  if (!isRecord(migrated)) {
    return migrated;
  }
  const migratedMetadata = isRecord(migrated.metadata) ? migrated.metadata : {};
  const migratedStyleUnits = isRecord(migratedMetadata.styleUnits) ? migratedMetadata.styleUnits : {};
  return {
    ...migrated,
    metadata: {
      ...migratedMetadata,
      styleUnits: {
        ...migratedStyleUnits,
        fontSize: FONT_SIZE_UNIT_PT,
      },
    },
  };
}

function convertLegacyFontSizePxToPt(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(convertLegacyFontSizePxToPt);
  }
  if (!isRecord(value)) {
    return value;
  }
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "fontSize" && typeof child === "number" && Number.isFinite(child) && child > 0) {
      next[key] = pxToPt(child);
    } else {
      next[key] = convertLegacyFontSizePxToPt(child);
    }
  }
  return next;
}

/**
 * 「構造としては素材だが `src` が許可外」= 前処理で黙って捨てられる素材があるか。
 *
 * 形が壊れている素材は前処理が早期 return するので全体スキーマ側が落ち、復旧経路へ回る。
 * 分岐が要るのは `src` だけが許可外のときで、これは `asset-source.ts` が防いでいる
 * ローカルファイル読み出し・外部ビーコンそのものなので、黙って消してはいけない。
 *
 * 走査するのは `pageLayout` の 3 箇所だけ (本文は見ない) なので、速い道の意味は保たれる。
 */
function hasDroppableOverlayAsset(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.pageLayout)) {
    return false;
  }
  const layout = value.pageLayout;
  const overlays: unknown[] = [layout.overlay];
  for (const key of ["header", "footer"] as const) {
    if (isRecord(layout[key])) {
      overlays.push(layout[key].overlay);
    }
  }
  return overlays.some((overlay) => {
    if (!isRecord(overlay) || !isRecord(overlay.overlaySnapshot)) {
      return false;
    }
    const assets = overlay.overlaySnapshot.assets;
    if (!isRecord(assets)) {
      return false;
    }
    return Object.values(assets).some((asset) => (
      isOverlayAsset(asset) && !isAllowedOverlayAssetSource(asset.props.src)
    ));
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 文書の問題をすべて挙げる。保存済みの教材の検査 (validate_local_document) に使う。 */
export function getDocumentIssues(document: SigmaDocument): string[] {
  return [...collectStructureIssues(document), ...getUndrawableFormulaIssues(document)];
}

export interface WriteIssueReport {
  /** 書き込みを止める問題。描けない式は、この書き込みで増えたものだけを含む。 */
  issues: string[];
  /** 書き込み前からあった描けない式。書き込みは止めず、検査結果に載せて知らせる。 */
  existingTexIssues: string[];
}

/**
 * 書き込み後の文書 `document` の検査。式は書き込み前の文書 `before` と数で比べる (`getWrittenFormulaIssues`)。
 * AI の書き込みの式の検査はここと、エージェントの書き込みの確定だけで行う。
 */
export function getWriteIssues(document: SigmaDocument, before: readonly SigmaDocument[]): WriteIssueReport {
  const formulas = getWrittenFormulaIssues(document, before);
  return { issues: [...collectStructureIssues(document), ...formulas.issues], existingTexIssues: formulas.existingTexIssues };
}

/** ID・コメントのアンカーなど、式の外の問題。 */
export function collectStructureIssues(document: SigmaDocument): string[] {
  const issues: string[] = [];
  if (isWhiteboardPageLayout(document.pageLayout) && document.content.length > 0) {
    issues.push(te("schemaRecovery.whiteboardContent"));
  }
  if (isWhiteboardPageLayout(document.pageLayout) && document.pageLayout?.overlay?.overlaySnapshot?.shapes.some(
    (shape) => shape.anchor !== undefined && shape.anchor.type !== "shape",
  )) {
    issues.push(te("schemaRecovery.whiteboardAnchor"));
  }
  const ids = new Set<string>();
  const blockIds = new Set<string>();
  const inlineMathIdsByBlockId = new Map<string, Set<string>>();
  const overlayShapeIds = new Set(
    document.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id) ?? [],
  );

  const visitProblemAreaBlock = (block: ProblemAreaBlock) => {
    if (block.type === "list") {
      visitList(block);
      return;
    }

    collectId(block.id, block.type);
    blockIds.add(block.id);

    if (block.type === "layoutSection") {
      block.children.forEach(visitLayoutSectionChild);
      return;
    }

    if (block.type === "boxBlock") {
      visitBoxBlock(block);
      return;
    }

    if (block.type === "quote") {
      block.blocks.forEach(visitLayoutSectionChild);
      return;
    }

    if (block.type === "heading" || block.type === "paragraph" || block.type === "codeBlock") {
      visitInline(block.children, block.id);
    }
  };

  const visitRichBlock = (block: RichBlock) => visitProblemAreaBlock(block);

  const visitBoxBlock = (block: BoxBlockNode) => {
    if (block.title) {
      visitInline(block.title, block.id);
    }
    block.blocks.forEach(visitBoxBlockChild);
  };

  const visitLayoutSectionChild = (block: LayoutSectionChildBlock) => {
    if (block.type === "section") {
      collectId(block.id, block.type);
      blockIds.add(block.id);
      return;
    }
    if (block.type === "boxBlock") {
      visitTextFlowBlock(block);
      return;
    }
    if (block.type === "divider") {
      collectId(block.id, block.type);
      blockIds.add(block.id);
      return;
    }
    if (block.type === "quote" || block.type === "codeBlock") {
      visitProblemAreaBlock(block);
      return;
    }
    visitRichBlock(block);
  };

  const visitBoxBlockChild = (block: BoxBlockChildBlock) => {
    if (block.type === "problem") {
      collectId(block.id, block.type);
      blockIds.add(block.id);
      block.lead.forEach(visitProblemAreaBlock);
      block.prompt.forEach(visitProblemAreaBlock);
      block.hints.forEach(visitProblemAreaBlock);
      block.solution.forEach(visitProblemAreaBlock);
      return;
    }
    if (block.type === "layoutSection") {
      collectId(block.id, block.type);
      blockIds.add(block.id);
      block.children.forEach(visitLayoutSectionChild);
      return;
    }
    visitLayoutSectionChild(block);
  };

  const visitTextFlowBlock = (block: Exclude<SigmaDocument["content"][number], { type: "problem" | "layoutSection" }>) => {
    collectId(block.id, block.type);
    blockIds.add(block.id);

    if (block.type === "heading" || block.type === "paragraph") {
      visitInline(block.children, block.id);
    }

    if (block.type === "list") {
      for (const item of block.items) {
        visitListItem(item);
      }
    }

    if (block.type === "boxBlock") {
      visitBoxBlock(block);
    }
  };

  const visitList = (list: ListNode) => {
    collectId(list.id, list.type);
    blockIds.add(list.id);
    for (const item of list.items) {
      visitListItem(item);
    }
  };

  const visitListItem = (item: ListItemNode) => {
    collectId(item.id, item.type);
    blockIds.add(item.id);
    visitInline(item.children, item.id);
    for (const nested of item.nested ?? []) {
      visitList(nested);
    }
  };

  const visitInline = (children: InlineNode[], blockId?: string) => {
    for (const child of children) {
      if ("id" in child) {
        collectId(child.id, child.type);
      }

      if (child.type === "mathInline" && blockId) {
        const idsForBlock = inlineMathIdsByBlockId.get(blockId) ?? new Set<string>();
        idsForBlock.add(child.id);
        inlineMathIdsByBlockId.set(blockId, idsForBlock);
      }
    }
  };

  const visitCommentBody = (threadId: string, messageId: string, body: InlineNode[]) => {
    if (isInlineBodyEmpty(body)) {
      issues.push(te("schemaRecovery.validation.emptyCommentReply", { threadId, messageId }));
    }
    visitInline(body);
  };

  const collectId = (id: string, type: string) => {
    if (ids.has(id)) {
      issues.push(te("schemaRecovery.validation.duplicateId", { id }));
    }
    ids.add(id);
    if (!id) {
      issues.push(te("schemaRecovery.validation.missingNodeId", { type }));
    }
  };

  for (const block of document.content) {
    collectId(block.id, block.type);
    blockIds.add(block.id);

    if (block.type === "heading" || block.type === "paragraph") {
      visitInline(block.children, block.id);
    }

    if (block.type === "list") {
      for (const item of block.items) {
        visitListItem(item);
      }
    }

    if (block.type === "problem") {
      block.lead.forEach(visitProblemAreaBlock);
      block.prompt.forEach(visitProblemAreaBlock);
      block.solution.forEach(visitProblemAreaBlock);
      block.hints.forEach(visitProblemAreaBlock);
    }

    if (block.type === "layoutSection") {
      block.children.forEach(visitTextFlowBlock);
    }

    if (block.type === "boxBlock") {
      visitBoxBlock(block);
    }
  }

  for (const thread of document.comments ?? []) {
    collectId(thread.id, "commentThread");
    issues.push(...getCommentAnchorIssues(thread.id, thread.anchor, {
      blockIds,
      inlineMathIdsByBlockId,
      overlayShapeIds,
    }));
    for (const message of thread.messages) {
      collectId(message.id, "commentMessage");
      visitCommentBody(thread.id, message.id, message.body);
      for (const reaction of message.reactions ?? []) {
        collectId(reaction.id, "commentReaction");
      }
    }
    for (const reaction of thread.reactions ?? []) {
      collectId(reaction.id, "commentReaction");
    }
  }

  return issues;
}

function getCommentAnchorIssues(
  threadId: string,
  anchor: SigmaCommentAnchor,
  context: {
    blockIds: Set<string>;
    inlineMathIdsByBlockId: Map<string, Set<string>>;
    overlayShapeIds: Set<string>;
  },
): string[] {
  if (anchor.type === "textRange") {
    const issues: string[] = [];
    if (!context.blockIds.has(anchor.start.blockId)) {
      issues.push(te("schemaRecovery.validation.missingCommentStartBlock", {
        threadId,
        blockId: anchor.start.blockId,
      }));
    }
    if (!context.blockIds.has(anchor.end.blockId)) {
      issues.push(te("schemaRecovery.validation.missingCommentEndBlock", {
        threadId,
        blockId: anchor.end.blockId,
      }));
    }
    return issues;
  }

  if (anchor.type === "inlineMath") {
    if (!context.blockIds.has(anchor.blockId)) {
      return [te("schemaRecovery.validation.missingCommentMathBlock", { threadId, blockId: anchor.blockId })];
    }
    if (!context.inlineMathIdsByBlockId.get(anchor.blockId)?.has(anchor.mathInlineId)) {
      return [te("schemaRecovery.validation.missingCommentMath", { threadId, mathId: anchor.mathInlineId })];
    }
    return [];
  }

  if (anchor.type === "block") {
    return context.blockIds.has(anchor.blockId)
      ? []
      : [te("schemaRecovery.validation.missingCommentBlock", { threadId, blockId: anchor.blockId })];
  }

  if (anchor.type === "overlayMath") {
    if (!anchor.shapeId) {
      return [];
    }
    return context.overlayShapeIds.has(anchor.shapeId)
      ? []
      : [te("schemaRecovery.validation.missingOverlayMath", { threadId })];
  }

  if (anchor.type === "canvasRegion" || anchor.type === "document") return [];

  return anchor.shapeIds.some((shapeId) => context.overlayShapeIds.has(shapeId))
    ? []
    : [te("schemaRecovery.validation.missingOverlayShape", { threadId })];
}

function isInlineBodyEmpty(children: InlineNode[]): boolean {
  return children.every((child) => {
    if (child.type === "text") {
      return child.text.trim().length === 0;
    }
    return child.tex.trim().length === 0;
  });
}
