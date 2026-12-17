"use client";

export { EmbeddedDocumentFonts, type ApplicationFontResolver } from "./EmbeddedDocumentFonts";
export { apparatusRoute } from "../apparatus-geometry";
export { ApparatusView } from "./ApparatusView";
export { ChemicalStructureView } from "./ChemicalStructureView";

export { DocumentTitleText, type DocumentTitleTextProps } from "./DocumentTitleText";
export { Graph2DPreview } from "./Graph2DPreview";
export { recordGraph2DAnimationVideo } from "./graph2d-video";
export {
  Graph3DPreview,
  Graph3DStaticLabelOverlay,
  type Graph3DPreviewProps,
} from "./Graph3DPreview";
export {
  MathEnvironmentProvider,
  MathEnvironmentValueProvider,
  MathSourceTextProvider,
  useMathEnvironment,
  useMathRenderEnvironment,
  useMathSourceText,
} from "./MathEnvironment";
export {
  InlineContent,
  boxedInlineRunAlignmentSignature,
  renderInlineContent,
  useBoxedInlineRunAlignment,
  type BoxedInlineRunAlignmentStyles,
} from "./InlineContent";
export {
  InlineMathPreview,
  MathPreview,
  inlineMathNodeClassName,
  inlineMathNodeDataAttributes,
  renderMathHtml,
} from "./MathPreview";
export {
  OverlayChartStaticView,
  type OverlayChartStaticViewProps,
} from "./OverlayChartStaticView";
export {
  OverlayTableStaticView,
  OverlayTableTrendCell,
  type OverlayTableStaticViewProps,
  type OverlayTableTrendCellProps,
} from "./OverlayTableStaticView";

export { PageColumnRules } from "./PageColumnRules";
export { ColumnRuleLines } from "./ColumnRuleLines";
