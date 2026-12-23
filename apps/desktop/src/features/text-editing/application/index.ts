export {
  insertTopLevelTextFlowBlocks,
  isClipboardTextFlowBlock,
  replaceTopLevelTextFlowBlocks,
  removeLeadingEmptyPageBreaks,
  type InsertTopLevelTextFlowBlocksOptions,
  type ReplaceTopLevelTextFlowBlocksOptions,
  type StandaloneTextFlowBlock,
} from "./document-text-flow";
export {
  replaceInBlocks,
  replaceInDocument,
  updateInlineMathTexInDocument,
  type DocumentTextMutationOptions,
  type ReplaceInDocumentOptions,
  type ReplaceTextOptions,
} from "./document-text-mutations";
export {
  canInsertManualPageBreakAfterBlock,
  resolveManualTextPageBreakBlocks,
  shouldUseDocumentNextBlockForPageBreak,
  type ResolveManualTextPageBreakOptions,
} from "./manual-page-break";
export {
  canInsertManualPageBreakAt,
  collectManualBreakHostIds,
  findManualBreakOwnerAfterBlock,
  findManualBreakOwnerAtBlockStart,
  findManualBreakOwnerForBlock,
  isManualBreakAllowedAtBlock,
  resolveManualBreakHoistTarget,
  type ManualBreakInsertionPoint,
} from "./manual-break-rules";
export { createTextFlowId } from "./text-flow-id";
export {
  preserveManualBreaksAfterTextEdit,
  type PreserveManualBreakOptions,
} from "./manual-break-preservation";
export {
  resolveTextFlowBoundaryDelete,
  type TextFlowBoundaryDeleteInput,
  type TextFlowBoundaryDeleteResult,
} from "./text-flow-boundary";

export { unwrapBoxBlock, type BoxUnwrapResult } from "./unwrap-box";
export { releaseEditedFixedLines } from "./fixed-line-release";
