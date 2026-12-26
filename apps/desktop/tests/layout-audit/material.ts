/**
 * Material, not UI: the pages of the open material and every miniature of one (thumbnails, previews,
 * template cards), math, figures and the whiteboard. The screen detector leaves these alone. Their
 * sizes come from the material and the page settings, not from DESIGN.md; the box detector checks them.
 */
export const MATERIAL_SELECTOR = [
  ".page-canvas",
  ".page-stack",
  ".paged-surface",
  ".paged-thumbnail-host",
  ".whiteboard-page-canvas",
  ".katex",
  ".box-frame",
  "[class*=\"print-box\"]",
  ".print-paragraph",
  ".print-page",
  ".math-preview",
  ".material-preview-paper",
  ".visually-hidden",
  "math-field",
  "[data-overlay-shape-id]",
  ".template-gallery-card-preview",
  ".version-history-preview-scroll",
  ".print-preview-page-nav-viewport",
  ".graph-mode-preview",
  ".slash-command-preview",
  ".ai-chat-attachment-preview",
  ".workspace-tab-loading-preview",
  "[data-docs-shots-annotation]",
].join(", ");
